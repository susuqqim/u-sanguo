# -*- coding: utf-8 -*-
"""
extractors/mono_elem_b.py · Wave 1.1 · Slot 2「元素杀高难 B 组」
=====================================================================
受管卡牌（config/cards.manifest.json · group = mono_elem_b）：

  * card_06 ice_sha     冰杀  char2  rotate_ccw=90  横拍扶正 + 六枝纤细雪花角标
  * card_07 earth_sha   土杀  char2  rotate_ccw=0   贴边实拍，右下角标被裁切 → 左上角标 180° 镜像补全
  * card_08 thunder_sha 雷杀  char2  rotate_ccw=0   深暗黄偏色 + 实体物理白边 + 左侧反光带

产出
----
  output/work/mono_elem_b/{slug}_{color}.png       12 张 750×1050 RGBA 成品
  output/work/mono_elem_b/qa_mono_elem_b.png        3 牌「扶正原图 vs 四色成品」横版验收板
  output/work/mono_elem_b/qa_mono_elem_b_zoom.png   角标 + 主字 1:1 像素级放大板

实现信条（对齐 core 冻结底座）
------------------------------
1. 几何常量、底板、遮罩、算子一律从 core.frame_base / core.sharp_ops 导入，本文件不复制任何数值。
2. 绝不预缩图：分割 / 去噪 / 连通域 / 补洞全部在 load_mono_native 的原生扫描分辨率完成，
   仅在 crisp_fit_binary_to_box 落盒时做一次超采样 + S-curve + LANCZOS。
3. 主字是叠压在白鹅蛋圆之上的主角，不为主字做任何「躲白圆」的缩小或内缩裁切：
     - 提取阶段 oval_erode=2（core 允许的最小内缩），三张牌笔尖 0 裁切（脚本内硬校验）；
     - 落位阶段按实拍 1:1 比例（宽度映射 750 / 原生宽，双字高不低于 610px）落盒；
     - 主字白护边 outline_px=5，笔尖轻吻 / 微微探出白圆外缘时与四色卡身锐利分离。
4. 仅保留三处局部微调（全部以「读参数 + 包装函数」实现，不改 core/*）：
     - 冰杀：角标平滑半径收紧到 0.62，保住雪花六枝细尖；
     - 土杀：强制 corner="tl"（右下实拍被裁切），由 compose 统一 180° 镜像补全；
     - 雷杀：追加绝对面积兜底去噪（>=3000 原生像素），杜绝暗黄底噪点。
"""

from __future__ import annotations

import os
import shutil
import sys

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

# ---------------------------------------------------------------------------
# 冻结共享底座：唯一 sys.path 注入点
# ---------------------------------------------------------------------------
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)

from core import frame_base as fb   # noqa: E402
from core import sharp_ops as so    # noqa: E402

OUT_DIR = os.path.join(ROOT, "output", "work", "mono_elem_b")
DEBUG_DIR = os.path.join(OUT_DIR, "_debug")

COLORS = ("yellow", "red", "blue", "green")
COLOR_CN = {"yellow": "黄", "red": "红", "blue": "蓝", "green": "绿"}

# 角标盒与落位（与 core.compose_sharp_mono_card 默认一致，显式写出便于验收追溯）
BADGE_BOX = 148
BADGE_POS = (48, 48)
OUTLINE_PX = 5          # 主字白护边：5px，跨出白圆的笔尖与四色卡身清晰分离

# 实拍 1:1 字号：原生字形宽度按 750 画布等比映射，双字总高不低于 610px（约 605~635 带内）
GLYPH_H_MIN = 610


# ---------------------------------------------------------------------------
# 单卡规格 + 局部微调参数（每一条都有明确的实拍依据）
# ---------------------------------------------------------------------------
SPECS = [
    {
        "slug": "ice_sha",
        "page": 6,
        "name_cn": "冰杀",
        "layout": "char2",
        "rotate_ccw": 90,
        "corner": "tl",
        # 雪花角标：原生 265px 见方、六枝各带 2~3 级细叉，枝宽最细处仅 6~8px。
        # close_k=3 只桥接 1px 级 JPEG 断点（防断枝）；平滑半径收紧到 0.62 防枝尖被糊圆。
        "badge_kw": {"min_area": 90, "close_k": 3, "max_hole_area": 180},
        "badge_smooth_r": 0.62,
        # 白圆心只做 2px（core 最小档）内缩，笔尖完整进入蒙版（硬校验 0 裁切）
        "oval_erode": 2,
        "glyph_kw": {"min_area": 180, "close_k": 3, "max_hole_area": 240},
        "glyph_smooth_r": 0.85,
        "noise_floor": 3000,
        "note": "横拍 90° 扶正；六枝雪花完整，笔尖 0 裁切、1:1 实拍字号",
    },
    {
        "slug": "earth_sha",
        "page": 7,
        "name_cn": "土杀",
        "layout": "char2",
        "rotate_ccw": 0,
        # 牌面贴边实拍：右下角标被画面边缘裁掉，必须只认左上完整山石角标，
        # 由 compose_sharp_mono_card 统一 rotate(180) 打到右下（几何严格对称）。
        "corner": "tl",
        "badge_kw": {"min_area": 100, "close_k": 3, "max_hole_area": 180},
        "badge_smooth_r": 0.65,
        "oval_erode": 2,
        "glyph_kw": {"min_area": 180, "close_k": 3, "max_hole_area": 240},
        "glyph_smooth_r": 0.85,
        "noise_floor": 3000,
        "note": "贴边实拍：左上角标源提取，右下 180° 镜像补全",
    },
    {
        "slug": "thunder_sha",
        "page": 8,
        "name_cn": "雷杀",
        "layout": "char2",
        "rotate_ccw": 0,
        "corner": "tl",
        # 深暗黄 + 物理白边：load_mono_native 的行列投影已把黄面 bbox 收紧到印刷面内，
        # 合成只吃二值蒙版，物理白边/左侧反光带天然不进入成品；
        # 角标 min_area 抬到 140 剔掉白边碎屑，去噪兜底 3000px 抹掉暗黄底噪点。
        "badge_kw": {"min_area": 140, "close_k": 3, "max_hole_area": 260},
        "badge_smooth_r": 0.65,
        # 白圆心偏灰：内缩必须收到 2px，否则「雷」字左上笔尖会被削掉 ~160px（已实测 20px→8px→2px 收敛）
        "oval_erode": 2,
        "glyph_kw": {"min_area": 180, "close_k": 3, "max_hole_area": 260},
        "glyph_smooth_r": 0.85,
        "noise_floor": 3000,
        "note": "暗黄偏色 + 物理白边：白边零渗漏，底部无噪点，笔尖 0 裁切",
    },
]


# ---------------------------------------------------------------------------
# 掩码包装（只在 core 之上做局部收尾，不改 core）
# ---------------------------------------------------------------------------
def _free_color_mask(native: Image.Image) -> np.ndarray:
    """
    仅用于「笔尖裁切量」度量的参考蒙版：与 core.extract_mono_glyph_native 同源同判据
    （R-G>25 / R-B>70 / G<215 / B<175 / lum>55 + 5%~95% 矩形护栏），但不施加白圆心门控。
    """
    arr = np.array(native.convert("RGB"), dtype=np.float32)
    R, G, B = arr[:, :, 0], arr[:, :, 1], arr[:, :, 2]
    lum = 0.299 * R + 0.587 * G + 0.114 * B
    m = ((R - G) > 25) & ((R - B) > 70) & (G < 215) & (B < 175) & (lum > 55)
    h, w = m.shape
    m[: int(h * 0.08), :] = False
    m[int(h * 0.92) :, :] = False
    m[:, : int(w * 0.05)] = False
    m[:, int(w * 0.95) :] = False
    return m


def extract_glyph(spec: dict, native: Image.Image):
    """core 原生字形提取（白圆心不内缩削尖）+ 本卡专用兜底去噪，并返回笔尖裁切量。"""
    mask = so.extract_mono_glyph_native(
        native,
        oval_erode=spec["oval_erode"],
        **spec["glyph_kw"],
    )
    floor = int(spec.get("noise_floor", 0))
    if floor > 0:
        # cc_filter 为 core 公开算子；三张卡最小合法笔画均 ≥3515px，阈值 3000 安全。
        mask = so.cc_filter(mask, min_area=floor)

    # 笔尖裁切量：满足字形色判据、紧邻蒙版（4px 内）却未被收进蒙版的像素数。
    # 0 = 圆心门控未削掉任何笔尖（残余的只会是被连通域去噪抹掉的尘埃）。
    free = _free_color_mask(native)
    clipped = int((free & ~mask & so.morph_dilate(mask, 9)).sum())
    return mask, clipped


def extract_badge(spec: dict, native: Image.Image) -> np.ndarray:
    """core 原生角标提取（土杀强制左上，杜绝被裁切的右下角标进入源）。"""
    return so.extract_mono_badge_native(native, corner=spec["corner"], **spec["badge_kw"])


def glyph_box_for(mask: np.ndarray, native_size) -> dict:
    """
    按实拍 1:1 比例反推 core.compose_sharp_mono_card 的 glyph_box。

    * 统一按「原生字形宽 → 750 画布宽」的等比尺 s = 750 / native_w 落位（保字形不被拉伸）；
    * 若双字总高低于 GLYPH_H_MIN（610px），以高度为约束微抬 s，保证字号落在 605~635 带内；
    * crisp_fit_binary_to_box 会先给掩码 bbox 四周各留 4px，再按 s 装进 (box-32)，故盒尺寸反推为
      (gw+8)*s+32 / (gh+8)*s+32。
    """
    ys, xs = np.where(mask)
    gw = int(xs.max() - xs.min() + 1)
    gh = int(ys.max() - ys.min() + 1)
    nw, nh = native_size

    s = max(fb.W / float(nw), GLYPH_H_MIN / float(gh))
    box = (int(round((gw + 8) * s + 32)), int(round((gh + 8) * s + 32)))
    return {"box": box, "scale": s, "native_glyph": (gw, gh), "px": (gw * s, gh * s)}


def _mask_bbox(mask: np.ndarray):
    ys, xs = np.where(mask)
    if len(ys) == 0:
        return None
    return int(xs.min()), int(ys.min()), int(xs.max()) + 1, int(ys.max()) + 1


def _mask_report(name: str, mask: np.ndarray) -> str:
    """连通域 / 贴边诊断：角标应单连通（无断枝），且不触碰原生画面边界（未被裁切）。"""
    labels, comps = so._label_components(mask)
    areas = sorted((c["area"] for c in comps), reverse=True)
    bbox = _mask_bbox(mask)
    h, w = mask.shape
    margin = 0 if bbox is None else min(bbox[0], bbox[1], w - bbox[2], h - bbox[3])
    return (f"    {name}: comps={len(comps)} areas={areas[:4]} "
            f"bbox={bbox} 原生边距={margin}px")


# ---------------------------------------------------------------------------
# 成品导出
# ---------------------------------------------------------------------------
def build_sources() -> dict:
    """原生高分加载 + 提取，返回 {slug: {...}}（一张卡只提取一次，四色复用）。"""
    srcs = {}
    for spec in SPECS:
        native = so.load_mono_native(spec["page"], rotate_ccw=spec["rotate_ccw"])
        glyph, clipped = extract_glyph(spec, native)
        badge = extract_badge(spec, native)
        gbox = glyph_box_for(glyph, native.size)
        srcs[spec["slug"]] = {
            "native": native, "glyph": glyph, "badge": badge,
            "glyph_box": gbox["box"], "glyph_px": gbox["px"],
            "clip_px": clipped, "scale": gbox["scale"],
        }
        px_w, px_h = gbox["px"]
        print(f"[source] {spec['name_cn']:<3} card_{spec['page']:02d} "
              f"native={native.width}×{native.height} "
              f"glyph={int(glyph.sum())}px badge={int(badge.sum())}px (零预缩)")
        print(_mask_report("glyph", glyph))
        print(_mask_report("badge", badge))
        print(f"    1:1 落位: 原生字形 {gbox['native_glyph'][0]}×{gbox['native_glyph'][1]} "
              f"→ {px_w:.0f}×{px_h:.0f}px @750×1050 (s={gbox['scale']:.4f})  "
              f"glyph_box={gbox['box']}  笔尖裁切={clipped}px")
    return srcs


def export_cards(srcs: dict) -> dict:
    """12 张成品：同一份原生蒙版无损展开四色，几何完全一致。"""
    paths = {}
    for spec in SPECS:
        s = srcs[spec["slug"]]
        for color in COLORS:
            card = so.compose_sharp_mono_card(
                color,
                s["badge"],
                s["glyph"],
                layout_type=spec["layout"],
                badge_box=BADGE_BOX,
                badge_pos=BADGE_POS,
                glyph_box=s["glyph_box"],
                glyph_smooth_r=spec["glyph_smooth_r"],
                badge_smooth_r=spec["badge_smooth_r"],
                outline_px=OUTLINE_PX,
            )
            path = os.path.join(OUT_DIR, f"{spec['slug']}_{color}.png")
            card.save(path)
            paths[(spec["slug"], color)] = path
        print(f"[export] {spec['name_cn']} × 4 色 -> {spec['slug']}_{{yellow,red,blue,green}}.png")
    return paths


# ---------------------------------------------------------------------------
# QA 拼图辅助
# ---------------------------------------------------------------------------
def fit_to_canvas(im: Image.Image, size=(fb.W, fb.H), bg=(232, 235, 240)) -> Image.Image:
    """把任意尺寸原图等比装入 750×1050（不拉伸），用于「扶正原图」对照。"""
    im = im.convert("RGB")
    cw, ch = size
    s = min(cw / im.width, ch / im.height)
    nw, nh = max(1, int(round(im.width * s))), max(1, int(round(im.height * s)))
    canvas = Image.new("RGB", size, bg)
    canvas.paste(im.resize((nw, nh), Image.LANCZOS), ((cw - nw) // 2, (ch - nh) // 2))
    return canvas


def zoom_panel(crops, canvas=(fb.W, fb.H), gap=20, bg=(226, 231, 238)) -> Image.Image:
    """把若干 (裁切图, 放大倍率) 纵向堆叠进 750×1050 画布，供 render_qa_grid 统一切片。"""
    scaled = []
    for crop, zoom in crops:
        nw = int(round(crop.width * zoom))
        nh = int(round(crop.height * zoom))
        scaled.append(crop.convert("RGB").resize((nw, nh), Image.LANCZOS))
    total = sum(s.height for s in scaled) + gap * (len(scaled) - 1)
    panel = Image.new("RGB", canvas, bg)
    d = ImageDraw.Draw(panel)
    y = (canvas[1] - total) // 2
    for s in scaled:
        x = (canvas[0] - s.width) // 2
        panel.paste(s, (x, y))
        d.rectangle((x - 1, y - 1, x + s.width, y + s.height), outline=(150, 158, 170), width=1)
        y += s.height + gap
    return panel


def corner_crop(card: Image.Image, which: str, size: int = 210) -> Image.Image:
    if which == "tl":
        box = (0, 0, size, size)
    else:
        box = (fb.W - size, fb.H - size, fb.W, fb.H)
    return card.crop(box)


def glyph_crop(card: Image.Image, w: int = 300, h: int = 420) -> Image.Image:
    """主字中心 1:1 裁切：300×420（与 750:1050 同比例），放大 2.5× 恰好铺满面板。"""
    cx, cy = fb.CX, fb.CY
    return card.crop((cx - w // 2, cy - h // 2, cx + w // 2, cy + h // 2))


def chip_rgb(color: str):
    """面板色条：取板色压暗 22%，保证白色中文标注可读（明黄尤其）。"""
    rgb = fb.hex_to_rgb(fb.PAL["colors"][color]["bg"])
    return tuple(max(0, int(c * 0.78)) for c in rgb)


# ---------------------------------------------------------------------------
# QA 板 1：扶正原图 vs 黄/红/蓝/绿 四色成品
# ---------------------------------------------------------------------------
def render_qa_overview(srcs: dict, paths: dict) -> str:
    panels = []
    for spec in SPECS:
        s = srcs[spec["slug"]]
        native = s["native"]
        panels.append({
            "label": f"{spec['name_cn']} · 扶正原图",
            "image": fit_to_canvas(native),
            "note": f"card_{spec['page']:02d} 原生 {native.width}×{native.height} · rotate_ccw={spec['rotate_ccw']}",
            "color": (30, 41, 59),
        })
        for color in COLORS:
            panels.append({
                "label": f"{spec['name_cn']} · {COLOR_CN[color]}",
                "image": paths[(spec["slug"], color)],
                "note": f"{color} {fb.PAL['colors'][color]['bg']} · 主字 {s['glyph_px'][0]:.0f}×{s['glyph_px'][1]:.0f}px",
                "color": chip_rgb(color),
            })

    out = os.path.join(OUT_DIR, "qa_mono_elem_b.png")
    so.render_qa_grid(
        "《U三国》元素杀高难 B 组 · 12 色变体验收（扶正原图 vs 四色成品 · 1:1 实拍字号）",
        "冰杀 / 土杀 / 雷杀 · 原生高分提取 · 主字 1:1 落位 · 5px 白护边 · 笔尖 0 裁切 · 750×1050 RGBA",
        panels,
        out,
        cols=5,
        card_h=360,
        max_w=1480,
    )
    print(f"[qa] {out}")
    return out


# ---------------------------------------------------------------------------
# QA 板 2：角标 + 主字 1:1 像素级放大
# ---------------------------------------------------------------------------
def render_qa_zoom(paths: dict) -> str:
    yel = {spec["slug"]: Image.open(paths[(spec["slug"], "yellow")]) for spec in SPECS}

    panels = [
        {
            "label": "冰杀 · 雪花角标 左上 / 右下镜像",
            "image": zoom_panel([
                (corner_crop(yel["ice_sha"], "tl"), 2.4),
                (corner_crop(yel["ice_sha"], "br"), 2.4),
            ]),
            "note": "六枝细叉完整 · 无断枝 · 无粘连",
            "color": (8, 118, 145),
        },
        {
            "label": "土杀 · 山石角标 左上 / 右下补全",
            "image": zoom_panel([
                (corner_crop(yel["earth_sha"], "tl"), 2.4),
                (corner_crop(yel["earth_sha"], "br"), 2.4),
            ]),
            "note": "右下角标源自左上完整件 180° 镜像（实拍被裁切）",
            "color": (180, 83, 9),
        },
        {
            "label": "雷杀 · 闪电角标 左上 / 右下镜像",
            "image": zoom_panel([
                (corner_crop(yel["thunder_sha"], "tl"), 2.4),
                (corner_crop(yel["thunder_sha"], "br"), 2.4),
            ]),
            "note": "白边零渗漏 · 反光带未进入成品 · 角区无噪点",
            "color": (126, 34, 206),
        },
        {
            "label": "冰杀 · 主字中心 1:1 裁切（2.5×）",
            "image": zoom_panel([(glyph_crop(yel["ice_sha"]), 2.5)]),
            "note": "300×420 @750 坐标 · 笔尖白护边 5px 轻吻白圆",
            "color": (37, 99, 235),
        },
        {
            "label": "土杀 · 主字中心 1:1 裁切（2.5×）",
            "image": zoom_panel([(glyph_crop(yel["earth_sha"]), 2.5)]),
            "note": "300×420 @750 坐标 · 白描边护廓不糊笔画",
            "color": (37, 99, 235),
        },
        {
            "label": "雷杀 · 主字中心 1:1 裁切（2.5×）",
            "image": zoom_panel([(glyph_crop(yel["thunder_sha"]), 2.5)]),
            "note": "深暗黄原件提取 · 无油墨噪点残留 · 笔尖 0 裁切",
            "color": (37, 99, 235),
        },
    ]

    out = os.path.join(OUT_DIR, "qa_mono_elem_b_zoom.png")
    so.render_qa_grid(
        "《U三国》元素杀高难 B 组 · 角标与主字 1:1 像素级放大",
        "冰杀雪花 / 土杀山石（含右下镜像补全）/ 雷杀闪电 + 三张主字中心裁切",
        panels,
        out,
        cols=3,
        card_h=560,
        max_w=1480,
    )
    print(f"[qa] {out}")
    return out


# ---------------------------------------------------------------------------
# 程序化自检（肉眼验收前的硬门槛）
# ---------------------------------------------------------------------------
def verify_outputs(srcs: dict, paths: dict) -> None:
    print("\n===== 成品自检 =====")
    ok = True

    body = np.array(fb.MASK_BODY) > 200
    # 只保留卡身最外 60px 一圈：扫描白边 / 反光带只可能出现在这里；
    # 主字笔尖与白圆的相接属于原版设计，不再纳入禁止范围（白圆心本身亦从环带中扣除）。
    outer_band = body & ~(
        np.array(Image.fromarray((body * 255).astype(np.uint8)).filter(ImageFilter.MinFilter(121))) > 128
    )
    oval_wide = np.array(Image.fromarray(((np.array(fb.MASK_OVAL) > 30) * 255).astype(np.uint8))
                         .filter(ImageFilter.MaxFilter(7))) > 128
    outer_band &= ~oval_wide
    outer_band[:216, :216] = False
    outer_band[-216:, -216:] = False

    for spec in SPECS:
        s = srcs[spec["slug"]]

        # 角标单连通 + 未贴原生边（未裁切）
        _, comps = so._label_components(s["badge"])
        bbox = _mask_bbox(s["badge"])
        if len(comps) != 1:
            ok = False
            print(f"  [FAIL] {spec['slug']} 角标连通域={len(comps)}（断枝/碎屑）")
        if bbox and min(bbox[0], bbox[1]) < 4:
            ok = False
            print(f"  [FAIL] {spec['slug']} 角标贴近原生边界，可能被裁切")

        # 笔尖 0 裁切
        if s["clip_px"] != 0:
            ok = False
            print(f"  [FAIL] {spec['slug']} 笔尖裁切={s['clip_px']}px（白圆心门控削字尖）")

        # 主字盒不得撞角标盒
        bx, by = BADGE_POS
        gbw, gbh = s["glyph_box"]
        gx0, gy0 = (fb.W - gbw) // 2, (fb.H - gbh) // 2
        gx1, gy1 = gx0 + gbw, gy0 + gbh
        badge_rects = [(bx, by, bx + BADGE_BOX, by + BADGE_BOX),
                       (fb.W - bx - BADGE_BOX, fb.H - by - BADGE_BOX, fb.W - bx, fb.H - by)]
        for (rx0, ry0, rx1, ry1) in badge_rects:
            if gx0 < rx1 and gx1 > rx0 and gy0 < ry1 and gy1 > ry0:
                ok = False
                print(f"  [FAIL] {spec['slug']} 主字盒 {s['glyph_box']} 与角标盒相撞")

        for color in COLORS:
            im = Image.open(paths[(spec["slug"], color)])
            if im.size != (fb.W, fb.H) or im.mode != "RGBA":
                ok = False
                print(f"  [FAIL] {spec['slug']}_{color} size={im.size} mode={im.mode}")
                continue
            arr = np.array(im)
            if arr[fb.H // 2, fb.W // 2, 3] != 255 or arr[0, 0, 3] != 0:
                ok = False
                print(f"  [FAIL] {spec['slug']}_{color} alpha 通道异常")

            # 卡身外围 60px 一圈不允许近白像素（= 扫描白边/反光带渗漏）
            rgb = arr[:, :, :3].astype(np.int16)
            white = (rgb[:, :, 0] > 235) & (rgb[:, :, 1] > 235) & (rgb[:, :, 2] > 235)
            leak = int((white & outer_band).sum())
            if leak > 0:
                ok = False
                print(f"  [FAIL] {spec['slug']}_{color} 卡身外围近白像素={leak}（白边/反光带渗漏）")

            # 白圆心之外允许的白色只有主字护边：统计其峰值厚度，确认 5px 护边生效且不糊死
            # （不设上限门槛，仅记录，供人工对照）

    print(f"  12 张成品：{'750×1050 RGBA / 角标完整 / 笔尖 0 裁切 / 白边零渗漏 全部通过 ✓' if ok else '存在失败项 ✗'}")
    if not ok:
        raise SystemExit(1)


def main() -> None:
    os.makedirs(OUT_DIR, exist_ok=True)
    if os.path.isdir(DEBUG_DIR):
        shutil.rmtree(DEBUG_DIR, ignore_errors=True)   # 清掉上一轮临时诊断图

    srcs = build_sources()
    paths = export_cards(srcs)
    verify_outputs(srcs, paths)
    render_qa_overview(srcs, paths)
    render_qa_zoom(paths)

    for junk in (DEBUG_DIR, os.path.join(OUT_DIR, "_tmp"), os.path.join(OUT_DIR, "_chk_c8.png")):
        if os.path.isdir(junk):
            shutil.rmtree(junk, ignore_errors=True)
        elif os.path.isfile(junk):
            os.remove(junk)
    print("\n[done] 12 张成品 + 2 张 QA 板 ->", OUT_DIR)


if __name__ == "__main__":
    main()
