#!/usr/bin/env python3
"""从 3D 盲盒静态贴图 idle.png 切件，生成 2.5D 贴图骨架动图 pet_rig.svg。

思路：保留 3D 渲染质感（切件全部来自 idle.png 原图 + 局部 inpaint 补齐被遮挡区），
拆成 腿×2 / 臂×2 / 躯干 / 头部底板 / 眼×2 / 眉×2 / 眼睑皮肤补片，全部 base64 内嵌进 SVG；
嘴型、半闭/闭眼眼睑、睫毛、情绪标点用矢量叠加。运行时前端只改 CSS 变量与 data-mood / data-eyes：
  --arm-l/--arm-r/--leg-l/--leg-r/--head-x/--head-y/--head-rot/
  --root-x/--root-y/--root-sx/--root-sy/--root-rot/--gaze-x/--gaze-y

用法： python build_pet_rig3d.py   （依赖 numpy、opencv-python、Pillow）
输出： 同目录 pet_rig.svg
"""
from __future__ import annotations

import base64
import io
import os

import cv2
import numpy as np
from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
SRC = os.path.normpath(os.path.join(HERE, "..", "3d", "idle.png"))
OUT = os.path.join(HERE, "pet_rig.svg")

# 贴图缩放系数：512 坐标系下角色高约 436，舞台上约 208px（≈0.47x），
# 纹理 0.75x 采样后仍有 ~1.6x 超采样，体积减半。
TEX_SCALE = 0.75

# ------------------------------------------------------------------ 多边形定义
# 以下坐标都来自 idle.png（512×512）的轮廓实测值；躯干只取「去掉手臂后的身体」轮廓，
# 手臂从肩部圆形关节帽向下包到手套，内缘贴在躯干侧边（被躯干压住）。


def smooth_poly(points, iters=2, closed=True):
    """Chaikin 切角平滑，让多边形轮廓没有折线感。"""
    pts = np.array(points, dtype=np.float64)
    for _ in range(iters):
        nxt = []
        n = len(pts)
        last = n if closed else n - 1
        for i in range(last):
            p0 = pts[i]
            p1 = pts[(i + 1) % n]
            nxt.append(0.75 * p0 + 0.25 * p1)
            nxt.append(0.25 * p0 + 0.75 * p1)
        if not closed:
            nxt.append(pts[-1])
        pts = np.array(nxt)
    return [tuple(p) for p in pts]


# 手臂「褶皱线」：源图每行手臂与躯干之间那条暗缝的实测 x（亮度局部极小值）。
# 躯干与手臂就沿这条线切开——它本身就是原图的明暗分界，切在这里静止时完全看不出来，
# 旋转时躯干侧边是一条带阴影的自然轮廓，而不是一条平口直边。
CREASE_L = [
    (286, 205), (300, 204), (310, 201), (320, 198), (330, 197), (340, 195),
    (352, 193), (364, 191), (376, 190), (388, 189), (400, 188), (410, 189),
    (420, 191), (432, 194), (447, 199),
]
CREASE_R = [
    (286, 302), (300, 303), (310, 309), (320, 312), (330, 316), (340, 319),
    (352, 322), (364, 325), (376, 327), (388, 329), (400, 331), (410, 333),
    (420, 335), (432, 336), (447, 334),
]

# 分区高度（512 坐标）
TORSO_TOP = 286        # 躯干顶边：压在下巴下方，与头部底板留 10px 重叠
TORSO_BOT = 447        # 躯干底边
ARM_TOP_MIN = 288      # 手臂可用的最高起点（再往上就是头发，交给发梢包络裁剪）
ARM_BOT = 412          # 手臂最低（手套底）
LEG_TOP = 412          # 腿顶边：深藏在躯干内，±30° 旋转后仍不露出
HEAD_NECK_CUT = 298    # 头部在脖颈处下切到 298（两侧发绺切到 304）

# 眉毛「带状多边形」：上沿/下沿都贴着源图实际眉形描，掩膜只取带内暗像素，
# 这样眉尾是原图的自然尖细收口，不会被矩形 ROI 或 hair 边界硬切出直口。
_BROW_L_UP = [(171, 177), (178, 171), (188, 167.5), (199, 166), (210, 166.5),
              (221, 169), (230, 173), (235, 177)]
_BROW_L_DN = [(235, 181), (228, 179.5), (217, 177.5), (205, 176.5), (194, 176.5),
              (185, 178), (176, 181), (172, 183)]
_BROW_R_UP = [(272, 167), (285, 164.5), (300, 164.5), (312, 166.5), (325, 171),
              (338, 176), (347, 180)]
_BROW_R_DN = [(347, 182), (334, 180), (322, 176), (310, 172), (298, 171),
              (285, 171.5), (274, 175), (271, 179)]
BROW_L_BAND = smooth_poly(_BROW_L_UP + _BROW_L_DN[::-1], 1)
BROW_R_BAND = smooth_poly(_BROW_R_UP + _BROW_R_DN[::-1], 1)

# 眼睛 ROI（源图实测：左眼 166..229 / 188..246，右眼 266..348 / 182..242）
EYE_L_ROI = (164, 186, 231, 248)
EYE_R_ROI = (264, 180, 350, 244)

# 关键锚点（与 SVG CSS 中的 pivot 保持一致）
PIVOT_ARM_L = (206, 308)
PIVOT_ARM_R = (322, 308)
PIVOT_LEG_L = (226, 444)
PIVOT_LEG_R = (300, 444)
PIVOT_HEAD = (262, 290)

VIEWBOX = (106, 34, 310, 464)  # x, y, w, h

# 眼睑补片（复用 head_base 的同一块已 inpaint 皮肤贴图，盖眼时与周围肤色完全无缝）
LID_PATCH_L = (152, 180, 236, 248)  # x0,y0,x1,y1
LID_PATCH_R = (258, 176, 354, 246)

# ------------------------------------------------------------------ 切件


def premul_resize(img: Image.Image, scale: float) -> Image.Image:
    """预乘 alpha 后 LANCZOS 缩放，避免透明边缘出现暗边"""
    arr = np.array(img.convert("RGBA")).astype(np.float32)
    a = arr[:, :, 3:4] / 255.0
    arr[:, :, :3] *= a
    w, h = max(1, round(img.width * scale)), max(1, round(img.height * scale))
    pm = cv2.resize(arr, (w, h), interpolation=cv2.INTER_AREA if scale < 1 else cv2.INTER_LANCZOS4)
    a2 = pm[:, :, 3:4] / 255.0
    rgb = np.where(a2 > 1e-4, pm[:, :, :3] / np.maximum(a2, 1e-4), 0)
    out = np.dstack([np.clip(rgb, 0, 255), np.clip(pm[:, :, 3:4], 0, 255)])
    return Image.fromarray(out.astype(np.uint8), "RGBA")


def build_parts():
    im = np.array(Image.open(SRC).convert("RGBA")).astype(np.float32)
    rgb = im[:, :, :3]
    al = im[:, :, 3] / 255.0
    H, W = al.shape
    yy, xx = np.mgrid[0:H, 0:W]
    R, G, B = rgb[:, :, 0], rgb[:, :, 1], rgb[:, :, 2]
    mx = rgb.max(axis=2)
    skin = (R > 150) & (G > 85) & ((R - B) > 55)
    yellow = (R > 140) & (G > 85) & (B < 190) & ((R - B) > 48) & (R >= G - 6)
    bgr = rgb[:, :, ::-1].astype(np.uint8).copy()

    def poly_f(points, ss=4):
        m = np.zeros((H * ss, W * ss), np.uint8)
        cv2.fillPoly(m, [np.round(np.array(points) * ss).astype(np.int32)], 255)
        return np.clip(cv2.resize(m, (W, H), interpolation=cv2.INTER_AREA).astype(np.float32) / 255.0, 0, 1)

    def blur(a, s):
        return cv2.GaussianBlur(a, (0, 0), s)

    def dilate_bin(mask_bool, k):
        return cv2.dilate(mask_bool.astype(np.uint8), np.ones((k, k), np.uint8)) > 0

    def erode_bin(mask_bool, k):
        return cv2.erode(mask_bool.astype(np.uint8), np.ones((k, k), np.uint8)) > 0

    def synth_replace(mask_bool, soft_sigma=1.0, radius=10):
        """用 Telea inpaint 补 mask 区域：先把边界外与 mask 内全替换成暖黄底色（避免黑手套/白发渗色），
        再只取补出来的颜色按羽化 mask 叠回；返回整张图。"""
        zone_ok = ~mask_bool
        donor = bgr.copy()
        fallback = np.median(rgb[zone_ok & (al > 0.9) & skin & (yy > 320) & (yy < 425)], axis=0) if np.any(zone_ok) else np.array([225, 175, 65])
        donor[~zone_ok] = fallback[::-1]
        inp = cv2.inpaint(donor, (mask_bool.astype(np.uint8) * 255), radius, cv2.INPAINT_TELEA)[:, :, ::-1].astype(np.float32)
        inp = blur(inp, soft_sigma)
        return inp, fallback

    # ---------------- 剪影分区：沿褶皱线把整块剪影切成 躯干 / 臂 / 腿 / 头 ----------------
    # 所有切件直接取源图 RGB，不再用拟合曲面重刷；切割线落在原图自己的明暗分界上，
    # 所以静止态与源图逐像素一致，旋转时也不会冒出补丁色块或黑发茬。
    _cl = np.interp(np.arange(H), [p[0] for p in CREASE_L], [p[1] for p in CREASE_L])
    _cr = np.interp(np.arange(H), [p[0] for p in CREASE_R], [p[1] for p in CREASE_R])
    cl = np.take(_cl, np.clip(yy, 0, H - 1))
    cr = np.take(_cr, np.clip(yy, 0, H - 1))

    # 头发连通域（暗色、从头顶生长）→ 每列下沿做平滑包络，当手臂顶端的切割线
    dark = ((mx < 132) & (al > 0.55)).astype(np.uint8)
    ncc, lab_cc, st_cc, _ = cv2.connectedComponentsWithStats(dark, 8)
    seed = int(lab_cc[84, 250])
    hair_lbl = seed if seed else int(1 + np.argmax(st_cc[1:, 4]))
    hair_cc = lab_cc == hair_lbl
    ybot = np.zeros(W, np.float32)
    for x in range(W):
        ys_ = np.where(hair_cc[:, x])[0]
        ys_ = ys_[ys_ > 262]          # 只取肩部以下的发梢，别把眉毛/鬓角当成发梢下沿
        if len(ys_):
            ybot[x] = ys_.max()
    idx = np.where(ybot > 0)[0]
    yb = np.interp(np.arange(W), idx, ybot[idx]) if len(idx) else np.full(W, 296.0, np.float32)
    yb = np.convolve(np.pad(yb, 8, mode="edge"), np.ones(17) / 17.0, mode="same")[8:-8]
    yb = np.clip(yb, 288.0, 306.0)     # 手臂顶端必须落在肩线附近，不许爬上脸
    arm_top_curve = np.take(yb, np.clip(xx, 0, W - 1)) + 2.0

    # 头部底板的下沿曲线：贴着发丝软边下沿（平滑包络 +3），脖子处不低于 298，
    # 两侧最高 310。头部与手臂共用这条线做上下分界，切边整片落在肩膀同色区里。
    hb_curve = np.clip(np.take(yb, np.clip(xx, 0, W - 1)) + 3.0, 298.0, 310.0)

    # 躯干：褶皱线之间；顶边压在头下，底边统一到 y=447，裆部缺口由源图 alpha 自动留出
    # （不再手挖 V 形缺口——那会在两腿之间留下一道水平台阶）
    torso_bot = np.full((H, W), float(TORSO_BOT), np.float32)
    body_rows = (yy >= TORSO_TOP) & (yy <= torso_bot) & (xx >= cl) & (xx <= cr)

    # 手臂足迹：褶皱线两侧各 10px 的一条窄带。手臂抬起后这里就是身体侧面的宽度，
    # 铺太宽会在腋下垂出一片平板「翅膀」，铺太窄又会露出源图的袖子残影。
    fp_l = (yy >= TORSO_TOP) & (yy <= ARM_BOT) & (xx < cl + 10) & (xx >= cl - 10)
    fp_r = (yy >= TORSO_TOP) & (yy <= ARM_BOT) & (xx > cr - 10) & (xx <= cr + 10)
    # 手臂不吃头发像素：发梢外侧那点尖角一旦跟着手臂转出去就是一块漂浮碎块
    hair_pad = cv2.dilate(hair_cc.astype(np.uint8), np.ones((3, 3), np.uint8)) > 0
    # 手臂压在头部之上（举起时不会被头发盖成一细条），所以手臂顶端必须严格停在头底板下沿
    # 之下：切边落在肩膀的同色区里，既不会在静置时压到发丝，抬手时也不会露硬边。
    m_arm_l = (yy >= hb_curve + 5) & (yy <= ARM_BOT) & (xx < cl + 2) & (~hair_pad)
    m_arm_r = (yy >= hb_curve + 5) & (yy <= ARM_BOT) & (xx > cr - 2) & (~hair_pad)
    top_ramp = 1.0     # 手臂顶端不贴头部下沿，中间留 5px 由躯干铺满，避免两块硬边直接对撞成缝
    # 手臂只取褶皱线「外侧」那一条真正的胳膊（不再往身体里多切 10px）：
    # 多切的那部分绕着肩轴一转，就会在腋下甩出一片三角翅膀。

    m_torso = body_rows | fp_l | fp_r

    def side_fill(rgb_arr, samp_sel, fill_sel, edge, sgn, sigma=4.0):
        """把身体内侧的干净黄色按行「铺」到手臂足迹区，并朝褶皱线方向渐隐：
        靠近褶皱线处保留源图原有的暗部（自然的腋下阴影），往外过渡到平滑的身体侧面。
        按行取均值而不是逐列取最近样本，避免出现竖条状色痕。"""
        out = rgb_arr.copy()
        for y in range(TORSO_TOP, ARM_BOT + 1):
            xs = np.where(samp_sel[y])[0]
            xf = np.where(fill_sel[y])[0]
            if len(xs) < 4 or len(xf) == 0:
                continue
            col = np.median(rgb_arr[y, xs], axis=0)
            out[y, xf] = col
        sm = cv2.GaussianBlur(out, (0, 0), sigma)
        w = np.clip((sgn * (xx - edge)) / 4.0, 0, 1)                # 0=褶皱线 1=外侧 4px
        w = (w * w * (3 - 2 * w)) * np.clip(fill_sel, 0, 1)
        out = sm * w[:, :, None] + rgb_arr * (1 - w[:, :, None])
        # 手臂外侧那半边再压一点暗：露出来的是圆柱状的体侧，而不是一块平板
        sh = np.clip((sgn * (xx - edge) - 2.0) / 8.0, 0, 1)
        sh = (sh * sh * (3 - 2 * sh)) * np.clip(fill_sel, 0, 1)
        return out * (1 - 0.13 * sh[:, :, None])

    samp_l = body_rows & yellow & (xx >= cl + 3) & (xx <= cl + 34)
    samp_r = body_rows & yellow & (xx <= cr - 3) & (xx >= cr - 34)
    torso_rgb = side_fill(rgb, samp_l, fp_l, cl, -1)
    torso_rgb = side_fill(torso_rgb, samp_r, fp_r, cr, +1)

    # 腿：从躯干内部（y=412）一路到底，中间按裆缝分左右；靠源图 alpha 保住裆部缺口
    m_leg_l = (yy >= LEG_TOP) & (xx < 263)
    m_leg_r = (yy >= LEG_TOP) & (xx >= 263)

    parts = {}

    def add_part(name, prgb, pa):
        ys, xs = np.where(pa > 0.01)
        x0, x1, y0, y1 = int(xs.min()), int(xs.max()) + 1, int(ys.min()), int(ys.max()) + 1
        out = np.zeros((y1 - y0, x1 - x0, 4), np.float32)
        out[:, :, :3] = prgb[y0:y1, x0:x1]
        out[:, :, 3] = np.clip(pa[y0:y1, x0:x1], 0, 1) * 255
        parts[name] = dict(
            x=x0, y=y0, w=x1 - x0, h=y1 - y0,
            img=Image.fromarray(np.clip(out, 0, 255).astype(np.uint8), "RGBA"),
        )

    def add_rect_part(name, box, prgb, pa):
        x0, y0, x1, y1 = box
        out = np.zeros((y1 - y0, x1 - x0, 4), np.float32)
        out[:, :, :3] = prgb[y0:y1, x0:x1]
        out[:, :, 3] = np.clip(pa[y0:y1, x0:x1], 0, 1) * 255
        parts[name] = dict(
            x=x0, y=y0, w=x1 - x0, h=y1 - y0,
            img=Image.fromarray(np.clip(out, 0, 255).astype(np.uint8), "RGBA"),
        )

    # 背衬底片：整幅剪影的极低分辨率副本，压在所有切件之下。任何切件之间因为各自绕
    # 不同轴心旋转而互相错开 1~2px 时，露出来的是「身体自己」而不是页面背景的冷灰。
    bs = 0.30
    bw, bh = int(round(W * bs)), int(round(H * bs))
    bsmall = cv2.resize(np.dstack([rgb, al * 255]).astype(np.float32), (bw, bh),
                        interpolation=cv2.INTER_AREA)
    bsmall = np.dstack([cv2.GaussianBlur(bsmall[:, :, :3], (0, 0), 1.1), bsmall[:, :, 3]])
    parts["base"] = dict(
        x=0, y=0, w=W, h=H, raw=True,
        img=Image.fromarray(np.clip(bsmall, 0, 255).astype(np.uint8), "RGBA"),
    )

    def alpha_of(m, feather=0.5):
        """切件 alpha：掩膜羽化后乘源图 alpha（保留原图抗锯齿边，避免硬锯齿/白边）"""
        if feather <= 0:
            return m.astype(np.float32) * al
        soft = np.clip(blur(m.astype(np.float32), feather) * 1.35, 0, 1)
        return soft * al

    def arm_part(name, m):
        """手臂：整块取源图原色。顶端 5px 做渐隐——肩头那几行正好是源图的高光带，
        硬切一刀会跟着手臂转出去变成一条亮杠，渐隐后就自然融进身体的高光里。"""
        a = alpha_of(m) * top_ramp
        add_part(name, rgb, a)

    arm_part("arm_l", m_arm_l)
    arm_part("arm_r", m_arm_r)
    add_part("leg_l", rgb, alpha_of(m_leg_l, feather=0))
    add_part("leg_r", rgb, alpha_of(m_leg_r, feather=0))

    # 躯干：身体用源图原像素（保留全部明暗），只有手臂足迹区换成平滑推出来的身体侧面
    add_part("torso", torso_rgb, alpha_of(m_torso))

    # ---- 五官切件 ----
    def region_mask(m):
        return m.astype(np.uint8) * 255

    FEAT_GROW = 5  # 五官切件相对掩膜外扩的像素数，必须 ≥ head_base 补洞外扩量，否则睫毛根会露白

    def feat_alpha(m255, grow=FEAT_GROW):
        """五官切件 alpha：掩膜外扩 grow 后羽化（外扩量＝底板补洞量，保证切件完整盖住补洞）"""
        m = (m255 > 0).astype(np.uint8)
        d = cv2.dilate(m, np.ones((grow, grow), np.uint8))
        return np.clip(blur(d.astype(np.float32), 0.6) * 1.15, 0, 1) * al

    def eye_mask(roi, center):
        x0, y0, x1, y1 = roi
        roi_ok = (xx >= x0) & (xx < x1) & (yy >= y0) & (yy < y1) & (al > 0.5)
        m = region_mask(roi_ok & (~skin))
        m = cv2.morphologyEx(m, cv2.MORPH_CLOSE, np.ones((3, 3), np.uint8))
        ff = m.copy()
        hm = np.zeros((H + 2, W + 2), np.uint8)
        cv2.floodFill(ff, hm, (0, 0), 255)
        m = cv2.bitwise_or(m, cv2.bitwise_not(ff))
        n, lab_, stats_, cent = cv2.connectedComponentsWithStats(m, 8)
        cx, cy = center
        lbl_ = lab_[cy, cx]
        if lbl_ == 0:
            lbl_ = max(range(1, n), key=lambda i: -((cent[i][0] - cx) ** 2 + (cent[i][1] - cy) ** 2))
        return ((lab_ == lbl_).astype(np.uint8) * 255)

    eye_l_m = eye_mask(EYE_L_ROI, (194, 216))
    eye_r_m = eye_mask(EYE_R_ROI, (302, 212))
    for nm, m in (("eye_l", eye_l_m), ("eye_r", eye_r_m)):
        add_part(nm, rgb, feat_alpha(m))

    def brow_mask(band_pts):
        """眉毛：只取带状多边形内的暗像素，眉形两端由多边形收口，避免硬切/拉成尖刀"""
        band = poly_f(band_pts, ss=4) > 0.5
        m = region_mask((mx < 132) & (al > 0.5) & band)
        m = cv2.morphologyEx(m, cv2.MORPH_CLOSE, np.ones((3, 3), np.uint8))
        n, lab_, stats_, _ = cv2.connectedComponentsWithStats(m, 8)
        if n <= 1:
            return m
        best = max(range(1, n), key=lambda i: stats_[i, 4])
        return (lab_ == best).astype(np.uint8) * 255

    brow_l_m = brow_mask(BROW_L_BAND)
    brow_r_m = brow_mask(BROW_R_BAND)
    for nm, m in (("brow_l", brow_l_m), ("brow_r", brow_r_m)):
        add_part(nm, rgb, feat_alpha(m))

    # 嘴唇（中性嘴型）：从原图提取，保留 3D 唇彩质感
    lip_roi = (((xx - 249) / 22.5) ** 2 + ((yy - 260) / 12.0) ** 2) <= 1.0
    lip = lip_roi & (al > 0.5) & (R > 168) & ((R - G) > 46) & (B > 55)
    lip_m = region_mask(lip)
    lip_m = cv2.morphologyEx(lip_m, cv2.MORPH_CLOSE, np.ones((3, 3), np.uint8))
    ff = lip_m.copy()
    hm = np.zeros((H + 2, W + 2), np.uint8)
    cv2.floodFill(ff, hm, (0, 0), 255)
    lip_m = cv2.bitwise_or(lip_m, cv2.bitwise_not(ff))
    n, lab_, stats_, _ = cv2.connectedComponentsWithStats(lip_m, 8)
    best = max(range(1, n), key=lambda i: stats_[i, 4])
    lip_keep = ((lab_ == best).astype(np.uint8) * 255)
    add_part("mouth_neutral", rgb, feat_alpha(lip_keep))

    # 头部底板：眼/眉/嘴整块 inpaint 成光滑皮肤（范围略放大，抹掉睫毛根部与眉毛阴影残留）
    feat = cv2.bitwise_or(cv2.bitwise_or(eye_l_m, eye_r_m), cv2.bitwise_or(brow_l_m, brow_r_m))
    mouth_hole = (cv2.dilate(lip_keep, np.ones((FEAT_GROW, FEAT_GROW), np.uint8)) > 0).astype(np.uint8) * 255
    feat = cv2.bitwise_or(feat, mouth_hole)
    feat_d = cv2.dilate(feat, np.ones((FEAT_GROW, FEAT_GROW), np.uint8))
    inp_h = cv2.inpaint(bgr, feat_d, 10, cv2.INPAINT_TELEA)[:, :, ::-1].astype(np.float32)
    inp_h = blur(inp_h, 1.2)
    head_rgb = np.where((feat_d > 0)[:, :, None], inp_h, rgb)
    # 头部底板轮廓：整颗头（含两侧发绺的下沿，到发丝自己的末端为止）+ 脖颈一小块。
    # 脖子处切 298，往两侧线性抬到 314——让下沿整片落在肩膀的同色区域里，发梢/鬓角
    # 整块完整归属头部。切边一旦落进深色头发里，手臂一抬就会露出口子。
    head_mask = ((yy <= hb_curve) & (al > 0)).astype(np.float32)
    # 下沿羽化 3~4px：脖子/肩膀交界处是一段柔和过渡，扭头时不会把肩头高光拖成一条亮杠
    head_alpha = np.clip(blur(head_mask, 1.5) * 1.7, 0, 1) * al
    add_part("head_base", head_rgb, head_alpha)

    # 眼睑补片：直接取 head_base 同一位置的已补皮肤，半闭/闭眼时按眼型裁剪覆盖，完全无缝
    add_rect_part("lid_patch_l", LID_PATCH_L, head_rgb, head_alpha)
    add_rect_part("lid_patch_r", LID_PATCH_R, head_rgb, head_alpha)

    # 眼睑渐变色：仍保留给渐变描边/备用
    def hexcol(x, y):
        c = np.clip(head_rgb[int(y), int(x)], 0, 255).astype(int)
        return "#%02X%02X%02X" % (c[0], c[1], c[2])

    lid = {
        "L": [(194, 180), (194, 196), (194, 210)],
        "R": [(302, 176), (302, 192), (302, 206)],
    }
    stops = {k: [hexcol(x, y) for x, y in v] for k, v in lid.items()}
    return parts, stops


# ------------------------------------------------------------------ SVG 组装


def mouth_svg(imgs) -> str:
    """嘴型：neutral 用原图切件，其余用矢量（中心约 (249,260)，宽度对应原贴图 ~40 单位）"""
    lip_stroke = "#B4553A"
    lip_top = "#E08657"
    lip_bot = "#F2A176"
    seam = "#9B4127"
    inner = "#5A1B17"
    tongue = "#E8756C"
    teeth = "#FFF7EE"
    return f"""
    <g id="pet-mouth" class="pet-mouth">
      <g class="m-neutral">{imgs["mouth_neutral"]}</g>
      <g class="m-happy">
        <path d="M224 251.5 Q249 264 274 251.5 Q274 284.5 249 285 Q224 284.5 224 251.5 Z" fill="{lip_top}"/>
        <path d="M227.2 255.4 Q249 266.6 270.8 255.4 Q269.4 281.4 249 282 Q228.6 281.4 227.2 255.4 Z" fill="{inner}"/>
        <clipPath id="petClipHappy"><path d="M227.2 255.4 Q249 266.6 270.8 255.4 Q269.4 281.4 249 282 Q228.6 281.4 227.2 255.4 Z"/></clipPath>
        <g clip-path="url(#petClipHappy)">
          <path d="M227 254.6 Q249 266.2 271 254.6 L271 259.6 Q249 271 227 259.6 Z" fill="{teeth}"/>
          <ellipse cx="249" cy="281.5" rx="12.5" ry="5.8" fill="{tongue}"/>
        </g>
        <path d="M224 251.5 Q249 264 274 251.5" fill="none" stroke="{lip_stroke}" stroke-width="1.6" stroke-linecap="round" opacity="0.55"/>
      </g>
      <g class="m-sleep">
        <ellipse cx="249" cy="262" rx="4.8" ry="5.6" fill="{inner}" stroke="{lip_stroke}" stroke-width="2.4"/>
      </g>
      <g class="m-focus">
        <path d="M234 262.6 Q249 259.6 264 262.6" fill="none" stroke="{seam}" stroke-width="3.2" stroke-linecap="round"/>
        <path d="M238 263.6 Q249 269 260 263.6 Q249 266.4 238 263.6 Z" fill="#E58E64" opacity="0.9"/>
      </g>
      <g class="m-think">
        <ellipse cx="254" cy="263" rx="4.7" ry="5.7" transform="rotate(-8 254 263)" fill="{inner}" stroke="{lip_stroke}" stroke-width="2.2"/>
      </g>
      <g class="m-question">
        <ellipse cx="251" cy="262.5" rx="5.2" ry="6.8" fill="{inner}" stroke="{lip_stroke}" stroke-width="2.4"/>
        <path d="M241 260.6 Q246 261.8 252 260.2" fill="none" stroke="{seam}" stroke-width="2.2" stroke-linecap="round" opacity="0.8"/>
      </g>
      <g class="m-warn">
        <path d="M233 265.2 Q240.5 258.4 249 263.4 Q257.5 258.4 265 265.2" fill="none" stroke="{seam}" stroke-width="3" stroke-linecap="round"/>
        <ellipse cx="249" cy="266.6" rx="9.5" ry="3.8" fill="#E99168"/>
      </g>
      <g class="m-alert">
        <ellipse cx="249" cy="262" rx="8.6" ry="11" fill="{inner}" stroke="{lip_stroke}" stroke-width="2.6"/>
        <clipPath id="petClipAlert"><ellipse cx="249" cy="262" rx="8.6" ry="11"/></clipPath>
        <g clip-path="url(#petClipAlert)">
          <ellipse cx="249" cy="272.5" rx="7.5" ry="5" fill="{tongue}"/>
        </g>
      </g>
    </g>"""


def eyes_defs_svg(stops) -> str:
    """眼睑裁剪路径（用 head_base 同款皮肤补片覆盖眼睛，不再用矩形肤色渐变）。"""
    lash = "#2A1915"  # noqa: F841
    return f"""
    <clipPath id="petLidHalfL">
      <path d="M150 182 L242 182 L242 217 Q194 205 150 217 Z"/>
    </clipPath>
    <clipPath id="petLidHalfR">
      <path d="M254 178 L362 178 L362 213 Q302 201 254 213 Z"/>
    </clipPath>
    <clipPath id="petLidClosedL">
      <path d="M150 182 L242 182 L242 250 L150 250 Z"/>
    </clipPath>
    <clipPath id="petLidClosedR">
      <path d="M254 178 L362 178 L362 248 L254 248 Z"/>
    </clipPath>"""


def eyes_body_svg(imgs) -> str:
    """半闭/闭眼：用 head_base 同位置的皮肤补片按眼型裁剪盖住睁眼，再叠睫毛弧线；
    补片与底层头部底板像素完全一致，所以不会出现矩形肤色带/盖眉问题。"""
    lash = "#2A1915"
    patch_l = imgs["lid_patch_l"]
    patch_r = imgs["lid_patch_r"]
    return f"""
    <g id="eyesHalf" class="eyes-half">
      <g clip-path="url(#petLidHalfL)">{patch_l}</g>
      <g clip-path="url(#petLidHalfR)">{patch_r}</g>
      <path d="M161 217 Q194 205 231 217" fill="none" stroke="{lash}" stroke-width="3.6" stroke-linecap="round"/>
      <path d="M165 214 Q160 209 158 204" fill="none" stroke="{lash}" stroke-width="2.6" stroke-linecap="round"/>
      <path d="M264 213 Q302 201 344 213" fill="none" stroke="{lash}" stroke-width="3.6" stroke-linecap="round"/>
      <path d="M342 210 Q348 205 350 199" fill="none" stroke="{lash}" stroke-width="2.6" stroke-linecap="round"/>
    </g>
    <g id="eyesClosed" class="eyes-closed">
      <g clip-path="url(#petLidClosedL)">{patch_l}</g>
      <g clip-path="url(#petLidClosedR)">{patch_r}</g>
      <path d="M168 214 Q194 228 224 213" fill="none" stroke="{lash}" stroke-width="3.8" stroke-linecap="round"/>
      <path d="M171 219 Q166 224 164 228" fill="none" stroke="{lash}" stroke-width="2.6" stroke-linecap="round"/>
      <path d="M185 224 Q183 229 182 233" fill="none" stroke="{lash}" stroke-width="2.4" stroke-linecap="round" opacity="0.85"/>
      <path d="M270 211 Q302 225 337 210" fill="none" stroke="{lash}" stroke-width="3.8" stroke-linecap="round"/>
      <path d="M334 215 Q339 220 341 224" fill="none" stroke="{lash}" stroke-width="2.6" stroke-linecap="round"/>
      <path d="M318 221 Q320 226 321 230" fill="none" stroke="{lash}" stroke-width="2.4" stroke-linecap="round" opacity="0.85"/>
    </g>"""


def marks_svg() -> str:
    """情绪标点：思考「。。。」、疑问「？？？」、惊慌「！！！」、警觉「！」、睡眠「Zzz」、开心星星。
    全部矢量绘制带暖白描边，贴纸感强，叠在头发上也清晰；内层再用 CSS 做轻量弹跳/闪烁动画。"""
    halo = "#FFF7E8"
    ink = "#3A2318"
    red = "#D83C2F"
    amber = "#C2581E"
    blue = "#4A5E84"
    gold = "#FFD35C"

    def qmark_shape(stroke_w: float, w_halo: float | None = None, dot_only_halo: bool = False):
        """单个问号（局部 22×31）。w_halo 不为空时画 halo 描边层。"""
        path = "M3 8.6 C3 3 7 -0.4 12 0.1 C17.2 0.6 20.2 4.2 19.7 8.8 C19.2 13.4 16 15.4 13.2 17.5 C11.8 18.6 11.4 20 11.4 22.4"
        col = halo if w_halo else ink
        sw = w_halo if w_halo else stroke_w
        r = (w_halo * 0.55) if w_halo else 3.15
        return (
            f'<path d="{path}" fill="none" stroke="{col}" stroke-width="{sw}" stroke-linecap="round" stroke-linejoin="round"/>'
            f'<circle cx="11.4" cy="28.2" r="{r:.2f}" fill="{col}"/>'
        )

    def qmark(x, y, s, rot, delay):
        return (
            f'<g transform="translate({x} {y}) rotate({rot}) scale({s})">'
            f'<g class="pet-mark-anim pet-anim-q" style="animation-delay:{delay}s">'
            f'{qmark_shape(0, 10.2)}{qmark_shape(4.4)}'
            f'</g></g>'
        )

    def ex_shape(color: str, halo_w: float | None = None):
        col = halo if halo_w else color
        sw = halo_w if halo_w else 5.2
        r = (halo_w * 0.6) if halo_w else 3.25
        return (
            f'<path d="M8 0 L8 18.5" fill="none" stroke="{col}" stroke-width="{sw}" stroke-linecap="round"/>'
            f'<circle cx="8" cy="27.2" r="{r:.2f}" fill="{col}"/>'
        )

    def exmark(x, y, s, rot, color, delay, cls="pet-anim-shake"):
        return (
            f'<g transform="translate({x} {y}) rotate({rot}) scale({s})">'
            f'<g class="pet-mark-anim {cls}" style="animation-delay:{delay}s">'
            f'{ex_shape(color, 10.6)}{ex_shape(color)}'
            f'</g></g>'
        )

    def dot_ring(cx, cy, r, cls, delay):
        return (
            f'<g class="{cls}" style="animation-delay:{delay}s">'
            f'<circle cx="{cx}" cy="{cy}" r="{r + 4.2:.1f}" fill="{halo}"/>'
            f'<circle cx="{cx}" cy="{cy}" r="{r}" fill="none" stroke="{ink}" stroke-width="4.2"/>'
            f'</g>'
        )

    def zshape(x, y, s, rot, delay):
        d = "M0 0 H16 L0 16 H17"
        return (
            f'<g transform="translate({x} {y}) rotate({rot}) scale({s})">'
            f'<g class="pet-mark-anim pet-anim-float" style="animation-delay:{delay}s">'
            f'<path d="{d}" fill="none" stroke="{halo}" stroke-width="10.4" stroke-linecap="round" stroke-linejoin="round"/>'
            f'<path d="{d}" fill="none" stroke="{blue}" stroke-width="4.6" stroke-linecap="round" stroke-linejoin="round"/>'
            f'</g></g>'
        )

    def star(x, y, s, rot, delay):
        d = "M0 -10 C1.4 -3.2 3.2 -1.4 10 0 C3.2 1.4 1.4 3.2 0 10 C-1.4 3.2 -3.2 1.4 -10 0 C-3.2 -1.4 -1.4 -3.2 0 -10 Z"
        return (
            f'<g transform="translate({x} {y}) rotate({rot}) scale({s})">'
            f'<g class="pet-mark-anim pet-anim-twinkle" style="animation-delay:{delay}s">'
            f'<path d="{d}" fill="{halo}" stroke="{halo}" stroke-width="6" stroke-linejoin="round"/>'
            f'<path d="{d}" fill="{gold}"/>'
            f'</g></g>'
        )

    q3 = qmark(304, 78, 0.92, -8, 0.0) + qmark(329, 68, 0.96, 3, 0.18) + qmark(356, 79, 0.88, -4, 0.36)
    ex3 = exmark(312, 63, 1.05, -8, red, 0.0) + exmark(337, 56, 1.05, 2, red, 0.12) + exmark(362, 65, 0.98, -3, red, 0.24)
    warn1 = exmark(352, 68, 1.22, 10, amber, 0.0)
    dots = dot_ring(331, 116, 4.8, "pet-anim-dot", 0.0) + dot_ring(351, 99, 5.9, "pet-anim-dot", 0.26) + dot_ring(373, 81, 7.0, "pet-anim-dot", 0.52)
    zzz = zshape(316, 118, 0.68, -4, 0.0) + zshape(342, 97, 0.9, 2, 0.2) + zshape(369, 73, 1.12, -3, 0.4)
    stars = star(349, 88, 1.35, 0, 0.0) + star(380, 116, 0.85, 18, 0.3) + star(326, 122, 0.5, -8, 0.5)
    return f"""
    <g id="pet-marks" class="pet-marks">
      <g class="pet-mark pet-mark-happy">{stars}</g>
      <g class="pet-mark pet-mark-sleep">{zzz}</g>
      <g class="pet-mark pet-mark-think">{dots}</g>
      <g class="pet-mark pet-mark-question">{q3}</g>
      <g class="pet-mark pet-mark-warn">{warn1}</g>
      <g class="pet-mark pet-mark-alert">{ex3}</g>
    </g>"""


def svg_css() -> str:
    lx, ly = PIVOT_ARM_L
    rx, ry = PIVOT_ARM_R
    llx, lly = PIVOT_LEG_L
    rlx, rly = PIVOT_LEG_R
    hx, hy = PIVOT_HEAD
    moods = ("happy", "sleep", "focus", "think", "question", "warn", "alert")
    mood_show = "".join(f'#petSvg[data-mood="{m}"] .m-{m}{{opacity:1}}' for m in moods)
    mood_hide_neutral = "".join(f'#petSvg[data-mood="{m}"] .m-neutral{{opacity:0}}' for m in moods)
    hide_others = ",".join(f"#petSvg .m-{m}" for m in moods)
    mark_show = "".join(f'#petSvg[data-mood="{m}"] .pet-mark-{m}{{opacity:1}}' for m in moods)
    return f"""
    #petSvg{{display:block;width:100%;height:100%;overflow:visible}}
    #petSvg g,#petSvg image{{pointer-events:none}}
    #petSvg .pet-root,#petSvg .pet-head,#petSvg .pet-arm-l,#petSvg .pet-arm-r,#petSvg .pet-leg-l,#petSvg .pet-leg-r,#petSvg .pet-gaze,#petSvg .brow{{will-change:transform}}
    #petSvg .pet-root{{transform:translate(var(--root-x,0px),var(--root-y,0px)) rotate(var(--root-rot,0deg)) scale(var(--root-sx,1),var(--root-sy,1))}}
    #petSvg .pet-leg-l{{transform:translate({llx}px,{lly}px) rotate(var(--leg-l,0deg)) translate(-{llx}px,-{lly}px)}}
    #petSvg .pet-leg-r{{transform:translate({rlx}px,{rly}px) rotate(var(--leg-r,0deg)) translate(-{rlx}px,-{rly}px)}}
    #petSvg .pet-arm-l{{transform:translate({lx}px,{ly}px) rotate(var(--arm-l,0deg)) translate(-{lx}px,-{ly}px)}}
    #petSvg .pet-arm-r{{transform:translate({rx}px,{ry}px) rotate(var(--arm-r,0deg)) translate(-{rx}px,-{ry}px)}}
    #petSvg .pet-head{{transform:translate(var(--head-x,0px),var(--head-y,0px)) translate({hx}px,{hy}px) rotate(var(--head-rot,0deg)) translate(-{hx}px,-{hy}px)}}
    #petSvg .pet-gaze{{transform:translate(var(--gaze-x,0px),var(--gaze-y,0px))}}
    #petSvg .eyes-half,#petSvg .eyes-closed{{opacity:0}}
    #petSvg[data-eyes="half"] .eyes-half{{opacity:1}}
    #petSvg[data-eyes="closed"] .eyes-open,#petSvg[data-eyes="closed"] .eyes-half{{opacity:0}}
    #petSvg[data-eyes="closed"] .eyes-closed{{opacity:1}}
    {hide_others}{{opacity:0}}
    {mood_hide_neutral}
    {mood_show}
    #petSvg .pet-mark{{opacity:0;transition:opacity .16s ease}}
    #petSvg .pet-mouth{{transition:opacity .12s ease}}
    {mark_show}
    #petSvg .pet-mark-anim{{transform-box:fill-box;transform-origin:center}}
    #petSvg[data-mood="think"] .pet-anim-dot{{animation:petDot 1.5s ease-in-out infinite}}
    #petSvg[data-mood="question"] .pet-anim-q{{animation:petMarkBob 1.7s ease-in-out infinite}}
    #petSvg[data-mood="alert"] .pet-anim-shake{{animation:petMarkShake .5s ease-in-out infinite}}
    #petSvg[data-mood="warn"] .pet-anim-shake{{animation:petMarkBob 1.9s ease-in-out infinite}}
    #petSvg[data-mood="sleep"] .pet-anim-float{{animation:petZzzFloat 2.8s ease-in-out infinite}}
    #petSvg[data-mood="happy"] .pet-anim-twinkle{{animation:petTwinkle 1.6s ease-in-out infinite}}
    @keyframes petDot{{0%,100%{{opacity:.22}}35%,70%{{opacity:1}}}}
    @keyframes petMarkBob{{0%,100%{{transform:translateY(0) rotate(0deg)}}50%{{transform:translateY(-3px) rotate(2.5deg)}}}}
    @keyframes petMarkShake{{0%,100%{{transform:translate(0,0) rotate(0deg)}}25%{{transform:translate(-1.4px,0) rotate(-2deg)}}75%{{transform:translate(1.4px,0) rotate(2deg)}}}}
    @keyframes petZzzFloat{{0%,100%{{transform:translateY(1.5px);opacity:.55}}50%{{transform:translateY(-4px);opacity:1}}}}
    @keyframes petTwinkle{{0%,100%{{transform:scale(.72);opacity:.5}}50%{{transform:scale(1.05);opacity:1}}}}
    #petSvg .brow-l,#petSvg .brow-r{{transform:none}}
    #petSvg[data-mood="happy"] .brow-l{{transform:translate(190px,177px) rotate(-4deg) translate(-190px,-177px) translate(0px,-3px)}}
    #petSvg[data-mood="happy"] .brow-r{{transform:translate(305px,173px) rotate(4deg) translate(-305px,-173px) translate(0px,-3px)}}
    #petSvg[data-mood="sleep"] .brow-l{{transform:translate(190px,177px) rotate(-2deg) translate(-190px,-177px) translate(0px,2px)}}
    #petSvg[data-mood="sleep"] .brow-r{{transform:translate(305px,173px) rotate(-2deg) translate(-305px,-173px) translate(0px,2px)}}
    #petSvg[data-mood="focus"] .brow-l{{transform:translate(190px,177px) rotate(9deg) translate(-190px,-177px) translate(0px,2.5px)}}
    #petSvg[data-mood="focus"] .brow-r{{transform:translate(305px,173px) rotate(-9deg) translate(-305px,-173px) translate(0px,2.5px)}}
    #petSvg[data-mood="think"] .brow-l{{transform:translate(190px,177px) rotate(-6deg) translate(-190px,-177px) translate(0px,-4px)}}
    #petSvg[data-mood="think"] .brow-r{{transform:translate(305px,173px) rotate(3deg) translate(-305px,-173px) translate(0px,1.5px)}}
    #petSvg[data-mood="question"] .brow-l{{transform:translate(190px,177px) rotate(-10deg) translate(-190px,-177px) translate(0px,-5px)}}
    #petSvg[data-mood="question"] .brow-r{{transform:translate(305px,173px) rotate(9deg) translate(-305px,-173px) translate(0px,-2px)}}
    #petSvg[data-mood="warn"] .brow-l{{transform:translate(190px,177px) rotate(-9deg) translate(-190px,-177px) translate(0px,-1px)}}
    #petSvg[data-mood="warn"] .brow-r{{transform:translate(305px,173px) rotate(9deg) translate(-305px,-173px) translate(0px,-1px)}}
    #petSvg[data-mood="alert"] .brow-l{{transform:translate(190px,177px) rotate(-13deg) translate(-190px,-177px) translate(0px,-3px)}}
    #petSvg[data-mood="alert"] .brow-r{{transform:translate(305px,173px) rotate(13deg) translate(-305px,-173px) translate(0px,-3px)}}
    """


def image_tag(parts, name) -> str:
    p = parts[name]
    img = p["img"] if p.get("raw") else premul_resize(p["img"], TEX_SCALE)
    buf = io.BytesIO()
    img.save(buf, format="PNG", optimize=True)
    b64 = base64.b64encode(buf.getvalue()).decode("ascii")
    return (
        f'<image x="{p["x"]}" y="{p["y"]}" width="{p["w"]}" height="{p["h"]}" '
        f'href="data:image/png;base64,{b64}"/>'
    )


def build_svg(parts, stops) -> str:
    vx, vy, vw, vh = VIEWBOX
    imgs = {n: image_tag(parts, n) for n in parts}
    return f"""<svg id="petSvg" xmlns="http://www.w3.org/2000/svg" viewBox="{vx} {vy} {vw} {vh}" preserveAspectRatio="xMidYMax meet" data-mood="neutral" data-eyes="open">
  <style>{svg_css()}</style>
  <defs>
    {eyes_defs_svg(stops)}
  </defs>
  <g id="pet-root" class="pet-root">
    <g id="pet-base" class="pet-base">{imgs["base"]}</g>
    <g id="pet-leg-l" class="pet-leg-l">{imgs["leg_l"]}</g>
    <g id="pet-leg-r" class="pet-leg-r">{imgs["leg_r"]}</g>
    <g id="pet-torso" class="pet-torso">{imgs["torso"]}</g>
    <g id="pet-head" class="pet-head">
      {imgs["head_base"]}
      <g id="pet-eyes" class="pet-eyes">
        <g id="pet-gaze" class="pet-gaze">
          <g id="eyesOpen" class="eyes-open">{imgs["eye_l"]}{imgs["eye_r"]}</g>
        </g>
        {eyes_body_svg(imgs)}
      </g>
      <g id="pet-brows" class="pet-brows">
        <g class="brow brow-l">{imgs["brow_l"]}</g>
        <g class="brow brow-r">{imgs["brow_r"]}</g>
      </g>
      {mouth_svg(imgs)}
      {marks_svg()}
    </g>
    <g id="pet-arm-l" class="pet-arm-l">{imgs["arm_l"]}</g>
    <g id="pet-arm-r" class="pet-arm-r">{imgs["arm_r"]}</g>
  </g>
</svg>
"""


if __name__ == "__main__":
    parts, stops = build_parts()
    svg = build_svg(parts, stops)
    with open(OUT, "w", encoding="utf-8") as f:
        f.write(svg)
    print(f"wrote {OUT} ({len(svg) / 1024:.1f} KB)")
    for n, p in parts.items():
        print(f"  {n:12s} {p['w']}x{p['h']} @({p['x']},{p['y']})")