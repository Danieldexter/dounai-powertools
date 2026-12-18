#!/usr/bin/env python3
"""从 3D 盲盒静态贴图 idle.png 切件，生成 2.5D 贴图骨架动图 pet_rig.svg。

思路：保留 3D 渲染质感（切件全部来自 idle.png 原图 + inpaint 补齐被遮挡区），
拆成 腿×2 / 臂×2 / 躯干 / 头部底板 / 眼×2 / 眉×2 贴图，全部 base64 内嵌进 SVG；
嘴型、半闭眼睑、闭眼睫毛用矢量叠加。运行时前端只改 CSS 变量与 data-mood / data-eyes：
  --arm-l/--arm-r/--leg-l/--leg-r/--head-x/--head-y/--head-rot/
  --root-x/--root-y/--root-sx/--root-sy/--root-rot/--gaze-x/--gaze-y

用法： python build_pet_rig3d.py   （依赖 numpy、opencv-python、Pillow）
输出： 同目录 pet_rig.svg
"""
from __future__ import annotations

import base64
import io
import math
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
# 以下坐标都来自 idle.png（512×512）的轮廓 / 褶皱实测值
ARM_L_POLY = [
    (210, 292), (202, 300), (194, 310), (187, 320), (181, 328), (176, 336),
    (171, 344), (167, 352), (164, 360), (161, 368), (159, 376), (159, 384),
    (160, 392), (164, 400), (167, 404), (170, 408), (178, 412), (188, 411),
    # 内侧（伸进躯干，静止时被躯干盖住，摆臂时充当肩部关节帽）
    (196, 404), (204, 398), (200, 388), (196, 378), (196, 364), (199, 348),
    (206, 334), (214, 320), (222, 306), (224, 296), (218, 290),
]
ARM_R_POLY = [
    (318, 292), (326, 300), (334, 310), (341, 320), (347, 328), (352, 336),
    (357, 344), (361, 352), (364, 360), (367, 368), (369, 376), (369, 384),
    (368, 392), (364, 400), (361, 404), (358, 408), (350, 412), (340, 411),
    (332, 404), (324, 398), (328, 388), (332, 378), (332, 364), (329, 348),
    (322, 334), (314, 320), (306, 306), (304, 296), (310, 290),
]
# 腿：左右各向中线多覆 3px，避免分缝露底色
LEG_L_POLY = [(180, 436), (266, 436), (266, 452), (261, 464), (257, 474), (249, 481), (238, 487), (198, 487), (180, 460)]
LEG_R_POLY = [(260, 436), (336, 436), (336, 462), (330, 476), (316, 486), (290, 487), (272, 482), (262, 474), (260, 462), (260, 450)]
TORSO_POLY = [
    (256, 286), (238, 288), (224, 292), (212, 298), (203, 306), (196, 315),
    (189, 324), (183, 334), (178, 345), (175, 356), (174, 368), (174, 380),
    (176, 392), (179, 400), (184, 403), (189, 406), (190, 414), (190, 420),
    (192, 428), (194, 436), (195, 442), (202, 446), (216, 448), (238, 449),
    (256, 448), (274, 449), (296, 448), (312, 446), (326, 443), (334, 438),
    (336, 432), (337, 420), (337, 412), (338, 406), (339, 400), (339, 392),
    (338, 384), (337, 376), (336, 366), (335, 355), (333, 345), (330, 335),
    (326, 326), (320, 317), (313, 308), (304, 300), (294, 295), (278, 289),
]

# 关键锚点（与 SVG CSS 中的 pivot 保持一致）
PIVOT_ARM_L = (206, 308)
PIVOT_ARM_R = (322, 308)
PIVOT_LEG_L = (226, 444)
PIVOT_LEG_R = (300, 444)
PIVOT_HEAD = (262, 290)

VIEWBOX = (106, 34, 310, 464)  # x, y, w, h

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
    bgr = rgb[:, :, ::-1].astype(np.uint8).copy()

    def poly_f(points, ss=4):
        m = np.zeros((H * ss, W * ss), np.uint8)
        cv2.fillPoly(m, [np.round(np.array(points) * ss).astype(np.int32)], 255)
        return np.clip(cv2.resize(m, (W, H), interpolation=cv2.INTER_AREA).astype(np.float32) / 255.0, 0, 1)

    def blur(a, s):
        return cv2.GaussianBlur(a, (0, 0), s)

    head_region = (
        (yy <= 286)
        | ((yy > 286) & (yy <= 295) & (xx >= 212) & (xx <= 300))
        | ((yy <= 302) & ((xx <= 212) | (xx >= 301)))
    )
    head_mask = (head_region & (al > 0)).astype(np.float32)

    m_arm_l, m_arm_r = poly_f(ARM_L_POLY), poly_f(ARM_R_POLY)
    m_leg_l, m_leg_r = poly_f(LEG_L_POLY), poly_f(LEG_R_POLY)
    m_torso = poly_f(TORSO_POLY)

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

    def clean_inpaint(mask, bounds_f, fallback_rgb):
        """只在 bounds 内部取源做 inpaint：把 bounds 外的像素先统一替换成 fallback 暖黄色，
        避免 Telea 把旁边的黑手套 / 头发颜色渗进切件里。"""
        src = bgr.copy()
        outside = ~(bounds_f > 0.03)
        src[outside] = np.array(fallback_rgb[::-1], np.uint8)
        out = cv2.inpaint(src, (mask.astype(np.uint8) * 255), 9, cv2.INPAINT_TELEA)[:, :, ::-1].astype(np.float32)
        return out

    def limb_part(name, poly):
        """手臂：头发盖住的肩顶区域用周围手臂黄色 inpaint 补齐，旋转后不露黑发茬"""
        m = poly_f(poly)
        zone = m > 0.05
        yellow_ok = (R > 150) & (G > 95) & (B < 175) & ((R - B) > 60) & (R >= G)
        dirty = zone & (yy < 318) & (al > 0.02) & (~yellow_ok)
        fill = (cv2.dilate(dirty.astype(np.uint8), np.ones((11, 11), np.uint8)) > 0) & zone & (yy < 324)
        ym = np.median(rgb[zone & (al > 0.9) & yellow_ok & (yy > 324)], axis=0)
        inp = clean_inpaint(fill, m, ym.astype(int))
        inp = blur(inp, 0.8)
        prgb = np.where(fill[:, :, None], inp, rgb)
        mm = np.clip(blur(m, 0.7) * 1.15, 0, 1)
        pa = np.where(fill, mm, np.minimum(mm, al))
        add_part(name, prgb, pa)

    limb_part("arm_l", ARM_L_POLY)
    limb_part("arm_r", ARM_R_POLY)
    add_part("leg_l", rgb, al * np.clip(blur(m_leg_l, 0.6), 0, 1))
    add_part("leg_r", rgb, al * np.clip(blur(m_leg_r, 0.6), 0, 1))

    # ---- 躯干：把手臂/腿/头覆盖过的地方（含折痕阴影余量）与两侧窄带全部 inpaint 成光滑黄色 ----
    erase_bin = (m_arm_l > 0.2) | (m_arm_r > 0.2) | (m_leg_l > 0.2) | (m_leg_r > 0.2) | head_region
    erase_bin = cv2.dilate(erase_bin.astype(np.uint8), np.ones((9, 9), np.uint8)) > 0
    side_band = ((xx < 195) | (xx > 306)) & (yy < 434)  # 两侧整条（原图里被手臂挡住/带折痕阴影）
    inp_mask_t = (m_torso > 0.03) & (
        erase_bin
        | side_band
        | (al < 0.05)
        | ((yy < 350) & (mx < 160) & (~skin))
        | ((mx < 120) & ((xx < 204) | (xx > 314)))  # 残留的深色折痕/发茬
    )
    belly_keep = (yy > 314) & (yy < 432) & (xx > 198) & (xx < 305)
    inp_mask_t &= ~belly_keep
    ym_t = np.median(rgb[(m_torso > 0.05) & skin & (yy > 322) & (yy < 425) & ((xx < 196) | (xx > 310))], axis=0)
    inp_t = clean_inpaint(inp_mask_t, m_torso, ym_t.astype(int))
    # 躯干内部 inpaint 结果再做一次轻微柔化并和边界过渡
    inp_t = blur(inp_t, 1.4)
    torso_rgb = np.where(inp_mask_t[:, :, None], inp_t, rgb)
    ring = (cv2.dilate(inp_mask_t.astype(np.uint8), np.ones((5, 5), np.uint8)) > 0) & (~inp_mask_t)
    torso_rgb = np.where(ring[:, :, None], 0.5 * torso_rgb + 0.5 * inp_t, torso_rgb)
    add_part("torso", torso_rgb, np.clip(blur(m_torso, 0.6), 0, 1))

    # ---- 五官切件 ----
    def region_mask(m):
        return m.astype(np.uint8) * 255

    def eye_mask(roi, center):
        x0, y0, x1, y1 = roi
        roi_ok = (xx >= x0) & (xx < x1) & (yy >= y0) & (yy < y1) & (al > 0.5)
        m = region_mask(roi_ok & (~skin))
        m = cv2.morphologyEx(m, cv2.MORPH_CLOSE, np.ones((3, 3), np.uint8))
        ff = m.copy()
        hm = np.zeros((H + 2, W + 2), np.uint8)
        cv2.floodFill(ff, hm, (0, 0), 255)
        m = cv2.bitwise_or(m, cv2.bitwise_not(ff))
        n, lab, stats, cent = cv2.connectedComponentsWithStats(m, 8)
        cx, cy = center
        lbl = lab[cy, cx]
        if lbl == 0:
            lbl = max(range(1, n), key=lambda i: -((cent[i][0] - cx) ** 2 + (cent[i][1] - cy) ** 2))
        return ((lab == lbl).astype(np.uint8) * 255)

    eye_l_m = eye_mask((168, 188, 228, 246), (194, 216))
    eye_r_m = eye_mask((266, 180, 350, 242), (302, 212))
    for nm, m in (("eye_l", eye_l_m), ("eye_r", eye_r_m)):
        add_part(nm, rgb, np.clip(blur(m.astype(np.float32) / 255.0, 0.45) * 1.25, 0, 1) * (al > 0))

    def brow_mask(roi):
        x0, y0, x1, y1 = roi
        roi_ok = (xx >= x0) & (xx < x1) & (yy >= y0) & (yy < y1) & (al > 0.5)
        m = region_mask(roi_ok & (mx < 135) & (~skin))
        m = cv2.morphologyEx(m, cv2.MORPH_CLOSE, np.ones((3, 3), np.uint8))
        n, lab, stats, cent = cv2.connectedComponentsWithStats(m, 8)
        best = max(range(1, n), key=lambda i: stats[i][4])
        return ((lab == best).astype(np.uint8) * 255)

    brow_l_m = brow_mask((167, 168, 230, 187))
    brow_r_m = brow_mask((266, 162, 342, 187))
    for nm, m in (("brow_l", brow_l_m), ("brow_r", brow_r_m)):
        add_part(nm, rgb, np.clip(blur(m.astype(np.float32) / 255.0, 0.45) * 1.25, 0, 1) * (al > 0))

    # 嘴唇（中性嘴型）：从原图提取，保留 3D 唇彩质感
    lip_roi = (((xx - 249) / 22.5) ** 2 + ((yy - 260) / 12.0) ** 2) <= 1.0
    lip = lip_roi & (al > 0.5) & (R > 168) & ((R - G) > 46) & (B > 55)
    lip_m = region_mask(lip)
    lip_m = cv2.morphologyEx(lip_m, cv2.MORPH_CLOSE, np.ones((3, 3), np.uint8))
    ff = lip_m.copy()
    hm = np.zeros((H + 2, W + 2), np.uint8)
    cv2.floodFill(ff, hm, (0, 0), 255)
    lip_m = cv2.bitwise_or(lip_m, cv2.bitwise_not(ff))
    n, lab, stats, cent = cv2.connectedComponentsWithStats(lip_m, 8)
    best = max(range(1, n), key=lambda i: stats[i][4])
    lip_keep = ((lab == best).astype(np.uint8) * 255)
    add_part("mouth_neutral", rgb, np.clip(blur(lip_keep.astype(np.float32) / 255.0, 0.4) * 1.2, 0, 1) * (al > 0))

    # 头部底板：眼/眉/嘴 inpaint 成光滑皮肤
    feat = cv2.bitwise_or(cv2.bitwise_or(eye_l_m, eye_r_m), cv2.bitwise_or(brow_l_m, brow_r_m))
    mouth_hole = cv2.dilate(lip_keep, np.ones((5, 5), np.uint8)) > 0
    feat = cv2.bitwise_or(feat, mouth_hole.astype(np.uint8) * 255)
    feat_d = cv2.dilate(feat, np.ones((5, 5), np.uint8))
    inp_h = cv2.inpaint(bgr, feat_d, 8, cv2.INPAINT_TELEA)[:, :, ::-1].astype(np.float32)
    inp_h = blur(inp_h, 1.0)
    head_rgb = np.where((feat_d > 0)[:, :, None], inp_h, rgb)
    add_part("head_base", head_rgb, np.clip(blur(head_mask, 0.6), 0, 1) * (al > 0))

    # 眼睑渐变色：从头底板（已 inpaint 的光滑皮肤）对应位置采样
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
        <ellipse cx="256" cy="263.5" rx="4.6" ry="5.6" transform="rotate(-8 256 263.5)" fill="{inner}" stroke="{lip_stroke}" stroke-width="2.2"/>
        <path d="M236 260.6 Q243 263 250 262.6" fill="none" stroke="{seam}" stroke-width="2.6" stroke-linecap="round"/>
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
    """半闭眼睑的肤色渐变（采样自头底板）+ 羽化滤镜"""
    lash = "#2A1915"  # noqa: F841  (颜色在 body 里使用)
    lid_l_stops = "".join(
        f'<stop offset="{o}" stop-color="{c}"/>' for o, c in zip((0, 0.5, 1), stops["L"])
    )
    lid_r_stops = "".join(
        f'<stop offset="{o}" stop-color="{c}"/>' for o, c in zip((0, 0.5, 1), stops["R"])
    )
    return (
        f'<linearGradient id="petLidL" x1="0" y1="176" x2="0" y2="220" gradientUnits="userSpaceOnUse">{lid_l_stops}</linearGradient>'
        f'<linearGradient id="petLidR" x1="0" y1="172" x2="0" y2="216" gradientUnits="userSpaceOnUse">{lid_r_stops}</linearGradient>'
        '<filter id="petLidBlur" x="-10%" y="-10%" width="120%" height="120%"><feGaussianBlur stdDeviation="1.3"/></filter>'
    )


def eyes_body_svg() -> str:
    """半闭眼睑（肤色渐变 + 模糊羽化 + 睫毛弧线）与全闭睫毛弧线"""
    lash = "#2A1915"
    return f"""
    <g id="eyesHalf" class="eyes-half">
      <path d="M163 218 Q194 208 229 218 L229 177 Q194 172 163 177 Z" fill="url(#petLidL)" filter="url(#petLidBlur)"/>
      <path d="M265 214 Q302 204 343 214 L343 173 Q302 168 265 173 Z" fill="url(#petLidR)" filter="url(#petLidBlur)"/>
      <path d="M163 217.5 Q194 207.5 228 217.5" fill="none" stroke="{lash}" stroke-width="3.6" stroke-linecap="round"/>
      <path d="M165 216 Q160 211 158 206" fill="none" stroke="{lash}" stroke-width="2.6" stroke-linecap="round"/>
      <path d="M266 213.5 Q302 203.5 342 213.5" fill="none" stroke="{lash}" stroke-width="3.6" stroke-linecap="round"/>
      <path d="M340 212 Q346 207 348 201" fill="none" stroke="{lash}" stroke-width="2.6" stroke-linecap="round"/>
    </g>
    <g id="eyesClosed" class="eyes-closed">
      <path d="M168 214 Q194 228 224 213" fill="none" stroke="{lash}" stroke-width="3.8" stroke-linecap="round"/>
      <path d="M171 219 Q166 224 164 228" fill="none" stroke="{lash}" stroke-width="2.6" stroke-linecap="round"/>
      <path d="M185 224 Q183 229 182 233" fill="none" stroke="{lash}" stroke-width="2.4" stroke-linecap="round" opacity="0.85"/>
      <path d="M270 211 Q302 225 337 210" fill="none" stroke="{lash}" stroke-width="3.8" stroke-linecap="round"/>
      <path d="M334 215 Q339 220 341 224" fill="none" stroke="{lash}" stroke-width="2.6" stroke-linecap="round"/>
      <path d="M318 221 Q320 226 321 230" fill="none" stroke="{lash}" stroke-width="2.4" stroke-linecap="round" opacity="0.85"/>
    </g>"""


def svg_css() -> str:
    lx, ly = PIVOT_ARM_L
    rx, ry = PIVOT_ARM_R
    llx, lly = PIVOT_LEG_L
    rlx, rly = PIVOT_LEG_R
    hx, hy = PIVOT_HEAD
    mood_show = "".join(
        f'#petSvg[data-mood="{m}"] .m-{m}{{opacity:1}}'
        for m in ("happy", "sleep", "focus", "think", "warn", "alert")
    )
    mood_hide_neutral = "".join(
        f'#petSvg[data-mood="{m}"] .m-neutral{{opacity:0}}'
        for m in ("happy", "sleep", "focus", "think", "warn", "alert")
    )
    hide_others = ",".join(
        f"#petSvg .m-{m}" for m in ("happy", "sleep", "focus", "think", "warn", "alert")
    )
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
    #petSvg .brow-l,#petSvg .brow-r{{transform:none}}
    #petSvg[data-mood="happy"] .brow-l{{transform:translate(190px,177px) rotate(-4deg) translate(-190px,-177px) translate(0px,-3px)}}
    #petSvg[data-mood="happy"] .brow-r{{transform:translate(305px,173px) rotate(4deg) translate(-305px,-173px) translate(0px,-3px)}}
    #petSvg[data-mood="sleep"] .brow-l{{transform:translate(190px,177px) rotate(-2deg) translate(-190px,-177px) translate(0px,2px)}}
    #petSvg[data-mood="sleep"] .brow-r{{transform:translate(305px,173px) rotate(-2deg) translate(-305px,-173px) translate(0px,2px)}}
    #petSvg[data-mood="focus"] .brow-l{{transform:translate(190px,177px) rotate(9deg) translate(-190px,-177px) translate(0px,2.5px)}}
    #petSvg[data-mood="focus"] .brow-r{{transform:translate(305px,173px) rotate(-9deg) translate(-305px,-173px) translate(0px,2.5px)}}
    #petSvg[data-mood="think"] .brow-l{{transform:translate(190px,177px) rotate(-6deg) translate(-190px,-177px) translate(0px,-4px)}}
    #petSvg[data-mood="think"] .brow-r{{transform:translate(305px,173px) rotate(3deg) translate(-305px,-173px) translate(0px,1.5px)}}
    #petSvg[data-mood="warn"] .brow-l{{transform:translate(190px,177px) rotate(-9deg) translate(-190px,-177px) translate(0px,-1px)}}
    #petSvg[data-mood="warn"] .brow-r{{transform:translate(305px,173px) rotate(9deg) translate(-305px,-173px) translate(0px,-1px)}}
    #petSvg[data-mood="alert"] .brow-l{{transform:translate(190px,177px) rotate(-13deg) translate(-190px,-177px) translate(0px,-3px)}}
    #petSvg[data-mood="alert"] .brow-r{{transform:translate(305px,173px) rotate(13deg) translate(-305px,-173px) translate(0px,-3px)}}
    """


def image_tag(parts, name) -> str:
    p = parts[name]
    img = premul_resize(p["img"], TEX_SCALE)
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
    <g id="pet-leg-l" class="pet-leg-l">{imgs["leg_l"]}</g>
    <g id="pet-leg-r" class="pet-leg-r">{imgs["leg_r"]}</g>
    <g id="pet-arm-l" class="pet-arm-l">{imgs["arm_l"]}</g>
    <g id="pet-arm-r" class="pet-arm-r">{imgs["arm_r"]}</g>
    <g id="pet-torso" class="pet-torso">{imgs["torso"]}</g>
    <g id="pet-head" class="pet-head">
      {imgs["head_base"]}
      <g id="pet-brows" class="pet-brows">
        <g class="brow brow-l">{imgs["brow_l"]}</g>
        <g class="brow brow-r">{imgs["brow_r"]}</g>
      </g>
      <g id="pet-eyes" class="pet-eyes">
        <g id="pet-gaze" class="pet-gaze">
          <g id="eyesOpen" class="eyes-open">{imgs["eye_l"]}{imgs["eye_r"]}</g>
        </g>
        {eyes_body_svg()}
      </g>
      {mouth_svg(imgs)}
    </g>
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
        print(f"  {n:10s} {p['w']}x{p['h']} @({p['x']},{p['y']})")