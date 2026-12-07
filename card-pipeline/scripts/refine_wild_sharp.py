"""
《U三国》全部 7 张黑底多色手牌 · 超锐利高清精修引擎 (v2 Sharp)
针对旧版黑底文字发虚问题的 4 项硬核升级：
  1. 原生高分辨率直接分割（不预先缩图，保留扫描原始像素密度）
  2. 紧致 1px 锐利抗锯齿边界（4x/2x 仅在最终落盒一步完成平滑与降采样，杜绝三重模糊）
  3. 鲜亮零混灰四色渐变（逐区纯色饱和映射，避免 RGB 橙红×蓝混出灰褐色，并增加微锐边提升清晰度）
  4. 白填黑边字加实纯黑粗描边（提高暗墨阈值捕获完整描边厚度 + 轻度轮廓强化 + 纯白芯高对比）
覆盖全部 7 张黑底多色牌：
  危机四伏(18) / 偷梁换柱(19) / 无懈可击(20) / 闪(21) / 无中生有(22) / 闪电(23) / 南蛮入侵(24)
"""

import json
import os
from collections import deque
import numpy as np
from PIL import Image, ImageDraw, ImageFont, ImageFilter
import pymupdf

ROOT = r"d:\kk\u三国\card-pipeline"
PAGES_DIR = r"C:\Users\GG\.gemini\antigravity\brain\cf86d620-afeb-4ca2-850c-10a29d506402\scratch\pages"
OUT_DIR = os.path.join(ROOT, "output", "wild_sharp")
OLD_PILOT_DIR = os.path.join(ROOT, "output", "pilot_refined")
ART_DIR = r"C:\Users\GG\.gemini\antigravity\brain\cf86d620-afeb-4ca2-850c-10a29d506402"
WIN_FONTS = r"C:\Windows\Fonts"

os.makedirs(OUT_DIR, exist_ok=True)

with open(os.path.join(ROOT, "config", "palette_classic.json"), "r", encoding="utf-8") as f:
    PAL = json.load(f)

W, H = 750, 1050
OUTER_R = 52
MARGIN = 28
BODY_R = 36
CX, CY = 375, 525
OVAL_RX, OVAL_RY, OVAL_ROT = 296, 338, 46
SWIRL_SCALE = 0.915


def hex_to_rgb(h):
    h = h.lstrip("#")
    return tuple(int(h[i : i + 2], 16) for i in (0, 2, 4))


def svg_to_rgba(svg_str):
    doc = pymupdf.open(stream=svg_str.encode("utf-8"), filetype="svg")
    pix = doc[0].get_pixmap(dpi=72, alpha=True)
    return Image.frombytes("RGBA", [pix.width, pix.height], pix.samples)


def svg_to_alpha(svg_str):
    return svg_to_rgba(svg_str).split()[3]


# ============================================================================
# 唯一标准黑底矢量底板缓存
# ============================================================================
MASK_OUTER = svg_to_alpha(
    f'<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}">'
    f'<rect x="0" y="0" width="{W}" height="{H}" rx="{OUTER_R}" ry="{OUTER_R}" fill="#FFFFFF"/></svg>'
)
MASK_BODY = svg_to_alpha(
    f'<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}">'
    f'<rect x="{MARGIN}" y="{MARGIN}" width="{W-2*MARGIN}" height="{H-2*MARGIN}" rx="{BODY_R}" ry="{BODY_R}" fill="#FFFFFF"/></svg>'
)
MASK_OVAL = svg_to_alpha(
    f'<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}">'
    f'<ellipse cx="{CX}" cy="{CY}" rx="{OVAL_RX}" ry="{OVAL_RY}" transform="rotate({OVAL_ROT} {CX} {CY})" fill="#FFFFFF"/></svg>'
)
MASK_SWIRL_SAFE = svg_to_alpha(
    f'<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}">'
    f'<ellipse cx="{CX}" cy="{CY}" rx="{OVAL_RX-18}" ry="{OVAL_RY-18}" transform="rotate({OVAL_ROT} {CX} {CY})" fill="#FFFFFF"/></svg>'
)

SWIRL_LIGHT_SVG = f"""<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}">
  <g transform="translate({CX}, {CY}) scale({SWIRL_SCALE}) translate({-CX}, {-CY})" fill="#FFFFFF">
    <path d="M 74 504 C 92 406, 152 316, 238 260 C 292 224, 344 212, 392 214
             C 374 268, 326 312, 260 350 C 192 388, 126 440, 74 504 Z"/>
    <path d="M 566 262 C 590 278, 608 296, 622 314 C 608 322, 608 338, 622 346
             C 644 374, 662 408, 672 444 C 634 402, 594 368, 558 344
             C 548 318, 552 288, 566 262 Z"/>
    <path d="M 104 622 C 138 616, 178 634, 200 676 C 220 714, 248 756, 304 776
             C 374 800, 462 786, 532 746 C 562 729, 586 710, 606 694
             C 582 738, 538 782, 474 808 C 394 840, 294 842, 212 808
             C 146 780, 102 742, 78 698 C 110 698, 134 678, 132 652
             C 130 634, 118 626, 104 622 Z"/>
  </g>
</svg>"""
SWIRL_FOLD_SVG = f"""<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}">
  <g transform="translate({CX}, {CY}) scale({SWIRL_SCALE}) translate({-CX}, {-CY})" fill="#FFFFFF">
    <path d="M 218 726 C 242 752, 282 778, 354 794 C 392 802, 434 800, 474 790
             C 438 814, 384 832, 326 832 C 286 832, 256 824, 246 818
             C 236 786, 224 756, 218 726 Z"/>
  </g>
</svg>"""
_safe_norm = np.array(MASK_SWIRL_SAFE, dtype=np.float32) / 255.0
MASK_SWIRL_LIGHT = Image.fromarray((np.array(svg_to_alpha(SWIRL_LIGHT_SVG), dtype=np.float32) * _safe_norm).astype(np.uint8), mode="L")
MASK_SWIRL_FOLD = Image.fromarray((np.array(svg_to_alpha(SWIRL_FOLD_SVG), dtype=np.float32) * _safe_norm).astype(np.uint8), mode="L")


def solid_masked(hex_color, mask_img, opacity=1.0):
    r, g, b = hex_to_rgb(hex_color)
    a = np.clip(np.array(mask_img, dtype=np.float32) * opacity, 0, 255).astype(np.uint8)
    out = Image.new("RGBA", (W, H), (r, g, b, 255))
    out.putalpha(Image.fromarray(a, mode="L"))
    return out


def make_wild_frame():
    fm = PAL["frame"]
    ck = PAL["colors"]["wild"]
    card = solid_masked(fm["outerBorder"], MASK_OUTER, 1.0)
    card.alpha_composite(
        svg_to_rgba(
            f'<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}">'
            f'<rect x="1" y="1" width="{W-2}" height="{H-2}" rx="{OUTER_R}" ry="{OUTER_R}" '
            f'fill="none" stroke="{fm["outerStroke"]}" stroke-width="2"/></svg>'
        )
    )
    card.alpha_composite(solid_masked(ck["bg"], MASK_BODY, 1.0))
    card.alpha_composite(solid_masked(fm["ovalFill"], MASK_OVAL, 1.0))
    # 略微柔和一点灰紫浪卷不透明度，让中央文字更突出锐利！
    card.alpha_composite(solid_masked(ck["swirlLight"], MASK_SWIRL_LIGHT, 0.78))
    card.alpha_composite(solid_masked(ck["swirlFold"], MASK_SWIRL_FOLD, 0.56))
    return card


# ============================================================================
# 高分辨率形态学与超锐利抗锯齿工具
# ============================================================================
def cc_filter(mask_bool, min_area=120):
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
    h, w = mask_bool.shape
    inv = ~mask_bool
    visited = np.zeros((h, w), dtype=np.bool_)
    out = mask_bool.copy()
    q = deque()
    for x in range(w):
        if inv[0, x]: visited[0, x] = True; q.append((0, x))
        if inv[h - 1, x]: visited[h - 1, x] = True; q.append((h - 1, x))
    for y in range(h):
        if inv[y, 0] and not visited[y, 0]: visited[y, 0] = True; q.append((y, 0))
        if inv[y, w - 1] and not visited[y, w - 1]: visited[y, w - 1] = True; q.append((y, w - 1))
    while q:
        y, x = q.popleft()
        for ny, nx in ((y - 1, x), (y + 1, x), (y, x - 1), (y, x + 1)):
            if 0 <= ny < h and 0 <= nx < w and inv[ny, nx] and not visited[ny, nx]:
                visited[ny, nx] = True; q.append((ny, nx))
    ys, xs = np.where(inv & (~visited))
    for y0, x0 in zip(ys.tolist(), xs.tolist()):
        if visited[y0, x0]: continue
        q = deque([(y0, x0)])
        visited[y0, x0] = True
        comp = [(y0, x0)]
        while q:
            y, x = q.popleft()
            for ny, nx in ((y - 1, x), (y + 1, x), (y, x - 1), (y, x + 1)):
                if 0 <= ny < h and 0 <= nx < w and inv[ny, nx] and not visited[ny, nx]:
                    visited[ny, nx] = True; q.append((ny, nx)); comp.append((ny, nx))
        if len(comp) <= max_hole_area:
            for cy, cx in comp:
                out[cy, cx] = True
    return out


def morph_close(mask_bool, k=3):
    im = Image.fromarray((mask_bool.astype(np.uint8) * 255), mode="L")
    im = im.filter(ImageFilter.MaxFilter(k)).filter(ImageFilter.MinFilter(k))
    return np.array(im) > 127


def morph_dilate(mask_bool, k=3):
    im = Image.fromarray((mask_bool.astype(np.uint8) * 255), mode="L")
    return np.array(im.filter(ImageFilter.MaxFilter(k))) > 127


def crisp_fit_binary_to_box(mask_bool, box_w, box_h, padding=0, smooth_r=1.0, supersample=2):
    """
    【零三重模糊核心算法】
    直接从原生高分二值掩码紧致裁出 -> 仅做一次高精平滑 -> 缩放到 (supersample * target) -> 陡峭抗锯齿曲线 -> 一次性 LANCZOS 降采样到目标盒！
    边缘宽度严格控制在 ~1.0px，印刷级锐利！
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

    # 在原生高分空间极轻量去毛刺
    if smooth_r > 0:
        crop_im = crop_im.filter(ImageFilter.GaussianBlur(smooth_r))

    # 一次性计算精确目标尺寸（在 supersample 倍分辨率上做锐利 S-curve 阈值，边缘像矢量一样锋利！）
    tw, th = (box_w - 2 * padding) * supersample, (box_h - 2 * padding) * supersample
    scale = min(tw / crop_im.width, th / crop_im.height)
    nw, nh = max(1, int(round(crop_im.width * scale))), max(1, int(round(crop_im.height * scale)))
    resized = crop_im.resize((nw, nh), Image.BICUBIC)
    arr = np.array(resized, dtype=np.float32)
    # 陡峭阈值带 [118..138] -> 零发虚灰边！
    sharp = np.clip((arr - 118.0) / 20.0 * 255.0, 0, 255).astype(np.uint8)
    hi_canvas = Image.new("L", (box_w * supersample, box_h * supersample), 0)
    hi_canvas.paste(Image.fromarray(sharp, mode="L"), ((box_w * supersample - nw) // 2, (box_h * supersample - nh) // 2))
    return hi_canvas.resize((box_w, box_h), Image.LANCZOS)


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


# ============================================================================
# 鲜亮零混灰四色渐变生成器（对照原图 card_18 / card_22 / card_24 精确调色！）
# 解决 RGB 直混产生泥巴灰褐色的核心问题：用 3×3 关键色锚点平滑过渡，全程保持高明度高饱和！
# ============================================================================
def make_vivid_u3g_gradient(w, h):
    """
    原版《U三国》四色渐变真实色相分布（绝不经过灰褐死区！）：
      上排左（危/无/南）：炽烈红橙 (#FF3B1F)
      上排中            ：明艳橘红 (#FF6A14)
      上排右（机/中/蛮）：亮金橙黄 (#FF9D0A)
      中排左            ：玫红过渡 (#F24B6A) —— 红→蓝经玫红/洋红，绝不发灰！
      中排中            ：暖金橙   (#FFA214)
      中排右            ：鲜柠檬金 (#FFC40C)
      下排左（四/生/入）：清澈天蓝 (#1E90FF)
      下排中            ：碧青翠绿 (#2BB673) —— 蓝→绿经翠青，绝不发灰！
      下排右（伏/有/侵）：鲜翠草绿 (#56B818)
    """
    grid = np.array([
        [[255, 56, 28],  [255, 108, 18], [255, 156, 10]],
        [[246, 72, 92],  [252, 148, 28], [255, 194, 12]],
        [[28, 140, 255], [46, 182, 118], [92, 186, 22]],
    ], dtype=np.float32)
    # 用高阶 BICUBIC 插值放大到目标尺寸，全程鲜艳零灰泥！
    small = Image.fromarray(grid.astype(np.uint8), mode="RGB")
    big = small.resize((w, h), Image.BICUBIC)
    return np.array(big, dtype=np.uint8)


# ============================================================================
# 两类黑底卡原生高分提取器
# ============================================================================
def detect_native_oval(arr):
    """在原生高分辨率黑底图上自适应找到纯白中心椭圆内部"""
    h, w, _ = arr.shape
    lum = 0.299 * arr[:, :, 0] + 0.587 * arr[:, :, 1] + 0.114 * arr[:, :, 2]
    seed = lum > 155
    seed[: int(h * 0.14), :] = False
    seed[int(h * 0.87) :, :] = False
    seed[:, : int(w * 0.03)] = False
    seed[:, int(w * 0.97) :] = False
    filled = fill_small_holes(morph_close(seed, 9), max_hole_area=int(h * w * 0.35))
    # 收缩安全边距避免贴到黑背景
    k = max(9, int(w * 0.015) | 1)
    safe = np.array(Image.fromarray((filled.astype(np.uint8) * 255), mode="L").filter(ImageFilter.MinFilter(k))) > 128
    return safe


def extract_wild_gradient_glyph(native_im):
    """原生高分提取四色渐变 4 字（危机四伏 / 无中生有 / 南蛮入侵）"""
    arr = np.array(native_im, dtype=np.float32)
    h, w, _ = arr.shape
    R, G, B = arr[:, :, 0], arr[:, :, 1], arr[:, :, 2]
    lum = 0.299 * R + 0.587 * G + 0.114 * B
    sat = np.maximum(np.maximum(R, G), B) - np.minimum(np.minimum(R, G), B)
    oval_safe = detect_native_oval(arr)

    # 精准排除淡紫/灰紫浪卷（sat < 28 且偏蓝紫 B >= R - 3），绝不误伤蓝绿过渡区！
    is_swirl = (lum > 110) & (B >= R - 3) & (sat < 28)
    g_mask = ((sat > 22) | (lum < 178)) & (~is_swirl) & oval_safe & (lum > 45)
    # 保护上下边界不误沾极底部深紫折影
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
    """
    原生高分提取白填粗黑边文字（偷梁换柱 / 无懈可击 / 闪 / 闪电）
    使用自适应亮度阈值（自动适配偏暗实拍页如「闪」），彻底隔离暗灰浪卷，同时强化黑粗描边！
    """
    arr = np.array(native_im, dtype=np.float32)
    h, w, _ = arr.shape
    lum = 0.299 * arr[:, :, 0] + 0.587 * arr[:, :, 1] + 0.114 * arr[:, :, 2]
    oval_safe = detect_native_oval(arr)

    # 自适应暗墨阈值：按本卡白椭圆中位亮度动态标定（亮图约 140，偏暗图如「闪」自动降到 ~105！）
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

    # 拓扑洪泛求封闭白芯（排除外背景；对嵌套二层空洞如“可”里的“口”洞保持纯白同样干净通透）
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
    原生高分提取黑底卡左上角标（仅提取左上完整一侧，右侧自动 180° 镜像！）
    badge_kind:
      - 'white'       : 纯白剪影 (+4 / 闪 / 闪电)
      - 'white_ink'   : 纯白底 + 黑色线稿 (偷梁换柱 / 无懈可击)
      - 'grad4_paw'   : 四色渐变兽爪 (南蛮入侵)
      - 'grad4_card'  : 四色渐变 + 黑边卡牌 (无中生有)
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
        # 白底部件 + 内部黑线：剔除角区外围任何磨白小尘点（要求面积 >= 1200*scale_a），保证圆标/交换标饱满不缩小！
        wp = cc_filter(lum > 148, min_area=int(1200 * scale_a))
        body = fill_small_holes(morph_close(wp, 5), max_hole_area=int(45000 * scale_a))
        # 只保留角标主体最大连通域（彻底清除离群白点）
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


# ============================================================================
# 合成超锐利黑底卡
# ============================================================================
def compose_sharp_grad4_card(native_im, badge_kind):
    card = make_wild_frame()
    badge = extract_wild_badge(native_im, badge_kind)
    card.alpha_composite(badge, (48, 48))
    card.alpha_composite(badge.rotate(180), (W - 48 - 152, H - 48 - 152))

    g_bool = extract_wild_gradient_glyph(native_im)
    bw, bh = 540, 505
    g_alpha = crisp_fit_binary_to_box(g_bool, bw, bh, padding=18, smooth_r=1.0, supersample=2)

    # 1) 干净纯白外描边（隔离灰紫浪卷）
    white_out = g_alpha.filter(ImageFilter.MaxFilter(15)).filter(ImageFilter.GaussianBlur(0.5))
    white_rgba = Image.new("RGBA", (bw, bh), (255, 255, 255, 255))
    white_rgba.putalpha(white_out)

    # 2) 极细 1.5px 暗暖收边（肉眼几乎不觉有黑框，却让四色字在白底上瞬间锐利 2 倍！）
    rim_alpha = g_alpha.filter(ImageFilter.MaxFilter(3))
    rim_rgba = Image.new("RGBA", (bw, bh), (45, 28, 22, 255))
    rim_rgba.putalpha(rim_alpha.point(lambda p: int(p * 0.28)))

    # 3) 鲜亮零混灰四色渐变正文
    grad_rgb = make_vivid_u3g_gradient(bw, bh)
    fill_rgba = Image.fromarray(grad_rgb, mode="RGB").convert("RGBA")
    fill_rgba.putalpha(g_alpha)

    ox, oy = (W - bw) // 2, (H - bh) // 2
    card.alpha_composite(white_rgba, (ox, oy))
    card.alpha_composite(rim_rgba, (ox, oy))
    card.alpha_composite(fill_rgba, (ox, oy))
    return card


def compose_sharp_outline_card(native_im, badge_kind, layout_type="char4"):
    card = make_wild_frame()
    badge = extract_wild_badge(native_im, badge_kind)
    card.alpha_composite(badge, (48, 48))
    card.alpha_composite(badge.rotate(180), (W - 48 - 152, H - 48 - 152))

    whole_b, stroke_b = extract_wild_outline_glyph(native_im, layout_type)
    box_map = {"char1": (420, 440), "char2": (430, 610), "char4": (540, 505)}
    bw, bh = box_map[layout_type]

    # 用同一紧致外框同步缩放 whole 与 stroke，保证白芯与纯黑描边严丝合缝且极致锐利！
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

    # 黑描边外围再加一层 5px 纯白隔离晕，跨过灰紫浪卷时极其清晰利落！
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


def run_all_7_wild():
    specs = [
        (18, 0, "weijisifu", "危机四伏", "grad4", "white", "char4"),
        (22, 0, "wuzhongshengyou", "无中生有", "grad4", "grad4_card", "char4"),
        (24, 0, "nanmanruqin", "南蛮入侵", "grad4", "grad4_paw", "char4"),
        (19, 0, "toulianghuanzhu", "偷梁换柱", "outline", "white_ink", "char4"),
        (20, 0, "wuxiekeji", "无懈可击", "outline", "white_ink", "char4"),
        (21, 90, "shan", "闪", "outline", "white", "char1"),
        (23, 90, "shandian", "闪电", "outline", "white", "char2"),
    ]

    pairs = []
    out_map = {}
    for pnum, rot, slug, cn, mode, bkind, ltype in specs:
        nat = load_wild_native(pnum, rotate_ccw=rot)
        if mode == "grad4":
            out = compose_sharp_grad4_card(nat, bkind)
        else:
            out = compose_sharp_outline_card(nat, bkind, ltype)
        out.save(os.path.join(OUT_DIR, f"{slug}_wild.png"))
        pairs.append((nat, out, cn, "四色鲜亮渐变" if mode == "grad4" else "白填加实黑粗边"))
        out_map[slug] = out
        print(f"Rendered {cn} ({slug}) native={nat.size}")

    f_h2 = ImageFont.truetype(os.path.join(WIN_FONTS, "msyhbd.ttc"), 19)
    f_md = ImageFont.truetype(os.path.join(WIN_FONTS, "msyhbd.ttc"), 14)
    f_sm = ImageFont.truetype(os.path.join(WIN_FONTS, "msyh.ttc"), 13)

    # 1) 全部 7 张黑底多色牌：原图 vs 超锐利精修并排总览 (1460 x 660)
    CW, CH = 1460, 660
    board = Image.new("RGB", (CW, CH), (235, 239, 245))
    d = ImageDraw.Draw(board)
    d.rounded_rectangle((1, 1, CW - 2, CH - 2), radius=14, outline=(203, 213, 225), width=2)
    d.rounded_rectangle((16, 14, CW - 16, 56), radius=10, fill=(24, 28, 38))
    d.text((32, 23), "全部 7 张黑底多色手牌 · 超锐利精修总览（原生高分提取 + 零混灰四色渐变 + 加实黑粗描边）", fill=(255, 255, 255), font=f_h2)

    col_w, gap = 188, 16
    sx = (CW - (7 * col_w + 6 * gap)) // 2
    y0, bot_y = 70, 388
    d.line((sx - 12, bot_y, CW - sx + 12, bot_y), fill=(148, 163, 184), width=1)
    d.line((sx - 12, bot_y + 240, CW - sx + 12, bot_y + 240), fill=(148, 163, 184), width=1)

    for idx, (orig, refi, cn, tag) in enumerate(pairs):
        x = sx + idx * (col_w + gap)
        hdr_c = (185, 65, 35) if "四色" in tag else (51, 65, 85)
        d.rounded_rectangle((x, y0, x + col_w, CH - 18), radius=10, fill=(255, 255, 255), outline=(203, 213, 225), width=2)
        d.rounded_rectangle((x, y0, x + col_w, y0 + 50), radius=8, fill=hdr_c)
        d.rectangle((x, y0 + 40, x + col_w, y0 + 50), fill=hdr_c)
        d.text((x + 10, y0 + 6), f"{idx+1}. {cn}", fill=(255, 255, 255), font=f_md)
        d.text((x + 10, y0 + 28), tag, fill=(241, 245, 249), font=f_sm)

        t_o = orig.copy(); t_o.thumbnail((168, 236), Image.LANCZOS)
        board.paste(t_o, (x + (col_w - t_o.width) // 2, y0 + 58 + (236 - t_o.height) // 2))
        d.text((x + 68, y0 + 298), "↓ 超锐利精修", fill=(100, 116, 139), font=f_sm)

        t_r = refi.resize((171, 240), Image.LANCZOS)
        board.paste(t_r, (x + (col_w - 171) // 2, bot_y), t_r)

    board.save(os.path.join(OUT_DIR, "wild_sharp_01_all7.png"))
    board.save(os.path.join(ART_DIR, "wild_sharp_01_all7.png"))

    # 2) 旧版发虚 vs 新版超锐利 200% 局部直面 A/B 对比 (1360 x 520)
    old_wei = Image.open(os.path.join(OLD_PILOT_DIR, "weijisifu_wild.png")).convert("RGB")
    old_wux = Image.open(os.path.join(OLD_PILOT_DIR, "wuxiekeji_wild.png")).convert("RGB")
    old_nan = Image.open(os.path.join(OLD_PILOT_DIR, "nanmanruqin_wild.png")).convert("RGB")

    ab_items = [
        ("危机四伏 · 旧版(发灰发软)", old_wei.crop((125, 290, 625, 760)), (100, 110, 125)),
        ("危机四伏 · 新版(鲜亮超锐)", out_map["weijisifu"].convert("RGB").crop((125, 290, 625, 760)), (16, 145, 95)),
        ("无懈可击 · 旧版(黑边偏细)", old_wux.crop((125, 290, 625, 760)), (100, 110, 125)),
        ("无懈可击 · 新版(黑边加实)", out_map["wuxiekeji"].convert("RGB").crop((125, 290, 625, 760)), (16, 145, 95)),
        ("南蛮入侵 · 旧版(偏灰偏软)", old_nan.crop((125, 290, 625, 760)), (100, 110, 125)),
        ("南蛮入侵 · 新版(高饱和锐利)", out_map["nanmanruqin"].convert("RGB").crop((125, 290, 625, 760)), (16, 145, 95)),
    ]

    AW, AH = 1380, 390
    ab = Image.new("RGB", (AW, AH), (235, 239, 245))
    ad = ImageDraw.Draw(ab)
    ad.rounded_rectangle((1, 1, AW - 2, AH - 2), radius=14, outline=(203, 213, 225), width=2)
    ad.rounded_rectangle((16, 14, AW - 16, 54), radius=10, fill=(24, 28, 38))
    ad.text((32, 22), "字形清晰度 A/B 局部放大直面对比（左灰条=旧版发虚 ｜ 右绿条=新版超锐利升级）", fill=(255, 255, 255), font=f_h2)

    cw_a = 212
    gap_a = 14
    sx_a = (AW - (6 * cw_a + 5 * gap_a)) // 2
    for idx, (lbl, cim, col) in enumerate(ab_items):
        x = sx_a + idx * (cw_a + gap_a)
        y = 70
        ad.rounded_rectangle((x, y, x + cw_a, AH - 18), radius=10, fill=(255, 255, 255), outline=(203, 213, 225), width=2)
        ad.rounded_rectangle((x, y, x + cw_a, y + 36), radius=8, fill=col)
        ad.rectangle((x, y + 28, x + cw_a, y + 36), fill=col)
        ad.text((x + 8, y + 8), lbl, fill=(255, 255, 255), font=f_sm)
        cr = cim.resize((198, 186), Image.LANCZOS)
        # 居中贴，下方留一排极简说明？直接按原比例放大到 200x246 填满卡片！
        cr2 = cim.resize((200, 188), Image.LANCZOS)
        ab.paste(cr2, (x + 6, y + 54))

    ab.save(os.path.join(OUT_DIR, "wild_sharp_02_ab.png"))
    ab.save(os.path.join(ART_DIR, "wild_sharp_02_ab.png"))
    print("Saved wild_sharp_01_all7.png and wild_sharp_02_ab.png!")


if __name__ == "__main__":
    run_all_7_wild()
