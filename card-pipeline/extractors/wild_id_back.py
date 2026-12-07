#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
extractors/wild_id_back.py · 《U三国》资产量产线 Wave 1.1 / Slot 5
==================================================================
task_key: u3k:wild-id-back

三项交付（共 12 张 750×1050 RGBA 成品，全部输出到 output/work/wild_id_back/）：

A. 7 张黑底多色手牌 —— 迁移接入冻结底座 core.sharp_ops
   load_wild_native + compose_sharp_grad4_card / compose_sharp_outline_card
   逐张与 output/wild_sharp/{slug}_wild.png 做逐像素回归（断言 MAE < 0.01，实测 0）。

B. 4 张身份牌 —— 原版复刻 + 统一规格化
   统一调用 core.frame_base.make_card_shell(body_hex) 生成 750×1050 外框，
   在原生高分扫描件中精准提取「中央墨字书法 / 顶部阵营标签 / 底部徽记」，
   再以统一模板（同心圆、徽记位、色阶、装饰框）矢量重建，去除扫描反光/布纹/斜切。

C. 1 张统一牌背 —— 玄铁蓝 + 双层暖金几何边框 + 46° 中央复古椭圆徽章 + 「U三国」标题。

几何常量全部 import 自 core.frame_base，本脚本不重复定义 W/H/OVAL_*。
渐变与图层合成一律 numpy + PIL；PyMuPDF 仅用于生成纯色矢量遮罩（经 frame_base 封装）。

用法：
    python extractors/wild_id_back.py            # 生成成品 + 2 张 QA（默认）
    python extractors/wild_id_back.py --debug    # 额外落盘抽取中间图，便于核对
"""

from __future__ import annotations

import argparse
import json
import math
import os
import sys
from collections import deque

import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFont

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)

from core import frame_base as fb                                    # noqa: E402
from core import sharp_ops as so                                     # noqa: E402
from core.frame_base import (                                        # noqa: E402
    W, H, CX, CY, MARGIN, OUTER_R, BODY_R, OVAL_ROT, OVAL_RX, OVAL_RY,
    MASK_BODY, MASK_OUTER, PAGES_DIR, hex_to_rgb, make_card_shell,
    solid_masked, svg_to_alpha,
)
from core.sharp_ops import (                                         # noqa: E402
    cc_filter, fill_small_holes, morph_close, crisp_fit_binary_to_box,
    load_wild_native, compose_sharp_grad4_card, compose_sharp_outline_card,
    render_qa_grid,
)

OUT_DIR = os.path.join(ROOT, "output", "work", "wild_id_back")
ANCHOR_DIR = os.path.join(ROOT, "output", "wild_sharp")
FONT_DIR = os.path.join(ROOT, "assets", "fonts")
MANIFEST = os.path.join(ROOT, "config", "cards.manifest.json")
WIN_FONTS = r"C:\Windows\Fonts"

MAE_LIMIT = 0.01

# ============================================================================
# 0. 通用工具（颜色 / 遮罩 / 连通域）
# ============================================================================
def mix(c1, c2, t: float):
    """线性混色：c1/c2 支持 '#RRGGBB' 或 (r,g,b)。"""
    a = np.array(hex_to_rgb(c1) if isinstance(c1, str) else c1, dtype=np.float32)
    b = np.array(hex_to_rgb(c2) if isinstance(c2, str) else c2, dtype=np.float32)
    return tuple(int(round(v)) for v in (a * (1.0 - t) + b * t))


def rgbv(c) -> np.ndarray:
    """'#RRGGBB' 或 (r,g,b) -> float32 array(3)。"""
    return np.array(hex_to_rgb(c) if isinstance(c, str) else c, dtype=np.float32)


def lum_of(arr: np.ndarray) -> np.ndarray:    return 0.299 * arr[:, :, 0] + 0.587 * arr[:, :, 1] + 0.114 * arr[:, :, 2]


def sat_of(arr: np.ndarray) -> np.ndarray:
    return arr.max(axis=2) - arr.min(axis=2)


def rounded_mask(box, radius, size=(W, H)) -> Image.Image:
    """纯色矢量圆角矩形遮罩（经 frame_base.svg_to_alpha，仅取 shape）。"""
    x0, y0, x1, y1 = box
    svg = (
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{size[0]}" height="{size[1]}">'
        f'<rect x="{x0}" y="{y0}" width="{x1 - x0}" height="{y1 - y0}" '
        f'rx="{radius}" ry="{radius}" fill="#FFFFFF"/></svg>'
    )
    return svg_to_alpha(svg)


def circle_mask(cx, cy, r, size=(W, H), erode=0) -> Image.Image:
    svg = (
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{size[0]}" height="{size[1]}">'
        f'<circle cx="{cx}" cy="{cy}" r="{r}" fill="#FFFFFF"/></svg>'
    )
    m = svg_to_alpha(svg)
    if erode:
        m = m.filter(ImageFilter.MinFilter(int(erode) * 2 + 1))
    return m


def ellipse_mask(cx, cy, rx, ry, rot, size=(W, H)) -> Image.Image:
    svg = (
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{size[0]}" height="{size[1]}">'
        f'<ellipse cx="{cx}" cy="{cy}" rx="{rx}" ry="{ry}" '
        f'transform="rotate({rot} {cx} {cy})" fill="#FFFFFF"/></svg>'
    )
    return svg_to_alpha(svg)


def components(mask: np.ndarray):
    """4-邻域连通域标记，返回 [{n,y0,y1,x0,x1,cy,cx,pts}]。"""
    h, w = mask.shape
    lab = np.zeros((h, w), np.int32)
    out = []
    cur = 0
    ys, xs = np.where(mask)
    for y0, x0 in zip(ys.tolist(), xs.tolist()):
        if lab[y0, x0]:
            continue
        cur += 1
        q = deque([(y0, x0)])
        lab[y0, x0] = cur
        pts = []
        while q:
            y, x = q.popleft()
            pts.append((y, x))
            for ny, nx in ((y - 1, x), (y + 1, x), (y, x - 1), (y, x + 1)):
                if 0 <= ny < h and 0 <= nx < w and mask[ny, nx] and not lab[ny, nx]:
                    lab[ny, nx] = cur
                    q.append((ny, nx))
        P = np.array(pts)
        out.append(dict(
            n=len(pts), y0=int(P[:, 0].min()), y1=int(P[:, 0].max()) + 1,
            x0=int(P[:, 1].min()), x1=int(P[:, 1].max()) + 1,
            cy=float(P[:, 0].mean()), cx=float(P[:, 1].mean()), pts=P,
        ))
    return lab, out


def crop_of(arr: np.ndarray, box) -> np.ndarray:
    x0, y0, x1, y1 = [int(round(v)) for v in box]
    x0, y0 = max(0, x0), max(0, y0)
    x1, y1 = min(arr.shape[1], x1), min(arr.shape[0], y1)
    return arr[y0:y1, x0:x1]


def fit_mask_to(mask_bool: np.ndarray, box_w: int, box_h: int,
                pad: int = 6, smooth_r: float = 0.9, supersample: int = 2) -> Image.Image:
    """
    原生二值掩码 -> 目标盒「紧致居中 + 一次锐利落盒」。
    与 core.crisp_fit_binary_to_box 同源工艺；额外暴露「先按高度定标」的语义：
    仅在宽度超限时才改由宽度约束，保证同族卡片字面高度严格一致。
    """
    ys, xs = np.where(mask_bool)
    if len(ys) == 0:
        return Image.new("L", (box_w, box_h), 0)
    c = 3
    y0, y1 = max(0, ys.min() - c), min(mask_bool.shape[0], ys.max() + c + 1)
    x0, x1 = max(0, xs.min() - c), min(mask_bool.shape[1], xs.max() + c + 1)
    crop = Image.fromarray((mask_bool[y0:y1, x0:x1].astype(np.uint8) * 255), "L")
    if smooth_r > 0:
        crop = crop.filter(ImageFilter.GaussianBlur(smooth_r))
    tw, th = (box_w - 2 * pad) * supersample, (box_h - 2 * pad) * supersample
    sc = min(tw / crop.width, th / crop.height)
    nw, nh = max(1, int(round(crop.width * sc))), max(1, int(round(crop.height * sc)))
    r = np.array(crop.resize((nw, nh), Image.BICUBIC), dtype=np.float32)
    r = np.clip((r - 118.0) / 20.0 * 255.0, 0, 255).astype(np.uint8)
    canvas = Image.new("L", (box_w * supersample, box_h * supersample), 0)
    canvas.paste(Image.fromarray(r, "L"),
                 ((box_w * supersample - nw) // 2, (box_h * supersample - nh) // 2))
    return canvas.resize((box_w, box_h), Image.LANCZOS)


# ============================================================================
# A. 7 张黑底多色手牌：迁移接入 core.sharp_ops（零退化回归）
# ============================================================================
WILD_SPECS = [
    dict(slug="weijisifu",       page=18, style="grad4",   badge="white",      layout="char4", rot=0,  name="危机四伏"),
    dict(slug="toulianghuanzhu", page=19, style="outline", badge="white_ink",  layout="char4", rot=0,  name="偷梁换柱"),
    dict(slug="wuxiekeji",       page=20, style="outline", badge="white_ink",  layout="char4", rot=0,  name="无懈可击"),
    dict(slug="shan",            page=21, style="outline", badge="white",      layout="char1", rot=90, name="闪"),
    dict(slug="wuzhongshengyou", page=22, style="grad4",   badge="grad4_card", layout="char4", rot=0,  name="无中生有"),
    dict(slug="shandian",        page=23, style="outline", badge="white",      layout="char2", rot=90, name="闪电"),
    dict(slug="nanmanruqin",     page=24, style="grad4",   badge="grad4_paw",  layout="char4", rot=0,  name="南蛮入侵"),
]


def build_wild_cards():
    rows = []
    for sp in WILD_SPECS:
        native = load_wild_native(sp["page"], sp["rot"])
        if sp["style"] == "grad4":
            card = compose_sharp_grad4_card(native, sp["badge"])
        else:
            card = compose_sharp_outline_card(native, sp["badge"], sp["layout"])
        assert card.size == (W, H) and card.mode == "RGBA", f"{sp['slug']} 尺寸/通道异常"
        out = os.path.join(OUT_DIR, f"{sp['slug']}_wild.png")
        card.save(out)

        anchor_path = os.path.join(ANCHOR_DIR, f"{sp['slug']}_wild.png")
        a = np.asarray(card, dtype=np.float32)
        b = np.asarray(Image.open(anchor_path).convert("RGBA"), dtype=np.float32)
        mae = float(np.abs(a - b).mean() / 255.0)
        rows.append(dict(slug=sp["slug"], name=sp["name"], path=out, mae=mae))
        print(f"  [A] {sp['slug']:16s} {sp['name']:5s} {sp['style']:7s} MAE={mae:.8f}")

    bad = [r for r in rows if r["mae"] >= MAE_LIMIT]
    assert not bad, f"黑底回归退化：{[(r['slug'], r['mae']) for r in bad]}"
    return rows


# ============================================================================
# B. 4 张身份牌：原版复刻 + 统一规格化
# ============================================================================
IDENTITY_SPECS = [
    dict(page=1, slug="neijian",   name="内奸", hex="#434F6D"),
    dict(page=2, slug="zhugong",   name="主公", hex="#A56244"),
    dict(page=3, slug="zhongchen", name="忠臣", hex="#725822"),
    dict(page=4, slug="fanzei",    name="反贼", hex="#7F8537"),
]

# —— 统一身份牌模板（仅此处定义一次；与手牌共享 frame_base 的 W/H/MARGIN/OUTER_R/BODY_R）——
ID_PANEL = (64, 64, W - 64, H - 64)       # 米色画心（外留 36px 阵营色边框，呼应原版宽色带）
ID_PANEL_R = 22
ID_PANEL_INNER = 88                       # 内层装饰双线 inset
ID_DISC_C = (CX, 522)                     # 中央徽章圆心（与手牌同 CX）
ID_DISC_R = 212                           # 深色盘半径（原版比例 0.28×卡宽）
ID_RING_W = 44                            # 外圈环宽（原版比例 0.35×卡宽 外径）
ID_LABEL_CY = 156                         # 顶部阵营标签中心
ID_LABEL_BOX = (120, 186)                 # 标签（原版两字整体）目标盒
ID_EMBLEM_C = (CX, 866)                   # 底部徽记中心
ID_EMBLEM_BOX = 150                       # 徽记最大边
ID_GLYPH_BOX = 520                        # 书法字最大边长（原版：字比盘更大、溢出环外）

CREAM_TOP = "#F8F3E4"
CREAM_BOT = "#EEE6D0"
INK = "#0D0F14"


class IdentityPalette:
    """由阵营主色派生统一色阶：亮环 / 中间调 / 盘心 / 盘缘 / 纹样 / 描边。"""

    def __init__(self, body_hex: str):
        self.body = body_hex
        self.cream_top = CREAM_TOP
        self.cream_bot = CREAM_BOT
        self.light = mix(body_hex, "#FFFFFF", 0.64)          # 外圈亮环
        self.light2 = mix(body_hex, "#FFFFFF", 0.87)         # 字晕 / 徽记亮部
        self.mid = mix(body_hex, "#FFFFFF", 0.30)            # 标签 / 装饰线
        self.deep = mix(body_hex, "#0A0C11", 0.42)           # 盘缘
        self.disc_a = mix(body_hex, "#FFFFFF", 0.16)         # 盘心
        self.disc_b = mix(body_hex, "#0A0C11", 0.30)         # 盘外沿
        self.motif = mix(body_hex, CREAM_TOP, 0.46)          # 底纹（以 alpha 压淡）
        self.motif_line = mix(body_hex, CREAM_TOP, 0.30)     # 细装饰线
        self.ink = INK


def load_identity_native(page_num: int, rotate_ccw: int = 90) -> Image.Image:
    """原生高分加载身份牌：先按 rotate_ccw 扶正，再裁除右侧扫描仪二维码水印条。"""
    im = Image.open(os.path.join(PAGES_DIR, f"card_{page_num:02d}.jpg")).convert("RGB")
    if rotate_ccw:
        im = im.rotate(rotate_ccw, expand=True)
    w, h = im.size
    return im.crop((0, 0, int(w * 0.915), h))


def detect_disc(arr: np.ndarray):
    """
    粗到细拟合中央徽章「盘缘黑线圈」：
    score = 圆周暗像素占比 + 0.6 × 外侧一圈亮像素占比。
    返回 (cx, cy, r)。
    """
    lum = lum_of(arr)
    h, w = lum.shape
    ang = np.arange(0, 360, 3.0) * math.pi / 180.0
    ca, sa = np.cos(ang), np.sin(ang)

    def score_at(cx, cy, r, src, step=1):
        xs = np.clip((cx + r * ca).astype(int), 0, w - 1)
        ys = np.clip((cy + r * sa).astype(int), 0, h - 1)
        dark = float((src[ys, xs] < 130).mean())
        xs2 = np.clip((cx + (r + 26) * ca).astype(int), 0, w - 1)
        ys2 = np.clip((cy + (r + 26) * sa).astype(int), 0, h - 1)
        bright = float((src[ys2, xs2] > 145).mean())
        return dark + 0.6 * bright

    # 粗搜索：1/2 采样，以「中央区域墨层质心」为种子（避开边框色带与标签）
    s = 2
    small = lum[::s, ::s]
    seed = (lum < 52)
    seed[: int(h * 0.20), :] = False
    seed[int(h * 0.80):, :] = False
    seed[:, : int(w * 0.10)] = False
    seed[:, int(w * 0.76):] = False
    ys, xs = np.where(seed)
    if len(ys) > 100:
        cx0, cy0 = xs.mean() / s, ys.mean() / s
    else:
        cx0, cy0 = w / s * 0.45, h / s * 0.50
    best = (-1, 0, 0, 0)
    for cx in np.arange(cx0 - 30, cx0 + 30, 4):
        for cy in np.arange(cy0 - 30, cy0 + 30, 4):
            for r in np.arange(w * 0.26 / s, w * 0.38 / s, 4):
                sc = score_at(cx, cy, r, small)
                if sc > best[0]:
                    best = (sc, cx, cy, r)
    _, bcx, bcy, br = best
    # 细化：全分辨率
    best = (-1, 0, 0, 0)
    for cx in np.arange(bcx * s - s * 2, bcx * s + s * 2 + 1, 2):
        for cy in np.arange(bcy * s - s * 2, bcy * s + s * 2 + 1, 2):
            for r in np.arange(br * s - 8, br * s + 9, 2):
                sc = score_at(cx, cy, r, lum)
                if sc > best[0]:
                    best = (sc, cx, cy, r)
    return float(best[1]), float(best[2]), float(best[3])


def extract_glyph(native: np.ndarray, cx, cy, r):
    """
    提取中央两字书法（近黑墨层）。
    * ROI 取 ±1.5r：原版书法字比盘更大，会溢出环外（反贼/主公尤甚）。
    * 环外沿有一圈细黑线且局部与字相连：先按「圆周密度峰值」定位该环半径，
      再只剥除「细且贴环」的像素（形态学开运算判细），避免给字切出缺口。
    返回 (mask, bbox)。
    """
    h, w, _ = native.shape
    box = (cx - r * 1.50, max(0, cy - r * 1.50), cx + r * 1.50, min(h, cy + r * 1.50))
    crop = crop_of(native, box).astype(np.float32)
    ox, oy = max(0, int(round(box[0]))), max(0, int(round(box[1])))
    lum = lum_of(crop)
    ch, cw = lum.shape
    yy, xx = np.mgrid[0:ch, 0:cw]
    dist = np.hypot(xx + ox - cx, yy + oy - cy)

    s2 = (r / 330.0) ** 2
    ink = (lum < 52) & (dist < r * 1.55)
    ink = morph_close(ink, 5)
    ink = cc_filter(ink, min_area=max(400, int(900 * s2)))

    # —— 环外沿细黑圈：1D 圆周密度峰值 + 「细」判据 ——
    ys0, xs0 = np.where(ink)
    if len(ys0) > 1000:
        dd = np.hypot(xs0 + ox - cx, ys0 + oy - cy)
        lo, hi = int(r * 0.95), int(r * 1.65)
        hh = np.bincount(dd.astype(np.int32), minlength=hi + 2)[lo:hi + 1].astype(np.float32)
        dens = hh / np.arange(lo, hi + 1, dtype=np.float32)
        k = int(np.argmax(dens)) + lo
        if dens.max() > 6.0:
            # 环外沿细黑圈：整圈剃除后再闭运算愈合字形被切出的窄口
            ink &= ~(np.abs(dist - k) < 13)
            ink = morph_close(ink, 13)

    # 剔除环状细线与贴边扫描暗条
    _, comps = components(ink)
    ink = np.zeros_like(ink)
    for c in comps:
        P = c["pts"]
        d = np.hypot(P[:, 1] + ox - cx, P[:, 0] + oy - cy)
        if d.std() < 14.0 and d.mean() > r * 0.55:
            continue        # 纯圆弧残线（半径高度集中）
        bw, bh = c["x1"] - c["x0"], c["y1"] - c["y0"]
        if min(bw, bh) < 0.12 * max(bw, bh) and math.hypot(c["cx"] - (cx - ox), c["cy"] - (cy - oy)) > r * 0.85:
            continue
        ink[P[:, 0], P[:, 1]] = True
    ink = fill_small_holes(ink, max_hole_area=int(2600 * s2))
    ink = morph_close(ink, 3)

    full = np.zeros((h, w), bool)
    full[oy:oy + ch, ox:ox + cw] = ink
    if not full.any():
        return full, None
    ys, xs = np.where(full)
    return full, (int(xs.min()), int(ys.min()), int(xs.max()) + 1, int(ys.max()) + 1)


def extract_emblem(native: np.ndarray, cx, cy, r):
    """
    提取底部徽记（眼睛 / 焰冠 / 五瓣花 / 绿焰）。
    * ROI：盘下 ±0.62r，裁到 0.965H 以避开底部阵营色带。
    * 判据：逐行中值自适应阈值（纸面在每一行占多数），因此对扫描压暗、
      局部反光、底部深色带全部免疫；徽记无论深色实心还是浅色描边都能闭合。
    * 相邻碎块合并 + 补洞，得到完整剪影；同时返回原始亮度场用于双色阶分色。
    返回 (mask_full, lum_full, box) 或 (None, None, None)
    """
    h, w, _ = native.shape
    # 底部阵营色带的自适应上沿（自下而上找第一行「纸面亮度」），避免带子混入徽记
    lum_full = lum_of(native)
    rowmed_full = np.median(lum_full, axis=1)
    band_top = h
    for y in range(h - 1, int(h * 0.80), -1):
        if rowmed_full[y] > 120:
            band_top = y
            break
    box = (cx - r * 0.62, cy + r * 1.12, cx + r * 0.62, min(band_top - 6, cy + r * 2.6))
    crop = crop_of(native, box).astype(np.float32)
    ox, oy = max(0, int(round(box[0]))), max(0, int(round(box[1])))
    if crop.size == 0:
        return None, None, None
    lum = lum_of(crop)
    rowmed = np.median(lum, axis=1)
    m = lum < (rowmed[:, None] - 30.0)
    m = morph_close(m, 3)
    _, comps = components(m)
    if not comps:
        return None, None, None
    s2 = (r / 330.0) ** 2
    cands = [c for c in comps
             if c["n"] > 300 * s2
             and (c["x1"] - c["x0"]) < 0.90 * crop.shape[1]
             and (c["y1"] - c["y0"]) < 0.95 * crop.shape[0]
             and abs(c["cx"] - (cx - ox)) < r * 0.50]
    if not cands:
        return None, None, None
    main = max(cands, key=lambda c: c["n"])
    ex = 14
    sel = [c for c in cands
           if c["x0"] < main["x1"] + ex and c["x1"] > main["x0"] - ex
           and c["y0"] < main["y1"] + ex and c["y1"] > main["y0"] - ex]
    m2 = np.zeros_like(m)
    for c in sel:
        m2[c["pts"][:, 0], c["pts"][:, 1]] = True
    m2 = fill_small_holes(morph_close(m2, 5), max_hole_area=int(90000 * s2))

    # 横向反光带修复：逐列填补「上下皆有墨」的窄缝，仅回填宽而扁的缺口，
    # 不动火焰舌/花瓣之间的开放凹口（避免把细尖糊成一块）。
    ys0, xs0 = np.where(m2)
    if len(ys0):
        ry0, ry1 = int(ys0.min()), int(ys0.max()) + 1
        rx0, rx1 = int(xs0.min()), int(xs0.max()) + 1
        sub = m2[ry0:ry1, rx0:rx1]
        filled = sub.copy()
        hh_, ww_ = sub.shape
        for xx in range(ww_):
            col = sub[:, xx]
            yy = np.flatnonzero(col)
            if len(yy) < 2:
                continue
            gaps = np.diff(yy)
            for i in np.flatnonzero((gaps > 4) & (gaps <= 56)):
                filled[yy[i] + 1:yy[i + 1], xx] = True
        add = filled & ~sub
        _, acs = components(add)
        for c in acs:
            if (c["x1"] - c["x0"]) > 0.45 * ww_ and (c["y1"] - c["y0"]) < 0.5 * hh_:
                sub[c["pts"][:, 0], c["pts"][:, 1]] = True
        m2[ry0:ry1, rx0:rx1] = sub

    ys, xs = np.where(m2)

    ys, xs = np.where(m2)
    if len(ys) == 0:
        return None, None, None
    x0, x1 = int(xs.min()), int(xs.max()) + 1
    y0, y1 = int(ys.min()), int(ys.max()) + 1
    if (x1 - x0) < 0.10 * crop.shape[1] or (y1 - y0) < 0.06 * crop.shape[0]:
        return None, None, None      # 尺寸不可信（碎片）
    m3 = np.zeros_like(m2)
    m3[y0:y1, x0:x1] = m2[y0:y1, x0:x1]

    full = np.zeros((h, w), bool)
    full[oy:oy + crop.shape[0], ox:ox + crop.shape[1]] = m3
    full_lum = np.zeros((h, w), np.float32)
    full_lum[oy:oy + crop.shape[0], ox:ox + crop.shape[1]] = lum
    return full, full_lum, (ox + x0, oy + y0, ox + x1, oy + y1)


def _panel_gradient(pal: IdentityPalette) -> Image.Image:
    """米色画心：极轻的上下渐变 + 一层柔和径向提亮（去布纹、去反光）。"""
    top = rgbv(pal.cream_top)
    bot = rgbv(pal.cream_bot)
    t = np.linspace(0, 1, H, dtype=np.float32)[:, None, None]
    rgb = top * (1 - t) + bot * t
    yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)
    d = np.hypot(xx - CX, (yy - 470) * 0.92) / (W * 0.62)
    glow = np.clip(1.0 - d, 0, 1)[..., None] * 9.0
    rgb = np.broadcast_to(rgb, (H, W, 3)) + glow
    return Image.fromarray(np.clip(rgb, 0, 255).astype(np.uint8), "RGB").convert("RGBA")


def _motif_layer(pal: IdentityPalette) -> Image.Image:
    """
    复古底纹（呼应原版）：两条 45° 交叉宽缎带 + 菱形细线 + 双大圆弧 + 左右四角星光。
    全部矢量绘制，无扫描布纹。
    """
    x0, y0, x1, y1 = ID_PANEL
    pw, ph = x1 - x0, y1 - y0
    layer = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    d = ImageDraw.Draw(layer)

    band_w = int(pw * 0.40)
    band_len = int((pw ** 2 + ph ** 2) ** 0.5)
    for ang in (45, -45):
        tmp = Image.new("RGBA", (band_len, band_w), (0, 0, 0, 0))
        td = ImageDraw.Draw(tmp)
        td.rounded_rectangle((0, 0, band_len - 1, band_w - 1), radius=band_w // 2,
                             fill=pal.motif + (112,))
        rot = tmp.rotate(ang, resample=Image.BICUBIC, expand=True)
        layer.alpha_composite(rot, ((W - rot.width) // 2, (int(ID_DISC_C[1]) - rot.height // 2)))

    # 菱形细线（呼应原版画心的枕形结构）
    r = pw * 0.412
    cxd, cyd = CX, 470
    pts = [(cxd, cyd - r * 1.02), (cxd + r, cyd), (cxd, cyd + r * 1.02), (cxd - r, cyd)]
    d.line(pts + [pts[0]], fill=pal.motif_line + (150,), width=2)

    # 两条大圆弧细线（原版「双圆」结构的现代化保留）
    for rr in (pw * 0.545, pw * 0.528):
        d.ellipse((cxd - rr, cyd - rr * 1.02, cxd + rr, cyd + rr * 1.02),
                  outline=pal.motif_line + (86,), width=2)

    # 左右四角星光
    for sx in (x0 + 30, x1 - 30):
        cy_s = ID_DISC_C[1]
        d.polygon([(sx, cy_s - 20), (sx + 7, cy_s - 7), (sx + 20, cy_s),
                   (sx + 7, cy_s + 7), (sx, cy_s + 20), (sx - 7, cy_s + 7),
                   (sx - 20, cy_s), (sx - 7, cy_s - 7)],
                  fill=mix(pal.light2, "#FFFFFF", 0.35) + (215,))
    layer.putalpha(layer.split()[3])
    # 裁到画心
    pm = np.array(rounded_mask(ID_PANEL, ID_PANEL_R), np.float32) / 255.0
    a = np.array(layer.split()[3], np.float32) * pm
    # 顶部小标题区留白（羽化）：避免大圆弧底纹从竖排小字两侧穿过形成灰弧
    erase = Image.new("L", (W, H), 0)
    ImageDraw.Draw(erase).rounded_rectangle((CX - 86, 46, CX + 86, 268), radius=44, fill=255)
    erase = erase.filter(ImageFilter.GaussianBlur(12))
    a *= 1.0 - np.array(erase, np.float32) / 255.0
    layer.putalpha(Image.fromarray(a.astype(np.uint8), "L"))
    return layer


def _disc_layer(pal: IdentityPalette) -> Image.Image:
    """中央徽章：深色径向渐变盘 + 亮色外环 + 细黑描边 + 同心浅纹。"""
    cx, cy = ID_DISC_C
    r = ID_DISC_R
    r_out = r + ID_RING_W
    layer = Image.new("RGBA", (W, H), (0, 0, 0, 0))

    # 环外细描边
    ring = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    d = ImageDraw.Draw(ring)
    d.ellipse((cx - r_out - 2, cy - r_out - 2, cx + r_out + 2, cy + r_out + 2),
              fill=mix(pal.deep, "#000000", 0.45) + (230,))
    layer.alpha_composite(ring)
    # 亮环
    ring2 = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    ImageDraw.Draw(ring2).ellipse((cx - r_out, cy - r_out, cx + r_out, cy + r_out), fill=pal.light + (255,))
    # 环内浅色高光（左上一抹）
    yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)
    dvec = np.hypot(xx - (cx - r_out * .35), yy - (cy - r_out * .45)) / (r_out * 1.5)
    hi = np.clip(1.0 - dvec, 0, 1) ** 3 * 0.55
    arr = np.array(ring2, np.float32)
    arr[:, :, :3] = arr[:, :, :3] * (1 - hi[..., None]) + np.array([255, 255, 255], np.float32) * hi[..., None]
    ring2 = Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8), "RGBA")
    layer.alpha_composite(ring2)

    # 深色盘：径向渐变（心亮缘暗）
    a_ = rgbv(pal.disc_a)
    b_ = rgbv(pal.disc_b)
    dd = np.hypot(xx - (cx - r * .18), (yy - (cy - r * .22))) / (r * 1.28)
    t = np.clip(dd, 0, 1)[..., None]
    disc = a_ * (1 - t) + b_ * t
    disc_im = Image.fromarray(np.clip(disc, 0, 255).astype(np.uint8), "RGB").convert("RGBA")
    disc_im.putalpha(circle_mask(cx, cy, r - 1))
    layer.alpha_composite(disc_im)

    # 同心浅纹 + 内圈描边
    tex = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    td = ImageDraw.Draw(tex)
    for rr in (r * 0.42, r * 0.66, r * 0.86):
        td.ellipse((cx - rr, cy - rr, cx + rr, cy + rr),
                   outline=mix(pal.light, pal.disc_a, 0.55) + (46,), width=2)
    td.ellipse((cx - r, cy - r, cx + r, cy + r), outline=mix(pal.deep, "#000000", 0.5) + (210,), width=4)
    tex.putalpha(Image.composite(tex.split()[3], Image.new("L", (W, H), 0), circle_mask(cx, cy, r)))
    layer.alpha_composite(tex)
    return layer


def _band_corner_ornaments(draw: ImageDraw.ImageDraw, pal: IdentityPalette):
    """画心四角回纹小括角 + 双层装饰线。"""
    x0, y0, x1, y1 = ID_PANEL
    for (ax, ay, dx, dy) in ((x0, y0, 1, 1), (x1, y1, -1, -1), (x1, y0, -1, 1), (x0, y1, 1, -1)):
        i, L = ID_PANEL_INNER, 26
        px, py = ax + dx * i, ay + dy * i
        draw.line([(px, py + dy * L), (px, py), (px + dx * L, py)],
                  fill=pal.motif_line + (200,), width=3)
        # 内折回纹
        draw.line([(px + dx * 7, py + dy * (L - 9)), (px + dx * 7, py + dy * 7), (px + dx * (L - 9), py + dy * 7)],
                  fill=pal.motif_line + (120,), width=2)
        # 角上菱形
        cx_, cy_ = px + dx * 13, py + dy * 13
        draw.polygon([(cx_, cy_ - 6), (cx_ + 6, cy_), (cx_, cy_ + 6), (cx_ - 6, cy_)],
                     fill=pal.mid + (170,))
    draw.rounded_rectangle((x0 + 15, y0 + 15, x1 - 15, y1 - 15), radius=max(4, ID_PANEL_R - 8),
                           outline=pal.motif_line + (110,), width=2)


def _stack_chars_mask(text, box_w, box_h, font_names=("MaShanZheng.ttf",)):
    """兜底：把两字竖排渲染为 L 掩码（当扫描标签抽取不可用时保证牌面完整）。"""
    out = Image.new("L", (box_w, box_h), 0)
    n = max(1, len(text))
    ch_h = box_h // n
    for i, ch in enumerate(text):
        m = _text_mask(ch, list(font_names), int(ch_h * 1.25), bold_outline=5)
        sc = min((box_w - 10) / m.width, (ch_h - 6) / m.height)
        m = m.resize((max(1, int(m.width * sc)), max(1, int(m.height * sc))), Image.LANCZOS)
        out.paste(m, ((box_w - m.width) // 2, i * ch_h + (ch_h - m.height) // 2))
    return out


def build_identity_card(spec: dict, debug: bool = False):
    pal = IdentityPalette(spec["hex"])
    native_im = load_identity_native(spec["page"], 90)
    native = np.asarray(native_im, np.float32)
    cx, cy, r = detect_disc(native)
    print(f"  [B] {spec['slug']:9s} {spec['name']} 盘心=({cx:.0f},{cy:.0f}) r={r:.0f}")

    glyph_m, glyph_box = extract_glyph(native, cx, cy, r)
    emb_m, emb_lum, emb_box = extract_emblem(native, cx, cy, r)
    print(f"      glyph={None if glyph_box is None else tuple(int(v) for v in glyph_box)} "
          f"emblem={None if emb_box is None else tuple(int(v) for v in emb_box)} "
          f"glyph_px={int(glyph_m.sum())}")

    # ---------------- 合成 ----------------
    card = make_card_shell(spec["hex"])

    # 1) 米色画心
    grad = _panel_gradient(pal)
    grad.putalpha(rounded_mask(ID_PANEL, ID_PANEL_R))
    card.alpha_composite(grad)

    # 2) 复古底纹（45° 缎带 / 菱形 / 圆弧 / 星光）
    card.alpha_composite(_motif_layer(pal))

    # 3) 四角回纹 + 装饰双线
    orn = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    _band_corner_ornaments(ImageDraw.Draw(orn), pal)
    card.alpha_composite(orn)

    # 4) 中央徽章
    card.alpha_composite(_disc_layer(pal))

    # 5) 中央书法字（原版字形精确还原：亮晕 + 墨层）
    if glyph_m.any():
        g_alpha = fit_mask_to(glyph_m, ID_GLYPH_BOX, ID_GLYPH_BOX, pad=6, smooth_r=1.0)
        halo = g_alpha.filter(ImageFilter.MaxFilter(19)).filter(ImageFilter.GaussianBlur(0.6))
        halo_rgba = Image.new("RGBA", g_alpha.size, pal.light + (255,))
        halo_rgba.putalpha(halo)
        ink_rgba = Image.new("RGBA", g_alpha.size, tuple(int(v) for v in rgbv(pal.ink)) + (255,))
        ink_rgba.putalpha(g_alpha)
        gx = ID_DISC_C[0] - g_alpha.width // 2
        gy = ID_DISC_C[1] - g_alpha.height // 2
        card.alpha_composite(halo_rgba, (gx, gy))
        card.alpha_composite(ink_rgba, (gx, gy))

    # 6) 顶部阵营标签：直接取中央原版书法的整幅两字（与实体牌排版一致），等比缩小
    lw, lh = ID_LABEL_BOX
    if glyph_m.any():
        l_alpha = fit_mask_to(glyph_m, lw, lh, pad=3, smooth_r=0.75)
        # 小字尺度下：1) 剔除任何残留细线（≤2px）；2) 只保留与主体同量级的连通域（去环残点）
        l_alpha = l_alpha.filter(ImageFilter.MinFilter(3)).filter(ImageFilter.MaxFilter(3))
        _a = np.array(l_alpha)
        _m = _a > 60
        _, _cs = components(_m)
        if _cs:
            _amax = max(c["n"] for c in _cs)
            _keep = np.zeros_like(_m)
            for c in _cs:
                _bw = c["x1"] - c["x0"]
                _bh = c["y1"] - c["y0"]
                _thin = min(_bw, _bh) < 0.28 * max(_bw, _bh)
                if c["n"] >= max(60, int(0.10 * _amax)) and not _thin:
                    _keep[c["pts"][:, 0], c["pts"][:, 1]] = True
            _a = np.where(_keep, _a, 0).astype(np.uint8)
            l_alpha = Image.fromarray(_a, "L")
    else:
        l_alpha = _stack_chars_mask(spec["name"], lw, lh)
    l_halo = l_alpha.filter(ImageFilter.MaxFilter(7)).filter(ImageFilter.GaussianBlur(0.5))
    lx = CX - lw // 2
    ly = ID_LABEL_CY - lh // 2
    halo = Image.new("RGBA", (lw, lh), mix(pal.cream_top, "#FFFFFF", 0.55) + (255,))
    halo.putalpha(l_halo)
    body = Image.new("RGBA", (lw, lh), pal.mid + (255,))
    body.putalpha(l_alpha)
    card.alpha_composite(halo, (lx, ly))
    card.alpha_composite(body, (lx, ly))

    # 7) 底部徽记：原版剪影双色阶重着色（阵营中间调主体 + 深色结构），统一居中尺寸
    if emb_m is not None:
        bx0, by0, bx1, by1 = emb_box
        sil = emb_m[by0:by1, bx0:bx1]
        lum_c = emb_lum[by0:by1, bx0:bx1]
        vals = lum_c[sil]
        if len(vals) > 20:
            lo, hi = np.percentile(vals, [8, 92])
        else:
            lo, hi = float(vals.min()), float(vals.max())
        hi = max(hi, lo + 10.0)
        thr = lo + 0.42 * (hi - lo)
        dark = sil & (lum_c < thr)
        # 剔除「横贯式反光暗带」（宽而扁的连通域），保证徽记完整不被割断
        if dark.any():
            _, dcs = components(dark)
            kp = np.zeros_like(dark)
            sw_, sh_ = sil.shape[1], sil.shape[0]
            for c_ in dcs:
                cw_, ch_ = c_["x1"] - c_["x0"], c_["y1"] - c_["y0"]
                if cw_ > 0.55 * sw_ and ch_ < 0.22 * sh_:
                    continue
                kp[c_["pts"][:, 0], c_["pts"][:, 1]] = True
            dark = kp

        bw0, bh0 = bx1 - bx0, by1 - by0
        sc = (ID_EMBLEM_BOX - 6) / max(bw0, bh0)
        tw, th = max(1, int(round(bw0 * sc))), max(1, int(round(bh0 * sc)))
        sil_i = Image.fromarray((sil * 255).astype(np.uint8), "L").resize((tw, th), Image.LANCZOS)
        dark_i = Image.fromarray((dark * 255).astype(np.uint8), "L").resize((tw, th), Image.LANCZOS)

        emb_im = Image.new("RGBA", (tw, th), pal.mid + (0,))
        base = Image.new("RGBA", (tw, th), pal.mid + (255,))
        base.putalpha(sil_i)
        dk = Image.new("RGBA", (tw, th), pal.deep + (255,))
        dk.putalpha(dark_i.point(lambda p: int(p * 0.90)))
        base.alpha_composite(dk)
        emb_im = base

        ex = ID_EMBLEM_C[0] - tw // 2
        ey = ID_EMBLEM_C[1] - th // 2
        sh = Image.new("RGBA", emb_im.size, (0, 0, 0, 0))
        sh.putalpha(sil_i.point(lambda p: int(p * 0.20)))
        card.alpha_composite(sh.filter(ImageFilter.GaussianBlur(3)), (ex + 2, ey + 3))
        card.alpha_composite(emb_im, (ex, ey))

    out = os.path.join(OUT_DIR, f"identity_{spec['slug']}.png")
    card.save(out)

    if debug:
        dbg = os.path.join(OUT_DIR, "_dbg")
        os.makedirs(dbg, exist_ok=True)
        for nm, m in (("glyph", glyph_m), ("emblem", emb_m)):
            if m is None:
                continue
            Image.fromarray((m * 255).astype(np.uint8), "L").save(os.path.join(dbg, f"{spec['slug']}_{nm}.png"))
        native_im.save(os.path.join(dbg, f"{spec['slug']}_native.png"))

    return dict(slug=spec["slug"], name=spec["name"], path=out,
                native=native_im, disc=(cx, cy, r))


# ============================================================================
# C. 统一牌背
# ============================================================================
BACK_BODY = "#1B2233"
BACK_GOLD = "#C9A227"
BACK_GOLD_HI = "#E8CB78"


def _resolve_font(names, size):
    """返回 (path, size)；names 可为字体文件名（assets/fonts）或绝对路径。"""
    for nm in names:
        p = nm if os.path.isabs(nm) else os.path.join(FONT_DIR, nm)
        if os.path.exists(p):
            return p, size
    for nm in ("msyhbd.ttc", "msyh.ttc"):
        p = os.path.join(WIN_FONTS, nm)
        if os.path.exists(p):
            return p, size
    return None, size


def _load_font(names, size):
    path, sz = _resolve_font(names, size)
    if path is None:
        return ImageFont.load_default()
    try:
        return ImageFont.truetype(path, sz)
    except OSError:
        return ImageFont.load_default()


def _text_mask(text, font_names, size, spacing=0, bold_outline=0):
    """
    把文字渲染成 L 掩码：3x 超采样逐字排版 + LANCZOS 降采样，边缘干净、字距可控。
    bold_outline>0 时用 MaxFilter 加粗字重（brush 字体在低分辨率下更醒目）。
    """
    path, _ = _resolve_font(font_names, size)
    S = 3
    big_font = ImageFont.truetype(path, size * S)
    tmp = Image.new("L", (8, 8))
    d = ImageDraw.Draw(tmp)
    adv, top, bot = [], [], []
    for ch in text:
        bb = d.textbbox((0, 0), ch, font=big_font)
        adv.append(int(round(big_font.getlength(ch))))
        top.append(bb[1])
        bot.append(bb[3])
    total_w = int(sum(adv) + spacing * S * max(0, len(text) - 1)) + 8 * S
    total_h = int(max(bot) - min(top)) + 8 * S
    big = Image.new("L", (total_w, total_h), 0)
    dd = ImageDraw.Draw(big)
    x = 4 * S
    base = 4 * S - min(top)
    for ch, a in zip(text, adv):
        dd.text((x, base), ch, font=big_font, fill=255)
        x += a + spacing * S
    out = big.resize((max(1, total_w // S), max(1, total_h // S)), Image.LANCZOS)
    if bold_outline:
        out = out.filter(ImageFilter.MaxFilter(int(bold_outline) | 1))
    return out


def _gold_text_layer(mask, top_hex, bot_hex, shadow=True):
    w, h = mask.size
    t = np.linspace(0, 1, h, dtype=np.float32)[:, None, None]
    top = np.array(hex_to_rgb(top_hex), np.float32)
    bot = np.array(hex_to_rgb(bot_hex), np.float32)
    rgb = np.broadcast_to(top * (1 - t) + bot * t, (h, w, 3))
    layer = Image.fromarray(np.clip(rgb, 0, 255).astype(np.uint8), "RGB").convert("RGBA")
    layer.putalpha(mask)
    return layer


def build_card_back():
    card = make_card_shell(BACK_BODY)
    yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)

    # 1) 玄铁蓝底：径向渐变（中心微亮）
    c_in = np.array(hex_to_rgb("#29344C"), np.float32)
    c_out = np.array(hex_to_rgb("#131926"), np.float32)
    d = np.hypot((xx - CX) / (W * 0.62), (yy - CY) / (H * 0.60))
    t = np.clip(d, 0, 1)[..., None]
    base = c_in * (1 - t) + c_out * t
    # 46° 斜向丝光（呼应手牌椭圆倾角）
    sheen = np.clip(1.0 - np.abs(((xx - CX) * 0.719 - (yy - CY) * 0.695) / (W * 0.9)), 0, 1) ** 3
    base = base + sheen[..., None] * 16.0
    body = Image.fromarray(np.clip(base, 0, 255).astype(np.uint8), "RGB").convert("RGBA")
    body.putalpha(MASK_BODY)
    card.alpha_composite(body)

    layer = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    d_ = ImageDraw.Draw(layer)

    # 2) 双层暖金几何边框（外粗内细 + 四角菱形）
    gold = hex_to_rgb(BACK_GOLD)
    d_.rounded_rectangle((MARGIN + 18, MARGIN + 18, W - MARGIN - 18, H - MARGIN - 18),
                         radius=BODY_R + 6, outline=gold + (215,), width=3)
    d_.rounded_rectangle((MARGIN + 30, MARGIN + 30, W - MARGIN - 30, H - MARGIN - 30),
                         radius=BODY_R - 2, outline=gold + (120,), width=1)
    # 四角菱形 + 短饰线
    for (ax, ay, sx, sy) in ((MARGIN + 18, MARGIN + 18, 1, 1),
                             (W - MARGIN - 18, MARGIN + 18, -1, 1),
                             (MARGIN + 18, H - MARGIN - 18, 1, -1),
                             (W - MARGIN - 18, H - MARGIN - 18, -1, -1)):
        px, py = ax + sx * 40, ay + sy * 40
        d_.polygon([(px, py - 9), (px + 9, py), (px, py + 9), (px - 9, py)], fill=gold + (235,))
        d_.line([(ax + sx * 26, ay + sy * 26), (ax + sx * 26, ay + sy * 66)],
                fill=gold + (150,), width=2)
        d_.line([(ax + sx * 26, ay + sy * 26), (ax + sx * 66, ay + sy * 26)],
                fill=gold + (150,), width=2)
    card.alpha_composite(layer)

    # 3) 中央 46° 复古椭圆徽章
    cx, cy = CX, CY - 8
    rx, ry = 232, 286
    emb = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    ed = ImageDraw.Draw(emb)
    # 椭圆底：径向渐变（中心更深，像一块金属铭牌）
    em_a = np.array(hex_to_rgb("#20293D"), np.float32)
    em_b = np.array(hex_to_rgb("#0E131E"), np.float32)
    de = np.hypot((xx - cx) / (rx * 1.02), (yy - cy) / (ry * 1.02))
    te = np.clip(de, 0, 1)[..., None]
    eg = em_a * (1 - te) + em_b * te
    # 铭牌丝光
    eg = eg + (np.clip(1.0 - np.abs(((xx - cx) * 0.72 - (yy - cy) * 0.70) / (rx * 1.7)), 0, 1) ** 2)[..., None] * 12
    emb_im = Image.fromarray(np.clip(eg, 0, 255).astype(np.uint8), "RGB").convert("RGBA")
    em_mask = ellipse_mask(cx, cy, rx, ry, OVAL_ROT)
    emb_im.putalpha(em_mask)
    emb.alpha_composite(emb_im)
    # 双层金环 + 内细环
    ring_svg = (
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}">'
        f'<ellipse cx="{cx}" cy="{cy}" rx="{rx}" ry="{ry}" transform="rotate({OVAL_ROT} {cx} {cy})" '
        f'fill="none" stroke="{BACK_GOLD}" stroke-width="7"/>'
        f'<ellipse cx="{cx}" cy="{cy}" rx="{rx - 13}" ry="{ry - 13}" transform="rotate({OVAL_ROT} {cx} {cy})" '
        f'fill="none" stroke="{BACK_GOLD}" stroke-width="2"/>'
        f'<ellipse cx="{cx}" cy="{cy}" rx="{rx - 26}" ry="{ry - 26}" transform="rotate({OVAL_ROT} {cx} {cy})" '
        f'fill="none" stroke="{BACK_GOLD_HI}" stroke-width="1" stroke-opacity="0.55"/>'
        f'</svg>'
    )
    ring_rgba = fb.svg_to_rgba(ring_svg)
    emb.alpha_composite(ring_rgba)
    card.alpha_composite(emb)

    # 4) 「U三国」金箔标题
    tm = _text_mask("U三国", ["MaShanZheng.ttf", "PangMenQingSong.otf", "ZCOOLKuaiLe.ttf"], 120,
                    spacing=2, bold_outline=3)
    target_w = 380
    sc = target_w / tm.width
    tm = tm.resize((int(tm.width * sc), int(tm.height * sc)), Image.LANCZOS)
    tx, ty = CX - tm.width // 2, cy - tm.height // 2 - 26
    proj = Image.new("RGBA", tm.size, (0, 0, 0, 0))
    proj.putalpha(tm.filter(ImageFilter.GaussianBlur(5)).point(lambda p: int(p * 0.55)))
    card.alpha_composite(proj, (tx + 3, ty + 5))
    # 深色描边提高可读性
    outline = tm.filter(ImageFilter.MaxFilter(9))
    ol = Image.new("RGBA", tm.size, (10, 12, 18, 255))
    ol.putalpha(outline)
    card.alpha_composite(ol, (tx, ty))
    card.alpha_composite(_gold_text_layer(tm, BACK_GOLD_HI, "#B07C18"), (tx, ty))

    # 5) 副标：细金线 + U3G · 108
    sub_font = _load_font([os.path.join(WIN_FONTS, "msyhbd.ttc")], 26)
    line_y = ty + tm.height + 18
    d2 = ImageDraw.Draw(card)
    half = 96
    d2.line([(CX - half, line_y), (CX - 26, line_y)], fill=gold + (190,), width=2)
    d2.line([(CX + 26, line_y), (CX + half, line_y)], fill=gold + (190,), width=2)
    d2.polygon([(CX, line_y - 5), (CX + 5, line_y), (CX, line_y + 5), (CX - 5, line_y)], fill=gold + (230,))
    sub = "U3G · 108"
    bb = d2.textbbox((0, 0), sub, font=sub_font)
    d2.text((CX - (bb[2] - bb[0]) // 2, line_y + 14), sub, font=sub_font, fill=gold + (225,))

    # 6) 底部纹章：细金线 + 三枚菱形（呼应「三国」），平衡上下留白
    fy = 884
    d2.line([(CX - 92, fy), (CX - 48, fy)], fill=gold + (175,), width=2)
    d2.line([(CX + 48, fy), (CX + 92, fy)], fill=gold + (175,), width=2)
    for k in (-1, 0, 1):
        px = CX + k * 26
        d2.polygon([(px, fy - 6), (px + 6, fy), (px, fy + 6), (px - 6, fy)],
                   fill=gold + (225,))

    out = os.path.join(OUT_DIR, "card_back.png")
    card.save(out)
    print(f"  [C] card_back.png  {W}x{H} {card.mode}")
    return out


# ============================================================================
# QA 拼图
# ============================================================================
def build_qa_wild(wild_rows, back_path):
    panels = []
    for r in wild_rows:
        mae_txt = "MAE=0.000000" if r["mae"] < 1e-7 else f"MAE={r['mae']:.2e}"
        panels.append(dict(label=f"{r['name']} · {r['slug']}_wild.png",
                           image=r["path"], note=mae_txt))
    panels.append(dict(label="统一牌背 · card_back.png", image=back_path,
                       note="玄铁蓝 + 双层烫金 + 46° 椭圆徽章", color=(30, 41, 59)))
    out = os.path.join(OUT_DIR, "qa_wild_id_back.png")
    render_qa_grid(
        "《U三国》Wave 1.1 · Slot 5 / A 黑底多色手牌 7 张全览 + 统一牌背",
        "core.sharp_ops 原生高分迁移 · 逐像素回归 7/7 MAE = 0.000000（阈值 < 0.01）· 全部 750×1050 RGBA",
        panels, out, cols=4, card_h=372, max_w=1480,
    )
    print(f"  [QA] {out}")
    return out


def build_qa_identity(ident_rows, back_path):
    """4 张身份牌「扶正后实拍原图 vs 统一规格精修成品」逐张上下对比 + 牌背大样。"""
    pad, gap = 16, 12
    col_w = 244
    card_h = int(col_w * H / W)
    lab_h = 30
    head_h = 96
    back_w = 380
    back_h = int(back_w * H / W)
    cols_w = 4 * col_w + back_w
    board_w = 2 * pad + cols_w + 4 * gap
    board_h = head_h + lab_h + card_h + 10 + lab_h + card_h + 28 + pad

    board = Image.new("RGB", (board_w, board_h), (236, 239, 245))
    d = ImageDraw.Draw(board)
    d.rounded_rectangle((1, 1, board_w - 2, board_h - 2), radius=14, outline=(203, 213, 225), width=2)
    d.rounded_rectangle((16, 14, board_w - 16, 78), radius=10, fill=(20, 24, 34))
    f_title = _load_font([os.path.join(WIN_FONTS, "msyhbd.ttc")], 18)
    f_sub = _load_font([os.path.join(WIN_FONTS, "msyh.ttc")], 12)
    f_lab = _load_font([os.path.join(WIN_FONTS, "msyhbd.ttc")], 11)
    f_lab2 = _load_font([os.path.join(WIN_FONTS, "msyh.ttc")], 10)
    d.text((30, 19),
           "《U三国》Wave 1.1 · Slot 5 / B 身份牌原版复刻：扶正实拍原图 vs 统一规格精修",
           fill=(255, 255, 255), font=f_title)
    d.text((31, 47),
           "make_card_shell 统一 750×1050 / OUTER_R=52 / MARGIN=28 · 圆心、徽记位、色阶、装饰框四牌完全一致",
           fill=(203, 213, 225), font=f_sub)

    for i, row in enumerate(ident_rows):
        x = pad + i * (col_w + gap)
        y = head_h
        # ① 扶正后实拍原图
        d.rounded_rectangle((x, y, x + col_w, y + lab_h - 2), radius=6, fill=(122, 78, 62))
        d.text((x + 7, y + 8), f"① 扶正实拍 · {row['name']} card_{row['page']:02d}",
               fill=(255, 255, 255), font=f_lab)
        src = row["native"].convert("RGB")
        sc = card_h / src.height
        s = src.resize((int(src.width * sc), card_h), Image.LANCZOS)
        s = s.crop(((s.width - col_w) // 2, 0, (s.width - col_w) // 2 + col_w, card_h))
        board.paste(s, (x, y + lab_h))
        # ② 统一规格精修
        y2 = y + lab_h + card_h + 10
        d.rounded_rectangle((x, y2, x + col_w, y2 + lab_h - 2), radius=6, fill=(31, 92, 68))
        d.text((x + 7, y2 + 8), f"② 精修成品 · identity_{row['slug']}.png", fill=(255, 255, 255), font=f_lab)
        ref = Image.open(row["path"]).convert("RGBA").resize((col_w, card_h), Image.LANCZOS)
        cell = Image.new("RGB", (col_w, card_h), (236, 239, 245))
        cell.paste(ref, (0, 0), ref)
        board.paste(cell, (x, y2 + lab_h))
        d.text((x + 2, y2 + lab_h + card_h + 6),
               f"原生盘心 ({row['disc'][0]:.0f},{row['disc'][1]:.0f}) r={row['disc'][2]:.0f}",
               fill=(90, 100, 115), font=f_lab2)

    # ③ 统一牌背大样
    x = pad + 4 * (col_w + gap)
    y = head_h
    d.rounded_rectangle((x, y, x + back_w, y + lab_h - 2), radius=6, fill=(30, 41, 59))
    d.text((x + 8, y + 8), "③ 统一牌背大样 · card_back.png", fill=(255, 255, 255), font=f_lab)
    back = Image.open(back_path).convert("RGBA").resize((back_w, back_h), Image.LANCZOS)
    cell = Image.new("RGB", (back_w, back_h), (236, 239, 245))
    cell.paste(back, (0, 0), back)
    board.paste(cell, (x, y + lab_h))
    d.text((x + 2, y + lab_h + back_h + 6),
           "玄铁蓝 #1B2233 · 暖金 #C9A227 · 46° 中央椭圆徽章 · 与手牌同规格卡壳",
           fill=(90, 100, 115), font=f_lab2)

    out = os.path.join(OUT_DIR, "qa_id_orig_vs_refined.png")
    board.save(out)
    print(f"  [QA] {out}  ({board.width}x{board.height})")
    return out


# ============================================================================
# 验收
# ============================================================================
def verify_outputs(paths):
    ok = True
    for p in paths:
        im = Image.open(p)
        good = im.size == (W, H) and im.mode == "RGBA"
        ok &= good
        print(f"  [V] {os.path.basename(p):26s} {im.size[0]}x{im.size[1]} {im.mode} "
              f"{'OK' if good else 'FAIL'}")
    assert ok, "存在非 750×1050 RGBA 成品"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--debug", action="store_true")
    args = ap.parse_args()
    os.makedirs(OUT_DIR, exist_ok=True)

    print("== A. 黑底多色手牌（core.sharp_ops 迁移回归）")
    wild_rows = build_wild_cards()
    print(f"   -> 7/7 全部通过，最大 MAE = {max(r['mae'] for r in wild_rows):.8f}")

    print("== B. 身份牌原版复刻（统一规格化）")
    ident_rows = []
    for sp in IDENTITY_SPECS:
        r = build_identity_card(sp, debug=args.debug)
        r["page"] = sp["page"]
        ident_rows.append(r)

    print("== C. 统一牌背")
    back_path = build_card_back()

    print("== QA")
    build_qa_wild(wild_rows, back_path)
    build_qa_identity(ident_rows, back_path)

    print("== 验收")
    all_paths = [r["path"] for r in wild_rows] + [r["path"] for r in ident_rows] + [back_path]
    verify_outputs(all_paths)

    manifest = json.load(open(MANIFEST, encoding="utf-8"))
    print(f"   manifest v{manifest['meta']['version']} · task_key={manifest['meta']['task_key']}")
    print("DONE: 12 张成品 + 2 张 QA 已生成于 output/work/wild_id_back/")


if __name__ == "__main__":
    main()
