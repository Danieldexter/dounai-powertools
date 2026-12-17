#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""dounai桌宠 · 3D 手办质感 SVG 动作套图生成器 (v3)

单一来源生成：
  pet_rig.svg           —— 内联到 panel.html 的分层角色（状态由 data-eyes / data-mood / CSS 动画驱动）
  pet_idle.svg / pet_blink_half.svg / pet_blink_closed.svg / pet_sleep.svg
  pet_walk_l.svg / pet_walk_r.svg / pet_wave.svg / pet_work.svg / pet_think.svg / pet_warn.svg / pet_alert.svg
  pet_sheet.html        —— 动作总览页（供 Edge 截图成动作总览图）

造型按参考 3D 公仔逐像素测绘（原图 246×413 平移到 200×400 画布，中心轴 x≈102）：
  · 圆顶软波波头（不是方盒）：头顶微拱、两鬓贴脸内收、发尾在下颌处圆润收口
  · 左重右轻的侧分大刘海：发际线圆拱偏右，左侧发帘窄贴脸，右侧斜扫到露出的右耳上方
  · 宽脸大颊：左侧发帘只到 x≈52，脸颊一直露到耳根；右耳从发侧自然伸出并与脸颊连成一体
  · 大杏仁眼：虹膜几乎撑满眼裂（只在内外眼角露一点眼白），粗上眼线 + 小眼尾、大棕虹膜 + 双高光
  · 偏低偏粗的平挑眉、宽一点的嘟嘴桃唇、淡淡腮红
  · 矮胖梨形身体：厚肩短颈、粗手臂贴身、深灰小手套；宽大奶白肚皮（x43..161,y203..285）；短粗腿 + 深灰脚帽
  · 全身共用一套 userSpaceOnUse 渐变，肩、臂、腿没有拼贴接缝；低反差哑光搪胶质感
"""
from __future__ import annotations

from pathlib import Path

HERE = Path(__file__).resolve().parent
SVG_NS = "http://www.w3.org/2000/svg"
MIRROR_X = 204  # 以 x=102 为对称轴

# ---------------------------------------------------------------------------
# 几何路径（供主体与 clipPath 复用，坐标按参考图 1:1 测绘）
# ---------------------------------------------------------------------------
BODY_D = (
    "M 102 168 "
    "C 85 168 72 172 61 180 "
    "C 46 191 38 210 38 232 "
    "C 38 250 40 270 41 288 "
    "C 42 300 44 312 48 322 "
    "C 49 328 52 332 60 333.5 "
    "C 68 334.5 78 332 86 331 "
    "C 93 330.5 96 327.5 102 327.5 "
    "C 108 327.5 111 330.5 118 331 "
    "C 126 332 136 334.5 144 333.5 "
    "C 152 332 155 328 156 322 "
    "C 160 312 162 300 163 288 "
    "C 164 270 166 250 166 232 "
    "C 166 210 158 191 143 180 "
    "C 132 172 119 168 102 168 Z"
)
FACE_D = (
    "M 105 53 "
    "C 84 53 64 64 55 85 "
    "C 48 100 47 118 51 133 "
    "C 55 146 66 156 81 162 "
    "C 91 165.5 98 166.8 105 166.8 "
    "C 112 166.8 121 164 130 159.5 "
    "C 145 153 160 143 167 128 "
    "C 172 115 172 100 166 85 "
    "C 157 64 131 53 105 53 Z"
)
HAIR_BACK_D = (
    "M 102 13.5 "
    "C 116 13.5 130 16 143 22 "
    "C 155 28 163 39 168 52 "
    "C 172 64 175 80 177 96 "
    "C 179 112 179 128 176 140 "
    "C 174 150 170 158 162 162.5 "
    "C 155 165.5 146 165.5 138 162.5 "
    "C 131 159.5 126 156 119 154 "
    "C 112 152.5 107 152 102 152 "
    "C 97 152 92 152.5 85 154 "
    "C 78 156 73 159 66 162.5 "
    "C 58 165.5 49 165.5 42 162.5 "
    "C 34 158.5 28 149 25 138 "
    "C 22 125 21 112 22 100 "
    "C 23 86 25.5 74 31 61 "
    "C 36 46 45 33 59 24 "
    "C 71 16.5 87 13.5 102 13.5 Z"
)
# 左侧发帘 + 左斜刘海：内缘只压到 x≈50，露出宽脸颊
SIDE_L_D = (
    "M 103 13.5 "
    "C 88 13.5 72 16.5 60 24 "
    "C 48 32 40 45 34 60 "
    "C 29 74 24 88 22 102 "
    "C 20 113 20 125 22 137 "
    "C 23 147 26 156 32 161.5 "
    "C 37 165.5 47 165 52 160.5 "
    "C 56 155.5 51 147 50 138 "
    "C 49 127 47 117 48 108 "
    "C 51 95 62 81 78 69 "
    "C 91 60 101 56.4 107 55.8 "
    "C 109 43 108 27 103 13.5 Z"
)
# 右侧斜刘海：从圆拱发际顶点平缓斜扫到耳上方
FRINGE_R_D = (
    "M 106 13.5 "
    "C 122 13.5 138 16 150 24 "
    "C 160 31 166 42 170 55 "
    "C 174 68 176 82 177 98 "
    "C 175 101 171 101 168 99 "
    "C 164 91 158 83 149 76 "
    "C 136 65 123 60 114 57 "
    "C 111 56.2 108.5 55.8 107 55.8 "
    "C 109 43 108 27 106 13.5 Z"
)
# 右侧耳后下段发尾（在耳朵和脸颊之后面，只露在耳下外侧）
SIDE_R_D = (
    "M 173 98 "
    "C 172 110 172 124 170 135 "
    "C 168 145 161 154 153 159.5 "
    "C 147 163.5 139 163 135 158 "
    "C 142 153 149 146 153 137 "
    "C 157 126 160 114 162 104 Z"
)
# 奶白肚皮：光滑饱满的大圆穹顶（贴合参考鼓肚皮）
BELLY_D = (
    "M 103 202.8 "
    "A 60 41.8 0 0 1 163 244.6 "
    "A 60 41.8 0 0 1 103 286.4 "
    "A 60 41.8 0 0 1 43 244.6 "
    "A 60 41.8 0 0 1 103 202.8 Z"
)
EAR_D = (
    "M 160 105 "
    "C 164 99.5 172.5 98 179 102 "
    "C 185.5 106.5 188 116.5 184.5 125 "
    "C 181 133 172.5 136.5 166 131.5 "
    "C 160 126 157.5 113 160 105 Z"
)
ARM_L_D = (
    "M 84 177 "
    "C 68 177 50 187 39 200 "
    "C 28 212 21 226 17 241 "
    "C 14 251 14 262 16 273 "
    "C 17 279 19 284 22 287 "
    "L 44 287 "
    "C 42 278 41 268 42 256 "
    "C 44 243 48 230 55 218 "
    "C 62 208 72 199 85 191 "
    "C 89 186 89 179 84 177 Z"
)
HAND_L_D = (
    "M 24.5 281 "
    "C 30 278.5 36 281 37.5 287 "
    "C 39.5 292.5 38.5 300 35.5 304.5 "
    "C 32 309 24 309 20 304 "
    "C 16.5 299 17 289 19.5 284.5 "
    "C 20.8 282.6 22.5 281.7 24.5 281 Z"
)
LEG_L_D = (
    "M 45 296 "
    "C 44 312 46 330 49 344 "
    "C 51 354 53 361 54 368 "
    "L 84 368 "
    "C 85 360 87 350 89 338 "
    "C 91 324 93 310 96 294 Z"
)
FOOT_L_D = (
    "M 56 368 "
    "C 59 365 78 365 82 368 "
    "C 85 372 85 379 81 384 "
    "C 78 387 60 387 57 384 "
    "C 53 380 53 372 56 368 Z"
)


# ---------------------------------------------------------------------------
# defs：3D 手办质感渐变 / 高光 / 模糊 / 眼睛裁剪
# ---------------------------------------------------------------------------
DEFS = f"""
<defs>
  <!-- 全身共用一套 userSpace 渐变：肩/臂/腿无缝 -->
  <radialGradient id="gBody" gradientUnits="userSpaceOnUse" cx="106" cy="196" r="208">
    <stop offset="0%" stop-color="#FCDE80"/>
    <stop offset="16%" stop-color="#F9CF60"/>
    <stop offset="36%" stop-color="#F3C250"/>
    <stop offset="54%" stop-color="#ECB446"/>
    <stop offset="70%" stop-color="#E1A33B"/>
    <stop offset="84%" stop-color="#D29232"/>
    <stop offset="93%" stop-color="#C2832A"/>
    <stop offset="100%" stop-color="#B27624"/>
  </radialGradient>
  <radialGradient id="gSkin" cx="56%" cy="26%" r="86%">
    <stop offset="0%" stop-color="#FFE082"/>
    <stop offset="26%" stop-color="#FCD468"/>
    <stop offset="58%" stop-color="#F7C85A"/>
    <stop offset="82%" stop-color="#ECAF46"/>
    <stop offset="100%" stop-color="#DB9935"/>
  </radialGradient>
  <radialGradient id="gEar" gradientUnits="userSpaceOnUse" cx="171" cy="110" r="34">
    <stop offset="0%" stop-color="#F0C65F"/>
    <stop offset="45%" stop-color="#E6B34D"/>
    <stop offset="82%" stop-color="#D19538"/>
    <stop offset="100%" stop-color="#BC802C"/>
  </radialGradient>
  <radialGradient id="gBelly" gradientUnits="userSpaceOnUse" cx="100" cy="246" r="76">
    <stop offset="0%" stop-color="#FAF5EC"/>
    <stop offset="35%" stop-color="#F4EBDE"/>
    <stop offset="60%" stop-color="#EDE1CF"/>
    <stop offset="78%" stop-color="#E1D1BA"/>
    <stop offset="90%" stop-color="#D3BEA4"/>
    <stop offset="100%" stop-color="#C3AC90"/>
  </radialGradient>
  <linearGradient id="gNeck" x1="0%" y1="0%" x2="0%" y2="100%">
    <stop offset="0%" stop-color="#C58529"/>
    <stop offset="55%" stop-color="#D99B3E"/>
    <stop offset="100%" stop-color="#E8AD4A"/>
  </linearGradient>

  <!-- 头发：暖炭棕黑，柔和大面积光泽（不反光塑料） -->
  <linearGradient id="gHair" gradientUnits="userSpaceOnUse" x1="45" y1="15" x2="155" y2="168">
    <stop offset="0%" stop-color="#4B423F"/>
    <stop offset="26%" stop-color="#3C3533"/>
    <stop offset="56%" stop-color="#2C2726"/>
    <stop offset="82%" stop-color="#211E1D"/>
    <stop offset="100%" stop-color="#1A1817"/>
  </linearGradient>
  <linearGradient id="gHairBack" gradientUnits="userSpaceOnUse" x1="50" y1="20" x2="155" y2="165">
    <stop offset="0%" stop-color="#3D3634"/>
    <stop offset="52%" stop-color="#292423"/>
    <stop offset="100%" stop-color="#1A1817"/>
  </linearGradient>
  <linearGradient id="gHairDeep" gradientUnits="userSpaceOnUse" x1="130" y1="20" x2="165" y2="165">
    <stop offset="0%" stop-color="#413936"/>
    <stop offset="55%" stop-color="#2A2524"/>
    <stop offset="100%" stop-color="#1C1918"/>
  </linearGradient>

  <!-- 手脚：深灰炭色哑光搪胶 -->
  <radialGradient id="gHand" cx="34%" cy="22%" r="90%">
    <stop offset="0%" stop-color="#74614F"/>
    <stop offset="36%" stop-color="#54483F"/>
    <stop offset="76%" stop-color="#3A3330"/>
    <stop offset="100%" stop-color="#282422"/>
  </radialGradient>
  <radialGradient id="gFoot" cx="38%" cy="18%" r="92%">
    <stop offset="0%" stop-color="#615D58"/>
    <stop offset="42%" stop-color="#474341"/>
    <stop offset="82%" stop-color="#302E2D"/>
    <stop offset="100%" stop-color="#212020"/>
  </radialGradient>

  <!-- 眼睛 / 嘴唇 / 腮红 -->
  <radialGradient id="gIris" cx="42%" cy="28%" r="82%">
    <stop offset="0%" stop-color="#6B472B"/>
    <stop offset="24%" stop-color="#422916"/>
    <stop offset="54%" stop-color="#2A1A0E"/>
    <stop offset="82%" stop-color="#190E08"/>
    <stop offset="100%" stop-color="#0E0805"/>
  </radialGradient>
  <radialGradient id="gSclera" cx="42%" cy="30%" r="86%">
    <stop offset="0%" stop-color="#F4E9D9"/>
    <stop offset="65%" stop-color="#EADBC6"/>
    <stop offset="100%" stop-color="#D6C2AA"/>
  </radialGradient>
  <linearGradient id="gLip" x1="0%" y1="0%" x2="0%" y2="100%">
    <stop offset="0%" stop-color="#EFA27B"/>
    <stop offset="55%" stop-color="#DC8A65"/>
    <stop offset="100%" stop-color="#C07153"/>
  </linearGradient>
  <radialGradient id="gBlush" cx="50%" cy="50%" r="50%">
    <stop offset="0%" stop-color="#EC7A4A" stop-opacity=".58"/>
    <stop offset="58%" stop-color="#EC7A4A" stop-opacity=".24"/>
    <stop offset="100%" stop-color="#F08A5A" stop-opacity="0"/>
  </radialGradient>
  <radialGradient id="gSpec" cx="50%" cy="50%" r="50%">
    <stop offset="0%" stop-color="#FFFFFF" stop-opacity=".9"/>
    <stop offset="55%" stop-color="#FFFFFF" stop-opacity=".28"/>
    <stop offset="100%" stop-color="#FFFFFF" stop-opacity="0"/>
  </radialGradient>

  <!-- 模糊 / 阴影 -->
  <filter id="fBlur1" x="-40%" y="-40%" width="180%" height="180%"><feGaussianBlur stdDeviation="1"/></filter>
  <filter id="fBlur2" x="-60%" y="-60%" width="220%" height="220%"><feGaussianBlur stdDeviation="2"/></filter>
  <filter id="fSoft" x="-60%" y="-60%" width="220%" height="220%"><feGaussianBlur stdDeviation="2.6"/></filter>
  <filter id="fBlur4" x="-70%" y="-70%" width="240%" height="240%"><feGaussianBlur stdDeviation="4"/></filter>
  <filter id="fBlur6" x="-80%" y="-80%" width="260%" height="260%"><feGaussianBlur stdDeviation="6.5"/></filter>
  <filter id="fBlur10" x="-90%" y="-90%" width="280%" height="280%"><feGaussianBlur stdDeviation="10"/></filter>

  <clipPath id="clipBody"><path d="{BODY_D}"/></clipPath>
  <clipPath id="clipArm"><path d="{ARM_L_D}"/></clipPath>
  <clipPath id="clipFace"><path d="{FACE_D}"/></clipPath>
  <clipPath id="clipBelly"><path d="{BELLY_D}"/></clipPath>
  <clipPath id="eyeClipL"></clipPath>
</defs>
"""


def _eye_open_d(cx: float, s: int) -> str:
    """杏仁眼裂：外眼角宽、内眼角收尖。s=-1 左眼（外眼角在左），s=+1 右眼。"""
    return (
        f"M {cx + s * 16.5:.1f} 113.4 "
        f"C {cx + s * 13:.1f} 106.0 {cx + s * 5:.1f} 102.2 {cx - s * 1.5:.1f} 102.4 "
        f"C {cx - s * 9.5:.1f} 102.7 {cx - s * 14.5:.1f} 107.2 {cx - s * 15.5:.1f} 114.4 "
        f"C {cx - s * 11:.1f} 122.4 {cx - s * 4:.1f} 125.8 {cx + s * 3:.1f} 125.6 "
        f"C {cx + s * 10.5:.1f} 125.2 {cx + s * 15:.1f} 120.4 {cx + s * 16.5:.1f} 113.4 Z"
    )


_EYE_L_D = _eye_open_d(78, -1)
_EYE_R_D = _eye_open_d(135, 1)

# 把眼睛裁剪补进 defs（放在字符串生成之后更直观）
DEFS = DEFS.replace(
    '<clipPath id="eyeClipL"></clipPath>',
    f'<clipPath id="eyeClipL"><path d="{_EYE_L_D}"/></clipPath>\n'
    f'  <clipPath id="eyeClipR"><path d="{_EYE_R_D}"/></clipPath>\n'
    f'  <clipPath id="eyeHalfClipL"><rect x="58" y="117" width="40" height="22"/></clipPath>\n'
    f'  <clipPath id="eyeHalfClipR"><rect x="115" y="117" width="40" height="22"/></clipPath>',
)

# 状态默认样式（随 SVG 自带，独立打开与内联到面板都生效）
STATE_STYLE = """
  #petSvg text{ font-family: 'PingFang SC','Microsoft YaHei UI',sans-serif; }
  #petSvg .pet-eyes{ transition: opacity .085s linear; }
  #petSvg #eyesHalf, #petSvg #eyesClosed{ opacity: 0; }
  #petSvg[data-eyes="half"] #eyesOpen{ opacity: 0; }
  #petSvg[data-eyes="half"] #eyesHalf{ opacity: 1; }
  #petSvg[data-eyes="closed"] #eyesOpen{ opacity: 0; }
  #petSvg[data-eyes="closed"] #eyesClosed{ opacity: 1; }
  #petSvg .pet-mouth, #petSvg .pet-brows{ opacity: 0; transition: opacity .12s ease; }
  #petSvg[data-mood="neutral"] .m-neutral,
  #petSvg[data-mood="happy"] .m-happy,
  #petSvg[data-mood="sleep"] .m-sleep,
  #petSvg[data-mood="focus"] .m-focus,
  #petSvg[data-mood="think"] .m-think,
  #petSvg[data-mood="warn"] .m-warn,
  #petSvg[data-mood="alert"] .m-alert{ opacity: 1; }
  #petSvg[data-mood="neutral"] .b-neutral,
  #petSvg[data-mood="happy"] .b-neutral,
  #petSvg[data-mood="sleep"] .b-sleep,
  #petSvg[data-mood="focus"] .b-focus,
  #petSvg[data-mood="think"] .b-think,
  #petSvg[data-mood="warn"] .b-worried,
  #petSvg[data-mood="alert"] .b-worried{ opacity: 1; }
  #petSvg .pet-gaze{
    transform: translate(var(--gaze-x, 0px), var(--gaze-y, 0px));
    transition: transform .22s cubic-bezier(.22,1,.36,1);
  }
  #petSvg .pet-arm, #petSvg .pet-leg, #petSvg .pet-head, #petSvg .pet-root{
    transform-box: view-box;
  }
  #petSvg .pet-arm-l{ transform-origin: 68px 192px; transform: rotate(var(--arm-l, 0deg)); }
  #petSvg .pet-arm-r{ transform-origin: 136px 192px; transform: rotate(var(--arm-r, 0deg)); }
  #petSvg .pet-leg-l{ transform-origin: 68px 316px; transform: rotate(var(--leg-l, 0deg)); }
  #petSvg .pet-leg-r{ transform-origin: 136px 316px; transform: rotate(var(--leg-r, 0deg)); }
  #petSvg .pet-head{
    transform-origin: 104px 172px;
    transform: translate(var(--head-x, 0px), var(--head-y, 0px)) rotate(var(--head-rot, 0deg));
  }
  #petSvg .pet-root{
    transform-origin: 102px 388px;
    transform: translate(var(--root-x, 0px), var(--root-y, 0px)) scale(var(--root-sx, 1), var(--root-sy, 1)) rotate(var(--root-rot, 0deg));
  }
"""


def _eye_parts(side: str) -> tuple[str, str, str]:
    """单只眼睛的睁眼 / 半闭 / 闭眼三态片段（3D 娃娃眼：大杏仁虹膜、粗上眼线 + 小眼尾）。"""
    is_left = side == "l"
    cx = 78 if is_left else 135
    s = -1 if is_left else 1
    clip = "eyeClipL" if is_left else "eyeClipR"
    half_clip = "eyeHalfClipL" if is_left else "eyeHalfClipR"
    open_d = _eye_open_d(cx, s)

    def iris_group():
        return f"""
        <g class="pet-gaze">
          <circle cx="{cx}" cy="114.8" r="13.7" fill="url(#gIris)"/>
          <circle cx="{cx}" cy="115.0" r="7.7" fill="#0B0604"/>
          <ellipse cx="{cx}" cy="123.4" rx="8.0" ry="2.8" fill="#C18A56" opacity=".46" filter="url(#fBlur1)"/>
          <circle cx="{cx - 4.6}" cy="110.8" r="2.55" fill="#FFFFFF" opacity=".92"/>
          <circle cx="{cx - 1.8}" cy="108.4" r="1.0" fill="#FFFFFF" opacity=".78"/>
          <circle cx="{cx + 4.8}" cy="120.0" r="0.9" fill="#FFFFFF" opacity=".36"/>
        </g>"""

    open_html = f"""
      <path d="{open_d}" fill="url(#gSclera)"/>
      <g clip-path="url(#{clip})">
        <ellipse cx="{cx}" cy="102.2" rx="15.5" ry="5" fill="#6B4526" opacity=".40" filter="url(#fBlur1)"/>
        {iris_group()}
        <path d="M {cx - 15} 101 C {cx - 6} 99.2 {cx + 7} 99.2 {cx + 15} 101 L {cx + 15} 96 L {cx - 15} 96 Z" fill="#3E2A1C" opacity=".24"/>
      </g>
      <!-- 上眼线（贴眼裂上缘，小眼尾平收） -->
      <path d="M {cx + s * 16.2:.1f} 112.8 C {cx + s * 12.8:.1f} 105.8 {cx + s * 5.2:.1f} 102.2 {cx - s * 1.5:.1f} 102.4 C {cx - s * 9:.1f} 102.7 {cx - s * 14:.1f} 106.8 {cx - s * 15.4:.1f} 113.6"
            fill="none" stroke="#2A1D17" stroke-width="3.2" stroke-linecap="round"/>
      <path d="M {cx + s * 15.8:.1f} 112.6 L {cx + s * 19.6:.1f} 112.8"
            fill="none" stroke="#2A1D17" stroke-width="2.3" stroke-linecap="round"/>
      <path d="M {cx - s * 15:.1f} 117.8 C {cx - s * 9.8:.1f} 124 {cx - s * 2:.1f} 126.6 {cx + s * 5:.1f} 125.4"
            fill="none" stroke="#8A5326" stroke-width="1.1" opacity=".32" stroke-linecap="round"/>"""

    half_html = f"""
      <path d="{open_d}" fill="url(#gSclera)"/>
      <g clip-path="url(#{half_clip})">
        <g clip-path="url(#{clip})">{iris_group()}</g>
      </g>
      <path d="M {cx + s * 16.4:.1f} 116.8 Q {cx} 121.4 {cx - s * 15.4:.1f} 116.8"
            fill="none" stroke="#241914" stroke-width="3.4" stroke-linecap="round"/>
      <path d="M {cx + s * 16:.1f} 116.4 L {cx + s * 19.8:.1f} 113"
            fill="none" stroke="#241914" stroke-width="2.4" stroke-linecap="round"/>"""

    closed_html = f"""
      <path d="M {cx + s * 16.4:.1f} 117 Q {cx} 128.4 {cx - s * 15.2:.1f} 117"
            fill="none" stroke="#251A14" stroke-width="3.4" stroke-linecap="round"/>
      <path d="M {cx + s * 16:.1f} 116.8 L {cx + s * 20:.1f} 113.2"
            fill="none" stroke="#251A14" stroke-width="2.4" stroke-linecap="round" opacity=".9"/>
      <path d="M {cx - 8} 130.4 Q {cx} 132.8 {cx + 8} 130.4"
            fill="none" stroke="#9B6433" stroke-width="1.2" opacity=".22" stroke-linecap="round"/>"""

    return open_html, half_html, closed_html


def _arm(side: str) -> str:
    """贴身粗手臂 + 深灰手套小手；左侧绝对坐标，右侧镜像；与躯干共用 gBody 无接缝。"""
    inner = f"""
          <path d="{ARM_L_D}" fill="url(#gBody)"/>
          <g clip-path="url(#clipArm)">
            <!-- 肩头受头部投影轻压暗（与躯干同位置同强度，肩线连续） -->
            <ellipse cx="76" cy="188" rx="36" ry="17" fill="#8A470B" opacity=".20" filter="url(#fBlur10)"/>
            <!-- 手臂外侧柔光 -->
            <path d="M 50 194 C 37 204 28 218 22 235 C 18 248 17 260 18 270"
                  fill="none" stroke="#FFF2C0" stroke-width="5" opacity=".40"
                  stroke-linecap="round" filter="url(#fSoft)"/>
            <!-- 腋下短压痕阴影（只留在上半段，不拉成整条接缝） -->
            <path d="M 54 214 C 48 227 44 240 42 252"
                  fill="none" stroke="#9C5B14" stroke-width="5" opacity=".17"
                  stroke-linecap="round" filter="url(#fBlur2)"/>
            <!-- 前臂外侧/下缘暗部 -->
            <path d="M 19 250 C 17 264 18 276 22 286"
                  fill="none" stroke="#A9661A" stroke-width="4.6" opacity=".22"
                  stroke-linecap="round" filter="url(#fBlur2)"/>
          </g>
          <!-- 手腕黄色渐入深灰小手 -->
          <ellipse cx="27" cy="282" rx="9.5" ry="5.5" fill="#D8A247" opacity=".55" filter="url(#fBlur4)"/>
          <path d="{HAND_L_D}" fill="url(#gHand)"/>
          <ellipse cx="27" cy="284" rx="9.5" ry="3.6" fill="url(#gHand)" opacity=".9" filter="url(#fBlur2)"/>
          <ellipse cx="23.5" cy="287.5" rx="4.8" ry="2.6" transform="rotate(-28 23.5 287.5)"
                   fill="url(#gSpec)" opacity=".20"/>
          <path d="M 22 301.5 Q 27.5 304.5 33.5 301.8" fill="none" stroke="#1D1B1A" stroke-width="1.3"
                opacity=".30" stroke-linecap="round"/>"""
    if side == "l":
        return f'<g class="pet-arm pet-arm-l">{inner}</g>'
    return f'<g class="pet-arm pet-arm-r"><g transform="translate({MIRROR_X} 0) scale(-1 1)">{inner}</g></g>'


def _leg(side: str) -> str:
    """短粗小短腿 + 深灰扁圆脚帽；左侧绝对坐标，右侧镜像。"""
    inner = f"""
          <path d="{LEG_L_D}" fill="url(#gBody)"/>
          <path d="M 55 337 C 53 346 54 354 57 361"
                fill="none" stroke="#FFF0C0" stroke-width="4.4" opacity=".18"
                stroke-linecap="round" filter="url(#fBlur2)"/>
          <path d="M 85 336 C 83 345 82 352 80 358"
                fill="none" stroke="#A96518" stroke-width="5" opacity=".24"
                stroke-linecap="round" filter="url(#fBlur2)"/>
          <path d="M 48 337 C 50 346 53 355 55 362"
                fill="none" stroke="#A96518" stroke-width="4.6" opacity=".18"
                stroke-linecap="round" filter="url(#fBlur2)"/>
          <ellipse cx="69" cy="366" rx="18" ry="5.5" fill="#8D5313" opacity=".36" filter="url(#fBlur2)"/>
          <ellipse cx="69" cy="369" rx="13" ry="3.6" fill="#6B4B28" opacity=".34" filter="url(#fBlur1)"/>
          <path d="{FOOT_L_D}" fill="url(#gFoot)"/>
          <ellipse cx="69" cy="371" rx="12" ry="3.6" fill="#D8A24A" opacity=".16" filter="url(#fBlur2)"/>
          <ellipse cx="66" cy="371" rx="8" ry="2.4" transform="rotate(-4 66 371)"
                   fill="url(#gSpec)" opacity=".18"/>
          <path d="M 60 381.5 Q 69 384.5 79 381" fill="none" stroke="#131211" stroke-width="2.4"
                opacity=".30" stroke-linecap="round" filter="url(#fBlur1)"/>"""
    if side == "l":
        return f'<g class="pet-leg pet-leg-l">{inner}</g>'
    return f'<g class="pet-leg pet-leg-r"><g transform="translate({MIRROR_X} 0) scale(-1 1)">{inner}</g></g>'


def build_rig() -> str:
    """生成 <svg id="petSvg"> 主体（v3 3D 手办质感，保留全部动画类名与坐标原点）。"""
    return f"""<svg id="petSvg" class="pet-svg" xmlns="{SVG_NS}" viewBox="0 0 200 400" data-eyes="open" data-mood="neutral" aria-hidden="true">
  <style>{STATE_STYLE}</style>
  {DEFS}
  <g class="pet-root">
    {_leg('l')}
    {_leg('r')}
    {_arm('l')}
    {_arm('r')}

    <!-- 躯干（厚肩短颈 + 矮胖梨形身体 + 宽大奶白肚皮 + 3D 明暗） -->
    <g class="pet-torso">
      <!-- 短粗脖子（几乎被下巴/肩膀遮住） -->
      <path d="M 84 152 L 125 152 L 127 190 L 82 190 Z" fill="url(#gNeck)"/>
      <ellipse cx="104" cy="171" rx="19" ry="7.5" fill="#8F4F10" opacity=".34" filter="url(#fSoft)"/>

      <!-- 梨形躯干：肩宽腰圆、下腹不收窄、裆部呈小拱 -->
      <path d="{BODY_D}" fill="url(#gBody)"/>
      <g clip-path="url(#clipBody)">
        <!-- 头/下巴投影到肩颈（大面柔和暖棕，别压成深色围脖） -->
        <ellipse cx="102" cy="188" rx="54" ry="17" fill="#8A470B" opacity=".24" filter="url(#fBlur10)"/>
        <!-- 正面柔和亮区（偏右，低反差） -->
        <ellipse cx="106" cy="232" rx="34" ry="52" fill="#FFE9A8" opacity=".20" filter="url(#fBlur10)"/>
        <!-- 两侧圆柱暗部：手臂贴靠边缘 + 髋部 -->
        <ellipse cx="42" cy="264" rx="16" ry="68" fill="#9C4F0C" opacity=".30" filter="url(#fBlur6)"/>
        <ellipse cx="160" cy="264" rx="15" ry="68" fill="#9C4F0C" opacity=".24" filter="url(#fBlur6)"/>
        <ellipse cx="146" cy="310" rx="26" ry="32" fill="#A0570E" opacity=".22" filter="url(#fBlur10)"/>
        <!-- 髋部/裆部柔和亮区，避免下半身成平色方块 -->
        <ellipse cx="102" cy="308" rx="30" ry="17" fill="#FFE7A2" opacity=".20" filter="url(#fBlur6)"/>
        <ellipse cx="148" cy="306" rx="26" ry="34" fill="#A66011" opacity=".24" filter="url(#fBlur10)"/>
        <path d="M 162 232 C 165 258 163 286 156 308" fill="none" stroke="#FFF0BD"
              stroke-width="3.4" opacity=".18" stroke-linecap="round" filter="url(#fBlur2)"/>
        <!-- 手臂贴靠处柔和投影 -->
        <ellipse cx="46" cy="256" rx="8" ry="42" fill="#9E5A12" opacity=".24" filter="url(#fBlur4)"/>
        <ellipse cx="158" cy="256" rx="8" ry="42" fill="#9E5A12" opacity=".24" filter="url(#fBlur4)"/>
        <!-- 肚皮下缘与髋部暗部 -->
        <ellipse cx="102" cy="289" rx="56" ry="10" fill="#AD6B18" opacity=".24" filter="url(#fBlur4)"/>
        <ellipse cx="102" cy="310" rx="54" ry="8" fill="#AD6B18" opacity=".08" filter="url(#fBlur6)"/>
      </g>

      <!-- 宽大奶白肚皮：几乎占满躯干宽、扁圆略方，柔边哑光 -->
      <path d="{BELLY_D}" transform="translate(0 2.5)" fill="#A66C20" opacity=".30" filter="url(#fBlur4)"/>
      <path d="{BELLY_D}" fill="#F3E8D7" opacity=".80" filter="url(#fBlur4)"/>
      <path d="{BELLY_D}" fill="url(#gBelly)"/>
      <g clip-path="url(#clipBelly)">
        <!-- 肚皮上缘融入肤色的过渡影 -->
        <ellipse cx="102" cy="201" rx="56" ry="7" fill="#C9AE8C" opacity=".26" filter="url(#fBlur4)"/>
        <!-- 左上大块柔光（低反差） -->
        <ellipse cx="88" cy="224" rx="32" ry="15" transform="rotate(-10 88 224)"
                 fill="#FFFFFF" opacity=".16" filter="url(#fBlur6)"/>
        <!-- 左右侧弧面暖灰暗部 -->
        <ellipse cx="146" cy="258" rx="30" ry="44" fill="#BDA184" opacity=".34" filter="url(#fBlur6)"/>
        <ellipse cx="50" cy="256" rx="22" ry="38" fill="#C3A88C" opacity=".28" filter="url(#fBlur6)"/>
        <!-- 底部肚皮下缘暗部（压在肚皮下方，产生鼓出体积） -->
        <ellipse cx="102" cy="283" rx="58" ry="14" fill="#AC8865" opacity=".32" filter="url(#fBlur4)"/>
        <!-- 底缘暖色反光 -->
        <path d="M 58 273 C 74 282 90 285 112 284" fill="none" stroke="#D8BFA0"
              stroke-width="4.5" opacity=".26" stroke-linecap="round" filter="url(#fBlur2)"/>
      </g>
          </g>

    <!-- 头部（绕脖子 104,172 旋转）：后发 → 右耳 → 脸 → 五官 → 前发/侧发 -->
    <g class="pet-head">
      <!-- 后发：圆顶软波波头底座 -->
      <path d="{HAIR_BACK_D}" fill="url(#gHairBack)"/>
      <path d="M 28 140 C 32 154 40 162 51 165" fill="none" stroke="#0B0A09"
            stroke-width="7" opacity=".32" stroke-linecap="round" filter="url(#fBlur4)"/>
      <path d="M 171 138 C 168 153 161 162 150 165" fill="none" stroke="#0B0A09"
            stroke-width="7" opacity=".32" stroke-linecap="round" filter="url(#fBlur4)"/>
      <!-- 右耳后发尾先画，之后脸颊/耳朵压住内侧，只露耳下外侧一绺 -->
      <path d="{SIDE_R_D}" fill="url(#gHairDeep)"/>

      <!-- 右耳再画，脸颊后画压住耳根 → 耳朵与脸连成一体；斜刘海再盖住耳上缘 -->
      <ellipse cx="161" cy="117" rx="6" ry="19" fill="#8F5514" opacity=".20" filter="url(#fBlur2)"/>
      <!-- 耳朵在发下处压暗 + 耳前发影 -->
      <ellipse cx="168" cy="102" rx="12" ry="6.5" fill="#8F5514" opacity=".32" filter="url(#fBlur2)"/>
      <path d="{EAR_D}" fill="url(#gEar)"/>
      <ellipse cx="170" cy="108" rx="3.6" ry="7" fill="#FFF1BE" opacity=".16" filter="url(#fBlur1)"/>
      <path d="M 178.5 105 C 184 111 185 121 181 128" fill="none" stroke="#B57825"
            stroke-width="2" stroke-linecap="round" opacity=".40" filter="url(#fBlur1)"/>
      <ellipse cx="178" cy="119" rx="2.4" ry="5.2" fill="#B57825" opacity=".22" filter="url(#fBlur1)"/>
      <ellipse cx="182" cy="113" rx="2.2" ry="8" fill="#FFE9A8" opacity=".14" filter="url(#fBlur1)"/>

      <!-- 脸：宽颊圆润娃娃脸 + 立体明暗 -->
      <path d="{FACE_D}" fill="url(#gSkin)"/>
      <g clip-path="url(#clipFace)">
        <!-- 刘海在额头的投影（沿圆拱发际线） -->
        <path d="M 53 105 C 61 86 78 69 98 59 C 103 56.5 106 55.2 108 55.6 C 128 63 148 78 163 97"
              fill="none" stroke="#8C5212" stroke-width="9" opacity=".24"
              stroke-linecap="round" filter="url(#fBlur4)"/>
        <!-- 左侧发帘贴脸投影 -->
        <path d="M 55 106 C 53 122 54 140 59 151" fill="none" stroke="#8C5212"
              stroke-width="9" opacity=".26" stroke-linecap="round" filter="url(#fBlur4)"/>
        <!-- 左脸边缘暖暗 + 右耳前轻阴影 -->
        <ellipse cx="55" cy="126" rx="9" ry="30" fill="#BC721C" opacity=".20" filter="url(#fBlur4)"/>
        <ellipse cx="163" cy="128" rx="6" ry="24" fill="#AD6919" opacity=".12" filter="url(#fBlur4)"/>
        <!-- 下颌两侧暗部（中间下巴留亮） -->
        <path d="M 73 152 C 79 158 87 162 97 163.5" fill="none" stroke="#965612" stroke-width="7.5" opacity=".22"
              stroke-linecap="round" filter="url(#fBlur4)"/>
        <path d="M 113 163.5 C 123 162 135 156 147 148" fill="none" stroke="#965612" stroke-width="7.5" opacity=".20"
              stroke-linecap="round" filter="url(#fBlur4)"/>
        <!-- 下巴中心亮面（保住参考的奶油黄高光） -->
        <ellipse cx="105" cy="159" rx="15" ry="5.5" fill="#FFE49E" opacity=".34" filter="url(#fBlur4)"/>
        <!-- 额头 / 颧骨奶油高光（低反差，模拟搪胶受光面） -->
        <ellipse cx="100" cy="79" rx="23" ry="10" transform="rotate(-7 100 79)"
                 fill="#FFF0BE" opacity=".30" filter="url(#fBlur6)"/>
        <ellipse cx="140" cy="127" rx="12" ry="14" fill="#FFEBBA" opacity=".24" filter="url(#fBlur4)"/>
        <ellipse cx="68" cy="123" rx="8" ry="11" fill="#FFE9A6" opacity=".16" filter="url(#fBlur4)"/>
      </g>

      <!-- 腮红（暖桃色，淡淡一团） -->
      <ellipse cx="64" cy="129" rx="16.5" ry="10.5" fill="url(#gBlush)"/>
      <ellipse cx="147" cy="127.5" rx="15.5" ry="10" fill="url(#gBlush)"/>

      <!-- 鼻子：小鼻梁柔光 + 鼻底淡影 -->
      <ellipse cx="105" cy="121" rx="2.8" ry="7.5" fill="#FFF2C0" opacity=".28" filter="url(#fBlur2)"/>
      <ellipse cx="104.8" cy="127.8" rx="3.8" ry="2.3" fill="#FFF4CC" opacity=".48" filter="url(#fBlur1)"/>
      <path d="M 99.2 134.2 Q 105 137.4 111 134.2" fill="none" stroke="#B5762A"
            stroke-width="1.5" stroke-linecap="round" opacity=".42"/>
      <ellipse cx="105.4" cy="136.8" rx="4.4" ry="1.3" fill="#A9661F" opacity=".13"/>

      <!-- 眉毛（偏低偏粗的平挑眉） -->
      <g class="pet-brows b-neutral">
        <path d="M 58 94.6 Q 73.5 88.6 90 92.6" fill="none" stroke="#3A2A20" stroke-width="4.1" stroke-linecap="round"/>
        <path d="M 120.5 92.6 Q 137 88.6 152.5 95.2" fill="none" stroke="#3A2A20" stroke-width="4.1" stroke-linecap="round"/>
      </g>
      <g class="pet-brows b-sleep">
        <path d="M 59 95.2 C 67 92 78 91.2 89.5 93.4" fill="none" stroke="#463326" stroke-width="3.2" stroke-linecap="round" opacity=".82"/>
        <path d="M 121 93.4 C 132 91.2 143 92 152 95.2" fill="none" stroke="#463326" stroke-width="3.2" stroke-linecap="round" opacity=".82"/>
      </g>
      <g class="pet-brows b-focus">
        <path d="M 58 92 C 68 90.4 80 92.2 91.5 96.4" fill="none" stroke="#463326" stroke-width="3.7" stroke-linecap="round"/>
        <path d="M 119 96.4 C 131 92.2 143 90.4 153 92.6" fill="none" stroke="#463326" stroke-width="3.7" stroke-linecap="round"/>
      </g>
      <g class="pet-brows b-worried">
        <path d="M 58 96 C 68 93.2 80 89.2 91.5 85.6" fill="none" stroke="#463326" stroke-width="3.5" stroke-linecap="round"/>
        <path d="M 119 85.6 C 131 89.2 142 93.2 152 95.8" fill="none" stroke="#463326" stroke-width="3.5" stroke-linecap="round"/>
      </g>
      <!-- 思考眉：左眉轻挑成弧，右眉压低平收，带一点“嗯…？”的疑惑感 -->
      <g class="pet-brows b-think">
        <path d="M 57.5 92.8 Q 73 84.4 90 90.2" fill="none" stroke="#3A2A20" stroke-width="3.9" stroke-linecap="round"/>
        <path d="M 120.2 90.6 Q 136.4 90.0 152.4 93.6" fill="none" stroke="#3A2A20" stroke-width="3.9" stroke-linecap="round"/>
      </g>

      <!-- 眼窝柔影（让眼睛嵌进脸里） -->
      <ellipse cx="78" cy="114" rx="18.5" ry="12.5" fill="#B87628" opacity=".16" filter="url(#fBlur2)"/>
      <ellipse cx="135" cy="114" rx="18.5" ry="12.5" fill="#B87628" opacity=".16" filter="url(#fBlur2)"/>
      <!-- 眼睛三态 -->
      <g id="eyesOpen" class="pet-eyes">{_eye_parts('l')[0]}{_eye_parts('r')[0]}</g>
      <g id="eyesHalf" class="pet-eyes">{_eye_parts('l')[1]}{_eye_parts('r')[1]}</g>
      <g id="eyesClosed" class="pet-eyes">{_eye_parts('l')[2]}{_eye_parts('r')[2]}</g>

      <!-- 嘴型（略宽、饱满的嘟嘴桃唇，嘴角平不收笑） -->
      <g class="pet-mouth m-neutral">
        <path d="M 95.6 146.0 C 98.2 143.4 101.4 142.8 103.9 144.0 C 104.6 144.4 105.2 144.4 105.9 144.0 C 108.4 142.8 111.8 143.4 114.6 146.0 C 111.8 146.6 108.8 146.8 105.2 146.8 C 101.8 146.8 98.6 146.6 95.6 146.0 Z"
              fill="#E39264"/>
        <path d="M 96.8 146.6 C 98.8 150.6 101.8 152.2 105.2 152.2 C 108.4 152.2 111.5 150.6 113.4 146.6 C 110.8 148.0 108.4 148.4 105.2 148.4 C 102.2 148.4 99.6 148.0 96.8 146.6 Z"
              fill="#D48056"/>
        <path d="M 95.8 145.9 C 99.2 146.6 102.6 146.9 105.2 146.9 C 107.8 146.9 111.2 146.6 114.4 145.9"
              fill="none" stroke="#8F472B" stroke-width=".9" stroke-linecap="round" opacity=".40"/>
      </g>
      <g class="pet-mouth m-happy">
        <path d="M 93.5 149.4 Q 105.5 164.2 117.5 149.4 Q 105.8 152.2 93.5 149.4 Z" fill="#8F4634"/>
        <ellipse cx="105.5" cy="156.2" rx="4.6" ry="2.5" fill="#EA8B75"/>
        <path d="M 93.5 149.4 Q 105.8 152.2 117.5 149.4" fill="none" stroke="#7C3B2A" stroke-width="1.8" stroke-linecap="round"/>
        <ellipse cx="105.5" cy="159.4" rx="3.4" ry="1.4" fill="#FFD5C5" opacity=".38"/>
      </g>
      <g class="pet-mouth m-sleep">
        <path d="M 100 153.6 Q 105.5 156.6 111 153.6" fill="none" stroke="#B46648" stroke-width="2.2" stroke-linecap="round"/>
        <ellipse cx="105.5" cy="156.2" rx="3.0" ry="1.1" fill="#E9A488" opacity=".46"/>
      </g>
      <g class="pet-mouth m-focus">
        <path d="M 100.2 153.4 Q 105.5 154.8 110.8 153.4" fill="none" stroke="#9F533B" stroke-width="2.4" stroke-linecap="round"/>
        <path d="M 101.6 150.8 Q 105.5 149.8 109.4 150.8" fill="none" stroke="#D88B6C" stroke-width="1.3" opacity=".6" stroke-linecap="round"/>
      </g>
      <g class="pet-mouth m-warn">
        <path d="M 98.4 154.6 Q 101.8 151.2 105.4 154.2 Q 109 157.2 112.6 153.8"
              fill="none" stroke="#A7563D" stroke-width="2.2" stroke-linecap="round"/>
      </g>
      <g class="pet-mouth m-alert">
        <ellipse cx="105.5" cy="153.8" rx="4.3" ry="5.3" fill="#864232"/>
        <ellipse cx="105.5" cy="156.1" rx="2.3" ry="1.8" fill="#D67864" opacity=".85"/>
      </g>
      <!-- 思考嘴：微微歪向一侧的小嘟嘴，像在含着一句“嗯……” -->
      <g class="pet-mouth m-think">
        <path d="M 99.0 151.4 C 102.2 149.2 105.4 149.0 108.4 150.6 C 109.8 151.3 111.2 151.6 113.2 151.2 C 112.2 154.2 109.4 155.8 105.8 155.7 C 102.6 155.6 100.2 154.0 99.0 151.4 Z"
              fill="#B4664A"/>
        <path d="M 100.6 151.8 C 103.4 150.4 106.6 150.9 109.4 152.4" fill="none" stroke="#7E3C28" stroke-width="1.1" stroke-linecap="round" opacity=".58"/>
        <ellipse cx="106.4" cy="153.8" rx="2.6" ry="1.0" fill="#ECA792" opacity=".42"/>
      </g>

      <!-- 前发：左侧发帘、右斜刘海 -->
      <path d="{SIDE_L_D}" fill="url(#gHair)"/>
      <path d="{FRINGE_R_D}" fill="url(#gHairDeep)"/>

      <!-- 前发在脸颊两侧的柔和投影 -->
      <path d="M 57 108 C 55 126 56 144 62 156" fill="none" stroke="#7D4A10"
            stroke-width="6.5" opacity=".20" stroke-linecap="round" filter="url(#fBlur4)"/>
      <path d="M 164 102 C 164 122 161 142 151 157" fill="none" stroke="#7D4A10"
            stroke-width="6.5" opacity=".20" stroke-linecap="round" filter="url(#fBlur4)"/>

      <!-- 头发柔光：宽软光带（左顶弧光、右斜扫高光带、左发帘竖光、右侧轮廓光） -->
      <ellipse cx="86" cy="30" rx="34" ry="11" transform="rotate(-18 86 30)" fill="#8F8278" opacity=".16" filter="url(#fBlur6)"/>
      <path d="M 122 24 C 142 36 158 55 168 82" fill="none" stroke="#B0A398" stroke-width="9"
            opacity=".14" stroke-linecap="round" filter="url(#fBlur6)"/>
      <path d="M 134 25 C 150 39 162 58 170 80" fill="none" stroke="#C2B5A9" stroke-width="2.4"
            opacity=".16" stroke-linecap="round" filter="url(#fBlur2)"/>
      <path d="M 38 60 C 30 84 27 110 28 140" fill="none" stroke="#9E9084" stroke-width="7"
            opacity=".13" stroke-linecap="round" filter="url(#fBlur6)"/>
      <path d="M 31 88 C 27 110 26 132 29 148" fill="none" stroke="#7E7168" stroke-width="2.2"
            opacity=".28" stroke-linecap="round" filter="url(#fBlur2)"/>
      <path d="M 172 122 C 172 136 168 148 160 157" fill="none" stroke="#6A5E56" stroke-width="2.2"
            opacity=".26" stroke-linecap="round" filter="url(#fBlur2)"/>
      <!-- 发缝隐约压痕（很淡） -->
      <path d="M 108 55 C 108 43 111 31 117 20" fill="none" stroke="#0C0B0A" stroke-width="2.0"
            opacity=".08" stroke-linecap="round" filter="url(#fBlur1)"/>
    </g>

    </g>
</svg>"""


# ---------------------------------------------------------------------------
# 动作套图：每张固定姿态（通过 CSS 变量与 data 属性锁定）
# ---------------------------------------------------------------------------
POSES = {
    "pet_idle": dict(
        label="待机 idle", sub="睁眼 · 呼吸 · 慢眨眼",
        eyes="open", mood="neutral", vars={},
    ),
    "pet_blink_half": dict(
        label="半闭眼 half", sub="眨眼过渡 140ms",
        eyes="half", mood="neutral", vars={},
    ),
    "pet_blink_closed": dict(
        label="闭眼 closed", sub="静止闭眼 ≥ 0.9s",
        eyes="closed", mood="neutral", vars={},
    ),
    "pet_sleep": dict(
        label="睡眠 sleep", sub="新对话 · Zzz",
        eyes="closed", mood="sleep",
        vars={"head-rot": "-5deg", "head-y": "2px", "arm-l": "4deg", "arm-r": "-4deg", "root-sy": ".985"},
    ),
    "pet_walk_l": dict(
        label="左走 walk-left", sub="迈步 · 摆臂",
        eyes="open", mood="neutral",
        vars={"root-rot": "2deg", "root-y": "-2px", "leg-l": "16deg", "leg-r": "-15deg", "arm-l": "-13deg", "arm-r": "-13deg", "head-rot": "1.5deg"},
    ),
    "pet_walk_r": dict(
        label="右走 walk-right", sub="迈步 · 摆臂",
        eyes="open", mood="neutral",
        vars={"root-rot": "-2deg", "root-y": "-2px", "leg-l": "-15deg", "leg-r": "16deg", "arm-l": "13deg", "arm-r": "13deg", "head-rot": "-1.5deg"},
    ),
    "pet_wave": dict(
        label="挥手 wave", sub="悬停 / 点击展开",
        eyes="open", mood="happy",
        vars={"arm-r": "-94deg", "head-rot": "4deg", "root-rot": "-1.2deg", "arm-l": "3deg", "gaze-x": "1.2px", "gaze-y": "-1px"},
    ),
    "pet_work": dict(
        label="忙碌 work", sub="生成中 · 敲键盘",
        eyes="open", mood="focus",
        vars={"arm-l": "-16deg", "arm-r": "16deg", "head-rot": "-2deg", "root-y": "-1px", "gaze-y": "1.2px"},
    ),
    "pet_think": dict(
        label="思考 think", sub="生成中 · 歪头 + 挠头 + 抬眼思考",
        eyes="open", mood="think",
        vars={"arm-r": "-132deg", "arm-l": "4deg", "head-rot": "-4deg", "root-rot": "1deg", "gaze-x": "1.8px", "gaze-y": "-2.2px"},
    ),
    "pet_warn": dict(
        label="警戒 warn", sub="预算/上下文 ≥70%",
        eyes="open", mood="warn",
        vars={"arm-l": "5deg", "arm-r": "-5deg", "root-rot": "1deg", "head-rot": "-2deg"},
    ),
    "pet_alert": dict(
        label="告警 alert", sub="≥90% / 超预算",
        eyes="open", mood="alert",
        vars={"arm-l": "10deg", "arm-r": "-10deg", "root-rot": "-1.5deg", "head-rot": "2deg", "gaze-y": "1px"},
    ),
}


def pose_svg(pose: dict) -> str:
    style_vars = "; ".join(f"--{k}: {v}" for k, v in pose.get("vars", {}).items())
    return build_rig().replace(
        'data-eyes="open" data-mood="neutral" aria-hidden="true"',
        f'data-eyes="{pose["eyes"]}" data-mood="{pose["mood"]}" aria-hidden="true"'
        + (f' style="{style_vars}"' if style_vars else ""),
    )


def write_sheet_html():
    cards = []
    for key, pose in POSES.items():
        cards.append(f"""
        <div class="card {key}">
          <div class="stage">{pose_svg(pose)}</div>
          <div class="meta"><b>{pose['label']}</b><span>{pose['sub']}</span></div>
        </div>""")
    html = f"""<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>dounai · 3D 手办质感动作套图</title>
<style>
  *{{ box-sizing: border-box; }}
  body{{ margin:0; padding:28px 30px 26px; background:#0f172a; color:#e8eef9;
        font-family:'PingFang SC','Microsoft YaHei UI',sans-serif; }}
  h1{{ margin:0 0 4px; font-size:20px; letter-spacing:.02em; }}
  .sub{{ color:#8fa2bf; font-size:12px; margin-bottom:20px; }}
  .grid{{ display:grid; grid-template-columns: repeat(6, 1fr); gap:12px; }}
  .card{{ border-radius:16px; padding:14px 10px 12px; background:linear-gradient(180deg,#182338,#111a2c);
         border:1px solid rgba(148,163,184,.16); box-shadow: inset 0 1px 0 rgba(255,255,255,.05); }}
  .stage{{ position:relative; height:188px; display:flex; align-items:flex-end; justify-content:center; padding-bottom:6px;
          background: radial-gradient(120px 140px at 50% 72%, rgba(96,165,250,.12), transparent 70%); }}
  .stage svg{{ height:172px; width:auto; overflow:visible;
              filter: drop-shadow(0 5px 6px rgba(0,0,0,.35)); }}
  .meta{{ margin-top:8px; text-align:center; display:flex; flex-direction:column; gap:2px; }}
  .meta b{{ font-size:12px; font-weight:600; color:#dfe9f8; }}
  .meta span{{ font-size:10px; color:#8194b1; }}
  .card.pet_sleep .stage::after{{ content:'Z z'; position:absolute; top:20px; right:58px;
         font-weight:700; font-size:16px; color:#60a5fa; transform:rotate(8deg); letter-spacing:-1px; }}
  .card.pet_think .stage::after{{ content:'···'; position:absolute; top:22px; right:52px;
         display:flex; align-items:center; height:20px; padding:0 8px; border-radius:10px;
         background:rgba(244,247,251,.94); border:1px solid rgba(203,215,232,.7);
         color:#2563eb; font-weight:800; font-size:18px; line-height:1; letter-spacing:2px;
         box-shadow:0 3px 8px rgba(0,0,0,.22); }}
  .card.pet_warn .stage::after,
  .card.pet_alert .stage::after{{ content:''; position:absolute; top:26px; right:64px; width:9px; height:9px;
         border-radius:0 50% 50% 50%; background:#f59e0b; transform:rotate(45deg);
         box-shadow: 0 0 8px rgba(245,158,11,.55); }}
  .card.pet_alert .stage::after{{ background:#f87171; box-shadow: 0 0 8px rgba(248,113,113,.6); }}
</style></head>
<body>
  <h1>dounai · 3D 手办质感动作套图</h1>
  <div class="sub">11 张矢量动作帧 · 分层骨架（头 / 双臂 / 双腿 / 睁-半闭-闭三态眼 / 七种嘴型与五套眉形）· 径向渐变 + 柔光 + 柔影模拟哑光搪胶手办质感</div>
  <div class="grid">{''.join(cards)}</div>
</body></html>"""
    (HERE / "pet_sheet.html").write_text(html, encoding="utf-8")


def main():
    HERE.mkdir(parents=True, exist_ok=True)
    rig = build_rig()
    (HERE / "pet_rig.svg").write_text(
        '<?xml version="1.0" encoding="UTF-8"?>\n' + rig, encoding="utf-8"
    )
    for key, pose in POSES.items():
        (HERE / f"{key}.svg").write_text(
            '<?xml version="1.0" encoding="UTF-8"?>\n' + pose_svg(pose), encoding="utf-8"
        )
    write_sheet_html()
    print("wrote", len(POSES), "poses + pet_rig.svg + pet_sheet.html to", HERE)


if __name__ == "__main__":
    main()