"""
core/sharp_ops.py · v2 超锐利算子库（冻结共享底座）
=====================================================================
本模块是已验收 v2 引擎的「无损抽离」版本，分三层：

A. 形态学 / 抗锯齿基础算子
   cc_filter, fill_small_holes, morph_close, morph_open, morph_dilate,
   morph_erode, crisp_fit_binary_to_box

B. 黑底多色牌引擎（与 scripts/refine_wild_sharp.py 逐像素一致）
   load_wild_native, make_vivid_u3g_gradient, detect_native_oval,
   extract_wild_gradient_glyph, extract_wild_outline_glyph, extract_wild_badge,
   compose_sharp_grad4_card, compose_sharp_outline_card

C. 单色手牌原生高分引擎（绝不先缩到 750）
   load_mono_native, detect_mono_oval_native, extract_mono_glyph_native,
   extract_mono_badge_native, make_vertical_gradient, compose_sharp_mono_card

D. 量产质检
   render_qa_grid

核心信条：分割、去噪、连通域、补洞全部在原生扫描分辨率完成；
仅在最后一次「落盒」时做超采样 + 陡峭 S-curve + LANCZOS 降采样，
从根上杜绝三重模糊。
"""

from __future__ import annotations

import math
import os
from collections import deque
from typing import Iterable, Sequence

import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFont

try:  # 包内导入（推荐）
    from .frame_base import (
        W, H, OUTER_R, MARGIN, BODY_R, CX, CY,
        OVAL_RX, OVAL_RY, OVAL_ROT, SWIRL_SCALE,
        ROOT, PAGES_DIR, PAL,
        MASK_OUTER, MASK_BODY, MASK_OVAL, MASK_SWIRL_SAFE,
        MASK_SWIRL_LIGHT, MASK_SWIRL_FOLD,
        hex_to_rgb, svg_to_rgba, svg_to_alpha, solid_masked,
        make_blank_classic_frame, make_card_shell,
    )
except ImportError:  # 允许 `python sharp_ops.py` 同目录直跑
    from frame_base import (  # type: ignore
        W, H, OUTER_R, MARGIN, BODY_R, CX, CY,
        OVAL_RX, OVAL_RY, OVAL_ROT, SWIRL_SCALE,
        ROOT, PAGES_DIR, PAL,
        MASK_OUTER, MASK_BODY, MASK_OVAL, MASK_SWIRL_SAFE,
        MASK_SWIRL_LIGHT, MASK_SWIRL_FOLD,
        hex_to_rgb, svg_to_rgba, svg_to_alpha, solid_masked,
        make_blank_classic_frame, make_card_shell,
    )

WIN_FONTS = r"C:\Windows\Fonts"


# ============================================================================
# A. 形态学与超锐利抗锯齿基础算子
# ============================================================================
def cc_filter(mask_bool, min_area=120):
    """4-邻域连通域过滤：剔除面积 < min_area 的孤立噪点。"""
    h, w = mask_bool.shape
    visited = np.zeros((h, w), dtype=np.bool_)
    out = np.zeros((h, w), dtype=np.bool_)
    ys, xs = np.where(mask_bool)
    for y0, x0 in zip(ys.tolist(), xs.tolist()):
        if visited[y0, x0]:
            continue
        q = deque([(y0, x0)])
        visited[y0, x0] = True
        comp = [(y0, x0)]
        while q:
            y, x = q.popleft()
            for ny, nx in ((y - 1, x), (y + 1, x), (y, x - 1), (y, x + 1)):
                if 0 <= ny < h and 0 <= nx < w and mask_bool[ny, nx] and not visited[ny, nx]:
                    visited[ny, nx] = True
                    q.append((ny, nx))
                    comp.append((ny, nx))
        if len(comp) >= min_area:
            for cy, cx in comp:
                out[cy, cx] = True
    return out


def fill_small_holes(mask_bool, max_hole_area=400):
    """填平面积 <= max_hole_area 的内部封闭空洞（保留真正的汉字中空结构）。"""
    h, w = mask_bool.shape
    inv = ~mask_bool
    visited = np.zeros((h, w), dtype=np.bool_)
    out = mask_bool.copy()
    q = deque()
    for x in range(w):
        if inv[0, x]:
            visited[0, x] = True
            q.append((0, x))
        if inv[h - 1, x]:
            visited[h - 1, x] = True
            q.append((h - 1, x))
    for y in range(h):
        if inv[y, 0] and not visited[y, 0]:
            visited[y, 0] = True
            q.append((y, 0))
        if inv[y, w - 1] and not visited[y, w - 1]:
            visited[y, w - 1] = True
            q.append((y, w - 1))
    while q:
        y, x = q.popleft()
        for ny, nx in ((y - 1, x), (y + 1, x), (y, x - 1), (y, x + 1)):
            if 0 <= ny < h and 0 <= nx < w and inv[ny, nx] and not visited[ny, nx]:
                visited[ny, nx] = True
                q.append((ny, nx))
    ys, xs = np.where(inv & (~visited))
    for y0, x0 in zip(ys.tolist(), xs.tolist()):
        if visited[y0, x0]:
            continue
        q = deque([(y0, x0)])
        visited[y0, x0] = True
        comp = [(y0, x0)]
        while q:
            y, x = q.popleft()
            for ny, nx in ((y - 1, x), (y + 1, x), (y, x - 1), (y, x + 1)):
                if 0 <= ny < h and 0 <= nx < w and inv[ny, nx] and not visited[ny, nx]:
                    visited[ny, nx] = True
                    q.append((ny, nx))
                    comp.append((ny, nx))
        if len(comp) <= max_hole_area:
            for cy, cx in comp:
                out[cy, cx] = True
    return out


def morph_close(mask_bool, k=3):
    im = Image.fromarray((mask_bool.astype(np.uint8) * 255), mode="L")
    im = im.filter(ImageFilter.MaxFilter(k)).filter(ImageFilter.MinFilter(k))
    return np.array(im) > 127


def morph_open(mask_bool, k=3):
    im = Image.fromarray((mask_bool.astype(np.uint8) * 255), mode="L")
    im = im.filter(ImageFilter.MinFilter(k)).filter(ImageFilter.MaxFilter(k))
    return np.array(im) > 127


def morph_dilate(mask_bool, k=3):
    im = Image.fromarray((mask_bool.astype(np.uint8) * 255), mode="L")
    return np.array(im.filter(ImageFilter.MaxFilter(k))) > 127


def morph_erode(mask_bool, k=3):
    im = Image.fromarray((mask_bool.astype(np.uint8) * 255), mode="L")
    return np.array(im.filter(ImageFilter.MinFilter(k))) > 127


def crisp_fit_binary_to_box(mask_bool, box_w, box_h, padding=0, smooth_r=1.0, supersample=2):
    """
    【零三重模糊核心算法】
    原生高分二值掩码 -> 紧致裁切 -> 一次微平滑 -> 目标盒 2x 锐利 S-curve -> 一次性 LANCZOS 降采样。
    边缘宽度严格控制在 ~1.0px，印刷级锐利。
    """
    ys, xs = np.where(mask_bool)
    if len(ys) == 0:
        return Image.new("L", (box_w, box_h), 0)
    pad = 4
    h, w = mask_bool.shape
    y0, y1 = max(0, ys.min() - pad), min(h, ys.max() + pad + 1)
    x0, x1 = max(0, xs.min() - pad), min(w, xs.max() + pad + 1)
    crop_u8 = (mask_bool[y0:y1, x0:x1].astype(np.uint8) * 255)
    crop_im = Image.fromarray(crop_u8, mode="L")

    if smooth_r > 0:
        crop_im = crop_im.filter(ImageFilter.GaussianBlur(smooth_r))

    tw, th = (box_w - 2 * padding) * supersample, (box_h - 2 * padding) * supersample
    scale = min(tw / crop_im.width, th / crop_im.height)
    nw, nh = max(1, int(round(crop_im.width * scale))), max(1, int(round(crop_im.height * scale)))
    resized = crop_im.resize((nw, nh), Image.BICUBIC)
    arr = np.array(resized, dtype=np.float32)
    sharp = np.clip((arr - 118.0) / 20.0 * 255.0, 0, 255).astype(np.uint8)
    hi_canvas = Image.new("L", (box_w * supersample, box_h * supersample), 0)
    hi_canvas.paste(Image.fromarray(sharp, mode="L"), ((box_w * supersample - nw) // 2, (box_h * supersample - nh) // 2))
    return hi_canvas.resize((box_w, box_h), Image.LANCZOS)


# ============================================================================
# B. 黑底多色牌 v2 引擎（算法逐行对齐 refine_wild_sharp.py，禁止改动）
# ============================================================================
def load_wild_native(page_num, rotate_ccw=0):
    """原生高分辨率加载黑底牌主体（不预先缩到 750x1050！）"""
    im = Image.open(os.path.join(PAGES_DIR, f"card_{page_num:02d}.jpg")).convert("RGB")
    w, h = im.size
    im = im.crop((0, 0, w, int(h * 0.91)))
    if rotate_ccw:
        im = im.rotate(rotate_ccw, expand=True)
    arr = np.array(im, dtype=np.float32)
    body = (arr[:, :, 0] < 60) & (arr[:, :, 1] < 60) & (arr[:, :, 2] < 65)
    xs = np.where(body.sum(axis=0) > body.shape[0] * 0.08)[0]
    ys = np.where(body.sum(axis=1) > body.shape[1] * 0.08)[0]
    return im.crop((int(xs[0]), int(ys[0]), int(xs[-1]) + 1, int(ys[-1]) + 1))


def make_vivid_u3g_gradient(w, h):
    """
    鲜亮零混灰四色渐变（3×3 关键色锚点 + BICUBIC，全程不经过灰褐死区）。
    返回 np.uint8 (h, w, 3)。
    """
    grid = np.array([
        [[255, 56, 28],  [255, 108, 18], [255, 156, 10]],
        [[246, 72, 92],  [252, 148, 28], [255, 194, 12]],
        [[28, 140, 255], [46, 182, 118], [92, 186, 22]],
    ], dtype=np.float32)
    small = Image.fromarray(grid.astype(np.uint8), mode="RGB")
    big = small.resize((w, h), Image.BICUBIC)
    return np.array(big, dtype=np.uint8)


def detect_native_oval(arr):
    """在原生高分辨率黑底图上自适应找到纯白中心椭圆内部。"""
    h, w, _ = arr.shape
    lum = 0.299 * arr[:, :, 0] + 0.587 * arr[:, :, 1] + 0.114 * arr[:, :, 2]
    seed = lum > 155
    seed[: int(h * 0.14), :] = False
    seed[int(h * 0.87) :, :] = False
    seed[:, : int(w * 0.03)] = False
    seed[:, int(w * 0.97) :] = False
    filled = fill_small_holes(morph_close(seed, 9), max_hole_area=int(h * w * 0.35))
    k = max(9, int(w * 0.015) | 1)
    safe = np.array(Image.fromarray((filled.astype(np.uint8) * 255), mode="L").filter(ImageFilter.MinFilter(k))) > 128
    return safe


def extract_wild_gradient_glyph(native_im):
    """原生高分提取四色渐变 4 字（危机四伏 / 无中生有 / 南蛮入侵）。"""
    arr = np.array(native_im, dtype=np.float32)
    h, w, _ = arr.shape
    R, G, B = arr[:, :, 0], arr[:, :, 1], arr[:, :, 2]
    lum = 0.299 * R + 0.587 * G + 0.114 * B
    sat = np.maximum(np.maximum(R, G), B) - np.minimum(np.minimum(R, G), B)
    oval_safe = detect_native_oval(arr)

    is_swirl = (lum > 110) & (B >= R - 3) & (sat < 28)
    g_mask = ((sat > 22) | (lum < 178)) & (~is_swirl) & oval_safe & (lum > 45)
    g_mask[: int(h * 0.21), :] = False
    g_mask[int(h * 0.745) :, :] = False
    g_mask[:, : int(w * 0.09)] = False
    g_mask[:, int(w * 0.91) :] = False

    min_a = int((w / 750.0) ** 2 * 260)
    g_mask = cc_filter(g_mask, min_area=min_a)
    g_mask = morph_close(g_mask, 9)
    g_mask = fill_small_holes(g_mask, max_hole_area=int((w / 750.0) ** 2 * 300))
    return g_mask


def extract_wild_outline_glyph(native_im, layout_type="char4"):
    """原生高分提取白填粗黑边文字（偷梁换柱 / 无懈可击 / 闪 / 闪电）。返回 (whole, stroke)。"""
    arr = np.array(native_im, dtype=np.float32)
    h, w, _ = arr.shape
    lum = 0.299 * arr[:, :, 0] + 0.587 * arr[:, :, 1] + 0.114 * arr[:, :, 2]
    oval_safe = detect_native_oval(arr)

    oval_med = float(np.median(lum[oval_safe]))
    ink_thresh = min(142.0, oval_med * 0.52)

    stroke = (lum < ink_thresh) & oval_safe
    y_top = 0.22 if layout_type == "char1" else 0.18
    y_bot = 0.77 if layout_type == "char1" else 0.82
    stroke[: int(h * y_top), :] = False
    stroke[int(h * y_bot) :, :] = False
    stroke[:, : int(w * 0.08)] = False
    stroke[:, int(w * 0.92) :] = False

    min_a = int((w / 750.0) ** 2 * 220)
    stroke = cc_filter(stroke, min_area=min_a)
    stroke = morph_close(stroke, 5)
    stroke = morph_dilate(stroke, 3)

    inv = ~stroke
    outside = np.zeros((h, w), dtype=np.bool_)
    q = deque([(0, 0), (0, w - 1), (h - 1, 0), (h - 1, w - 1)])
    for py, px in list(q):
        outside[py, px] = True
    while q:
        y, x = q.popleft()
        for ny, nx in ((y - 1, x), (y + 1, x), (y, x - 1), (y, x + 1)):
            if 0 <= ny < h and 0 <= nx < w and inv[ny, nx] and not outside[ny, nx]:
                outside[ny, nx] = True
                q.append((ny, nx))
    whole = ~outside
    return whole, stroke


def extract_wild_badge(native_im, badge_kind):
    """
    原生高分提取黑底卡左上角标（右侧由合成阶段 180° 镜像）。
    badge_kind: white / white_ink / grad4_paw / grad4_card
    """
    arr = np.array(native_im, dtype=np.float32)
    h, w, _ = arr.shape
    roi = arr[int(h * 0.01) : int(h * 0.24), int(w * 0.01) : int(w * 0.34)]
    R, G, B = roi[:, :, 0], roi[:, :, 1], roi[:, :, 2]
    lum = 0.299 * R + 0.587 * G + 0.114 * B
    sat = np.maximum(np.maximum(R, G), B) - np.minimum(np.minimum(R, G), B)
    scale_a = (w / 750.0) ** 2

    if badge_kind == "white":
        m = lum > 165
        m = cc_filter(m, min_area=int(500 * scale_a))
        m = morph_close(m, 3)
        m = fill_small_holes(m, max_hole_area=int(120 * scale_a))
        a = crisp_fit_binary_to_box(m, 152, 152, padding=4, smooth_r=1.0)
        im = Image.new("RGBA", (152, 152), (255, 255, 255, 255))
        im.putalpha(a)
        return im

    elif badge_kind == "white_ink":
        wp = cc_filter(lum > 148, min_area=int(1200 * scale_a))
        body = fill_small_holes(morph_close(wp, 5), max_hole_area=int(45000 * scale_a))
        body = cc_filter(body, min_area=int(3500 * scale_a))
        ink = cc_filter(body & (lum < 135), min_area=int(25 * scale_a))
        ink = morph_dilate(ink, 3) & body
        ys, xs = np.where(body)
        pad = 4
        y0, y1 = max(0, ys.min() - pad), min(body.shape[0], ys.max() + pad + 1)
        x0, x1 = max(0, xs.min() - pad), min(body.shape[1], xs.max() + pad + 1)
        b_crop = body[y0:y1, x0:x1]
        i_crop = ink[y0:y1, x0:x1]
        bh_c, bw_c = b_crop.shape
        S = 2
        sc = min((144 * S) / bw_c, (144 * S) / bh_c)
        nw, nh = int(round(bw_c * sc)), int(round(bh_c * sc))

        def to_aa(mb, sr=0.9):
            cim = Image.fromarray((mb.astype(np.uint8) * 255), mode="L").filter(ImageFilter.GaussianBlur(sr))
            r = np.array(cim.resize((nw, nh), Image.BICUBIC), dtype=np.float32)
            sh = np.clip((r - 118.0) / 20.0 * 255.0, 0, 255).astype(np.uint8)
            c = Image.new("L", (152 * S, 152 * S), 0)
            c.paste(Image.fromarray(sh, mode="L"), ((152 * S - nw) // 2, (152 * S - nh) // 2))
            return c.resize((152, 152), Image.LANCZOS)

        ba = to_aa(b_crop, 1.0)
        ia = to_aa(i_crop, 0.7)
        out = Image.new("RGBA", (152, 152), (255, 255, 255, 255))
        out.putalpha(ba)
        ink_im = Image.new("RGBA", (152, 152), (14, 16, 22, 255))
        ink_im.putalpha(ia)
        out.alpha_composite(ink_im)
        return out

    elif badge_kind == "grad4_paw":
        rmax = np.maximum(np.maximum(R, G), B)
        m = (rmax > 90) & (sat > 28)
        m = cc_filter(m, min_area=int(180 * scale_a))
        m = morph_close(m, 3)
        m = fill_small_holes(m, max_hole_area=int(900 * scale_a))
        a = crisp_fit_binary_to_box(m, 152, 152, padding=4, smooth_r=1.0)
        grad = make_vivid_u3g_gradient(152, 152)
        im = Image.fromarray(grad, mode="RGB").convert("RGBA")
        im.putalpha(a)
        return im

    elif badge_kind == "grad4_card":
        rmax = np.maximum(np.maximum(R, G), B)
        color_part = cc_filter((rmax > 85) & (sat > 26), min_area=int(300 * scale_a))
        body = fill_small_holes(morph_close(color_part, 5), max_hole_area=int(35000 * scale_a))
        body = cc_filter(body, min_area=int(3000 * scale_a))
        ink = cc_filter(body & (lum < 115), min_area=int(25 * scale_a))
        ink = morph_dilate(ink, 3) & body
        ys, xs = np.where(body)
        pad = 4
        y0, y1 = max(0, ys.min() - pad), min(body.shape[0], ys.max() + pad + 1)
        x0, x1 = max(0, xs.min() - pad), min(body.shape[1], xs.max() + pad + 1)
        b_crop = body[y0:y1, x0:x1]
        i_crop = ink[y0:y1, x0:x1]
        bh_c, bw_c = b_crop.shape
        S = 2
        sc = min((144 * S) / bw_c, (144 * S) / bh_c)
        nw, nh = int(round(bw_c * sc)), int(round(bh_c * sc))

        def to_aa(mb, sr=0.9):
            cim = Image.fromarray((mb.astype(np.uint8) * 255), mode="L").filter(ImageFilter.GaussianBlur(sr))
            r = np.array(cim.resize((nw, nh), Image.BICUBIC), dtype=np.float32)
            sh = np.clip((r - 118.0) / 20.0 * 255.0, 0, 255).astype(np.uint8)
            c = Image.new("L", (152 * S, 152 * S), 0)
            c.paste(Image.fromarray(sh, mode="L"), ((152 * S - nw) // 2, (152 * S - nh) // 2))
            return c.resize((152, 152), Image.LANCZOS)

        ba = to_aa(b_crop, 1.0)
        ia = to_aa(i_crop, 0.7)
        grad = make_vivid_u3g_gradient(152, 152)
        out = Image.fromarray(grad, mode="RGB").convert("RGBA")
        out.putalpha(ba)
        ink_im = Image.new("RGBA", (152, 152), (16, 18, 24, 255))
        ink_im.putalpha(ia)
        out.alpha_composite(ink_im)
        return out

    raise ValueError(f"unknown badge_kind={badge_kind!r}")


def compose_sharp_grad4_card(native_im, badge_kind):
    """黑底四色渐变卡合成（角标 + 白描边 + 暗暖收边 + 鲜亮渐变正文）。"""
    card = make_blank_classic_frame("wild")
    badge = extract_wild_badge(native_im, badge_kind)
    card.alpha_composite(badge, (48, 48))
    card.alpha_composite(badge.rotate(180), (W - 48 - 152, H - 48 - 152))

    g_bool = extract_wild_gradient_glyph(native_im)
    bw, bh = 540, 505
    g_alpha = crisp_fit_binary_to_box(g_bool, bw, bh, padding=18, smooth_r=1.0, supersample=2)

    white_out = g_alpha.filter(ImageFilter.MaxFilter(15)).filter(ImageFilter.GaussianBlur(0.5))
    white_rgba = Image.new("RGBA", (bw, bh), (255, 255, 255, 255))
    white_rgba.putalpha(white_out)

    rim_alpha = g_alpha.filter(ImageFilter.MaxFilter(3))
    rim_rgba = Image.new("RGBA", (bw, bh), (45, 28, 22, 255))
    rim_rgba.putalpha(rim_alpha.point(lambda p: int(p * 0.28)))

    grad_rgb = make_vivid_u3g_gradient(bw, bh)
    fill_rgba = Image.fromarray(grad_rgb, mode="RGB").convert("RGBA")
    fill_rgba.putalpha(g_alpha)

    ox, oy = (W - bw) // 2, (H - bh) // 2
    card.alpha_composite(white_rgba, (ox, oy))
    card.alpha_composite(rim_rgba, (ox, oy))
    card.alpha_composite(fill_rgba, (ox, oy))
    return card


def compose_sharp_outline_card(native_im, badge_kind, layout_type="char4"):
    """黑底白填黑粗边卡合成（角标 + 5px 白隔离晕 + 纯白芯 + 纯黑描边）。"""
    card = make_blank_classic_frame("wild")
    badge = extract_wild_badge(native_im, badge_kind)
    card.alpha_composite(badge, (48, 48))
    card.alpha_composite(badge.rotate(180), (W - 48 - 152, H - 48 - 152))

    whole_b, stroke_b = extract_wild_outline_glyph(native_im, layout_type)
    box_map = {"char1": (420, 440), "char2": (430, 610), "char4": (540, 505)}
    bw, bh = box_map[layout_type]

    ys, xs = np.where(whole_b)
    pad = 6
    y0, y1 = max(0, ys.min() - pad), min(whole_b.shape[0], ys.max() + pad + 1)
    x0, x1 = max(0, xs.min() - pad), min(whole_b.shape[1], xs.max() + pad + 1)
    w_crop = whole_b[y0:y1, x0:x1]
    s_crop = stroke_b[y0:y1, x0:x1]

    S = 2
    tw, th = (bw - 32) * S, (bh - 32) * S
    sc = min(tw / w_crop.shape[1], th / w_crop.shape[0])
    nw, nh = int(round(w_crop.shape[1] * sc)), int(round(w_crop.shape[0] * sc))

    def to_sharp(mb, sr):
        cim = Image.fromarray((mb.astype(np.uint8) * 255), mode="L").filter(ImageFilter.GaussianBlur(sr))
        r = np.array(cim.resize((nw, nh), Image.BICUBIC), dtype=np.float32)
        sh = np.clip((r - 118.0) / 20.0 * 255.0, 0, 255).astype(np.uint8)
        c = Image.new("L", (bw * S, bh * S), 0)
        c.paste(Image.fromarray(sh, mode="L"), ((bw * S - nw) // 2, (bh * S - nh) // 2))
        return c.resize((bw, bh), Image.LANCZOS)

    w_aa = to_sharp(w_crop, 1.0)
    s_aa = to_sharp(s_crop, 0.85)

    halo_aa = w_aa.filter(ImageFilter.MaxFilter(11)).filter(ImageFilter.GaussianBlur(0.5))
    halo_rgba = Image.new("RGBA", (bw, bh), (255, 255, 255, 255))
    halo_rgba.putalpha(halo_aa)

    fill_rgba = Image.new("RGBA", (bw, bh), (255, 255, 255, 255))
    fill_rgba.putalpha(w_aa)

    stroke_rgba = Image.new("RGBA", (bw, bh), (12, 14, 18, 255))
    stroke_rgba.putalpha(s_aa)

    ox, oy = (W - bw) // 2, (H - bh) // 2
    card.alpha_composite(halo_rgba, (ox, oy))
    card.alpha_composite(fill_rgba, (ox, oy))
    card.alpha_composite(stroke_rgba, (ox, oy))
    return card


# ============================================================================
# C. 单色手牌原生高分引擎
# ============================================================================
def _as_rgb_array(im) -> np.ndarray:
    if isinstance(im, Image.Image):
        return np.array(im.convert("RGB"), dtype=np.float32)
    arr = np.array(im, dtype=np.float32)
    if arr.ndim == 2:
        arr = np.stack([arr, arr, arr], axis=-1)
    return arr


def _mono_body_mask(arr: np.ndarray) -> np.ndarray:
    """黄面（含深暗黄）印刷卡身掩码：自动排除扫描背景与实体白色物理外框。"""
    R, G, B = arr[:, :, 0], arr[:, :, 1], arr[:, :, 2]
    m = (R > 95) & (G > 70) & (B < 105) & ((R - B) > 40) & ((G - B) > 18)
    if m.mean() < 0.06:  # 极端曝光兜底：改用色相/饱和度判据
        sat = np.maximum(np.maximum(R, G), B) - np.minimum(np.minimum(R, G), B)
        m = (sat > 55) & (R > 80) & (G > 60) & (R >= B + 30)
    return m


def load_mono_native(page_num, rotate_ccw=0):
    """
    原生高分加载单色手牌（绝不缩放到 750×1050）：
      1) 去掉底部夸克扫描王水印条（9%）；
      2) 横拍牌按 rotate_ccw 扶正；
      3) 用黄面色块行列投影定位真实印刷卡面，自动裁除扫描仪背景与实体白色物理外框；
         对 card_08 雷杀 / card_17 乐不思蜀 这类「深暗黄 + 物理白边」健壮，
         同时不切伤 card_07 土杀 等已贴边牌面（投影阈值 8%，只响应贯穿性主体）。

    返回 RGB PIL.Image，尺寸为原生印刷卡面像素（约 1040~1160 × 1500~1680）。
    """
    im = Image.open(os.path.join(PAGES_DIR, f"card_{page_num:02d}.jpg")).convert("RGB")
    w, h = im.size
    im = im.crop((0, 0, w, int(h * 0.91)))
    if rotate_ccw:
        im = im.rotate(rotate_ccw, expand=True)

    arr = _as_rgb_array(im)
    m = _mono_body_mask(arr)
    col_hits = m.sum(axis=0) > m.shape[0] * 0.08
    row_hits = m.sum(axis=1) > m.shape[1] * 0.08
    xs = np.where(col_hits)[0]
    ys = np.where(row_hits)[0]
    if len(xs) < 2 or len(ys) < 2:
        return im
    x0, x1 = int(xs[0]), int(xs[-1]) + 1
    y0, y1 = int(ys[0]), int(ys[-1]) + 1
    return im.crop((x0, y0, x1, y1))


def _label_components(mask_bool):
    """4-邻域连通域标记，返回 (labels int32, comps list[dict])。"""
    h, w = mask_bool.shape
    labels = np.zeros((h, w), dtype=np.int32)
    comps = []
    ys, xs = np.where(mask_bool)
    for y0, x0 in zip(ys.tolist(), xs.tolist()):
        if labels[y0, x0]:
            continue
        lbl = len(comps) + 1
        q = deque([(y0, x0)])
        labels[y0, x0] = lbl
        area = 0
        ymin = ymax = y0
        xmin = xmax = x0
        sy = sx = 0
        while q:
            y, x = q.popleft()
            area += 1
            sy += y
            sx += x
            if y < ymin: ymin = y
            if y > ymax: ymax = y
            if x < xmin: xmin = x
            if x > xmax: xmax = x
            for ny, nx in ((y - 1, x), (y + 1, x), (y, x - 1), (y, x + 1)):
                if 0 <= ny < h and 0 <= nx < w and mask_bool[ny, nx] and not labels[ny, nx]:
                    labels[ny, nx] = lbl
                    q.append((ny, nx))
        comps.append(dict(label=lbl, area=area, y0=ymin, y1=ymax + 1, x0=xmin, x1=xmax + 1,
                          cy=sy / area, cx=sx / area))
    return labels, comps


def _largest_component(mask_bool):
    labels, comps = _label_components(mask_bool)
    if not comps:
        return np.zeros_like(mask_bool, dtype=np.bool_)
    best = max(comps, key=lambda c: c["area"])
    return labels == best["label"]


def detect_mono_oval_native(arr, erode_px=20):
    """
    自适应检测原生分辨率下的白圆心（明黄 / 深暗黄扫描件通用）。

    做法：
      1) 以「高亮度 + 低饱和 + 高蓝通道」锁定白/灰白圆心种子（黄底 B 很低，天然排除顶部与边缘黄框）；
      2) 闭运算 + 大孔补洞 + 连通域，取最大白域；
      3) 用设计椭圆 (OVAL_RX, OVAL_RY, 46°) 按白域面积反算原生比例，生成解析椭圆；
      4) 若解析椭圆与白域覆盖率不足（透视/反光偏差大）则退回白域腐蚀结果。

    返回与 arr 同尺寸的 bool 蒙版。
    """
    arr = _as_rgb_array(arr)
    h, w, _ = arr.shape
    R, G, B = arr[:, :, 0], arr[:, :, 1], arr[:, :, 2]
    lum = 0.299 * R + 0.587 * G + 0.114 * B
    sat = np.maximum(np.maximum(R, G), B) - np.minimum(np.minimum(R, G), B)

    seed = (lum > 140) & (sat < 80) & (B > 100)
    seed[: int(h * 0.10), :] = False
    seed[int(h * 0.90) :, :] = False
    seed[:, : int(w * 0.06)] = False
    seed[:, int(w * 0.94) :] = False

    filled = fill_small_holes(morph_close(seed, 7), max_hole_area=int(h * w * 0.35))
    blob = _largest_component(filled)
    area = float(blob.sum())
    k = max(3, int(erode_px) * 2 + 1)

    if area < 0.02 * h * w:
        # 没有可靠白域：退回中央安全椭圆
        cy, cx = CY * h / H, CX * w / W
        s = w / 750.0
        rx, ry = OVAL_RX * s, OVAL_RY * s
        ell = _ellipse_mask(h, w, cx, cy, rx, ry, OVAL_ROT)
        return morph_erode(ell, k)

    ys, xs = np.where(blob)
    cy, cx = float(ys.mean()), float(xs.mean())
    s = math.sqrt(area / (math.pi * OVAL_RX * OVAL_RY))
    s_lo, s_hi = 0.80 * w / 750.0, 1.25 * w / 750.0
    s = min(max(s, s_lo), s_hi)

    ell = _ellipse_mask(h, w, cx, cy, OVAL_RX * s, OVAL_RY * s, OVAL_ROT)
    covered = float((ell & blob).sum()) / max(1.0, float(ell.sum()))
    if covered >= 0.55:
        return morph_erode(ell, k)
    return morph_erode(blob, k)


def _ellipse_mask(h, w, cx, cy, rx, ry, rot_deg):
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    dx = xx - cx
    dy = yy - cy
    t = math.radians(rot_deg)
    u = dx * math.cos(t) + dy * math.sin(t)
    v = -dx * math.sin(t) + dy * math.cos(t)
    return (u / rx) ** 2 + (v / ry) ** 2 <= 1.0


def extract_mono_glyph_native(native_im, oval_erode=20, min_area=180, close_k=3, max_hole_area=240):
    """
    在原生高分白圆心内精准提取橙黄主字形二值掩码。

    颜色判据 (R-G>25, R-B>70, G<215) 对明黄与深暗黄扫描件同样有效：
      * 橙色主字 (约 240,150,20) 命中；
      * 淡黄云水浪卷 (约 255,240,150) 因 R-G≈15 被干净排除；
      * 白角标/白底因 R-B≈0 被排除。
    细笔画不做开运算，只在 3px 闭运算内连通，避免吃掉撇/捺尖端。
    """
    arr = _as_rgb_array(native_im)
    h, w, _ = arr.shape
    R, G, B = arr[:, :, 0], arr[:, :, 1], arr[:, :, 2]
    lum = 0.299 * R + 0.587 * G + 0.114 * B

    oval = detect_mono_oval_native(arr, erode_px=oval_erode)
    g = ((R - G) > 25) & ((R - B) > 70) & (G < 215) & (B < 175) & (lum > 55)
    g &= oval
    g[: int(h * 0.08), :] = False
    g[int(h * 0.92) :, :] = False
    g[:, : int(w * 0.05)] = False
    g[:, int(w * 0.95) :] = False

    # 连通域过滤：绝对下限 min_area + 相对下限 2% 主字面积
    # （原生高分下灰尘/纸屑可能高达数百像素，只靠 min_area 会漏进成品）
    labels, comps = _label_components(g)
    if comps:
        main_area = max(c["area"] for c in comps)
        floor = max(float(min_area), 0.02 * main_area)
        keep = [c["label"] for c in comps if c["area"] >= floor]
        g = np.isin(labels, keep) if keep else np.zeros_like(g, dtype=np.bool_)
    else:
        g = np.zeros_like(g, dtype=np.bool_)
    if close_k and close_k > 1:
        g = morph_close(g, int(close_k) | 1)
    g = fill_small_holes(g, max_hole_area=int(max_hole_area))
    return g


def extract_mono_badge_native(native_im, corner="tl", roi_frac=(0.02, 0.02, 0.30, 0.25),
                              min_area=100, close_k=3, max_hole_area=180):
    """
    在原生高分角区精准提取白色角标二值掩码。

    * 白色判据 B>128 & sat<70：黄底 (B≈0~30) 与淡黄云纹 (sat≈100) 均被排除；
    * 连通域聚类只保留角标簇（最大域 + 邻近同量级部件），剔除边缘白线与灰尘点；
    * 不做开运算，保留锁链细环、准星十字、雪花细尖等结构。
    """
    arr = _as_rgb_array(native_im)
    h, w, _ = arr.shape
    fx0, fy0, fx1, fy1 = roi_frac
    x0, x1 = int(w * fx0), int(w * fx1)
    y0, y1 = int(h * fy0), int(h * fy1)
    if corner == "tr":
        x0, x1 = w - x1, w - x0
    elif corner == "bl":
        y0, y1 = h - y1, h - y0
    elif corner == "br":
        x0, x1 = w - x1, w - x0
        y0, y1 = h - y1, h - y0

    roi = arr[y0:y1, x0:x1]
    R, G, B = roi[:, :, 0], roi[:, :, 1], roi[:, :, 2]
    lum = 0.299 * R + 0.587 * G + 0.114 * B
    sat = np.maximum(np.maximum(R, G), B) - np.minimum(np.minimum(R, G), B)

    white = (B > 128) & (sat < 70) & (lum > 130) & ((R - B) < 105)
    labels, comps = _label_components(white)
    keep = np.zeros_like(white, dtype=np.bool_)
    if comps:
        comps.sort(key=lambda c: c["area"], reverse=True)
        main = comps[0]
        diag = math.hypot(main["x1"] - main["x0"], main["y1"] - main["y0"])
        area_floor = max(float(min_area), 0.18 * main["area"])
        for c in comps:
            if c["area"] < area_floor:
                continue
            dist = math.hypot(c["cx"] - main["cx"], c["cy"] - main["cy"])
            if dist <= max(diag, 1.6 * math.hypot(main["x1"] - main["x0"], main["y1"] - main["y0"]) * 0.5):
                keep[labels == c["label"]] = True

    if close_k and close_k > 1:
        keep = morph_close(keep, int(close_k) | 1)
    keep = fill_small_holes(keep, max_hole_area=int(max_hole_area))
    keep = cc_filter(keep, min_area=int(min_area))

    out = np.zeros((h, w), dtype=np.bool_)
    out[y0:y1, x0:x1] = keep
    return out


def make_vertical_gradient(w, h, top_hex, bottom_hex):
    """垂直线性渐变（numpy，全程不依赖 SVG 渐变）。返回 np.uint8 (h, w, 3)。"""
    c0 = np.array(hex_to_rgb(top_hex), dtype=np.float32)
    c1 = np.array(hex_to_rgb(bottom_hex), dtype=np.float32)
    t = np.linspace(0.0, 1.0, h, dtype=np.float32)[:, None, None]
    rgb = (c0 * (1.0 - t) + c1 * t)
    return np.broadcast_to(rgb, (h, w, 3)).astype(np.uint8)


def _blend_hex(a_hex, b_hex, t):
    ca, cb = hex_to_rgb(a_hex), hex_to_rgb(b_hex)
    return "#%02X%02X%02X" % tuple(int(round(ca[i] * (1 - t) + cb[i] * t)) for i in range(3))


GLYPH_BOX = {"char1": (430, 450), "char2": (430, 620), "char4": (540, 505)}


def compose_sharp_mono_card(color_key, badge_mask, glyph_mask, layout_type="char2",
                            badge_box=148, badge_pos=(48, 48), glyph_box=None,
                            glyph_smooth_r=0.85, badge_smooth_r=0.8, outline_px=3):
    """
    单色手牌 v2 超锐利合成：
      * 一次 crisp_fit_binary_to_box 落位（无三重模糊）；
      * 主字 = 垂直亮色渐变 + 柔和白描边护边（防云水底纹干扰字缘）；
      * 角标 = 纯白填充 + 浅色细边护廓，严格 180° 镜像到右下角。
    """
    ck = PAL["colors"][color_key]
    card = make_blank_classic_frame(color_key)

    # ---- 角标：纯白填充 + 浅色细边（先画边、再压白，细边只露出 1~3px）----
    b_alpha = crisp_fit_binary_to_box(badge_mask, badge_box, badge_box,
                                      padding=4, smooth_r=badge_smooth_r)
    edge_hex = _blend_hex(ck["bg"], "#FFFFFF", 0.55)
    edge_alpha = b_alpha.filter(ImageFilter.MaxFilter(int(outline_px) * 2 + 1)).filter(
        ImageFilter.GaussianBlur(0.45))
    edge_rgba = Image.new("RGBA", (badge_box, badge_box), hex_to_rgb(edge_hex) + (255,))
    edge_rgba.putalpha(edge_alpha.point(lambda p: int(p * 0.92)))

    badge_rgba = Image.new("RGBA", (badge_box, badge_box), (0, 0, 0, 0))
    badge_rgba.alpha_composite(edge_rgba)
    white_rgba = Image.new("RGBA", (badge_box, badge_box), (255, 255, 255, 255))
    white_rgba.putalpha(b_alpha)
    badge_rgba.alpha_composite(white_rgba)
    card.alpha_composite(badge_rgba, badge_pos)
    card.alpha_composite(badge_rgba.rotate(180),
                         (W - badge_pos[0] - badge_box, H - badge_pos[1] - badge_box))

    # ---- 主字：白描边护边 + 垂直亮色渐变 ----
    bw, bh = glyph_box if glyph_box else GLYPH_BOX[layout_type]
    g_alpha = crisp_fit_binary_to_box(glyph_mask, bw, bh, padding=16, smooth_r=glyph_smooth_r)

    halo_alpha = g_alpha.filter(ImageFilter.MaxFilter(int(outline_px) * 2 + 1)).filter(
        ImageFilter.GaussianBlur(0.6))
    halo_rgba = Image.new("RGBA", (bw, bh), (255, 255, 255, 255))
    halo_rgba.putalpha(halo_alpha)

    grad_rgb = make_vertical_gradient(bw, bh, ck["textTop"], ck["textBottom"])
    fill_rgba = Image.fromarray(grad_rgb, mode="RGB").convert("RGBA")
    fill_rgba.putalpha(g_alpha)

    ox, oy = (W - bw) // 2, (H - bh) // 2
    card.alpha_composite(halo_rgba, (ox, oy))
    card.alpha_composite(fill_rgba, (ox, oy))
    return card


# ============================================================================
# D. 量产质检拼图（宽屏一屏一览 + 中文字体自动加载）
# ============================================================================
def _load_font(size, bold=True):
    names = ("msyhbd.ttc", "msyh.ttc", "simhei.ttf") if bold else ("msyh.ttc", "simhei.ttf", "msyhbd.ttc")
    for name in names:
        path = os.path.join(WIN_FONTS, name)
        if os.path.exists(path):
            try:
                return ImageFont.truetype(path, size)
            except OSError:
                continue
    return ImageFont.load_default()


def render_qa_grid(title, subtitle, panels, out_path, cols=None, card_h=360, max_w=1480):
    """
    统一横向 QA 拼接图：自动适配屏幕宽度，带清晰中文标题/分栏标注。

    panels 每项支持：
      * (label, image)
      * (label, image, note)
      * {"label":..., "image":..., "note":..., "color":(r,g,b)}
    image 可为 PIL.Image 或路径（PNG/JPG；RGBA 会保留透明底）。
    返回生成的 PIL.Image。
    """
    items = []
    for p in panels:
        if isinstance(p, dict):
            label = p.get("label", "")
            image = p["image"]
            note = p.get("note")
            color = p.get("color")
        elif len(p) == 3:
            label, image, note = p
            color = None
        else:
            label, image = p
            note = None
            color = None
        if not isinstance(image, Image.Image):
            image = Image.open(image)
        items.append((str(label), image, note, color))

    n = len(items)
    if n == 0:
        raise ValueError("panels is empty")

    pad, gap = 18, 14
    card_w = max(1, int(round(card_h * W / H)))
    cell_w = card_w + 12
    label_h = 36
    if cols is None:
        cols = max(1, min(n, (max_w - 2 * pad + gap) // (cell_w + gap)))
    cols = max(1, min(int(cols), n))
    # 指定列数超出 max_w 时等比缩小卡片，确保始终一屏完整可览（不裁切）
    max_cell_w = (max_w - 2 * pad - (cols - 1) * gap) // cols
    if cell_w > max_cell_w:
        card_w = max(60, max_cell_w - 12)
        card_h = max(1, int(round(card_w * H / W)))
        cell_w = card_w + 12
    rows = (n + cols - 1) // cols

    head_h = 92
    board_w = 2 * pad + cols * cell_w + (cols - 1) * gap
    board_w = min(max_w, board_w)
    board_h = head_h + rows * (card_h + label_h + 10) + (rows - 1) * gap + pad

    board = Image.new("RGB", (board_w, board_h), (235, 239, 245))
    d = ImageDraw.Draw(board)
    d.rounded_rectangle((1, 1, board_w - 2, board_h - 2), radius=14, outline=(203, 213, 225), width=2)

    d.rounded_rectangle((16, 14, board_w - 16, 78), radius=10, fill=(24, 28, 38))
    d.text((32, 22), str(title), fill=(255, 255, 255), font=_load_font(20, True))
    if subtitle:
        d.text((33, 50), str(subtitle), fill=(203, 213, 225), font=_load_font(13, False))

    palette = [(30, 41, 59), (185, 65, 35), (37, 99, 235), (16, 145, 95),
               (126, 34, 206), (180, 83, 9), (8, 118, 145)]

    for idx, (label, image, note, color) in enumerate(items):
        r, c = divmod(idx, cols)
        x = pad + c * (cell_w + gap)
        y = head_h + r * (card_h + label_h + 10 + gap)
        d.rounded_rectangle((x, y, x + cell_w, y + card_h + label_h + 8),
                            radius=10, fill=(255, 255, 255), outline=(203, 213, 225), width=2)
        bar = color if color else palette[idx % len(palette)]
        d.rounded_rectangle((x, y, x + cell_w, y + label_h), radius=8, fill=bar)
        d.rectangle((x, y + label_h - 8, x + cell_w, y + label_h), fill=bar)
        d.text((x + 8, y + (4 if note else 9)), label, fill=(255, 255, 255), font=_load_font(12, True))
        if note:
            d.text((x + 8, y + 19), str(note), fill=(241, 245, 249), font=_load_font(10, False))

        thumb = image.convert("RGBA").resize((card_w, card_h), Image.LANCZOS)
        board.paste(thumb, (x + (cell_w - card_w) // 2, y + label_h + 2), thumb)

    os.makedirs(os.path.dirname(os.path.abspath(out_path)), exist_ok=True)
    board.save(out_path)
    return board


__all__ = [
    # A
    "cc_filter", "fill_small_holes", "morph_close", "morph_open",
    "morph_dilate", "morph_erode", "crisp_fit_binary_to_box",
    # B
    "load_wild_native", "make_vivid_u3g_gradient", "detect_native_oval",
    "extract_wild_gradient_glyph", "extract_wild_outline_glyph", "extract_wild_badge",
    "compose_sharp_grad4_card", "compose_sharp_outline_card",
    # C
    "load_mono_native", "detect_mono_oval_native", "extract_mono_glyph_native",
    "extract_mono_badge_native", "make_vertical_gradient", "compose_sharp_mono_card",
    # D
    "render_qa_grid",
    # 常量透传
    "W", "H", "CX", "CY", "OVAL_RX", "OVAL_RY", "OVAL_ROT", "GLYPH_BOX",
]
