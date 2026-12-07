"""
《U三国》原版复刻手牌框架 + 6款免费可商用字体直面对决板
特点：
  - 极简明快原版 UNO 复刻框架（无多余金框/祥云/重纸纹，100% 脱离原图像素、0像素漂移）
  - 饱满圆润纯白圆心（rx=296, ry=338, 倾角 46°）+ 原版三段云水浪卷与底部双层折影
  - 全部 6 款开源免费可商用字体直接与实拍原图并排比对「黄·火杀」与「黑·危机四伏」
"""

import json
import os
import numpy as np
from PIL import Image, ImageDraw, ImageFont
import pymupdf

ROOT = r"d:\kk\u三国\card-pipeline"
CONFIG_DIR = os.path.join(ROOT, "config")
FONTS_LOCAL = os.path.join(ROOT, "assets", "fonts")
OUT_DIR = os.path.join(ROOT, "output", "classic_preview")
ART_DIR = r"C:\Users\GG\.gemini\antigravity\brain\cf86d620-afeb-4ca2-850c-10a29d506402"
WS_TEST = r"d:\kk\u三国\test_samples"
WIN_FONTS = r"C:\Windows\Fonts"

os.makedirs(OUT_DIR, exist_ok=True)

with open(os.path.join(CONFIG_DIR, "palette_classic.json"), "r", encoding="utf-8") as f:
    PAL = json.load(f)

W, H = 750, 1050
OUTER_R = 52
MARGIN = 28
BODY_R = 36
CX, CY = 375, 525
OVAL_RX, OVAL_RY, OVAL_ROT = 296, 338, 46
SWIRL_SCALE = 0.915
BADGE_SIZE = 138
BADGE_OX, BADGE_OY = 54, 54

# 忠实还原原版实体牌造型的极简纯矢量角标 (viewBox="0 0 120 120")
ICON_SVGS = {
    # 火焰（贴合 card_09 原版向右上方飞卷的火舌造型！）
    "flame": """
        <path d="M 16 102
                 C 6 74, 16 42, 46 28
                 C 36 45, 38 56, 48 58
                 C 58 60, 62 49, 54 42
                 C 78 36, 98 22, 110 8
                 C 110 34, 96 52, 82 60
                 C 92 60, 100 56, 104 52
                 C 98 78, 76 92, 50 96
                 C 36 98, 24 100, 16 102 Z"/>
    """,
    # 旋风（贴合 card_05 原版宽顶斜收的旋风造型！）
    "wind": """
        <path d="M 10 24 C 34 14, 86 12, 108 18 C 102 30, 82 36, 62 39
                 C 82 40, 96 44, 100 50 C 90 60, 70 64, 54 66
                 C 70 69, 82 74, 84 80 C 74 92, 54 102, 34 112
                 C 42 98, 48 90, 40 84 C 24 81, 14 73, 20 64
                 C 34 62, 46 60, 32 54 C 14 48, 6 36, 10 24 Z"/>
    """,
    # 雪花（贴合 card_06 干净六瓣雪花）
    "ice": """
        <g stroke-linecap="round" stroke-linejoin="round">
          <path d="M 60 12 L 60 108 M 18 36 L 102 84 M 102 36 L 18 84"
                fill="none" stroke="CURRENT_FILL" stroke-width="11"/>
          <path d="M 46 24 L 60 36 L 74 24
                   M 46 96 L 60 84 L 74 96
                   M 22 51 L 38 47 L 34 31
                   M 98 69 L 82 73 L 86 89
                   M 86 31 L 82 47 L 98 51
                   M 34 89 L 38 73 L 22 69"
                fill="none" stroke="CURRENT_FILL" stroke-width="8.5"/>
          <circle cx="60" cy="60" r="10"/>
        </g>
    """,
    # 桃子（贴合 card_14 饱满斜桃 + 底部双叶）
    "peach": """
        <path d="M 24 22 C 44 10, 84 18, 96 48 C 104 68, 98 88, 86 96
                 C 70 104, 42 98, 26 78 C 10 58, 12 30, 24 22 Z"/>
        <path d="M 86 82 C 98 78, 108 70, 114 62 C 108 82, 98 94, 82 96 Z"/>
        <path d="M 76 94 C 88 98, 100 104, 108 110 C 90 112, 74 106, 66 96 Z"/>
        <path d="M 54 22 C 74 36, 86 60, 84 88" fill="none" stroke="CURRENT_BG" stroke-width="4.5" stroke-linecap="round"/>
    """,
    # +4（贴合 card_18 粗圆手写感 +4）
    "plus4": """
        <path d="M 8 54 L 46 54 L 46 68 L 8 68 Z
                 M 20 40 L 34 40 L 34 82 L 20 82 Z"/>
        <path d="M 88 18 L 102 18 L 102 68 L 114 68 L 114 82 L 102 82 L 102 102 L 87 102 L 87 82 L 49 82 L 49 69 Z
                 M 87 68 L 87 38 L 65 68 Z" fill-rule="evenodd"/>
    """,
    # 闪（贴合 card_21 弧形箭头绕过四角星）
    "dodge": """
        <path d="M 86 34 C 102 48, 104 75, 88 90 C 72 105, 42 104, 26 86
                 C 13 70, 16 42, 34 28 C 46 19, 60 18, 74 22
                 L 70 11 L 94 22 L 75 40 L 76 32
                 C 63 30, 50 32, 42 39 C 30 50, 29 70, 39 81
                 C 50 93, 70 93, 80 81 C 90 70, 89 52, 78 42 Z"/>
        <path d="M 60 37 L 66 54 L 83 60 L 66 66 L 60 83 L 54 66 L 37 60 L 54 54 Z"/>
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


# 缓存统一几何蒙版（59 张卡严格共享！）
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


def render_classic_base(color_key, icon_key):
    fm = PAL["frame"]
    ck = PAL["colors"][color_key]

    # 1. 纯白标准圆角牌边 + 极细外轮廓线（避免在浅色背景隐身）
    card = solid_masked(fm["outerBorder"], MASK_OUTER, 1.0)
    card.alpha_composite(
        svg_to_rgba(
            f'<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}">'
            f'<rect x="1" y="1" width="{W-2}" height="{H-2}" rx="{OUTER_R}" ry="{OUTER_R}" '
            f'fill="none" stroke="{fm["outerStroke"]}" stroke-width="2"/></svg>'
        )
    )
    # 2. 纯净明快单色体 / 纯黑体
    card.alpha_composite(solid_masked(ck["bg"], MASK_BODY, 1.0))
    # 3. 纯白饱满鹅蛋圆心
    card.alpha_composite(solid_masked(fm["ovalFill"], MASK_OVAL, 1.0))
    # 4. 原版三段云水浪卷 + 底部浅叠影
    card.alpha_composite(solid_masked(ck["swirlLight"], MASK_SWIRL_LIGHT, 0.85))
    card.alpha_composite(solid_masked(ck["swirlFold"], MASK_SWIRL_FOLD, 0.65))

    # 5. 双角标（纯白剪影 + 180° 严格中心对称；黄底加极浅同色描边防发虚，其余纯白利落）
    raw = ICON_SVGS[icon_key].replace("CURRENT_FILL", "#FFFFFF").replace("CURRENT_BG", ck["bg"])
    s_fac = BADGE_SIZE / 120.0
    if color_key == "yellow":
        stroke_attr = f'stroke="{ck["badgeStroke"]}" stroke-width="2.4" stroke-linejoin="round"'
    else:
        stroke_attr = ""
    b_block = f'<g fill="#FFFFFF" {stroke_attr}>{raw}</g>'
    badges_svg = f"""<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}">
      <g transform="translate({BADGE_OX}, {BADGE_OY}) scale({s_fac:.4f})">{b_block}</g>
      <g transform="translate({W - BADGE_OX}, {H - BADGE_OY}) rotate(180) scale({s_fac:.4f})">{b_block}</g>
    </svg>"""
    card.alpha_composite(svg_to_rgba(badges_svg))
    return card


def render_classic_text(title, color_key, font_path, style_mode="solid", font_scale=1.0, bold_pad=0):
    """
    bold_pad: 给偏细手写字体叠加轻微字面增粗，使其饱满度更贴近实体原版！
    """
    S = 2
    SW, SH = W * S, H * S
    n = len(title)
    if n == 1:
        fsize = int(350 * font_scale)
        out_w = 14
        positions = [(title[0], CX * S, CY * S)]
    elif n == 2:
        fsize = int(264 * font_scale)
        out_w = 12
        positions = [(title[0], CX * S, 386 * S), (title[1], CX * S, 662 * S)]
    elif n == 4:
        fsize = int(214 * font_scale)
        out_w = 10
        positions = [
            (title[0], 260 * S, 418 * S),
            (title[1], 490 * S, 418 * S),
            (title[2], 260 * S, 632 * S),
            (title[3], 490 * S, 632 * S),
        ]
    else:
        raise ValueError(title)

    font = ImageFont.truetype(font_path, fsize * S)
    fill_mask = Image.new("L", (SW, SH), 0)
    outline_mask = Image.new("L", (SW, SH), 0)
    df = ImageDraw.Draw(fill_mask)
    do = ImageDraw.Draw(outline_mask)

    bp = int(bold_pad * S)
    ow = int((out_w + bold_pad) * S)
    for ch, cx, cy in positions:
        do.text((cx, cy), ch, font=font, fill=255, anchor="mm", stroke_width=ow, stroke_fill=255)
        if bp > 0:
            df.text((cx, cy), ch, font=font, fill=255, anchor="mm", stroke_width=bp, stroke_fill=255)
        else:
            df.text((cx, cy), ch, font=font, fill=255, anchor="mm")

    ck = PAL["colors"][color_key]
    yy, xx = np.mgrid[0:SH, 0:SW].astype(np.float32)

    if style_mode == "wild_gradient4":
        g4 = PAL["colors"]["wild"]["gradient4"]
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
        ny = np.clip((yy - 250 * S) / (550 * S), 0, 1)[:, :, None]
        c0 = np.array(hex_to_rgb(ck["textTop"]), dtype=np.float32)
        c1 = np.array(hex_to_rgb(ck["textBottom"]), dtype=np.float32)
        grad_rgb = (c0 * (1 - ny) + c1 * ny).astype(np.uint8)
        outline_rgb = hex_to_rgb(ck["textOutline"])

    out_layer = Image.new("RGBA", (SW, SH), outline_rgb + (255,))
    out_layer.putalpha(outline_mask)
    fill_layer = Image.fromarray(grad_rgb, mode="RGB").convert("RGBA")
    fill_layer.putalpha(fill_mask)

    comp = Image.new("RGBA", (SW, SH), (0, 0, 0, 0))
    comp.alpha_composite(out_layer)
    comp.alpha_composite(fill_layer)
    return comp.resize((W, H), Image.LANCZOS)


def render_classic_card(title, color_key, icon_key, font_path, style_mode="solid", font_scale=1.0, bold_pad=0):
    card = render_classic_base(color_key, icon_key)
    txt = render_classic_text(title, color_key, font_path, style_mode=style_mode, font_scale=font_scale, bold_pad=bold_pad)
    card.alpha_composite(txt)
    return card


F_BOLD = os.path.join(WIN_FONTS, "msyhbd.ttc")
F_REG = os.path.join(WIN_FONTS, "msyh.ttc")
f_h2 = ImageFont.truetype(F_BOLD, 19)
f_md = ImageFont.truetype(F_BOLD, 15)
f_sm = ImageFont.truetype(F_REG, 13)


def save_both(img, filename):
    img.save(os.path.join(OUT_DIR, filename))
    img.save(os.path.join(ART_DIR, filename))
    print("Saved:", filename, img.size)


# ============================================================================
# 图 1：原图基准 vs 6 款免费可商用圆润/手写字体直面对决板 (1440 x 640)
# ============================================================================
def make_font_showdown():
    ref_h = Image.open(os.path.join(WS_TEST, "ref_huosha_yellow.png")).convert("RGB")
    ref_w = Image.open(os.path.join(WS_TEST, "ref_weiji.png")).convert("RGB")

    # (font_file, display_name, desc, scale, bold_pad, highlight)
    fonts = [
        ("ZCOOLKuaiLe.ttf", "1. 站酷快乐体", "圆润手绘 · 最贴原版俏皮感", 1.00, 3.0, True),
        ("LXGWMarkerGothic.ttf", "2. 霞鹜漫黑", "马克笔圆头 · 饱满利落", 0.96, 2.5, True),
        ("Yozai-Medium.ttf", "3. 悠哉字体", "圆润自然手写 · 亲和耐看", 0.98, 4.5, True),
        ("Muyao-Softbrush.ttf", "4. 沐瑶软笔", "软笔圆锋 · 灵动手写味", 1.02, 4.5, False),
        ("ZCOOLQingKeHuangYou.ttf", "5. 站酷庆科黄油", "圆角粗体 · 工整现代卡通", 0.96, 1.5, False),
        ("MaShanZheng.ttf", "6. 马善政楷书", "潇洒毛笔 · 偏传统国风", 1.02, 2.0, False),
    ]

    CW, CH = 1440, 640
    board = Image.new("RGB", (CW, CH), (235, 239, 245))
    d = ImageDraw.Draw(board)
    d.rounded_rectangle((1, 1, CW - 2, CH - 2), radius=14, outline=(203, 213, 225), width=2)
    d.rounded_rectangle((16, 14, CW - 16, 56), radius=10, fill=(30, 41, 59))
    d.text((32, 23), "原版复刻字体直面对决 · 左一为实体原图基准，右六列均为 SIL OFL 免费可商用字体（已做等量字重微调）", fill=(255, 255, 255), font=f_h2)

    col_w = 188
    gap = 14
    sx = (CW - (7 * col_w + 6 * gap)) // 2
    y0 = 70

    # Col 0: 实体原图参考基准
    x0 = sx
    d.rounded_rectangle((x0, y0, x0 + col_w, CH - 18), radius=10, fill=(255, 255, 255), outline=(148, 163, 184), width=2)
    d.rounded_rectangle((x0, y0, x0 + col_w, y0 + 50), radius=8, fill=(71, 85, 105))
    d.rectangle((x0, y0 + 40, x0 + col_w, y0 + 50), fill=(71, 85, 105))
    d.text((x0 + 10, y0 + 6), "实体原图（对标）", fill=(255, 255, 255), font=f_md)
    d.text((x0 + 10, y0 + 28), "观察圆润收笔与松弛感", fill=(226, 232, 240), font=f_sm)

    rh_t = ref_h.copy()
    rh_t.thumbnail((170, 238), Image.LANCZOS)
    board.paste(rh_t, (x0 + (col_w - rh_t.width) // 2, y0 + 60))

    rw_t = ref_w.copy()
    rw_t.thumbnail((170, 238), Image.LANCZOS)
    board.paste(rw_t, (x0 + (col_w - rw_t.width) // 2, y0 + 306))

    # Cols 1..6: 6 款免费可商用字体实卡
    for idx, (ff, name, desc, fscale, bpad, hl) in enumerate(fonts):
        x = sx + (idx + 1) * (col_w + gap)
        fpath = os.path.join(FONTS_LOCAL, ff)
        hdr_col = (217, 119, 6) if hl else (51, 65, 85)
        d.rounded_rectangle((x, y0, x + col_w, CH - 18), radius=10, fill=(255, 255, 255), outline=(203, 213, 225), width=2)
        d.rounded_rectangle((x, y0, x + col_w, y0 + 50), radius=8, fill=hdr_col)
        d.rectangle((x, y0 + 40, x + col_w, y0 + 50), fill=hdr_col)
        d.text((x + 10, y0 + 6), name, fill=(255, 255, 255), font=f_md)
        d.text((x + 10, y0 + 28), desc, fill=(245, 248, 252), font=f_sm)

        c_h = render_classic_card("火杀", "yellow", "flame", fpath, "solid", font_scale=fscale, bold_pad=bpad)
        c_w = render_classic_card("危机四伏", "wild", "plus4", fpath, "wild_gradient4", font_scale=fscale, bold_pad=bpad)

        th_h = c_h.resize((170, 238), Image.LANCZOS)
        th_w = c_w.resize((170, 238), Image.LANCZOS)
        board.paste(th_h, (x + (col_w - 170) // 2, y0 + 60), th_h)
        board.paste(th_w, (x + (col_w - 170) // 2, y0 + 306), th_w)

    save_both(board, "classic_01_font_showdown.png")


# ============================================================================
# 图 2：原版复刻框架 · 五色系六卡同框对齐 + 绿桌小手牌验收 (1320 x 620)
#       默认先用 1号 站酷快乐体展示原版明快感
# ============================================================================
def make_classic_five_colors():
    fpath = os.path.join(FONTS_LOCAL, "ZCOOLKuaiLe.ttf")
    samples = [
        ("火杀", "yellow", "flame", "solid", "明黄｜原版对标"),
        ("风杀", "red", "wind", "solid", "明红｜2字竖排"),
        ("冰杀", "blue", "ice", "solid", "明蓝｜2字竖排"),
        ("桃", "green", "peach", "solid", "明绿｜1字居中"),
        ("危机四伏", "wild", "plus4", "wild_gradient4", "纯黑｜4字四色渐变"),
        ("闪", "wild", "dodge", "wild_white", "纯黑｜1字白填黑边"),
    ]
    rendered = [(render_classic_card(t, c, i, fpath, m, font_scale=1.0, bold_pad=3.0), lbl) for (t, c, i, m, lbl) in samples]

    CW, CH = 1320, 620
    board = Image.new("RGB", (CW, CH), (235, 239, 245))
    d = ImageDraw.Draw(board)
    d.rounded_rectangle((1, 1, CW - 2, CH - 2), radius=14, outline=(203, 213, 225), width=2)
    d.rounded_rectangle((18, 14, CW - 18, 56), radius=10, fill=(30, 41, 59))
    d.text((34, 23), "原版复刻极简框架 · 五色系六卡 0 像素对齐验收（示例暂用 1号·站酷快乐体，定字后可一键替换）", fill=(255, 255, 255), font=f_h2)

    cw, ch = 194, 272
    gap = 20
    start_x = (CW - (6 * cw + 5 * gap)) // 2
    top_y = 74

    d.line((start_x - 16, top_y, CW - start_x + 16, top_y), fill=(148, 163, 184), width=1)
    d.line((start_x - 16, top_y + ch, CW - start_x + 16, top_y + ch), fill=(148, 163, 184), width=1)

    for idx, (im, lbl) in enumerate(rendered):
        x = start_x + idx * (cw + gap)
        thumb = im.resize((cw, ch), Image.LANCZOS)
        d.rounded_rectangle((x + 3, top_y + 5, x + cw + 3, top_y + ch + 5), radius=14, fill=(195, 204, 216))
        board.paste(thumb, (x, top_y), thumb)
        tw_l = d.textlength(lbl, font=f_sm)
        d.text((x + (cw - tw_l) / 2, top_y + ch + 10), lbl, fill=(30, 41, 59), font=f_sm)

    # 实战绿桌小手牌
    bar_y = 386
    d.rounded_rectangle((22, bar_y, CW - 22, CH - 18), radius=12, fill=(22, 58, 44))
    d.text((42, bar_y + 12), "原版复刻牌桌实战预览（宽 102px 叠放 & 扇形握牌效果）", fill=(226, 232, 240), font=f_md)

    sw, sh = 102, 143
    for idx, (im, _) in enumerate(rendered):
        sm = im.resize((sw, sh), Image.LANCZOS)
        board.paste(sm, (46 + idx * 84, bar_y + 50), sm)

    fan_cx, fan_cy = 965, bar_y + 122
    angles = [-15, -9, -3, 3, 9, 15]
    for idx, (im, _) in enumerate(rendered):
        sm = im.resize((98, 137), Image.LANCZOS)
        rot = sm.rotate(-angles[idx], resample=Image.BICUBIC, expand=True)
        px = fan_cx + (idx - 2.5) * 64 - rot.width // 2
        py = fan_cy + abs(idx - 2.5) * 4 - rot.height // 2
        board.paste(rot, (int(px), int(py)), rot)

    save_both(board, "classic_02_replica_five_colors.png")


if __name__ == "__main__":
    make_font_showdown()
    make_classic_five_colors()
    print("Classic replica font showdown & 5-color preview generated!")
