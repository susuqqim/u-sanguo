#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
extractors/wild_sharp_fix.py · 黑底多色手牌「破圆大字」终版精修
==============================================================
task_key: u3k:fix-wild-v3

核心视觉原则（本版重写的根本出发点）
------------------------------------
实拍原版《U三国》手牌的文字是**叠压在中心白鹅蛋圆之上的主角**：
  * 字形外围有清晰白护边（halo），笔画尖端自然跨出白鹅蛋圆进入黑底；
  * 因此**绝不再用 detect_native_oval 的内缩腐蚀去削切字形边缘**，
    也**绝不为塞进白圆而缩小字形**。

本版与旧版（u3k:wild-surgical）的差异
------------------------------------
1. 彻底弃用 `& oval_safe`（MinFilter 内缩腐蚀）裁切：
   - 白填黑边字（偷梁换柱 / 无懈可击 / 闪 / 闪电）改用**未腐蚀原生白域**
     `erode(oval_raw, 5)` 作安全域，只借它排除卡边黑底，不再切削笔画；
   - 四色渐变字（危机四伏 / 无中生有 / 南蛮入侵）完全脱离椭圆约束，
     用 `oval ∪ dilate(oval,90)` 作允许域，黑底上的彩色破圆笔尖（sat>45）全数保留。
2. 尺寸与落位改为**原图 1:1 映射**：整幅原生扫描按
   `750/native_w × 1050/native_h` 直接映射到卡面，字形位置/大小零妥协
   （= 用户口径 gw/native_w*750、gh/native_h*1050），不再走 540/505 固定小盒。
3. 渲染改为「原生分辨率整层合成 → 2× S-curve → 一次性 LANCZOS」：
   halo / 白填 / 黑描边三层共用同一变换，永不失配。
4. 逐卡根治：
   - card_21 闪 / card_23 闪电：`drop_shadow` 按连通域亮度均值（>90 = 深灰
     浪折阴影，真墨 ≈30）整块剔除左下角孤立细长三角，字身一像素不动；
   - card_23 闪电「电」底钩：`rebuild_hook` 从原图闭合白芯出发，用**圆盘核**
     外扩 stroke_r 合成完整圆润的 乚 描边，置换塌陷残线与暗折阴影，
     fill_enclosed 恢复饱满纯白内芯，右端黑边圆头由 5px 纯白外护边与黑底分离；
   - card_18 危机四伏「四」：旧补丁 `restore_stroke_band` 会在有墨列上
     直接 top[i]..bot[i] 全填，把底横上缘顶进右侧内白腔 → 方形青绿疙瘩。
     本版改为 `bridge_hbar`：仅在底横自己的 y 带内按左右**完好列**的
     上下沿线性插值补齐，绝不越过底横上沿 1px；
   - card_20 无懈可击：`ink_t=128 / close_k=5`，保住「懈」内部白缝通透。

产出
----
  7 张 750×1050 RGBA -> output/work/wild_sharp_fix/{slug}_wild.png
  qa_wild_all7_vs_orig.png  7 组「原图 vs 精修」同尺寸左右对照
  qa_wild_4fixes_zoom.png   400% 特写：电底钩 / 四去疙瘩 / 破圆护边 / 侵双缝
"""

from __future__ import annotations

import os
import sys
from collections import deque

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

_HERE = os.path.dirname(os.path.abspath(__file__))
_ROOT = os.path.dirname(_HERE)
if _ROOT not in sys.path:
    sys.path.insert(0, _ROOT)

from core import sharp_ops as so              # noqa: E402
from core.frame_base import W, H              # noqa: E402

OUT_DIR = os.path.join(_ROOT, "output", "work", "wild_sharp_fix")
WIN_FONTS = r"C:\Windows\Fonts"

HALO_PX = 5.0          # 成品像素：字形外围纯白护边


# ============================================================================
# 0. 基础算子（本地实现，core 只读复用）
# ============================================================================
def fill_enclosed(stroke: np.ndarray) -> np.ndarray:
    """外部泛洪填洞：返回「墨线 + 所有被墨线闭合包围的背景」（= 字形实心体）。"""
    h, w = stroke.shape
    inv = ~stroke
    outside = np.zeros((h, w), dtype=np.bool_)
    q = deque()
    for y, x in ((0, 0), (0, w - 1), (h - 1, 0), (h - 1, w - 1)):
        if inv[y, x] and not outside[y, x]:
            outside[y, x] = True
            q.append((y, x))
    while q:
        y, x = q.popleft()
        for ny, nx in ((y - 1, x), (y + 1, x), (y, x - 1), (y, x + 1)):
            if 0 <= ny < h and 0 <= nx < w and inv[ny, nx] and not outside[ny, nx]:
                outside[ny, nx] = True
                q.append((ny, nx))
    return ~outside


def disk_dilate(mask: np.ndarray, r: int) -> np.ndarray:
    """欧氏圆盘膨胀（真圆核，绝不用方形 MaxFilter）：dilate(mask, disk(r))。"""
    h, w = mask.shape
    out = np.zeros((h, w), np.bool_)
    pad_w = w + 2 * r
    for dy in range(-r, r + 1):
        dx = int(np.floor(np.sqrt(max(0.0, r * r - dy * dy))))
        p = np.zeros((h, pad_w), np.bool_)
        p[:, r:r + w] = mask
        cs = np.cumsum(p, axis=1, dtype=np.int32)
        cs = np.concatenate([np.zeros((h, 1), np.int32), cs], axis=1)
        k = 2 * dx + 1
        win = (cs[:, k:] - cs[:, :-k]) > 0            # 水平膨胀 2dx+1
        sub = win[:, r - dx: r - dx + w]
        if dy >= 0:
            out[dy:, :] |= sub[:h - dy, :]
        else:
            out[:h + dy, :] |= sub[-dy:, :]
    return out


def central_component(mask: np.ndarray) -> np.ndarray:
    """只保留包含画面中心的连通域（排除左上/右下角标白块对椭圆的污染）。"""
    h, w = mask.shape
    ys, xs = np.where(mask)
    if ys.size == 0:
        return mask
    cy, cx = h // 2, w // 2
    if not mask[cy, cx]:
        i = int(np.argmin((ys - cy) ** 2 + (xs - cx) ** 2))
        cy, cx = int(ys[i]), int(xs[i])
    out = np.zeros_like(mask)
    out[cy, cx] = True
    q = deque([(cy, cx)])
    while q:
        y, x = q.popleft()
        for ny, nx in ((y - 1, x), (y + 1, x), (y, x - 1), (y, x + 1)):
            if 0 <= ny < h and 0 <= nx < w and mask[ny, nx] and not out[ny, nx]:
                out[ny, nx] = True
                q.append((ny, nx))
    return out


def lumsat(arr):
    R, G, B = arr[:, :, 0], arr[:, :, 1], arr[:, :, 2]
    lum = 0.299 * R + 0.587 * G + 0.114 * B
    sat = np.maximum(np.maximum(R, G), B) - np.minimum(np.minimum(R, G), B)
    return lum, sat


def detect_oval_raw(arr: np.ndarray) -> np.ndarray:
    """原生白鹅蛋圆**未腐蚀**版（基线 detect_native_oval 去掉最后那步 MinFilter）。"""
    h, w, _ = arr.shape
    lum, _ = lumsat(arr)
    seed = lum > 155
    seed[: int(h * 0.14), :] = False
    seed[int(h * 0.87):, :] = False
    seed[:, : int(w * 0.03)] = False
    seed[:, int(w * 0.97):] = False
    filled = so.fill_small_holes(so.morph_close(seed, 9), max_hole_area=int(h * w * 0.35))
    return central_component(filled)


# ============================================================================
# 1. 字形掩码（不做椭圆内缩裁切）
# ============================================================================
def grad_mask(arr: np.ndarray, oval: np.ndarray, spec) -> np.ndarray:
    """四色渐变字：彩色判据（含跨出白圆的黑底笔尖），is_swirl 原判据不动。"""
    h, w, _ = arr.shape
    lum, sat = lumsat(arr)
    is_swirl = (lum > 110) & (arr[:, :, 2] >= arr[:, :, 0] - 3) & (sat < 28)

    ys, xs = np.where(oval)
    grow = spec["grow"]
    zone = np.zeros((h, w), np.bool_)
    zone[max(0, ys.min() - grow): ys.max() + grow,
         max(0, xs.min() - grow): xs.max() + grow] = True

    g = ((sat > 22) | (lum < 178)) & (~is_swirl) & (lum > 45) & zone
    g[: int(h * 0.20), :] = False
    g[int(h * 0.75):, :] = False
    g[:, : int(w * 0.07)] = False
    g[:, int(w * 0.93):] = False

    scale_a = (w / 750.0) ** 2
    g = so.cc_filter(g, min_area=int(260 * scale_a))
    g = so.morph_close(g, spec["close_k"])
    g = so.fill_small_holes(g, max_hole_area=int(spec["hole"] * scale_a))
    return g


def ink_mask(arr: np.ndarray, oval: np.ndarray, spec):
    """白填黑边字：返回 (ink, body)。ink=黑描边线，body=字形实心（含纯白芯）。"""
    h, w, _ = arr.shape
    lum, _ = lumsat(arr)
    # 安全域：仅用于排掉卡边黑底，不做笔画切削。
    # 先对白域做一次 close(15) 把「墨线贴椭圆边」造成的缺口补平
    #（否则「电」底钩右端下行的描边会被当作椭圆外黑底切掉，环一开白芯就没了）。
    safe = so.morph_erode(so.morph_close(oval, 15), 5)

    ink = (lum < spec["ink_t"]) & safe
    ink = so.cc_filter(ink, min_area=int(120 * (w / 750.0) ** 2))
    if spec.get("drop_shadow"):
        # 深灰浪折阴影（lum 均值 >90，远高于真墨 ≈30）不是字：整块剔除，
        # 只保留属于字形主体的连通域（闪 / 闪电 左下角的孤立细长三角即此物）。
        labels, comps = so._label_components(ink)
        keep = np.zeros_like(ink)
        for c in comps:
            m = labels == c["label"]
            if lum[m].mean() <= spec["shadow_lum"]:
                keep |= m
        ink = keep
    ink = so.morph_close(ink, 3)
    if spec["bridge_k"] > 3:                          # 只在需要处桥接断环（如「电」底钩）
        ink = so.morph_close(ink, spec["bridge_k"])
    body = ink | fill_enclosed(ink)
    return ink, body


def rebuild_hook(arr: np.ndarray, ink: np.ndarray, spec) -> tuple:
    """
    「电」字 乚 底钩无损重建（几何解法）。

    原图里底钩的**纯白内芯四周被黑边 100% 严密包死**：
      1) 取「电」字闭合白芯 core（lum>130 的封闭白域，与底钩区域重叠最多者）；
      2) core_vis = core & (lum > white_t) 去掉灰边毛刺 → 真实白芯；
      3) hook_whole = disk_dilate(core_vis, stroke_r)（圆盘核，圆润平滑）；
         hook_stroke = hook_whole & ~core_vis → 与原生笔画同宽的完整描边；
      4) 底钩区域内旧墨（塌陷残线 + 暗折阴影）整块置换为该完美描边，
         再 fill_enclosed 恢复饱满纯白内芯；区域外的笔画 1:1 不动。
    返回 (ink, body)。
    """
    h, w, _ = arr.shape
    lum, _ = lumsat(arr)
    y0, y1, x0, x1 = spec["zone"]
    zone = np.zeros((h, w), np.bool_)
    zone[y0:y1, x0:x1] = True

    labels, comps = so._label_components(lum > 130)
    best, best_ov = None, 0
    for c in comps:                                   # 排除外层大白鹅蛋圆与细白条
        if not (20000 <= c["area"] <= 150000):
            continue
        ov = int(((labels == c["label"]) & zone).sum())
        if ov > best_ov:
            best, best_ov = c, ov
    if best is None:
        return ink, ink | fill_enclosed(ink)

    core_vis = (labels == best["label"]) & (lum > spec["white_t"])
    ring = disk_dilate(core_vis, int(spec["stroke_r"])) & ~core_vis

    # 并集：原生笔画 1:1 原样保留（含左下尖端），圆环只负责补全塌陷处缺口；
    # 白芯内部绝不允许残留墨点（清掉旧的塌陷残线）。
    ink = (ink | ring) & ~so.morph_erode(core_vis, 5)
    return ink, ink | fill_enclosed(ink)


def bridge_hbar(mask: np.ndarray, x0: int, x1: int, y0: int, y1: int) -> np.ndarray:
    """
    水平底横断口修复（危机四伏「四」）。

    只在该横画自己的 y 带 [y0,y1) 内作业：
      · 以左右「单段且厚度达标」的完好列为锚点，线性插值出每列的上下沿；
      · 每列只填 [插值上沿, 插值下沿]，因此**永远不会越过底横上沿**，
        不会向右侧内白腔凸出任何疙瘩。
    """
    sub = mask[y0:y1, x0:x1]
    hh, ww = sub.shape
    top = np.full(ww, -1, np.int32)
    bot = np.full(ww, -1, np.int32)
    for i in range(ww):
        col = np.flatnonzero(sub[:, i])
        if col.size == 0:
            continue
        if (np.diff(col) > 1).any():                  # 多段 → 不是本横画，弃用
            continue
        top[i], bot[i] = col[0], col[-1]
    thick = np.where(top >= 0, bot - top + 1, 0)
    good = thick >= max(6, int(hh * 0.55))
    if good.sum() < 2:
        return mask

    gx = np.flatnonzero(good)
    out = sub.copy()
    # 只在首尾「完好列」之间插值补齐：绝不向横画左右两端之外长出任何方块
    for i in range(int(gx[0]), int(gx[-1]) + 1):
        L = gx[gx < i]
        R = gx[gx > i]
        if L.size and R.size:
            a, b = L[-1], R[0]
            t = (i - a) / float(b - a)
            ti = top[a] + (top[b] - top[a]) * t
            bi = bot[a] + (bot[b] - bot[a]) * t
        elif L.size:
            ti, bi = top[L[-1]], bot[L[-1]]
        elif R.size:
            ti, bi = top[R[0]], bot[R[0]]
        else:
            continue
        lo, hi = int(round(ti)), int(round(bi))
        out[max(0, lo):hi + 1, i] = True
    mask[y0:y1, x0:x1] = out
    return mask


# ============================================================================
# 2. 原生分辨率整层合成
# ============================================================================
def _alpha_layer(size, mask, color, soft=0.9, outer=0):
    """二值 mask -> RGBA 层（color 填充，alpha=mask；outer>0 先外扩）。"""
    if outer:
        mask = so.morph_dilate(mask, 2 * outer + 1)
    a = Image.fromarray((mask.astype(np.uint8) * 255), "L")
    if soft:
        a = a.filter(ImageFilter.GaussianBlur(soft))
    im = Image.new("RGBA", size, tuple(color) + (255,))
    im.putalpha(a)
    return im


def halo_radius(nw: int, nh: int) -> int:
    """5 合成像素护边 -> 原生像素半径（x/y 各半，向上取整保险）。"""
    return max(2, int(round(HALO_PX * 0.5 * (nw / float(W) + nh / float(H)))))


def build_native_layer(arr: np.ndarray, spec) -> tuple:
    h, w, _ = arr.shape
    oval = detect_oval_raw(arr)
    r = halo_radius(w, h)
    layer = Image.new("RGBA", (w, h), (0, 0, 0, 0))

    if spec["mode"] == "grad":
        body = grad_mask(arr, oval, spec)
        if spec.get("si_bridge"):
            body = bridge_hbar(body, *spec["si_bridge"])
        ys, xs = np.where(body)
        by0, by1, bx0, bx1 = ys.min(), ys.max() + 1, xs.min(), xs.max() + 1
        layer.alpha_composite(_alpha_layer((w, h), body, (255, 255, 255), 0.9, r))
        grad = so.make_vivid_u3g_gradient(bx1 - bx0, by1 - by0)      # 锚在字形块上
        fill = Image.fromarray(grad, "RGB").convert("RGBA")
        fill.putalpha(_alpha_layer((w, h), body, (255, 255, 255), 0.6).getchannel("A")
                      .crop((bx0, by0, bx1, by1)))
        layer.alpha_composite(fill, (bx0, by0))
    else:
        ink, body = ink_mask(arr, oval, spec)
        if spec.get("tip_win"):
            x0, x1, y0, y1 = spec["tip_win"]
            sub = so.morph_close(ink[y0:y1, x0:x1], spec["tip_close"])
            ink = ink.copy()
            ink[y0:y1, x0:x1] = sub
            body = ink | fill_enclosed(ink)
        if spec.get("hook_rebuild"):
            ink, body = rebuild_hook(arr, ink, spec["hook_rebuild"])
        layer.alpha_composite(_alpha_layer((w, h), body, (255, 255, 255), 0.9, r))
        layer.alpha_composite(_alpha_layer((w, h), body, (255, 255, 255), 0.9))
        layer.alpha_composite(_alpha_layer((w, h), ink, (12, 14, 18), 0.7))
        ys, xs = np.where(body)
        by0, by1, bx0, bx1 = ys.min(), ys.max() + 1, xs.min(), xs.max() + 1
    return layer, (int(bx0), int(by0), int(bx1), int(by1))


# ============================================================================
# 3. 落卡：原生 -> 750×1050（预乘 + 2× S-curve + 一次 LANCZOS）
# ============================================================================
def _resize_pm(im: Image.Image, size) -> np.ndarray:
    arr = np.asarray(im.convert("RGBA"), dtype=np.float32)
    a = arr[:, :, 3:4] / 255.0
    pm = np.concatenate([arr[:, :, :3] * a, arr[:, :, 3:4]], axis=2)
    out = Image.fromarray(np.clip(pm + 0.5, 0, 255).astype(np.uint8), "RGBA")
    out = out.resize(size, Image.LANCZOS)
    o = np.asarray(out, dtype=np.float32)
    aa = o[:, :, 3:4] / 255.0
    rgb = np.where(aa > 1e-4, o[:, :, :3] / np.maximum(aa, 1e-4), 0.0)
    return np.clip(np.concatenate([rgb, o[:, :, 3:4]], axis=2), 0, 255).astype(np.uint8)


def to_card(layer: Image.Image) -> Image.Image:
    hi = _resize_pm(layer, (W * 2, H * 2))
    al = hi[:, :, 3].astype(np.float32)
    hi[:, :, 3] = np.clip((al - 118.0) / 20.0 * 255.0, 0, 255).astype(np.uint8)
    lo = _resize_pm(Image.fromarray(hi, "RGBA"), (W, H))
    return Image.fromarray(lo, "RGBA")


# ============================================================================
# 4. 逐卡规格
# ============================================================================
SPECS = [
    dict(page=18, rot=0,  slug="weijisifu",       cn="危机四伏",
         mode="grad",    badge="white",      close_k=9, hole=300, grow=46,
         si_bridge=(130, 480, 1033, 1076)),
    dict(page=19, rot=0,  slug="toulianghuanzhu", cn="偷梁换柱",
         mode="outline", badge="white_ink",  ink_t=132, bridge_k=9),
    dict(page=20, rot=0,  slug="wuxiekeji",       cn="无懈可击",
         mode="outline", badge="white_ink",  ink_t=128, bridge_k=5),
    dict(page=21, rot=90, slug="shan",            cn="闪",
         mode="outline", badge="white",      ink_t=132, bridge_k=9,
         drop_shadow=True, shadow_lum=90),
    dict(page=22, rot=0,  slug="wuzhongshengyou", cn="无中生有",
         mode="grad",    badge="grad4_card", close_k=9, hole=300, grow=46),
    dict(page=23, rot=90, slug="shandian",        cn="闪电",
         mode="outline", badge="white",      ink_t=138, bridge_k=15,
         drop_shadow=True, shadow_lum=90,
         hook_rebuild=dict(zone=(1030, 10 ** 6, 300, 830),
                           white_t=150, stroke_r=9)),
    dict(page=24, rot=0,  slug="nanmanruqin",     cn="南蛮入侵",
         mode="grad",    badge="grad4_paw",  close_k=3, hole=60, grow=46),
]


def badge_for(nat, kind):
    """角标：white 一律收紧 ROI 下边界 0.24->0.20（切掉「+4」下方白三角）。"""
    if kind != "white":
        return so.extract_wild_badge(nat, kind)
    arr = np.array(nat, dtype=np.float32)
    h, w, _ = arr.shape
    roi = arr[int(h * 0.01): int(h * 0.20), int(w * 0.01): int(w * 0.34)]
    lum, _ = lumsat(roi)
    scale_a = (w / 750.0) ** 2
    m = lum > 165
    m = so.cc_filter(m, min_area=int(500 * scale_a))
    m = so.morph_close(m, 3)
    m = so.fill_small_holes(m, max_hole_area=int(120 * scale_a))
    a = so.crisp_fit_binary_to_box(m, 152, 152, padding=4, smooth_r=1.0)
    im = Image.new("RGBA", (152, 152), (255, 255, 255, 255))
    im.putalpha(a)
    return im


def build_card(s) -> tuple:
    nat = so.load_wild_native(s["page"], s["rot"])
    arr = np.array(nat, dtype=np.float32)
    nw, nh = nat.size

    layer, bbox = build_native_layer(arr, s)
    bx0, by0, bx1, by1 = bbox
    gw, gh = bx1 - bx0, by1 - by0
    fw, fh = gw * W / float(nw), gh * H / float(nh)

    card = so.make_blank_classic_frame("wild")
    badge = badge_for(nat, s["badge"])
    card.alpha_composite(badge, (48, 48))
    card.alpha_composite(badge.rotate(180), (W - 48 - 152, H - 48 - 152))
    card.alpha_composite(to_card(layer), (0, 0))

    assert card.size == (W, H) and card.mode == "RGBA", s["slug"]
    card.save(os.path.join(OUT_DIR, f"{s['slug']}_wild.png"))
    print(f"  [ok] {s['cn']:5s} native={nw}x{nh} glyph={gw}x{gh}px "
          f"-> 成品 {fw:.0f}x{fh:.0f}px  ({s['slug']})")
    return card, nat


# ============================================================================
# 5. QA
# ============================================================================
def _font(size, bold=True):
    from PIL import ImageFont
    for n in (("msyhbd.ttc", "msyh.ttc") if bold else ("msyh.ttc",)):
        p = os.path.join(WIN_FONTS, n)
        if os.path.exists(p):
            try:
                return ImageFont.truetype(p, size)
            except OSError:
                pass
    return ImageFont.load_default()


def _cardref(nat):
    """原图 -> 750×1050（与精修完全相同的 1:1 映射口径）。"""
    return nat.convert("RGB").resize((W, H), Image.LANCZOS)


def build_qa_all7(cards, nats):
    """7 组「原图 vs 精修」同尺寸左右对照（4+3 两行，宽 ≤1480）。"""
    CH = 236
    CW = int(round(CH * W / H))
    PAD, GAP, PGAP = 14, 10, 6
    head = 76
    cols = 4
    pair_w = CW * 2 + PGAP
    rows = 2
    board_w = PAD * 2 + cols * pair_w + (cols - 1) * GAP
    row_h = 26 + CH + 14
    board_h = head + rows * row_h + PAD
    board = Image.new("RGB", (board_w, board_h), (236, 240, 246))
    d = ImageDraw.Draw(board)
    d.rounded_rectangle((1, 1, board_w - 2, board_h - 2), radius=14,
                        outline=(196, 208, 222), width=2)
    d.rounded_rectangle((14, 12, board_w - 14, head - 8), radius=10, fill=(18, 22, 32))
    d.text((28, 18), "《U三国》黑底多色手牌 · 7 张「实拍原图 vs 本次精修终版」同尺寸 1:1 对照",
           fill=(255, 255, 255), font=_font(19))
    d.text((29, 45), "左=原图（同一 750×1050 映射口径）  右=精修终版   ·   字形按原图真实比例落位，无缩水 / 无裁切 / 无蓝浪卷三角",
           fill=(198, 212, 228), font=_font(11, False))

    for idx, s in enumerate(SPECS):
        r, c = divmod(idx, cols)
        x = PAD + c * (pair_w + GAP)
        y = head + r * row_h
        d.rounded_rectangle((x, y, x + pair_w, y + 24), radius=6, fill=(30, 41, 59))
        d.text((x + 8, y + 5), f"{s['cn']} · {s['page']:02d}", fill=(255, 255, 255),
               font=_font(11))
        for j, (im, tag, col) in enumerate((
                (_cardref(nats[s["slug"]]), "原图", (120, 132, 150)),
                (cards[s["slug"]].convert("RGB"), "精修终版", (14, 132, 88)))):
            xx = x + j * (CW + PGAP)
            yy = y + 26
            d.rounded_rectangle((xx - 1, yy - 1, xx + CW + 1, yy + CH + 1), radius=5,
                                fill=(255, 255, 255), outline=(205, 214, 226))
            board.paste(im.resize((CW, CH), Image.LANCZOS), (xx, yy))
            d.rounded_rectangle((xx, yy + CH + 1, xx + 52, yy + CH + 13), radius=3, fill=col)
            d.text((xx + 5, yy + CH), tag, fill=(255, 255, 255), font=_font(9))

    path = os.path.join(OUT_DIR, "qa_wild_all7_vs_orig.png")
    board.save(path)
    print(f"  [qa] {os.path.basename(path)}  {board.size}")
    return path


# 400% 特写：(标题, slug, 原图裁剪框, 说明)
ZOOMS = [
    ("① 闪电「电」底钩", "shandian", (340, 1030, 830, 1230),
     "饱满白芯 · 右端圆头闭合"),
    ("② 危机四伏「四」", "weijisifu", (150, 800, 600, 1080),
     "底横平滑 · 内白腔零疙瘩"),
    ("③ 偷梁换柱 破圆", "toulianghuanzhu", (80, 360, 480, 700),
     "外缘笔尖完整跨出白圆"),
    ("④ 无懈可击「懈」", "wuxiekeji", (600, 420, 1010, 780),
     "外缘护边 · 内白缝通透"),
    ("⑤ 南蛮入侵「侵」", "nanmanruqin", (700, 780, 900, 980),
     "「彐」两道白横缝分离"),
    ("⑥ 危机四伏「+4」", "weijisifu", (0, 0, 349, 320),
     "角标下方零白三角"),
]


def build_qa_zoom(nats, cards):
    CW, CH = 306, 208
    PAD, GAP, PGAP, IGAP = 16, 16, 6, 12
    head = 80
    block_w = CW * 2 + PGAP
    cols = 2
    rows = (len(ZOOMS) + cols - 1) // cols
    row_h = 28 + CH + 22
    board_w = PAD * 2 + cols * block_w + (cols - 1) * GAP
    board_h = head + rows * row_h + PAD
    board = Image.new("RGB", (board_w, board_h), (236, 240, 246))
    d = ImageDraw.Draw(board)
    d.rounded_rectangle((1, 1, board_w - 2, board_h - 2), radius=14,
                        outline=(196, 208, 222), width=2)
    d.rounded_rectangle((14, 12, board_w - 14, head - 8), radius=10, fill=(18, 22, 32))
    d.text((28, 18), "《U三国》黑底手牌 · 本次 3 项精修 · 400% 特写（左=原图  右=精修终版）",
           fill=(255, 255, 255), font=_font(19))
    d.text((29, 45), "电底钩纯白内芯闭合 / 四字去疙瘩 / 破圆护边 / 侵字双缝 —— 全部按原图真实大字比例落位",
           fill=(198, 212, 228), font=_font(11, False))

    for idx, (title, slug, box, note) in enumerate(ZOOMS):
        r, c = divmod(idx, cols)
        x = PAD + c * (block_w + GAP)
        y = head + r * row_h
        s = next(t for t in SPECS if t["slug"] == slug)
        nat = nats[slug]
        nw, nh = nat.size
        fx0 = int(round(box[0] * W / nw))
        fx1 = int(round(box[2] * W / nw))
        fy0 = int(round(box[1] * H / nh))
        fy1 = int(round(box[3] * H / nh))

        d.rounded_rectangle((x, y, x + block_w, y + 26), radius=6, fill=(30, 41, 59))
        d.text((x + 8, y + 3), title, fill=(255, 255, 255), font=_font(12))
        d.text((x + 8, y + 14), note, fill=(252, 205, 196), font=_font(8, False))

        panes = [(nat.convert("RGB").crop(box), "原图 ×4.0", (120, 132, 150)),
                 (cards[slug].convert("RGB").crop((fx0, fy0, fx1, fy1)),
                  "精修终版 ×4.0", (14, 132, 88))]
        for j, (im, tag, col) in enumerate(panes):
            xx = x + j * (CW + PGAP)
            yy = y + 30
            thumb = _fit(im, (CW, CH))
            ox = xx + (CW - thumb.width) // 2
            oy = yy + (CH - thumb.height) // 2
            d.rectangle((xx, yy, xx + CW, yy + CH), fill=(255, 255, 255))
            board.paste(thumb, (ox, oy))
            d.rectangle((xx, yy, xx + CW, yy + CH), outline=(205, 214, 226))
            d.rounded_rectangle((xx, yy + CH + 2, xx + 88, yy + CH + 14), radius=3, fill=col)
            d.text((xx + 5, yy + CH + 2), tag, fill=(255, 255, 255), font=_font(9))

    path = os.path.join(OUT_DIR, "qa_wild_4fixes_zoom.png")
    board.save(path)
    print(f"  [qa] {os.path.basename(path)}  {board.size}")
    return path


def _fit(im: Image.Image, size):
    """等比放进单元格（不裁切）。"""
    tw, th = size
    sc = min(tw / im.width, th / im.height)
    return im.resize((max(1, int(round(im.width * sc))), max(1, int(round(im.height * sc)))),
                     Image.LANCZOS)


# ============================================================================
# 6. main
# ============================================================================
def main():
    os.makedirs(OUT_DIR, exist_ok=True)
    print("== 逐卡生成（原图 1:1 落位，无缩水 / 无裁切）")
    cards, nats = {}, {}
    for s in SPECS:
        card, nat = build_card(s)
        cards[s["slug"]], nats[s["slug"]] = card, nat
    print("== QA")
    build_qa_all7(cards, nats)
    build_qa_zoom(nats, cards)
    print("DONE")


if __name__ == "__main__":
    main()
