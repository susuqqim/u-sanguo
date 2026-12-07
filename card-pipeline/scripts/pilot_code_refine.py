"""
《U三国》代码精修 + 统一规格化 6 卡高难实测脚本 (Pilot v1)
目标：
  - 底框与圆心 100% 走唯一纯矢量数学底板（750×1050，统一白边、精准五色、原版饱满圆心+三段云水浪卷）
  - 从实拍原图精准提取「原版字形」与「单侧完整角标」，经扶正、连通域去噪、微孔补洞、2x 高斯平滑轮廓重建后，
    按统一规格安全盒居中落位、程序无损重着色、角标严格 180° 中心镜像。
"""

import json
import os
from collections import deque
import numpy as np
from PIL import Image, ImageDraw, ImageFont, ImageFilter
import pymupdf

ROOT = r"d:\kk\u三国\card-pipeline"
PAGES_DIR = r"C:\Users\GG\.gemini\antigravity\brain\cf86d620-afeb-4ca2-850c-10a29d506402\scratch\pages"
OUT_DIR = os.path.join(ROOT, "output", "pilot_refined")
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


# ============================================================================
# 基础工具：纯矢量底板缓存
# ============================================================================
def hex_to_rgb(h):
    h = h.lstrip("#")
    return tuple(int(h[i : i + 2], 16) for i in (0, 2, 4))


def svg_to_rgba(svg_str):
    doc = pymupdf.open(stream=svg_str.encode("utf-8"), filetype="svg")
    pix = doc[0].get_pixmap(dpi=72, alpha=True)
    return Image.frombytes("RGBA", [pix.width, pix.height], pix.samples)


def svg_to_alpha(svg_str):
    return svg_to_rgba(svg_str).split()[3]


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


def make_blank_classic_frame(color_key):
    fm = PAL["frame"]
    ck = PAL["colors"][color_key]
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
    card.alpha_composite(solid_masked(ck["swirlLight"], MASK_SWIRL_LIGHT, 0.85))
    card.alpha_composite(solid_masked(ck["swirlFold"], MASK_SWIRL_FOLD, 0.65))
    return card


# ============================================================================
# 图像精修算子（纯 NumPy + PIL：连通域去噪、微孔补洞、闭运算、超采样平滑抗锯齿）
# ============================================================================
def connected_components_filter(mask_bool, min_area=40, keep_holes_over=None):
    """快速 4-邻域连通域过滤，剔除面积 < min_area 的孤立噪点"""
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


def fill_small_holes(mask_bool, max_hole_area=180):
    """填平笔画内部因纸纹/反光产生的微小针孔（保留真正的汉字封闭中空如口/田/四）"""
    h, w = mask_bool.shape
    inv = ~mask_bool
    visited = np.zeros((h, w), dtype=np.bool_)
    out = mask_bool.copy()
    # 先标记接触外边界的背景
    q = deque()
    for x in range(w):
        if inv[0, x]:
            visited[0, x] = True; q.append((0, x))
        if inv[h - 1, x]:
            visited[h - 1, x] = True; q.append((h - 1, x))
    for y in range(h):
        if inv[y, 0] and not visited[y, 0]:
            visited[y, 0] = True; q.append((y, 0))
        if inv[y, w - 1] and not visited[y, w - 1]:
            visited[y, w - 1] = True; q.append((y, w - 1))
    while q:
        y, x = q.popleft()
        for ny, nx in ((y - 1, x), (y + 1, x), (y, x - 1), (y, x + 1)):
            if 0 <= ny < h and 0 <= nx < w and inv[ny, nx] and not visited[ny, nx]:
                visited[ny, nx] = True
                q.append((ny, nx))
    # 检查所有未触边的内部封闭空洞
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


def smooth_aa_mask(mask_bool, blur_r=1.6, scale_up=2):
    """超采样 + 高斯距离平滑重映射，把粗糙二值边缘升级成接近矢量的丝滑抗锯齿 Alpha 蒙版"""
    h, w = mask_bool.shape
    im = Image.fromarray((mask_bool.astype(np.uint8) * 255), mode="L")
    up = im.resize((w * scale_up, h * scale_up), Image.BICUBIC)
    up = up.filter(ImageFilter.GaussianBlur(blur_r * scale_up))
    arr = np.array(up, dtype=np.float32)
    # 锐利抗锯齿 S-curve (平滑 112..144 过渡带，彻底消灭像素锯齿与布纹毛刺)
    aa = np.clip((arr - 110.0) / 36.0 * 255.0, 0, 255).astype(np.uint8)
    return Image.fromarray(aa, mode="L").resize((w, h), Image.LANCZOS)


def fit_mask_to_box(alpha_img, box_w, box_h, padding=0):
    """紧致裁剪非透明区域，等比缩放并像素级居中装入目标规范盒 (box_w, box_h)"""
    arr = np.array(alpha_img)
    ys, xs = np.where(arr > 25)
    if len(ys) == 0:
        return Image.new("L", (box_w, box_h), 0)
    pad = 2
    y0, y1 = max(0, ys.min() - pad), min(arr.shape[0], ys.max() + pad + 1)
    x0, x1 = max(0, xs.min() - pad), min(arr.shape[1], xs.max() + pad + 1)
    crop = alpha_img.crop((x0, y0, x1, y1))
    tw, th = box_w - 2 * padding, box_h - 2 * padding
    scale = min(tw / crop.width, th / crop.height)
    nw, nh = max(1, int(round(crop.width * scale))), max(1, int(round(crop.height * scale)))
    resized = crop.resize((nw, nh), Image.LANCZOS)
    canvas = Image.new("L", (box_w, box_h), 0)
    canvas.paste(resized, ((box_w - nw) // 2, (box_h - nh) // 2))
    return canvas


def load_card_body(page_num, card_kind="yellow", rotate_ccw=0):
    """
    从扫描页加载单卡：
      1) 去除底部夸克扫描王水印
      2) 如有横拍则旋正
      3) 定位真实彩色/黑色卡面主体边界并归一化到 750×1050（去除原图外部扫描白边或多余留白）
    """
    im = Image.open(os.path.join(PAGES_DIR, f"card_{page_num:02d}.jpg")).convert("RGB")
    w, h = im.size
    im = im.crop((0, 0, w, int(h * 0.91)))
    if rotate_ccw:
        im = im.rotate(rotate_ccw, expand=True)
    arr = np.array(im, dtype=np.float32)
    R, G, B = arr[:, :, 0], arr[:, :, 1], arr[:, :, 2]
    if card_kind == "yellow":
        # 黄色卡面主体区域：高 R/G 且低 B（自动剥离带实体白边的卡外白框！）
        body = (R > 170) & (G > 140) & (B < 110)
    else:
        # 黑底多色卡主体区域：暗黑底色（剥离扫描外白边）
        body = (R < 60) & (G < 60) & (B < 65)
    # 按行列投影取 2%..98% 稳定边界（抗孤立噪点）
    col_hits = body.sum(axis=0) > (body.shape[0] * 0.08)
    row_hits = body.sum(axis=1) > (body.shape[1] * 0.08)
    xs = np.where(col_hits)[0]
    ys = np.where(row_hits)[0]
    x0, x1 = int(xs[0]), int(xs[-1]) + 1
    y0, y1 = int(ys[0]), int(ys[-1]) + 1
    cropped = im.crop((x0, y0, x1, y1))
    return cropped.resize((750, 1050), Image.LANCZOS), cropped


def make_4color_gradient(w, h, x_pad=0.0, y_pad=0.0):
    g4 = PAL["colors"]["wild"]["gradient4"]
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    nx = np.clip((xx - w * x_pad) / max(1.0, w * (1 - 2 * x_pad)), 0.0, 1.0)
    ny = np.clip((yy - h * y_pad) / max(1.0, h * (1 - 2 * y_pad)), 0.0, 1.0)
    c_tl = np.array(g4["topLeft"], dtype=np.float32)
    c_tr = np.array(g4["topRight"], dtype=np.float32)
    c_bl = np.array(g4["bottomLeft"], dtype=np.float32)
    c_br = np.array(g4["bottomRight"], dtype=np.float32)
    top = c_tl * (1 - nx[:, :, None]) + c_tr * nx[:, :, None]
    bot = c_bl * (1 - nx[:, :, None]) + c_br * nx[:, :, None]
    return (top * (1 - ny[:, :, None]) + bot * ny[:, :, None]).astype(np.uint8)


# ============================================================================
# 三类卡面原子精修提取器
# ============================================================================
def extract_yellow_card_atoms(norm_im):
    """提取黄底单色卡的：1) 左上完整白色角标；2) 中央原版汉字蒙版（自适应检测本卡真实白椭圆防外底漏入！）"""
    arr = np.array(norm_im, dtype=np.float32)
    R, G, B = arr[:, :, 0], arr[:, :, 1], arr[:, :, 2]

    # 1) 左上角标（x: 8..255, y: 8..245）
    roi = arr[8:245, 8:255]
    b_mask = (roi[:, :, 2] > 165) & ((roi[:, :, 0] - roi[:, :, 2]) < 80)
    b_mask = connected_components_filter(b_mask, min_area=120)
    b_mask = morph_close(b_mask, 3)
    b_mask = fill_small_holes(b_mask, max_hole_area=60)
    badge_aa = smooth_aa_mask(b_mask, blur_r=1.5)

    # 2) 自适应检测本卡自身的白色椭圆内部（绝不吃进四周黄色背景边！）
    oval_seed = (B > 135)
    oval_seed[:145, :] = False; oval_seed[905:, :] = False
    oval_seed[:, :25] = False; oval_seed[:, 725:] = False
    oval_filled = fill_small_holes(morph_close(oval_seed, 7), max_hole_area=250000)
    # 收缩 14px 安全边距，彻底隔绝椭圆外侧黄色背景！
    oval_safe = np.array(
        Image.fromarray((oval_filled.astype(np.uint8) * 255), mode="L").filter(ImageFilter.MinFilter(15))
    ) > 128

    # 3) 中央汉字（仅在安全椭圆内提取橙黄/深褐字形）
    g_mask = (((R > 165) & ((R - G) > 36) & (B < 120)) | ((G < 185) & (B < 85))) & oval_safe
    g_mask = connected_components_filter(g_mask, min_area=140)
    g_mask = morph_close(g_mask, 3)
    g_mask = fill_small_holes(g_mask, max_hole_area=260)
    glyph_aa = smooth_aa_mask(g_mask, blur_r=1.5)
    return badge_aa, glyph_aa


def extract_weiji_atoms(norm_im):
    """提取黑底「危机四伏」：1) 左上纯白 +4；2) 中央四色渐变「危机四伏」（零划痕缺口、零紫影沾边！）"""
    arr = np.array(norm_im, dtype=np.float32)
    R, G, B = arr[:, :, 0], arr[:, :, 1], arr[:, :, 2]
    lum = 0.299 * R + 0.587 * G + 0.114 * B
    sat = np.maximum(np.maximum(R, G), B) - np.minimum(np.minimum(R, G), B)

    # 1) 左上 +4（黑底白字）
    roi = arr[15:210, 15:260]
    r_lum = 0.299 * roi[:, :, 0] + 0.587 * roi[:, :, 1] + 0.114 * roi[:, :, 2]
    b_mask = r_lum > 165
    b_mask = connected_components_filter(b_mask, min_area=180)
    b_mask = morph_close(b_mask, 3)
    b_mask = fill_small_holes(b_mask, max_hole_area=80)
    badge_aa = smooth_aa_mask(b_mask, blur_r=1.4)

    # 2) 中央四色汉字：严格剔除浅紫浪卷与底部深灰紫折影（低饱和灰紫：sat < 36 且 B >= R - 4）
    is_lavender_swirl = (lum > 105) & (B >= R - 4) & (sat < 36)
    ov_wide = np.array(
        svg_to_alpha(
            f'<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}">'
            f'<ellipse cx="{CX}" cy="{CY}" rx="315" ry="355" transform="rotate(46 {CX} {CY})" fill="#FFFFFF"/></svg>'
        )
    ) > 128
    g_mask = ((sat > 24) | (lum < 185)) & (~is_lavender_swirl) & ov_wide & (lum > 45)
    g_mask[:225, :] = False; g_mask[755:, :] = False
    g_mask[:, :80] = False; g_mask[:, 670:] = False
    g_mask = connected_components_filter(g_mask, min_area=260)
    g_mask = morph_close(g_mask, 5)
    g_mask = fill_small_holes(g_mask, max_hole_area=200)
    glyph_aa = smooth_aa_mask(g_mask, blur_r=1.5)
    return badge_aa, glyph_aa


def extract_nanman_atoms(norm_im):
    """提取黑底「南蛮入侵」：1) 左上四色渐变兽爪角标（自动修复肉垫黑划痕）；2) 中央四色渐变「南蛮入侵」"""
    arr = np.array(norm_im, dtype=np.float32)
    R, G, B = arr[:, :, 0], arr[:, :, 1], arr[:, :, 2]
    lum = 0.299 * R + 0.587 * G + 0.114 * B
    sat = np.maximum(np.maximum(R, G), B) - np.minimum(np.minimum(R, G), B)

    # 1) 左上四色兽爪（填平肉垫内部细长黑划痕，同时 100% 保留外围连通的 4 趾间黑缝！）
    roi_r, roi_g, roi_b = R[10:235, 10:245], G[10:235, 10:245], B[10:235, 10:245]
    roi_max = np.maximum(np.maximum(roi_r, roi_g), roi_b)
    roi_sat = roi_max - np.minimum(np.minimum(roi_r, roi_g), roi_b)
    b_mask = (roi_max > 95) & (roi_sat > 30)
    b_mask = connected_components_filter(b_mask, min_area=120)
    b_mask = morph_close(b_mask, 3)
    b_mask = fill_small_holes(b_mask, max_hole_area=600)
    badge_aa = smooth_aa_mask(b_mask, blur_r=1.5)

    # 2) 中央四色汉字「南蛮入侵」
    is_lavender_swirl = (lum > 105) & (B >= R - 4) & (sat < 36)
    ov_wide = np.array(
        svg_to_alpha(
            f'<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}">'
            f'<ellipse cx="{CX}" cy="{CY}" rx="315" ry="355" transform="rotate(46 {CX} {CY})" fill="#FFFFFF"/></svg>'
        )
    ) > 128
    g_mask = ((sat > 24) | (lum < 185)) & (~is_lavender_swirl) & ov_wide & (lum > 45)
    g_mask[:220, :] = False; g_mask[755:, :] = False
    g_mask[:, :80] = False; g_mask[:, 670:] = False
    g_mask = connected_components_filter(g_mask, min_area=200)
    g_mask = morph_close(g_mask, 5)
    g_mask = fill_small_holes(g_mask, max_hole_area=180)
    glyph_aa = smooth_aa_mask(g_mask, blur_r=1.5)
    return badge_aa, glyph_aa


def extract_wuxie_atoms(norm_im):
    """
    提取黑底白填黑边「无懈可击」：
      1) 左上白圆底 + 内嵌黑色断裂卡牌线稿（双通道分开提取，零划痕！）
      2) 中央白填黑粗边「无懈可击」（精准提取黑粗描边 + 拓扑层次白芯填充！）
    """
    arr = np.array(norm_im, dtype=np.float32)
    R, G, B = arr[:, :, 0], arr[:, :, 1], arr[:, :, 2]
    lum = 0.299 * R + 0.587 * G + 0.114 * B

    # 1) 左上角标：白圆底 + 内部黑线稿
    roi_lum = lum[10:235, 10:240]
    white_parts = roi_lum > 145
    white_parts = connected_components_filter(white_parts, min_area=200)
    # 填满白圆内部黑线得到完整圆盘外轮廓
    disc_mask = fill_small_holes(morph_close(white_parts, 5), max_hole_area=30000)
    # 内部黑色线稿 = 圆盘内部且偏暗的像素
    inner_ink = disc_mask & (roi_lum < 125)
    inner_ink = connected_components_filter(inner_ink, min_area=25)
    # 紧致裁剪对齐，输出 RGBA 双色规范角标
    ys, xs = np.where(disc_mask)
    y0, y1, x0, x1 = ys.min(), ys.max() + 1, xs.min(), xs.max() + 1
    disc_aa = smooth_aa_mask(disc_mask[y0:y1, x0:x1], blur_r=1.6)
    ink_aa = smooth_aa_mask(inner_ink[y0:y1, x0:x1], blur_r=1.1)
    badge_rgba = Image.new("RGBA", disc_aa.size, (255, 255, 255, 255))
    badge_rgba.putalpha(disc_aa)
    ink_layer = Image.new("RGBA", ink_aa.size, (18, 20, 26, 255))
    ink_layer.putalpha(ink_aa)
    badge_rgba.alpha_composite(ink_layer)

    # 2) 中央白填黑粗边「无懈可击」：
    #    提取黑粗描边（lum < 110 且在椭圆内部）
    ov_wide = np.array(
        svg_to_alpha(
            f'<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}">'
            f'<ellipse cx="{CX}" cy="{CY}" rx="310" ry="350" transform="rotate(46 {CX} {CY})" fill="#FFFFFF"/></svg>'
        )
    ) > 128
    outline_b = (lum < 115) & ov_wide
    outline_b[:215, :] = False; outline_b[790:, :] = False
    outline_b[:, :75] = False; outline_b[:, 675:] = False
    outline_b = connected_components_filter(outline_b, min_area=120)
    outline_b = morph_close(outline_b, 3)

    # 拓扑洪泛：从外边界泛洪得到外部背景 -> 其余所有被黑描边包围的内部笔画即为纯白芯！
    # （再剔除“二层封闭洞”如“可”里的小口空洞，按面积极小且被白芯+内黑环包围自动保持干净）
    h, w = outline_b.shape
    inv = ~outline_b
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
    interior = (~outside) & (~outline_b)

    # 紧致裁剪成规范双层 RGBA（白芯 + 锐利纯黑粗描边）
    whole = outline_b | interior
    ys, xs = np.where(whole)
    pad = 4
    y0, y1 = max(0, ys.min() - pad), min(h, ys.max() + pad + 1)
    x0, x1 = max(0, xs.min() - pad), min(w, xs.max() + pad + 1)
    whole_aa = smooth_aa_mask(whole[y0:y1, x0:x1], blur_r=1.4)
    out_aa = smooth_aa_mask(outline_b[y0:y1, x0:x1], blur_r=1.2)

    glyph_rgba = Image.new("RGBA", whole_aa.size, (255, 255, 255, 255))
    glyph_rgba.putalpha(whole_aa)
    black_stroke = Image.new("RGBA", out_aa.size, (18, 20, 26, 255))
    black_stroke.putalpha(out_aa)
    glyph_rgba.alpha_composite(black_stroke)
    return badge_rgba, glyph_rgba


# ============================================================================
# 统一规格化合成引擎：把精修原子装入唯一标准框架！
# ============================================================================
def paste_rgba_centered(card, src_rgba, cx, cy, max_w, max_h):
    scale = min(max_w / src_rgba.width, max_h / src_rgba.height)
    nw, nh = max(1, int(round(src_rgba.width * scale))), max(1, int(round(src_rgba.height * scale)))
    r = src_rgba.resize((nw, nh), Image.LANCZOS)
    card.alpha_composite(r, (int(cx - nw / 2), int(cy - nh / 2)))
    return r


def compose_monochrome_card(color_key, badge_aa, glyph_aa, layout_type="char2"):
    """单色卡（黄/红/蓝/绿通用！）：一套原版精修蒙版无损展开四色"""
    card = make_blank_classic_frame(color_key)
    ck = PAL["colors"][color_key]

    # 1) 规范角标：放进 144x144 安全盒，左上 + 180° 镜像右下
    b_box = fit_mask_to_box(badge_aa, 144, 144, padding=4)
    badge_rgba = Image.new("RGBA", (144, 144), (255, 255, 255, 255))
    if color_key == "yellow":
        # 黄底给白角标加极轻 2px 同色暗黄边，防止发虚又保持原版清爽感
        b_out = b_box.filter(ImageFilter.MaxFilter(5))
        b_bg = Image.new("RGBA", (144, 144), hex_to_rgb(ck["badgeStroke"]) + (255,))
        b_bg.putalpha(b_out.point(lambda p: int(p * 0.55)))
        b_fg = Image.new("RGBA", (144, 144), (255, 255, 255, 255))
        b_fg.putalpha(b_box)
        b_bg.alpha_composite(b_fg)
        badge_rgba = b_bg
    else:
        badge_rgba.putalpha(b_box)
    card.alpha_composite(badge_rgba, (52, 52))
    card.alpha_composite(badge_rgba.rotate(180), (W - 52 - 144, H - 52 - 144))

    # 2) 中央原字规范落位（单字 / 双字 / 四字统一视觉盒）
    box_map = {"char1": (420, 420), "char2": (430, 620), "char4": (520, 490)}
    bw, bh = box_map[layout_type]
    g_box = fit_mask_to_box(glyph_aa, bw, bh, padding=16)

    # 统一清晰白描边（防文字跨过浪卷时粘连）
    g_outline = g_box.filter(ImageFilter.MaxFilter(15)).filter(ImageFilter.GaussianBlur(0.8))
    out_rgba = Image.new("RGBA", (bw, bh), (255, 255, 255, 255))
    out_rgba.putalpha(g_outline)

    # 柔和单色微渐变填色
    yy = np.linspace(0, 1, bh, dtype=np.float32)[:, None, None]
    c0 = np.array(hex_to_rgb(ck["textTop"]), dtype=np.float32)
    c1 = np.array(hex_to_rgb(ck["textBottom"]), dtype=np.float32)
    rgb = np.broadcast_to((c0 * (1 - yy) + c1 * yy), (bh, bw, 3)).astype(np.uint8)
    fill_rgba = Image.fromarray(rgb, mode="RGB").convert("RGBA")
    fill_rgba.putalpha(g_box)

    ox, oy = (W - bw) // 2, (H - bh) // 2
    card.alpha_composite(out_rgba, (ox, oy))
    card.alpha_composite(fill_rgba, (ox, oy))
    return card


def compose_wild_gradient_card(badge_aa, glyph_aa, colored_badge=False):
    """黑底四色渐变卡（危机四伏 / 南蛮入侵 / 无中生有）"""
    card = make_blank_classic_frame("wild")

    # 1) 角标（纯白 +4 或 四色渐变兽爪/卡牌）
    b_box = fit_mask_to_box(badge_aa, 148, 148, padding=4)
    if colored_badge:
        # 彩色角标（如南蛮入侵兽爪）：先垫细微白/亮边再铺平滑四色渐变，最后 180° 镜像！
        grad_b = make_4color_gradient(148, 148, x_pad=0.05, y_pad=0.05)
        badge_rgba = Image.fromarray(grad_b, mode="RGB").convert("RGBA")
        badge_rgba.putalpha(b_box)
    else:
        badge_rgba = Image.new("RGBA", (148, 148), (255, 255, 255, 255))
        badge_rgba.putalpha(b_box)
    card.alpha_composite(badge_rgba, (52, 52))
    card.alpha_composite(badge_rgba.rotate(180), (W - 52 - 148, H - 52 - 148))

    # 2) 中央四色渐变 4 字（危机四伏 / 南蛮入侵）
    bw, bh = 530, 500
    g_box = fit_mask_to_box(glyph_aa, bw, bh, padding=16)
    g_outline = g_box.filter(ImageFilter.MaxFilter(15)).filter(ImageFilter.GaussianBlur(0.8))
    out_rgba = Image.new("RGBA", (bw, bh), (255, 255, 255, 255))
    out_rgba.putalpha(g_outline)

    grad_g = make_4color_gradient(bw, bh, x_pad=0.10, y_pad=0.10)
    fill_rgba = Image.fromarray(grad_g, mode="RGB").convert("RGBA")
    fill_rgba.putalpha(g_box)

    ox, oy = (W - bw) // 2, (H - bh) // 2
    card.alpha_composite(out_rgba, (ox, oy))
    card.alpha_composite(fill_rgba, (ox, oy))
    return card


def compose_wild_outline_card(badge_rgba, glyph_rgba):
    """黑底白填黑边卡（无懈可击 / 偷梁换柱 / 闪 / 闪电）"""
    card = make_blank_classic_frame("wild")
    # 1) 规范角标（144x144 安全盒 + 180° 镜像）
    b_canvas = Image.new("RGBA", (144, 144), (0, 0, 0, 0))
    paste_rgba_centered(b_canvas, badge_rgba, 72, 72, 136, 136)
    card.alpha_composite(b_canvas, (52, 52))
    card.alpha_composite(b_canvas.rotate(180), (W - 52 - 144, H - 52 - 144))

    # 2) 中央大字规范居中
    paste_rgba_centered(card, glyph_rgba, CX, CY, 490, 470)
    return card


# ============================================================================
# 运行 6 卡高难实测 + 生成逐卡对照图 & 200% 细节质检图
# ============================================================================
def run_pilot():
    # 1. 火杀 (card_09) -> 黄版 + 红版跨色
    norm_huo, raw_huo = load_card_body(9, "yellow")
    b_huo, g_huo = extract_yellow_card_atoms(norm_huo)
    out_huo_y = compose_monochrome_card("yellow", b_huo, g_huo, "char2")
    out_huo_r = compose_monochrome_card("red", b_huo, g_huo, "char2")

    # 2. 土杀 (card_07，右下裁缺！) -> 蓝版跨色
    norm_tu, raw_tu = load_card_body(7, "yellow")
    b_tu, g_tu = extract_yellow_card_atoms(norm_tu)
    out_tu_b = compose_monochrome_card("blue", b_tu, g_tu, "char2")

    # 3. 桃 (card_14，微斜单字！) -> 绿版跨色
    norm_tao, raw_tao = load_card_body(14, "yellow")
    b_tao, g_tao = extract_yellow_card_atoms(norm_tao)
    out_tao_g = compose_monochrome_card("green", b_tao, g_tao, "char1")

    # 4. 危机四伏 (card_18，重划痕黑底四色！)
    norm_wei, raw_wei = load_card_body(18, "wild")
    b_wei, g_wei = extract_weiji_atoms(norm_wei)
    out_wei = compose_wild_gradient_card(b_wei, g_wei, colored_badge=False)

    # 5. 无懈可击 (card_20，白填黑粗边 + 白圆断裂卡角标！)
    norm_wux, raw_wux = load_card_body(20, "wild")
    b_wux, g_wux = extract_wuxie_atoms(norm_wux)
    out_wux = compose_wild_outline_card(b_wux, g_wux)

    # 6. 南蛮入侵 (card_24，四色渐变字 + 四色渐变兽爪角标！)
    norm_nan, raw_nan = load_card_body(24, "wild")
    b_nan, g_nan = extract_nanman_atoms(norm_nan)
    out_nan = compose_wild_gradient_card(b_nan, g_nan, colored_badge=True)

    # 保存各单卡高清 PNG
    saves = [
        ("huosha_yellow.png", out_huo_y),
        ("huosha_red.png", out_huo_r),
        ("tusha_blue.png", out_tu_b),
        ("tao_green.png", out_tao_g),
        ("weijisifu_wild.png", out_wei),
        ("wuxiekeji_wild.png", out_wux),
        ("nanmanruqin_wild.png", out_nan),
    ]
    for fn, im in saves:
        im.save(os.path.join(OUT_DIR, fn))

    # ========================================================================
    # 拼图 1：6 组「实拍原图 vs 代码精修规格化成品」并排对照 + 红色跨色展示 (1440 x 650)
    # ========================================================================
    f_h2 = ImageFont.truetype(os.path.join(WIN_FONTS, "msyhbd.ttc"), 19)
    f_md = ImageFont.truetype(os.path.join(WIN_FONTS, "msyhbd.ttc"), 14)
    f_sm = ImageFont.truetype(os.path.join(WIN_FONTS, "msyh.ttc"), 13)

    pairs = [
        (raw_huo, out_huo_y, "1. 火杀（黄·1:1复刻）", "同色还原+白边统一", (217, 119, 6)),
        (raw_huo, out_huo_r, "2. 火杀（黄→红跨色）", "一套蒙版无损转红", (220, 38, 38)),
        (raw_tu, out_tu_b, "3. 土杀（修复缺角→蓝）", "单角180°镜像补全", (37, 99, 235)),
        (raw_tao, out_tao_g, "4. 桃（单字→明绿）", "桃瓣内缝自动透底色", (22, 163, 74)),
        (raw_wei, out_wei, "5. 危机四伏（黑底去划痕）", "「四」字零缺口补全", (30, 41, 59)),
        (raw_wux, out_wux, "6. 无懈可击（白填黑边）", "双色圆标+黑边白芯", (30, 41, 59)),
        (raw_nan, out_nan, "7. 南蛮入侵（四色兽爪）", "字+兽爪双四色重填", (30, 41, 59)),
    ]

    CW, CH = 1460, 660
    board = Image.new("RGB", (CW, CH), (235, 239, 245))
    d = ImageDraw.Draw(board)
    d.rounded_rectangle((1, 1, CW - 2, CH - 2), radius=14, outline=(203, 213, 225), width=2)
    d.rounded_rectangle((16, 14, CW - 16, 56), radius=10, fill=(30, 41, 59))
    d.text((32, 23), "代码精修 + 统一规格化实测（上排：实拍原图去水印 ｜ 下排：精修原字/角标 + 唯一矢量底板 0 像素漂移）", fill=(255, 255, 255), font=f_h2)

    col_w = 188
    gap = 16
    sx = (CW - (7 * col_w + 6 * gap)) // 2
    y0 = 70

    # 下排对齐基准线
    bot_y = y0 + 318
    d.line((sx - 12, bot_y, CW - sx + 12, bot_y), fill=(148, 163, 184), width=1)
    d.line((sx - 12, bot_y + 240, CW - sx + 12, bot_y + 240), fill=(148, 163, 184), width=1)

    for idx, (orig, refi, title, note, col) in enumerate(pairs):
        x = sx + idx * (col_w + gap)
        d.rounded_rectangle((x, y0, x + col_w, CH - 18), radius=10, fill=(255, 255, 255), outline=(203, 213, 225), width=2)
        d.rounded_rectangle((x, y0, x + col_w, y0 + 50), radius=8, fill=col)
        d.rectangle((x, y0 + 40, x + col_w, y0 + 50), fill=col)
        d.text((x + 8, y0 + 6), title, fill=(255, 255, 255), font=f_md)
        d.text((x + 8, y0 + 28), note, fill=(241, 245, 249), font=f_sm)

        # 上排原图
        t_o = orig.copy(); t_o.thumbnail((168, 236), Image.LANCZOS)
        board.paste(t_o, (x + (col_w - t_o.width) // 2, y0 + 58 + (236 - t_o.height) // 2))
        d.text((x + 70, y0 + 298), "↓ 精修规格化", fill=(100, 116, 139), font=f_sm)

        # 下排精修统一成品
        t_r = refi.resize((171, 240), Image.LANCZOS)
        board.paste(t_r, (x + (col_w - 171) // 2, bot_y), t_r)

    board.save(os.path.join(OUT_DIR, "pilot_01_orig_vs_refined.png"))
    board.save(os.path.join(ART_DIR, "pilot_01_orig_vs_refined.png"))
    print("Saved pilot_01_orig_vs_refined.png:", board.size)

    # ========================================================================
    # 拼图 2：4 处高难细节 200% 放大质检板 (1280 x 430)
    # ========================================================================
    Z_W, Z_H = 1280, 420
    zb = Image.new("RGB", (Z_W, Z_H), (235, 239, 245))
    zd = ImageDraw.Draw(zb)
    zd.rounded_rectangle((1, 1, Z_W - 2, Z_H - 2), radius=14, outline=(203, 213, 225), width=2)
    zd.rounded_rectangle((16, 14, Z_W - 16, 54), radius=10, fill=(30, 41, 59))
    zd.text((32, 22), "高难痛点局部放大质检（核验边缘平滑度、划痕补全、缺角修复与双色/四色角标精度）", fill=(255, 255, 255), font=f_h2)

    zooms = [
        ("① 危机四伏「四」字特写（零缺口）", out_wei.crop((130, 480, 430, 780)), (16, 145, 95)),
        ("② 土杀右下镜像山石（修复原图裁缺）", out_tu_b.crop((470, 770, 750, 1050)), (37, 99, 235)),
        ("③ 无懈可击圆标 + 黑边白芯细节", out_wux.crop((20, 20, 340, 340)), (71, 85, 105)),
        ("④ 南蛮入侵四色渐变兽爪 + 字形", out_nan.crop((20, 20, 340, 340)), (185, 65, 35)),
    ]
    zw = 290
    zgap = 20
    zsx = (Z_W - (4 * zw + 3 * zgap)) // 2
    for idx, (lbl, crop_im, col) in enumerate(zooms):
        x = zsx + idx * (zw + zgap)
        y = 70
        zd.rounded_rectangle((x, y, x + zw, Z_H - 18), radius=10, fill=(255, 255, 255), outline=(203, 213, 225), width=2)
        zd.rounded_rectangle((x, y, x + zw, y + 36), radius=8, fill=col)
        zd.rectangle((x, y + 28, x + zw, y + 36), fill=col)
        zd.text((x + 10, y + 8), lbl, fill=(255, 255, 255), font=f_md)
        cr = crop_im.convert("RGB").resize((274, 274), Image.LANCZOS)
        zb.paste(cr, (x + 8, y + 46))

    zb.save(os.path.join(OUT_DIR, "pilot_02_zoom_qa.png"))
    zb.save(os.path.join(ART_DIR, "pilot_02_zoom_qa.png"))
    print("Saved pilot_02_zoom_qa.png:", zb.size)


if __name__ == "__main__":
    run_pilot()
    print("6-card pilot refinement finished successfully!")
