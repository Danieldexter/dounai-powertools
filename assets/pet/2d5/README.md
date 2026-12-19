# 豆奶 2.5D 全套贴图

这里是舞台桌宠当前使用的 **2.5D 贴图骨架** 完整素材包；旧的 3D 姿态 PNG（run/walk/sleep/blush/...）与旧版矢量桌宠素材已全部删除，避免回滚到旧素材。

## 目录

| 路径 | 说明 |
| --- | --- |
| `parts/*.png` | 13 张透明底 RGBA 切件（512×512 坐标系原尺寸），与 `../svg/pet_rig.svg` 内嵌的 base64 贴图逐像素一致 |
| `parts/manifest.json` | 每张切件在 512 画布里的 `x/y/w/h` 与文件名 |
| `sheet_parts.png` | 13 张切件总览（名称、尺寸、画布坐标） |
| `sheet_poses.png` | 13 个动作姿态总览（idle / walk / run / skid / wake / think / thumb / work / blush / shy / pout / panic / drag） |
| `sheet_expressions.png` | 9 种情绪 × 睁眼/半闭/闭眼组合总览（含 `blush` 闭眼弯弧笑眼与 `shy` 害羞脸红） |
| `source/idle.png` | 原始正面全身底图（切头部、五官、手臂用；战报卡也引用它） |
| `source/armless.png` | 对齐后的无臂干净躯干/腿底图（切躯干、双腿用，杜绝残臂与白缝） |
| `source/head_avatar.webp` | 128×128 头部头像裁剪（由 `export_pet_2d5.py` 生成，供面板 / 托盘等轻量头像位复用） |

## 切件清单（13 张）

| 名称 | 中文 | 画布位置 x,y | 尺寸 w×h |
| --- | --- | --- | --- |
| `torso` | 躯干 | 186, 286 | 156×156 |
| `head_base` | 头部底板 | 124, 50 | 274×255 |
| `arm_l` | 左臂（含 14px 肩帽） | 157, 293 | 65×119 |
| `arm_r` | 右臂（含 14px 肩帽） | 307, 293 | 64×119 |
| `leg_l` | 左腿 | 188, 412 | 75×71 |
| `leg_r` | 右腿 | 263, 412 | 77×73 |
| `eye_l` | 左眼（已剔除粘连刘海） | 165, 192 | 59×50 |
| `eye_r` | 右眼 | 268, 188 | 73×50 |
| `brow_l` | 左眉 | 169, 165 | 50×19 |
| `brow_r` | 右眉（上缘已补齐） | 268, 163 | 75×22 |
| `mouth_neutral` | 原始嘴型 | 225, 248 | 43×27 |
| `lid_patch_l` | 左眼睑补片 | 152, 180 | 84×68 |
| `lid_patch_r` | 右眼睑补片 | 258, 176 | 96×70 |

## 重新生成

```powershell
python assets/pet/svg/build_pet_rig3d.py   # 重新内嵌生成 assets/pet/svg/pet_rig.svg
python assets/pet/svg/export_pet_2d5.py    # 重新导出 parts/、manifest.json、sheet_parts.png 与 source/head_avatar.webp
```

> 运行环境需 Python 3 + numpy、opencv-python、Pillow。
> 运行时形态/表情由 `pet_rig.svg` 内嵌切件 + 矢量嘴型/眼睑/情绪标点合成；动作骨架姿态由 `src/pet/rigPose.ts` 的 CSS 变量驱动。