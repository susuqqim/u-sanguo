"""
《U三国》手牌框架与排版规范渲染器 (v1.2 · 还原原版饱满圆润圆心 + 云水浪卷内纹)
特点：
  - 100% 脱离原图像素，纯数学矢量坐标重建，彻底消除原图歪斜与底框漂移
  - 圆心严格对齐原版饱满鹅蛋比例 (rx=292, ry=334, 长短轴比 1.144, 倾角 46°)
  - 圆心内纹精准矢量复刻原版三段云水浪卷环（左上长月牙 + 右上云凹片 + 底部浪钩大托弧与双色折影）
  - PyMuPDF 负责纯色无损矢量蒙版，NumPy+PIL 负责 32-bit 渐变、宣纸纤维肌理与 2x 超采样汉字
"""

import json
import os
import re
import numpy as np
from PIL import Image, ImageDraw, ImageFont, ImageFilter
import pymupdf

ROOT = r"d:\kk\u三国\card-pipeline"
CONFIG_DIR = os.path.join(ROOT, "config")
OUT_DIR = os.path.join(ROOT, "output", "preview")
ART_DIR = r"C:\Users\GG\.gemini\antigravity\brain\cf86d620-afeb-4ca2-850c-10a29d506402"
WS_TEST = r"d:\kk\u三国\test_samples"
FONTS_DIR = r"C:\Windows\Fonts"

os.makedirs(OUT_DIR, exist_ok=True)

with open(os.path.join(CONFIG_DIR, "palette.json"), "r", encoding="utf-8") as f:
    PALETTE = json.load(f)
with open(os.path.join(CONFIG_DIR, "layout.json"), "r", encoding="utf-8") as f:
    LAYOUT = json.load(f)

W = LAYOUT["canvas"]["width"]
H = LAYOUT["canvas"]["height"]

# ============================================================================
# 1. 规范化 SVG 矢量角标库 (全部严格归一化到 viewBox="0 0 120 120"，视觉重心 (60, 60))
# ============================================================================
ICON_SVGS = {
    "flame": """
        <path d="M 66 12
                 C 69 29, 88 40, 94 61
                 C 100 83, 85 105, 60 107
                 C 34 108, 21 88, 24 65
                 C 26 49, 38 39, 44 27
                 C 45 40, 51 46, 58 43
                 C 54 30, 58 18, 66 12 Z
                 M 58 63
                 C 50 71, 47 80, 53 89
                 C 59 95, 71 93, 73 83
                 C 75 74, 67 67, 58 63 Z"
              fill-rule="evenodd"/>
    """,
    "wind": """
        <path d="M 16 24 C 42 12, 90 12, 104 24 C 108 28, 102 38, 90 40
                 C 70 43, 44 41, 24 41 C 14 41, 10 28, 16 24 Z"/>
        <path d="M 24 51 C 46 45, 86 46, 94 56 C 98 61, 90 70, 78 70
                 C 62 71, 46 68, 30 68 C 20 68, 18 54, 24 51 Z"/>
        <path d="M 38 77 C 56 75, 76 77, 79 86 C 81 94, 65 104, 44 109
                 C 37 110, 35 103, 42 98 C 52 92, 56 89, 43 87 C 35 86, 33 78, 38 77 Z"/>
    """,
    "ice": """
        <g stroke-linecap="round" stroke-linejoin="round">
          <path d="M 60 12 L 60 108 M 18 36 L 102 84 M 102 36 L 18 84"
                fill="none" stroke="CURRENT_FILL" stroke-width="11"/>
          <path d="M 47 24 L 60 36 L 73 24
                   M 47 96 L 60 84 L 73 96
                   M 23 51 L 38 47 L 34 32
                   M 97 69 L 82 73 L 86 88
                   M 86 32 L 82 47 L 97 51
                   M 34 88 L 38 73 L 23 69"
                fill="none" stroke="CURRENT_FILL" stroke-width="8"/>
          <circle cx="60" cy="60" r="10"/>
        </g>
    """,
    "peach": """
        <path d="M 60 22
                 C 75 29, 98 46, 97 72
                 C 96 94, 78 106, 60 106
                 C 42 106, 24 94, 23 72
                 C 22 46, 45 29, 60 22 Z"/>
        <path d="M 62 24 C 73 12, 93 11, 102 20 C 90 27, 75 29, 62 24 Z"/>
        <path d="M 56 26 C 47 16, 31 15, 23 23 C 34 29, 46 30, 56 26 Z"/>
        <path d="M 60 38 C 53 54, 53 75, 61 92" fill="none" stroke="CURRENT_STROKE" stroke-width="4.5" stroke-linecap="round"/>
    """,
    "plus4": """
        <path d="M 10 54 L 46 54 L 46 67 L 10 67 Z
                 M 22 41 L 34 41 L 34 80 L 22 80 Z"/>
        <path d="M 88 18 L 101 18 L 101 69 L 112 69 L 112 82 L 101 82 L 101 101 L 87 101 L 87 82 L 50 82 L 50 70 Z
                 M 87 69 L 87 39 L 65 69 Z" fill-rule="evenodd"/>
    """,
    "dodge": """
        <path d="M 85 35 C 100 48, 102 74, 87 88 C 72 103, 43 103, 28 86
                 C 15 71, 18 43, 35 30 C 46 22, 59 20, 72 24
                 L 68 13 L 91 23 L 73 40 L 74 33
                 C 62 31, 49 33, 42 39 C 30 50, 29 69, 39 80
                 C 49 91, 69 91, 79 80 C 89 69, 88 52, 77 43 Z"/>
        <path d="M 60 38 L 66 54 L 82 60 L 66 66 L 60 82 L 54 66 L 38 60 L 54 54 Z"/>
    """,
}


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
# 2. 缓存通用几何蒙版 + 程序宣纸纹理 (100% 精准复刻原版圆心几何与三段云水浪卷!)
# ============================================================================
def make_xuan_paper_texture(width, height, seed=2026):
    rng = np.random.default_rng(seed)
    small = rng.normal(0.0, 1.0, (height // 18, width // 18)).astype(np.float32)
    low = np.array(
        Image.fromarray(((small * 38 + 128).clip(0, 255)).astype(np.uint8)).resize((width, height), Image.BICUBIC)
    ).astype(np.float32) - 128.0
    fine = rng.normal(0.0, 1.0, (height // 2, width // 2)).astype(np.float32)
    fine_img = Image.fromarray(((fine * 32 + 128).clip(0, 255)).astype(np.uint8)).filter(ImageFilter.GaussianBlur(0.6))
    fine_up = np.array(fine_img.resize((width, height), Image.BILINEAR)).astype(np.float32) - 128.0
    fibers = rng.normal(0.0, 1.0, (height // 4, width // 48)).astype(np.float32)
    fib_up = np.array(
        Image.fromarray(((fibers * 26 + 128).clip(0, 255)).astype(np.uint8)).resize((width, height), Image.BILINEAR)
    ).astype(np.float32) - 128.0
    return low * 0.13 + fine_up * 0.10 + fib_up * 0.08


PAPER_TEX = make_xuan_paper_texture(W, H)

m = LAYOUT["frame"]["outerMargin"]
ov = LAYOUT["oval"]
sc = ov["swirlScale"]

MASK_OUTER = svg_to_alpha(
    f'<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}">'
    f'<rect x="0" y="0" width="{W}" height="{H}" rx="{LAYOUT["canvas"]["outerRadius"]}" ry="{LAYOUT["canvas"]["outerRadius"]}" fill="#FFFFFF"/></svg>'
)
MASK_BODY = svg_to_alpha(
    f'<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}">'
    f'<rect x="{m}" y="{m}" width="{W-2*m}" height="{H-2*m}" rx="{LAYOUT["frame"]["bodyRadius"]}" ry="{LAYOUT["frame"]["bodyRadius"]}" fill="#FFFFFF"/></svg>'
)
# 饱满圆润原版鹅蛋椭圆 (rx=292, ry=334, rot=46°) + 轻盈 5px 细金包边
MASK_OVAL_RIM = svg_to_alpha(
    f'<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}">'
    f'<ellipse cx="{ov["cx"]}" cy="{ov["cy"]}" rx="{ov["rx"]+ov["rimWidth"]}" ry="{ov["ry"]+ov["rimWidth"]}" '
    f'transform="rotate({ov["rotateDeg"]} {ov["cx"]} {ov["cy"]})" fill="#FFFFFF"/></svg>'
)
MASK_OVAL_INNER = svg_to_alpha(
    f'<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}">'
    f'<ellipse cx="{ov["cx"]}" cy="{ov["cy"]}" rx="{ov["rx"]}" ry="{ov["ry"]}" '
    f'transform="rotate({ov["rotateDeg"]} {ov["cx"]} {ov["cy"]})" fill="#FFFFFF"/></svg>'
)
# 内部安全裁剪圈（留出 ~18px 纯白呼吸边环，还原原版内纹不贴死椭圆边缘的通透感！）
MASK_SWIRL_SAFE = svg_to_alpha(
    f'<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}">'
    f'<ellipse cx="{ov["cx"]}" cy="{ov["cy"]}" rx="{ov["rx"]-18}" ry="{ov["ry"]-18}" '
    f'transform="rotate({ov["rotateDeg"]} {ov["cx"]} {ov["cy"]})" fill="#FFFFFF"/></svg>'
)

# 祥云暗花蒙版（右上 + 左下对称，严格裁在主色体内）
CLOUD_UNIT = """
  <g fill="#FFFFFF">
    <path d="M 0 36 C 8 20, 26 16, 38 26 C 46 10, 72 8, 86 22
             C 98 18, 114 26, 114 40 C 114 52, 102 58, 88 56
             L 18 56 C 4 56, -4 46, 0 36 Z"/>
    <path d="M 18 62 C 34 62, 54 68, 72 64 C 86 61, 104 64, 118 72
             C 100 76, 82 74, 62 76 C 42 78, 26 73, 18 62 Z"/>
    <path d="M 52 6 C 64 -4, 84 -2, 92 8 C 82 10, 70 10, 62 12 C 56 12, 50 9, 52 6 Z"/>
  </g>
"""
_raw_cloud_alpha = svg_to_alpha(
    f'<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}">'
    f'<g transform="translate(425, 52) scale(1.62)">{CLOUD_UNIT}</g>'
    f'<g transform="translate(530, 145) scale(1.30) rotate(12)">{CLOUD_UNIT}</g>'
    f'<g transform="translate(305, 22) scale(1.05) rotate(-8)">{CLOUD_UNIT}</g>'
    f'<g transform="translate({W}, {H}) rotate(180)">'
    f'  <g transform="translate(425, 52) scale(1.62)">{CLOUD_UNIT}</g>'
    f'  <g transform="translate(530, 145) scale(1.30) rotate(12)">{CLOUD_UNIT}</g>'
    f'  <g transform="translate(305, 22) scale(1.05) rotate(-8)">{CLOUD_UNIT}</g>'
    f'</g></svg>'
)
MASK_CLOUDS = Image.fromarray(
    (np.array(_raw_cloud_alpha, dtype=np.float32) * (np.array(MASK_BODY, dtype=np.float32) / 255.0)).astype(np.uint8),
    mode="L",
)

# ============================================================================
# 原版圆心三段云水浪卷矢量路径（依据原图网格精测绘制，围绕 (375, 525) 等比缩放至 0.905）
# ============================================================================
# 主浅色层：
#   1) 左上优雅长月牙弧（9点半 -> 12点）
#   2) 右上带圆凹云口的小云片（1点半 -> 3点半）
#   3) 左下浪钩卷起 + 贯穿底部的宽阔大托弧直至右下云尾（8点 -> 5点）
SWIRL_LIGHT_SVG = f"""<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}">
  <g transform="translate({ov['cx']}, {ov['cy']}) scale({sc}) translate({-ov['cx']}, {-ov['cy']})" fill="#FFFFFF">
    <!-- 1. 左上长弧月牙（起点左中细尾，顺椭圆左上缘扫至正顶偏右） -->
    <path d="M 74 504
             C 92 406, 152 316, 238 260
             C 292 224, 344 212, 392 214
             C 374 268, 326 312, 260 350
             C 192 388, 126 440, 74 504 Z"/>

    <!-- 2. 右上带灵动云凹的弧片 -->
    <path d="M 566 262
             C 590 278, 608 296, 622 314
             C 608 322, 608 338, 622 346
             C 644 374, 662 408, 672 444
             C 634 402, 594 368, 558 344
             C 548 318, 552 288, 566 262 Z"/>

    <!-- 3. 左下浪卷钩 + 底部流畅大托弧直至右下尾翼 -->
    <path d="M 104 622
             C 138 616, 178 634, 200 676
             C 220 714, 248 756, 304 776
             C 374 800, 462 786, 532 746
             C 562 729, 586 710, 606 694
             C 582 738, 538 782, 474 808
             C 394 840, 294 842, 212 808
             C 146 780, 102 742, 78 698
             C 110 698, 134 678, 132 652
             C 130 634, 118 626, 104 622 Z"/>
  </g>
</svg>"""

# 暗一层立体折影层（原图底部 6点半方向极具辨识度的斜切叠影折带！）
SWIRL_FOLD_SVG = f"""<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}">
  <g transform="translate({ov['cx']}, {ov['cy']}) scale({sc}) translate({-ov['cx']}, {-ov['cy']})" fill="#FFFFFF">
    <!-- 底部绸带折影（忠于原版 2A 危机四伏与 1A 火杀底部的双层暗色斜切） -->
    <path d="M 218 726
             C 242 752, 282 778, 354 794
             C 392 802, 434 800, 474 790
             C 438 814, 384 832, 326 832
             C 286 832, 256 824, 246 818
             C 236 786, 224 756, 218 726 Z"/>
    <!-- 左上月牙内缘极柔和的层次过渡 -->
    <path d="M 96 476
             C 138 398, 212 318, 304 268
             C 334 252, 360 242, 382 238
             C 362 278, 316 316, 254 352
             C 192 388, 136 432, 96 476 Z"/>
  </g>
</svg>"""

_safe_norm = np.array(MASK_SWIRL_SAFE, dtype=np.float32) / 255.0
MASK_SWIRL_LIGHT = Image.fromarray((np.array(svg_to_alpha(SWIRL_LIGHT_SVG), dtype=np.float32) * _safe_norm).astype(np.uint8), mode="L")
MASK_SWIRL_FOLD = Image.fromarray((np.array(svg_to_alpha(SWIRL_FOLD_SVG), dtype=np.float32) * _safe_norm).astype(np.uint8), mode="L")

YY, XX = np.mgrid[0:H, 0:W].astype(np.float32)
DIAG_T = np.clip((XX / W * 0.45 + YY / H * 0.55), 0.0, 1.0)
RAD_D = np.clip(np.sqrt(((XX - ov["cx"]) / (ov["rx"] * 1.18)) ** 2 + ((YY - ov["cy"]) / (ov["ry"] * 1.18)) ** 2), 0.0, 1.0)


def make_3stop_grad_rgba(hex0, hex1, hex2, t_field, mask_img, paper_strength=0.0):
    c0 = np.array(hex_to_rgb(hex0), dtype=np.float32)
    c1 = np.array(hex_to_rgb(hex1), dtype=np.float32)
    c2 = np.array(hex_to_rgb(hex2), dtype=np.float32)
    t1 = np.clip(t_field * 2.0, 0.0, 1.0)[:, :, None]
    t2 = np.clip((t_field - 0.5) * 2.0, 0.0, 1.0)[:, :, None]
    rgb = np.where(t_field[:, :, None] < 0.5, c0 * (1.0 - t1) + c1 * t1, c1 * (1.0 - t2) + c2 * t2)
    if paper_strength > 0:
        rgb = rgb + PAPER_TEX[:, :, None] * paper_strength
    rgb = np.clip(rgb, 0, 255).astype(np.uint8)
    out = Image.fromarray(rgb, mode="RGB").convert("RGBA")
    out.putalpha(mask_img)
    return out


def make_solid_masked_rgba(hex_color, mask_img, opacity=1.0):
    r, g, b = hex_to_rgb(hex_color)
    a = np.clip(np.array(mask_img, dtype=np.float32) * opacity, 0, 255).astype(np.uint8)
    out = Image.new("RGBA", (W, H), (r, g, b, 255))
    out.putalpha(Image.fromarray(a, mode="L"))
    return out


# ============================================================================
# 3. 渲染国风精美底板 + 原版饱满圆心 + 双角标
# ============================================================================
def render_base_with_badges(color_key, icon_key):
    fm = PALETTE["frame"]
    ck = PALETTE["colors"][color_key]
    L = LAYOUT
    g1 = L["frame"]["goldOuterInset"]
    g2 = L["frame"]["goldInnerInset"]
    bd = L["badge"]

    gold_outer = fm["goldOuter"] if color_key != "wild" else "#DEC288"
    gold_inner = fm["goldInner"] if color_key != "wild" else "#A6894F"
    oval_mid = "#FFFDF9" if color_key != "wild" else "#FCFCFA"
    oval_edge = "#F5ECDA" if color_key != "wild" else "#ECECF2"

    # Layer 1: 象牙白圆角外牌框
    card = make_solid_masked_rgba(fm["outerBorder"], MASK_OUTER, 1.0)
    outer_line = svg_to_rgba(
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}">'
        f'<rect x="1" y="1" width="{W-2}" height="{H-2}" rx="{L["canvas"]["outerRadius"]}" ry="{L["canvas"]["outerRadius"]}" '
        f'fill="none" stroke="{fm["outerStroke"]}" stroke-width="2"/></svg>'
    )
    card.alpha_composite(outer_line)

    # Layer 2: 主色体平滑渐变 + 轻微质感
    card.alpha_composite(make_3stop_grad_rgba(ck["bgTop"], ck["bgMid"], ck["bgBottom"], DIAG_T, MASK_BODY, paper_strength=0.50))

    # Layer 3: 对称祥云暗花纹（100% 严格裁剪在主色体内）
    card.alpha_composite(make_solid_masked_rgba(ck["cloudFill"], MASK_CLOUDS, ck["cloudOpacity"]))

    # Layer 4: 双层细金线框 + 对角国风回纹折角
    c_in = g2 + 8
    clen = 26
    gold_lines_svg = f"""<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}">
      <rect x="{g1}" y="{g1}" width="{W-2*g1}" height="{H-2*g1}"
            rx="{L['frame']['goldOuterRadius']}" ry="{L['frame']['goldOuterRadius']}"
            fill="none" stroke="{gold_outer}" stroke-width="{L['frame']['goldOuterWidth']}" opacity="0.90"/>
      <rect x="{g2}" y="{g2}" width="{W-2*g2}" height="{H-2*g2}"
            rx="{L['frame']['goldInnerRadius']}" ry="{L['frame']['goldInnerRadius']}"
            fill="none" stroke="{gold_inner}" stroke-width="{L['frame']['goldInnerWidth']}" opacity="0.76"/>
      <g fill="none" stroke="{gold_outer}" stroke-width="2.3" opacity="0.78" stroke-linecap="square">
        <path d="M {W - c_in - clen} {c_in} L {W - c_in} {c_in} L {W - c_in} {c_in + clen}"/>
        <path d="M {W - c_in - 16} {c_in + 8} L {W - c_in - 8} {c_in + 8} L {W - c_in - 8} {c_in + 16}"/>
        <path d="M {c_in + clen} {H - c_in} L {c_in} {H - c_in} L {c_in} {H - c_in - clen}"/>
        <path d="M {c_in + 16} {H - c_in - 8} L {c_in + 8} {H - c_in - 8} L {c_in + 8} {H - c_in - 16}"/>
      </g>
    </svg>"""
    card.alpha_composite(svg_to_rgba(gold_lines_svg))

    # Layer 5: 饱满圆润原版鹅蛋圆心（柔和外影 + 纤细淡金勾边 + 明净宣纸肌理）
    oval_shadow = Image.new("RGBA", (W, H), (18, 8, 4, 255))
    oval_shadow.putalpha(MASK_OVAL_RIM.filter(ImageFilter.GaussianBlur(11)).point(lambda p: int(p * 0.24)))
    card.alpha_composite(oval_shadow, (3, 7))

    # 5px 精致微金外沿（不侵占圆心面积！）
    card.alpha_composite(make_solid_masked_rgba(gold_outer, MASK_OVAL_RIM, 0.92))

    # 明净宣纸圆心（白净通透 + 柔和纸纤维肌理）
    card.alpha_composite(make_3stop_grad_rgba("#FFFFFF", oval_mid, oval_edge, RAD_D, MASK_OVAL_INNER, paper_strength=0.72))

    # Layer 6: 原版三段云水浪卷环纹 + 底部双层立体折影（带 18px 纯白呼吸外环）
    card.alpha_composite(make_solid_masked_rgba(ck["swirlSoft"], MASK_SWIRL_LIGHT, 0.56))
    card.alpha_composite(make_solid_masked_rgba(ck["swirlMain"], MASK_SWIRL_FOLD, 0.30))

    # 极细椭圆内金线收边（让圆心轮廓利落精致）
    oval_stroke_svg = f"""<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}">
      <ellipse cx="{ov['cx']}" cy="{ov['cy']}" rx="{ov['rx']}" ry="{ov['ry']}"
               transform="rotate({ov['rotateDeg']} {ov['cx']} {ov['cy']})"
               fill="none" stroke="{gold_inner}" stroke-width="{ov['innerStrokeWidth']}" opacity="0.65"/>
    </svg>"""
    card.alpha_composite(svg_to_rgba(oval_stroke_svg))

    # Layer 7: 双角标（左上 + 严格 180° 镜像右下）
    badge_fill = fm["badgeFill"]
    badge_stroke = ck["badgeStroke"]
    raw_icon = ICON_SVGS[icon_key]
    icon_shadow = raw_icon.replace("CURRENT_FILL", "#1A0C06").replace("CURRENT_STROKE", "#1A0C06")
    icon_out = raw_icon.replace("CURRENT_FILL", badge_stroke).replace("CURRENT_STROKE", badge_stroke)
    icon_fg = raw_icon.replace("CURRENT_FILL", badge_fill).replace("CURRENT_STROKE", badge_stroke)

    s_fac = bd["boxSize"] / 120.0
    ox, oy = bd["offsetX"], bd["offsetY"]
    badge_block = f"""
      <g transform="translate(2, 4)" opacity="0.24" fill="#1A0C06" stroke="#1A0C06" stroke-width="8" stroke-linejoin="round">{icon_shadow}</g>
      <g fill="{badge_stroke}" stroke="{badge_stroke}" stroke-width="7.5" stroke-linejoin="round">{icon_out}</g>
      <g fill="{badge_fill}" stroke="{gold_outer}" stroke-width="2.0" stroke-linejoin="round">{icon_fg}</g>
    """
    badges_svg = f"""<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}">
      <g transform="translate({ox}, {oy}) scale({s_fac:.4f})">{badge_block}</g>
      <g transform="translate({W - ox}, {H - oy}) rotate(180) scale({s_fac:.4f})">{badge_block}</g>
    </svg>"""
    card.alpha_composite(svg_to_rgba(badges_svg))

    return card


# ============================================================================
# 4. 超采样文字层渲染 (2x 抗锯齿 + 精准中心对齐)
# ============================================================================
def render_text_layer(title, color_key, style_mode="solid_color", font_file=None):
    S = 2
    SW, SH = W * S, H * S
    font_name = font_file or LAYOUT["typography"]["defaultFont"]
    font_path = os.path.join(FONTS_DIR, font_name)

    n = len(title)
    if n == 1:
        cfg = LAYOUT["typography"]["layouts"]["char1"]
        positions = [(title[0], cfg["centerX"] * S, cfg["centerY"] * S)]
    elif n == 2:
        cfg = LAYOUT["typography"]["layouts"]["char2"]
        positions = [
            (title[0], cfg["centerX"] * S, cfg["topY"] * S),
            (title[1], cfg["centerX"] * S, cfg["bottomY"] * S),
        ]
    elif n == 4:
        cfg = LAYOUT["typography"]["layouts"]["char4"]
        positions = [
            (title[0], cfg["leftX"] * S, cfg["topY"] * S),
            (title[1], cfg["rightX"] * S, cfg["topY"] * S),
            (title[2], cfg["leftX"] * S, cfg["bottomY"] * S),
            (title[3], cfg["rightX"] * S, cfg["bottomY"] * S),
        ]
    else:
        raise ValueError(f"Unsupported title length: {title}")

    font = ImageFont.truetype(font_path, cfg["fontSize"] * S)
    stroke_w = cfg["outlineWidth"] * S

    fill_mask = Image.new("L", (SW, SH), 0)
    outline_mask = Image.new("L", (SW, SH), 0)
    d_fill = ImageDraw.Draw(fill_mask)
    d_out = ImageDraw.Draw(outline_mask)

    for ch, cx, cy in positions:
        d_out.text((cx, cy), ch, font=font, fill=255, anchor="mm", stroke_width=stroke_w, stroke_fill=255)
        d_fill.text((cx, cy), ch, font=font, fill=255, anchor="mm")

    ck = PALETTE["colors"][color_key]
    yy, xx = np.mgrid[0:SH, 0:SW].astype(np.float32)

    if style_mode == "wild_gradient4":
        g4 = PALETTE["colors"]["wild"]["gradient4"]
        nx = np.clip((xx - 165 * S) / (420 * S), 0, 1)
        ny = np.clip((yy - 310 * S) / (430 * S), 0, 1)
        c_tl = np.array(g4["topLeft"], dtype=np.float32)
        c_tr = np.array(g4["topRight"], dtype=np.float32)
        c_bl = np.array(g4["bottomLeft"], dtype=np.float32)
        c_br = np.array(g4["bottomRight"], dtype=np.float32)
        top = c_tl * (1 - nx[:, :, None]) + c_tr * nx[:, :, None]
        bot = c_bl * (1 - nx[:, :, None]) + c_br * nx[:, :, None]
        grad_rgb = (top * (1 - ny[:, :, None]) + bot * ny[:, :, None]).astype(np.uint8)
        outline_rgb = hex_to_rgb(ck["textOutline"])
    elif style_mode == "wild_white":
        grad_rgb = np.full((SH, SW, 3), hex_to_rgb(ck["wildSolidFill"]), dtype=np.uint8)
        outline_rgb = hex_to_rgb(ck["wildSolidOutline"])
    else:
        ny = np.clip((yy - 260 * S) / (530 * S), 0, 1)
        c0 = np.array(hex_to_rgb(ck["textTop"]), dtype=np.float32)
        c1 = np.array(hex_to_rgb(ck["textMid"]), dtype=np.float32)
        c2 = np.array(hex_to_rgb(ck["textBottom"]), dtype=np.float32)
        m1 = np.clip(ny * 2.0, 0, 1)[:, :, None]
        m2 = np.clip((ny - 0.5) * 2.0, 0, 1)[:, :, None]
        grad_rgb = np.where(ny[:, :, None] < 0.5, c0 * (1 - m1) + c1 * m1, c1 * (1 - m2) + c2 * m2).astype(np.uint8)
        outline_rgb = hex_to_rgb(ck["textOutline"])

    shadow_mask = outline_mask.filter(ImageFilter.GaussianBlur(9 * S))
    shadow_layer = Image.new("RGBA", (SW, SH), (35, 16, 8, 255))
    shadow_layer.putalpha(shadow_mask.point(lambda p: int(p * 0.22)))

    outline_layer = Image.new("RGBA", (SW, SH), outline_rgb + (255,))
    outline_layer.putalpha(outline_mask)

    fill_layer = Image.fromarray(grad_rgb, mode="RGB").convert("RGBA")
    fill_layer.putalpha(fill_mask)

    comp = Image.new("RGBA", (SW, SH), (0, 0, 0, 0))
    comp.alpha_composite(shadow_layer, (4 * S, 7 * S))
    comp.alpha_composite(outline_layer)
    comp.alpha_composite(fill_layer)

    return comp.resize((W, H), Image.LANCZOS)


def render_card(title, color_key, icon_key, style_mode="solid_color", font_file=None):
    card = render_base_with_badges(color_key, icon_key)
    txt = render_text_layer(title, color_key, style_mode=style_mode, font_file=font_file)
    card.alpha_composite(txt)
    return card


# ============================================================================
# 5. 生成四张适屏可视化验收图
# ============================================================================
F_BOLD = os.path.join(FONTS_DIR, "msyhbd.ttc")
F_REG = os.path.join(FONTS_DIR, "msyh.ttc")
f_h1 = ImageFont.truetype(F_BOLD, 25)
f_h2 = ImageFont.truetype(F_BOLD, 18)
f_md = ImageFont.truetype(F_REG, 16)
f_sm = ImageFont.truetype(F_REG, 14)


def wrap_smart(draw, text, font, max_w):
    tokens = re.findall(r"[A-Za-z0-9_.\-×:'=°%]+|.", text)
    lines, cur = [], ""
    for tok in tokens:
        if tok == "\n":
            lines.append(cur)
            cur = ""
            continue
        if draw.textlength(cur + tok, font=font) > max_w and cur:
            lines.append(cur)
            cur = tok
        else:
            cur += tok
    if cur:
        lines.append(cur)
    return lines


def save_both(img, filename):
    img.save(os.path.join(OUT_DIR, filename))
    img.save(os.path.join(ART_DIR, filename))
    print("Saved:", filename, img.size)


# --- 新增图 0：原版圆心 vs v1.2 重做圆心 并排直观对照 (1240 x 520) ---
def make_oval_comparison():
    ref_h = Image.open(os.path.join(WS_TEST, "ref_huosha_yellow.png")).convert("RGB")
    ref_w = Image.open(os.path.join(WS_TEST, "ref_weiji.png")).convert("RGB")
    new_h_y = render_card("火杀", "yellow", "flame", "solid_color", font_file="STHUPO.TTF")
    new_h_r = render_card("火杀", "red", "flame", "solid_color", font_file="STXINWEI.TTF")
    new_w = render_card("危机四伏", "wild", "plus4", "wild_gradient4", font_file="STHUPO.TTF")

    items = [
        (ref_h, "原图参考（黄·火杀）", "实测长短轴比 1.14 · 倾角约 46°", (100, 110, 125)),
        (new_h_y, "v1.2 重做（黄·火杀·琥珀）", "饱满圆心 + 原版三段云水浪卷", (185, 110, 15)),
        (new_h_r, "v1.2 重做（红·火杀·新魏）", "零偏转统一底框 + 双金暗纹", (185, 35, 35)),
        (ref_w, "原图参考（黑·危机四伏）", "黑底划痕明显 · 原版圆心舒展", (100, 110, 125)),
        (new_w, "v1.2 重做（黑·危机四伏）", "4字舒展不拥挤 + 底部叠影还原", (30, 41, 59)),
    ]

    CW, CH = 1320, 500
    board = Image.new("RGB", (CW, CH), (235, 239, 245))
    d = ImageDraw.Draw(board)
    d.rounded_rectangle((1, 1, CW - 2, CH - 2), radius=14, outline=(203, 213, 225), width=2)
    d.rounded_rectangle((18, 16, CW - 18, 58), radius=10, fill=(30, 41, 59))
    d.text((34, 25), "v1.2 圆心重做对比 · 实体原图圆心 vs 100% 脱离原图像素的纯矢量圆心还原", fill=(255, 255, 255), font=f_h2)

    cw, ch = 236, 330
    gap = 20
    sx = (CW - (5 * cw + 4 * gap)) // 2
    y0 = 76
    for idx, (im, title, sub, col) in enumerate(items):
        x = sx + idx * (cw + gap)
        d.rounded_rectangle((x - 2, y0 - 2, x + cw + 2, y0 + ch + 74), radius=12, fill=(255, 255, 255), outline=(203, 213, 225), width=2)
        d.rounded_rectangle((x, y0, x + cw, y0 + 34), radius=8, fill=col)
        d.rectangle((x, y0 + 26, x + cw, y0 + 34), fill=col)
        d.text((x + 10, y0 + 7), title, fill=(255, 255, 255), font=f_sm)

        thumb = im.copy()
        thumb.thumbnail((cw - 14, ch - 10), Image.LANCZOS)
        ox = x + (cw - thumb.width) // 2
        oy = y0 + 38 + (ch - 10 - thumb.height) // 2
        if thumb.mode == "RGBA":
            board.paste(thumb, (ox, oy), thumb)
        else:
            board.paste(thumb, (ox, oy))

        d.line((x + 8, y0 + ch + 36, x + cw - 8, y0 + ch + 36), fill=(226, 232, 240), width=1)
        tw_s = d.textlength(sub, font=f_sm)
        d.text((x + (cw - tw_s) / 2, y0 + ch + 44), sub, fill=(55, 65, 81), font=f_sm)

    save_both(board, "00_oval_redesign_compare.png")


def make_blueprint_diagram():
    card = render_card("火杀", "red", "flame", "solid_color")
    ov_layer = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    d = ImageDraw.Draw(ov_layer)
    bd = LAYOUT["badge"]
    for y in range(26, H - 26, 16):
        d.line((W // 2, y, W // 2, min(y + 8, H - 26)), fill=(14, 165, 233, 200), width=2)
    for x in range(26, W - 26, 16):
        d.line((x, H // 2, min(x + 8, W - 26), H // 2), fill=(14, 165, 233, 200), width=2)
    bx0, by0, bs = bd["offsetX"], bd["offsetY"], bd["boxSize"]
    d.rectangle((bx0, by0, bx0 + bs, by0 + bs), outline=(56, 189, 248, 255), width=4)
    d.rectangle((W - bx0 - bs, H - by0 - bs, W - bx0, H - by0), outline=(56, 189, 248, 255), width=4)
    d.rectangle((196, 256, 554, 794), outline=(250, 204, 21, 240), width=4)
    d.rectangle((m, m, W - m, H - m), outline=(74, 222, 128, 225), width=3)

    card_ann = card.copy()
    card_ann.alpha_composite(ov_layer)

    CW, CH = 1100, 560
    board = Image.new("RGB", (CW, CH), (248, 250, 252))
    bd_draw = ImageDraw.Draw(board)
    bd_draw.rounded_rectangle((1, 1, CW - 2, CH - 2), radius=14, outline=(203, 213, 225), width=2)

    bd_draw.rounded_rectangle((22, 22, 392, CH - 22), radius=12, fill=(228, 233, 240))
    c_fit = card_ann.resize((330, 462), Image.LANCZOS)
    board.paste(c_fit, (42, 49), c_fit)

    rx = 420
    bd_draw.rounded_rectangle((rx, 24, rx + 266, 56), radius=8, fill=(185, 35, 35))
    bd_draw.text((rx + 14, 29), "规范 01 · v1.2 统一几何框架蓝图", fill=(255, 255, 255), font=f_md)
    bd_draw.text((rx, 68), "《U三国》手牌母版坐标（原版圆润圆心版）", fill=(15, 23, 42), font=f_h1)
    bd_draw.line((rx, 108, CW - 28, 108), fill=(226, 232, 240), width=2)

    specs = [
        ("● 饱满圆心｜rx=292 × ry=334 · 倾角 46°", (14, 116, 144),
         "依据实体牌实测长短轴比 1.144 重建：横幅更舒展、上下给角标留足空间，外沿瘦身为 5px 精致微金边。"),
        ("● 原版云水内纹｜三段浪卷 + 底部双层折影", (185, 65, 35),
         "按原图精测曲线手写矢量路径（左上月牙 + 右上云凹 + 左下浪钩大托弧），四周保留 18px 宣纸白环呼吸带。"),
        ("● 蓝框｜132×132 角标安全盒（180° 严格镜像）", (2, 132, 199),
         "圆心更圆润后，角标区彻底宽裕不顶边；20 个角标统一 120×120 视口并加同色深描边，确保黄底清晰。"),
        ("● 黄框｜三套中央字框（4字版字号升级至 204px）", (190, 128, 4),
         "受益于横向更宽敞的新圆心，2×2 四字格（危机四伏/乐不思蜀等）放大舒展，小手牌辨识度大幅提升。"),
    ]
    sy = 124
    for head, col, desc in specs:
        bd_draw.text((rx, sy), head, fill=col, font=f_h2)
        sy += 27
        for ln in wrap_smart(bd_draw, desc, f_md, CW - rx - 46):
            bd_draw.text((rx + 16, sy), ln, fill=(51, 65, 85), font=f_md)
            sy += 23
        sy += 12

    save_both(board, "01_frame_blueprint.png")


def make_five_colors_matrix():
    samples = [
        ("火杀", "red", "flame", "solid_color", "朱红｜2字竖排"),
        ("风杀", "yellow", "wind", "solid_color", "藤黄｜2字竖排"),
        ("冰杀", "blue", "ice", "solid_color", "靛蓝｜2字竖排"),
        ("桃", "green", "peach", "solid_color", "竹青｜1字居中"),
        ("危机四伏", "wild", "plus4", "wild_gradient4", "玄墨｜4字四色渐变"),
        ("闪", "wild", "dodge", "wild_white", "玄墨｜1字白黑高对比"),
    ]
    rendered = [(render_card(t, c, i, m), lbl) for (t, c, i, m, lbl) in samples]

    CW, CH = 1320, 640
    board = Image.new("RGB", (CW, CH), (235, 239, 245))
    d = ImageDraw.Draw(board)
    d.rounded_rectangle((1, 1, CW - 2, CH - 2), radius=14, outline=(203, 213, 225), width=2)

    d.rounded_rectangle((18, 16, CW - 18, 58), radius=10, fill=(30, 41, 59))
    d.text((34, 25), "规范 02 · v1.2 五色系 & 三类字数版式同框对齐验收（饱满圆心 + 0 像素偏移验证）", fill=(255, 255, 255), font=f_h2)

    cw, ch = 194, 272
    gap = 20
    start_x = (CW - (6 * cw + 5 * gap)) // 2
    top_y = 76

    d.line((start_x - 16, top_y, CW - start_x + 16, top_y), fill=(148, 163, 184), width=1)
    d.line((start_x - 16, top_y + ch, CW - start_x + 16, top_y + ch), fill=(148, 163, 184), width=1)

    for idx, (im, lbl) in enumerate(rendered):
        x = start_x + idx * (cw + gap)
        thumb = im.resize((cw, ch), Image.LANCZOS)
        d.rounded_rectangle((x + 3, top_y + 5, x + cw + 3, top_y + ch + 5), radius=14, fill=(195, 204, 216))
        board.paste(thumb, (x, top_y), thumb)
        tw_l = d.textlength(lbl, font=f_sm)
        d.text((x + (cw - tw_l) / 2, top_y + ch + 10), lbl, fill=(30, 41, 59), font=f_sm)

    bar_y = 394
    d.rounded_rectangle((22, bar_y, CW - 22, CH - 18), radius=12, fill=(20, 56, 42))
    d.text((42, bar_y + 12), "实战牌桌小尺寸手牌预览（深绿牌桌背景 · 宽 102px 叠放 & 扇形握牌可读性测试）", fill=(226, 232, 240), font=f_md)

    sw, sh = 102, 143
    fx, fy = 46, bar_y + 54
    for idx, (im, _) in enumerate(rendered):
        sm = im.resize((sw, sh), Image.LANCZOS)
        board.paste(sm, (fx + idx * 84, fy), sm)

    fan_cx, fan_cy = 965, bar_y + 126
    angles = [-15, -9, -3, 3, 9, 15]
    for idx, (im, _) in enumerate(rendered):
        sm = im.resize((98, 137), Image.LANCZOS)
        rot = sm.rotate(-angles[idx], resample=Image.BICUBIC, expand=True)
        px = fan_cx + (idx - 2.5) * 64 - rot.width // 2
        py = fan_cy + abs(idx - 2.5) * 4 - rot.height // 2
        board.paste(rot, (int(px), int(py)), rot)

    save_both(board, "02_five_colors_matrix.png")


def make_font_comparison():
    fonts = [
        ("STXINWEI.TTF", "A. 华文新魏", "雄浑刚劲 · 三国正统厚重感"),
        ("STHUPO.TTF", "B. 华文琥珀（贴近原版）", "圆润饱满 · 活泼醒目辨识度高"),
        ("STXINGKA.TTF", "C. 华文行楷", "潇洒飘逸 · 传统毛笔水墨风"),
        ("NotoSerifSC-VF.ttf", "D. 思源宋体（开源可商用）", "端庄典雅 · 零版权顾虑"),
    ]
    CW, CH = 1240, 560
    board = Image.new("RGB", (CW, CH), (235, 239, 245))
    d = ImageDraw.Draw(board)
    d.rounded_rectangle((1, 1, CW - 2, CH - 2), radius=14, outline=(203, 213, 225), width=2)
    d.rounded_rectangle((18, 16, CW - 18, 58), radius=10, fill=(30, 41, 59))
    d.text((34, 25), "规范 03 · v1.2 新圆心下的 4 款候选国风字体对比", fill=(255, 255, 255), font=f_h2)

    col_w = 286
    gap = 18
    sx = (CW - (4 * col_w + 3 * gap)) // 2

    for idx, (ffile, fname, fdesc) in enumerate(fonts):
        x = sx + idx * (col_w + gap)
        y = 74
        d.rounded_rectangle((x, y, x + col_w, CH - 20), radius=12, fill=(255, 255, 255), outline=(203, 213, 225), width=2)
        hdr_col = (185, 35, 35) if idx in (0, 1) else (51, 65, 85)
        d.rounded_rectangle((x, y, x + col_w, y + 58), radius=10, fill=hdr_col)
        d.rectangle((x, y + 48, x + col_w, y + 58), fill=hdr_col)
        d.text((x + 12, y + 7), fname, fill=(255, 255, 255), font=f_md)
        d.text((x + 12, y + 33), fdesc, fill=(235, 240, 248), font=f_sm)

        c1 = render_card("火杀", "red", "flame", "solid_color", font_file=ffile)
        c2 = render_card("危机四伏", "wild", "plus4", "wild_gradient4", font_file=ffile)
        c3 = render_card("桃", "green", "peach", "solid_color", font_file=ffile)

        t1 = c1.resize((128, 179), Image.LANCZOS)
        t2 = c2.resize((128, 179), Image.LANCZOS)
        t3 = c3.resize((128, 179), Image.LANCZOS)
        board.paste(t1, (x + 12, y + 72), t1)
        board.paste(t2, (x + 146, y + 72), t2)
        board.paste(t3, (x + 12, y + 264), t3)

        zoom = c1.crop((185, 260, 565, 792)).resize((128, 179), Image.LANCZOS)
        d.rounded_rectangle((x + 145, y + 263, x + 275, y + 444), radius=8, outline=(203, 213, 225), width=2)
        board.paste(zoom, (x + 146, y + 264))
        d.rectangle((x + 146, y + 420, x + 274, y + 443), fill=(15, 23, 42))
        d.text((x + 172, y + 423), "笔锋细节特写", fill=(255, 255, 255), font=f_sm)

    save_both(board, "03_font_comparison.png")


if __name__ == "__main__":
    make_oval_comparison()
    make_blueprint_diagram()
    make_five_colors_matrix()
    make_font_comparison()
    print("All v1.2 frame spec previews generated successfully!")
