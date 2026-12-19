#!/usr/bin/env python3
"""导出 2.5D 桌宠全套切件贴图与预览索引图。

从 build_pet_rig3d.py 的 build_parts() 直接导出（与 pet_rig.svg 内嵌的 base64 贴图同源、逐像素一致）：
  assets/pet/2d5/parts/<name>.png   —— 13 张透明底 RGBA 切件（512 坐标系原始分辨率）
  assets/pet/2d5/parts/manifest.json —— 每张切件在 512×512 画布中的 x/y/w/h 与尺寸
  assets/pet/2d5/sheet_parts.png    —— 全套切件总览（带名称/尺寸/坐标）

用法： python assets/pet/svg/export_pet_2d5.py
"""
from __future__ import annotations

import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import build_pet_rig3d as rig  # noqa: E402
from PIL import Image, ImageDraw, ImageFont  # noqa: E402

HERE = os.path.dirname(os.path.abspath(__file__))
OUT_DIR = os.path.normpath(os.path.join(HERE, "..", "2d5"))
PARTS_DIR = os.path.join(OUT_DIR, "parts")

LABELS = {
    "arm_l": ("左臂", "arm_l"),
    "arm_r": ("右臂", "arm_r"),
    "leg_l": ("左腿", "leg_l"),
    "leg_r": ("右腿", "leg_r"),
    "torso": ("躯干", "torso"),
    "head_base": ("头部底板", "head_base"),
    "eye_l": ("左眼", "eye_l"),
    "eye_r": ("右眼", "eye_r"),
    "brow_l": ("左眉", "brow_l"),
    "brow_r": ("右眉", "brow_r"),
    "mouth_neutral": ("嘴（原始）", "mouth"),
    "lid_patch_l": ("左眼睑补片", "lid_patch_l"),
    "lid_patch_r": ("右眼睑补片", "lid_patch_r"),
}
ORDER = ["torso", "head_base", "arm_l", "arm_r", "leg_l", "leg_r", "eye_l", "eye_r", "brow_l", "brow_r", "mouth_neutral", "lid_patch_l", "lid_patch_r"]


def font(size: int, bold: bool = False):
    for p in (
        r"C:\Windows\Fonts\msyhbd.ttc" if bold else r"C:\Windows\Fonts\msyh.ttc",
        r"C:\Windows\Fonts\simhei.ttf",
        r"/System/Library/Fonts/PingFang.ttc",
        r"/usr/share/fonts/truetype/noto/NotoSansCJK-Regular.ttc",
    ):
        try:
            return ImageFont.truetype(p, size)
        except OSError:
            continue
    return ImageFont.load_default()


def main():
    os.makedirs(PARTS_DIR, exist_ok=True)
    for f in os.listdir(PARTS_DIR):
        if f.endswith(".png") or f == "manifest.json":
            os.remove(os.path.join(PARTS_DIR, f))

    parts, _stops = rig.build_parts()
    names = [n for n in ORDER if n in parts] + [n for n in parts if n not in ORDER]
    manifest = {}
    for n in names:
        p = parts[n]
        p["img"].save(os.path.join(PARTS_DIR, f"{n}.png"))
        manifest[n] = {"file": f"{n}.png", "x": p["x"], "y": p["y"], "w": p["w"], "h": p["h"]}
    with open(os.path.join(PARTS_DIR, "manifest.json"), "w", encoding="utf-8") as f:
        json.dump(
            {
                "coordinate_space": "512x512 (same as assets/pet/2d5/source/idle.png)",
                "atlas": "assets/pet/svg/pet_rig.svg",
                "note": "透明底 RGBA 切件；在 512×512 画布按 x/y 贴回即为静置原图",
                "parts": manifest,
            },
            f,
            ensure_ascii=False,
            indent=2,
        )

    # ---------- 总览图 ----------
    cols = 5
    rows = (len(names) + cols - 1) // cols
    tw, th, box, label_h, gap, pad = 236, 276, 196, 52, 14, 26
    W = pad * 2 + cols * tw + (cols - 1) * gap
    H = pad * 2 + 86 + rows * (th + gap) - gap
    sheet = Image.new("RGB", (W, H), "#e9ecf1")
    d = ImageDraw.Draw(sheet)
    f_title = font(34, True)
    f_sub = font(17, False)
    f_name = font(17, True)
    f_meta = font(13, False)
    d.text((pad, pad - 4), "豆奶 2.5D 骨架 · 全套切件贴图", font=f_title, fill="#20242c")
    d.text((pad, pad + 46), f"共 {len(names)} 张透明底 RGBA 切件 · 512×512 坐标系 · 与 pet_rig.svg 内嵌贴图逐像素一致 · 原尺寸导出", font=f_sub, fill="#5b6472")

    for i, n in enumerate(names):
        r, c = divmod(i, cols)
        x0 = pad + c * (tw + gap)
        y0 = pad + 86 + r * (th + gap)
        d.rounded_rectangle([x0, y0, x0 + tw, y0 + th], 16, fill="#f7f8fb", outline="#d5d9e2", width=1)
        # 棋盘格底衬托透明区域
        bx, by = x0 + (tw - box) // 2, y0 + 16
        d.rounded_rectangle([bx, by, bx + box, by + box], 10, fill="#eef1f5", outline="#dfe3ea", width=1)
        for gy in range(by + 2, by + box - 2, 14):
            for gx in range(bx + 2, bx + box - 2, 14):
                if ((gx - bx) // 14 + (gy - by) // 14) % 2 == 0:
                    d.rectangle([gx, gy, min(gx + 13, bx + box - 2), min(gy + 13, by + box - 2)], fill="#e4e8ee")
        im = parts[n]["img"].convert("RGBA")
        sc = min((box - 16) / im.width, (box - 16) / im.height, 2.0)
        im2 = im.resize((max(1, round(im.width * sc)), max(1, round(im.height * sc))), Image.LANCZOS)
        px_, py_ = bx + (box - im2.width) // 2, by + (box - im2.height) // 2
        sheet.paste(im2, (px_, py_), im2)
        cn, en = LABELS.get(n, (n, n))
        d.text((x0 + tw // 2, y0 + 16 + box + 8), f"{cn}  {en}", font=f_name, fill="#20242c", anchor="ma")
        p = parts[n]
        d.text((x0 + tw // 2, y0 + 16 + box + 32), f"{p['w']}×{p['h']} px  @({p['x']},{p['y']})", font=f_meta, fill="#6a7381", anchor="ma")

    sheet.save(os.path.join(OUT_DIR, "sheet_parts.png"))
    print(f"exported {len(names)} parts -> {PARTS_DIR}")
    print(f"sheet -> {os.path.join(OUT_DIR, 'sheet_parts.png')} ({W}x{H})")

    # ---------- 头像裁剪图（供 PetAvatar 等轻量头像位复用，替代内联整张 178KB 骨架 SVG） ----------
    src_head = os.path.join(OUT_DIR, "source", "idle.png")
    if os.path.exists(src_head):
        avatar_dir = os.path.join(OUT_DIR, "source")
        os.makedirs(avatar_dir, exist_ok=True)
        im0 = Image.open(src_head).convert("RGBA")
        # 以脸部中心 (250,190) 裁 300×300 方形（含头顶发丝与下巴），再缩到 128×128
        cx, cy, half = 250, 190, 150
        box = (max(0, cx - half), max(0, cy - half), min(im0.width, cx + half), min(im0.height, cy + half))
        av = im0.crop(box).resize((128, 128), Image.LANCZOS)
        av_path = os.path.join(avatar_dir, "head_avatar.webp")
        av.save(av_path, format="WEBP", quality=88, method=6)
        print(f"avatar -> {av_path} ({os.path.getsize(av_path) / 1024:.1f} KB)")


if __name__ == "__main__":
    main()