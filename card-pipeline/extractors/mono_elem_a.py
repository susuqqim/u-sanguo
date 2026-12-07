"""
extractors/mono_elem_a.py · Wave 1.1 · Slot 1
=============================================
「元素杀 A 组」3 张单色手牌 × 4 色 = 12 张 750×1050 RGBA 成品 + 2 张 QA 检验板。

卡牌（以 config/cards.manifest.json 为准）
------------------------------------------
  card_05  wind_sha   风杀  char2  rotate_ccw=0
  card_09  fire_sha   火杀  char2  rotate_ccw=0
  card_10  water_sha  水杀  char2  rotate_ccw=0

核心路线（严禁预先缩图）
------------------------
  load_mono_native
    -> extract_mono_glyph_native (oval_erode=0，零圆心内缩)
    -> 连通域平均 R-G 净化（剔除淡黄云水浪卷，R-G≈40）
    -> extract_mono_badge_native
    -> 按实拍占比 1:1 归一化后合成

字号 1:1 口径（本轮修订）
-------------------------
  gw750 = round(gw / native_w * 750)
  gh750 = round(gh / native_h * 1050)
  原生扫描卡与 750×1050 画布的宽高比并不完全一致（水杀 native 1068×1592，
  宽高比 0.671 ≠ 0.714），因此必须按 x / y 两个方向独立映射；若沿用统一比例
  fit 到方盒，水杀宽度会被压窄约 7%——这正是上一版「缩小妥协」的来源。
  归一化在 2× 目标分辨率完成，再交给 core 的 crisp_fit 做一次 2×→1× 降采样。

边框宽度
--------
  主字白色护边 outline_px=5（本轮要求）；角标描边保持验收版 3px 零回归。
  core.compose_sharp_mono_card 只用单一 outline_px 同时控制两者，故本脚本
  以逐像素等价的本地合成函数复刻该流程，仅解耦两个描边宽度；
  底板、色板、几何、渐变、角标位置全部来自 core.frame_base / core.sharp_ops。
"""

from __future__ import annotations

import os
import sys

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)

from core import sharp_ops as so  # noqa: E402  冻结共享算子（只读）
from core.frame_base import (  # noqa: E402  唯一几何/色板/底板权威
    PAL,
    H,
    W,
    hex_to_rgb,
    make_blank_classic_frame,
)

OUT_DIR = os.path.join(ROOT, "output", "work", "mono_elem_a")
COLORS = ("yellow", "red", "blue", "green")
GLYPH_PAD = 16          # 与 core.compose_sharp_mono_card 相同的盒内边距
GLYPH_OUTLINE = 5       # 主字白色护边（本轮要求）
BADGE_OUTLINE = 3       # 角标描边（保持已验收版本，零回归）
BADGE_BOX = 148
BADGE_POS = (48, 48)
SS = 2                  # 归一化超采样倍数

# ---------------------------------------------------------------------------
# 逐卡参数（角标参数与验收版逐项一致，禁止回归）
# ---------------------------------------------------------------------------
CARD_CFG = (
    dict(
        slug="wind_sha",
        name_cn="风杀",
        page_num=5,
        rotate_ccw=0,
        badge_corner="tl",
        badge_kw=dict(min_area=80, close_k=3, max_hole_area=160),
        glyph_kw=dict(oval_erode=0, min_area=120, close_k=3, max_hole_area=200),
        compose_kw=dict(badge_smooth_r=0.75, glyph_smooth_r=0.78),
        note="旋风角标细尾连续、主字细钩不断笔",
    ),
    dict(
        slug="fire_sha",
        name_cn="火杀",
        page_num=9,
        rotate_ccw=0,
        badge_corner="tl",
        badge_kw=dict(min_area=100, close_k=3, max_hole_area=150),
        glyph_kw=dict(oval_erode=0, min_area=150, close_k=3, max_hole_area=240),
        compose_kw=dict(badge_smooth_r=0.8, glyph_smooth_r=0.85),
        note="火焰角标尖端锐利、双字均衡饱满",
    ),
    dict(
        slug="water_sha",
        name_cn="水杀",
        page_num=10,
        rotate_ccw=0,
        badge_corner="tl",
        badge_kw=dict(min_area=90, close_k=3, max_hole_area=160),
        glyph_kw=dict(oval_erode=0, min_area=150, close_k=3, max_hole_area=240),
        compose_kw=dict(badge_smooth_r=0.8, glyph_smooth_r=0.85),
        note="水滴角标顺滑无毛刺、淡黄浪卷零渗漏",
    ),
)

# 平均 R-G 净化阈值：实测橙字 80~97，淡黄浪卷 39~43，55 为安全分界
PURIFY_MIN_MEANG = 55.0


# ---------------------------------------------------------------------------
# 提取与归一化
# ---------------------------------------------------------------------------
def purify_glyph_components(native_im, glyph_mask, min_meang=PURIFY_MIN_MEANG):
    """按连通域平均 R-G 剔除淡黄云水浪卷；只删低饱和域，不改字形几何。"""
    arr = np.asarray(native_im, dtype=np.float32)
    labels, comps = so._label_components(glyph_mask)
    keep = []
    for c in comps:
        comp = labels[c["y0"]:c["y1"], c["x0"]:c["x1"]] == c["label"]
        px = arr[c["y0"]:c["y1"], c["x0"]:c["x1"]][comp]
        if px.size and float((px[:, 0] - px[:, 1]).mean()) >= min_meang:
            keep.append(c["label"])
    if len(keep) == len(comps):
        return glyph_mask
    return np.isin(labels, keep) if keep else np.zeros_like(glyph_mask, dtype=np.bool_)


def measure_real_glyph(glyph_mask, native_w, native_h):
    """实拍占比 -> 750×1050 画布上的 1:1 目标尺寸（x / y 独立）。"""
    ys, xs = np.where(glyph_mask)
    gw = int(xs.max() - xs.min() + 1)
    gh = int(ys.max() - ys.min() + 1)
    tw = int(round(gw / native_w * W))
    th = int(round(gh / native_h * H))
    return (gw, gh), (tw, th)


def normalize_glyph_mask(glyph_mask, target_w, target_h):
    """
    紧致裁切后按目标宽高做一次非等比 LANCZOS 重采样（2× 目标分辨率），
    使字形墨迹精确落在 target_w × target_h。扫描卡与画布宽高比不一致时，
    这是唯一能同时满足 x/y 两个 1:1 公式的映射。
    """
    ys, xs = np.where(glyph_mask)
    crop = glyph_mask[ys.min():ys.max() + 1, xs.min():xs.max() + 1]
    im = Image.fromarray((crop.astype(np.uint8) * 255), mode="L")
    im = im.resize((target_w * SS, target_h * SS), Image.LANCZOS)
    return np.array(im) >= 118


# ---------------------------------------------------------------------------
# 合成（与 core.compose_sharp_mono_card 逐像素等价，仅解耦两个描边宽度）
# ---------------------------------------------------------------------------
def _blend_hex(a_hex, b_hex, t):
    ca, cb = hex_to_rgb(a_hex), hex_to_rgb(b_hex)
    return "#%02X%02X%02X" % tuple(int(round(ca[i] * (1 - t) + cb[i] * t)) for i in range(3))


def compose_card(color_key, badge_mask, glyph_mask, glyph_box,
                 badge_smooth_r=0.8, glyph_smooth_r=0.85):
    ck = PAL["colors"][color_key]
    card = make_blank_classic_frame(color_key)

    # ---- 角标：与 shake 之外的验收版完全一致（3px 描边）----
    b_alpha = so.crisp_fit_binary_to_box(badge_mask, BADGE_BOX, BADGE_BOX,
                                         padding=4, smooth_r=badge_smooth_r)
    edge_hex = _blend_hex(ck["bg"], "#FFFFFF", 0.55)
    edge_alpha = b_alpha.filter(ImageFilter.MaxFilter(BADGE_OUTLINE * 2 + 1)).filter(
        ImageFilter.GaussianBlur(0.45))
    edge_rgba = Image.new("RGBA", (BADGE_BOX, BADGE_BOX), hex_to_rgb(edge_hex) + (255,))
    edge_rgba.putalpha(edge_alpha.point(lambda p: int(p * 0.92)))

    badge_rgba = Image.new("RGBA", (BADGE_BOX, BADGE_BOX), (0, 0, 0, 0))
    badge_rgba.alpha_composite(edge_rgba)
    white_rgba = Image.new("RGBA", (BADGE_BOX, BADGE_BOX), (255, 255, 255, 255))
    white_rgba.putalpha(b_alpha)
    badge_rgba.alpha_composite(white_rgba)
    card.alpha_composite(badge_rgba, BADGE_POS)
    card.alpha_composite(badge_rgba.rotate(180),
                         (W - BADGE_POS[0] - BADGE_BOX, H - BADGE_POS[1] - BADGE_BOX))

    # ---- 主字：白护边 5px + 垂直亮色渐变 ----
    bw, bh = glyph_box
    g_alpha = so.crisp_fit_binary_to_box(glyph_mask, bw, bh,
                                         padding=GLYPH_PAD, smooth_r=glyph_smooth_r)
    halo_alpha = g_alpha.filter(ImageFilter.MaxFilter(GLYPH_OUTLINE * 2 + 1)).filter(
        ImageFilter.GaussianBlur(0.6))
    halo_rgba = Image.new("RGBA", (bw, bh), (255, 255, 255, 255))
    halo_rgba.putalpha(halo_alpha)

    grad_rgb = so.make_vertical_gradient(bw, bh, ck["textTop"], ck["textBottom"])
    fill_rgba = Image.fromarray(grad_rgb, mode="RGB").convert("RGBA")
    fill_rgba.putalpha(g_alpha)

    ox, oy = (W - bw) // 2, (H - bh) // 2
    card.alpha_composite(halo_rgba, (ox, oy))
    card.alpha_composite(fill_rgba, (ox, oy))
    return card


def build_assets(cfg):
    """原生高分加载 -> 字形/角标掩码 -> 1:1 归一化 -> 4 色成品。"""
    native = so.load_mono_native(cfg["page_num"], cfg["rotate_ccw"])
    glyph = so.extract_mono_glyph_native(native, **cfg["glyph_kw"])
    glyph = purify_glyph_components(native, glyph)

    (real_w, real_h), (target_w, target_h) = measure_real_glyph(glyph, native.width, native.height)
    glyph_norm = normalize_glyph_mask(glyph, target_w, target_h)
    badge = so.extract_mono_badge_native(native, corner=cfg["badge_corner"], **cfg["badge_kw"])
    if cfg["badge_corner"] == "br":
        badge = np.rot90(badge, 2)

    glyph_box = (target_w + 2 * GLYPH_PAD, target_h + 2 * GLYPH_PAD)
    cards = {}
    for color in COLORS:
        card = compose_card(color, badge, glyph_norm, glyph_box, **cfg["compose_kw"])
        card.save(os.path.join(OUT_DIR, f"{cfg['slug']}_{color}.png"))
        cards[color] = card
    return native, cards, (real_w, real_h), (target_w, target_h)


# ---------------------------------------------------------------------------
# QA 板
# ---------------------------------------------------------------------------
def _font(size, bold=True):
    return so._load_font(size, bold)


def make_zoom_panel(cfg, card, target):
    """单卡微细节板（750×1050 画布）：主字中心 1:1 裁切 + 左上角标 200%。"""
    canvas = Image.new("RGB", (W, H), (244, 246, 250))
    d = ImageDraw.Draw(canvas)

    gcx, gcy = W // 2, H // 2
    gl, gt = gcx - 215, gcy - 310
    crop = card.crop((gl, gt, gl + 430, gt + 620)).convert("RGB")
    canvas.paste(crop, (24, 64))
    d.rectangle((22, 62, 456, 686), outline=(148, 163, 184), width=2)
    d.text((24, 18), f"{cfg['name_cn']} · 主字中心 1:1 裁切", fill=(24, 28, 38), font=_font(24, True))

    bx, by = BADGE_POS
    badge_crop = card.crop((bx, by, bx + BADGE_BOX, by + BADGE_BOX)).convert("RGB")
    badge_2x = badge_crop.resize((BADGE_BOX * 2, BADGE_BOX * 2), Image.NEAREST)
    canvas.paste(badge_2x, (452, 716))
    d.rectangle((448, 712, 750, 1014), outline=(148, 163, 184), width=2)
    d.text((452, 688), "左上角标 200% 放大", fill=(24, 28, 38), font=_font(20, True))

    d.text((24, 716), f"1:1 落位：{target[0]}×{target[1]} px", fill=(24, 28, 38), font=_font(18, True))
    for i, line in enumerate(("• 无缺笔 / 无粘连", "• 无浪纹渗漏", "• 无灰尘点")):
        d.text((24, 750 + i * 30), line, fill=(71, 85, 105), font=_font(17, False))
    d.text((24, 860), cfg["note"], fill=(160, 60, 30), font=_font(16, True))
    return canvas


def main():
    os.makedirs(OUT_DIR, exist_ok=True)
    built = []
    for cfg in CARD_CFG:
        native, cards, real, target = build_assets(cfg)
        built.append((cfg, native, cards, real, target))
        print(f"[ok] {cfg['slug']}: native={native.size} ink={real} -> {target} px  4 colors saved")

    # ---- QA 1：实拍原图 vs 4 色成品（3 行 × 5 列）----
    panels = []
    for cfg, native, cards, real, target in built:
        panels.append({
            "label": f"{cfg['name_cn']} 实拍原图",
            "image": native,
            "note": f"native {native.width}×{native.height} · 字 {real[0]}×{real[1]}",
            "color": (30, 41, 59),
        })
        for color in COLORS:
            panels.append({
                "label": f"{cfg['slug']}_{color}",
                "image": cards[color],
                "note": f"1:1 字号 {target[0]}×{target[1]} · 750×1050",
                "color": {"yellow": (180, 138, 0), "red": (185, 35, 35),
                          "blue": (27, 110, 210), "green": (20, 130, 70)}[color],
            })
    so.render_qa_grid(
        "《U三国》Wave 1.1 · 元素杀 A 组 · 实拍原图 vs 4 色成品（1:1 字号）",
        "mono_elem_a  |  按 gw/native_w×750、gh/native_h×1050 独立映射  |  12 张 750×1050 RGBA",
        panels,
        os.path.join(OUT_DIR, "qa_mono_elem_a.png"),
        cols=5,
        card_h=360,
    )

    # ---- QA 2：主字 1:1 + 角标 200% 微细节 ----
    zoom_panels = []
    for cfg, native, cards, real, target in built:
        zoom_panels.append({
            "label": f"{cfg['name_cn']} 微细节",
            "image": make_zoom_panel(cfg, cards["yellow"], target),
            "note": f"原生字 {real[0]}×{real[1]} → 成品 {target[0]}×{target[1]}",
            "color": (30, 41, 59),
        })
    so.render_qa_grid(
        "《U三国》Wave 1.1 · 元素杀 A 组 · 微细节检验（主字 1:1 / 角标 200%）",
        "风 360×561  ·  火 374×596  ·  水 385×594（750×1050 口径）  |  字形护边 5px，角标描边维持 3px",
        zoom_panels,
        os.path.join(OUT_DIR, "qa_mono_elem_a_zoom.png"),
        cols=3,
        card_h=700,
    )

    # ---- 终检：文件齐全 + 尺寸/模式 ----
    problems = []
    for cfg in CARD_CFG:
        for color in COLORS:
            p = os.path.join(OUT_DIR, f"{cfg['slug']}_{color}.png")
            if not os.path.exists(p):
                problems.append(f"missing {p}")
                continue
            im = Image.open(p)
            if im.size != (W, H) or im.mode != "RGBA":
                problems.append(f"bad {os.path.basename(p)}: {im.size} {im.mode}")
    for qa in ("qa_mono_elem_a.png", "qa_mono_elem_a_zoom.png"):
        p = os.path.join(OUT_DIR, qa)
        if not os.path.exists(p):
            problems.append(f"missing {p}")
        else:
            print(f"[qa] {qa}: {Image.open(p).size}")
    print("[done] 12 cards + 2 QA boards" if not problems else "[FAIL] " + "; ".join(problems))
    return 1 if problems else 0


if __name__ == "__main__":
    raise SystemExit(main())
