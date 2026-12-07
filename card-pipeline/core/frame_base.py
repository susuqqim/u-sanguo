"""
core/frame_base.py · 《U三国》唯一几何规格与纯矢量底板（冻结共享底座）
=====================================================================
职责单一且权威：
  * 全部版面几何常量只在此处定义一次（W/H/圆角/边距/椭圆/浪卷），
    下游 59 张手牌面 + 4 张身份牌 + 牌背共享同一套数值，禁止各自复制。
  * 唯一纯矢量遮罩缓存（MASK_*）：由 PyMuPDF 以 72dpi 渲染一次，进程内复用。
  * 五色底板工厂 make_blank_classic_frame()，其中 ``wild`` 与已验收的
    ``scripts/refine_wild_sharp.py::make_wild_frame`` 像素级一致（含浪卷透明度）。
  * 统一卡壳 make_card_shell()：750×1050 白边圆角外框，供身份牌与牌背复用。

实现约束
--------
PyMuPDF 不支持 SVG 渐变，因此 SVG 只负责生成「纯色/纯白」矢量遮罩（shape only）；
所有渐变、透明度、图层合成全部用 numpy + PIL 完成，保证跨平台可复现。
"""

from __future__ import annotations

import json
import os
from typing import Dict

import numpy as np
import pymupdf
from PIL import Image

# ---------------------------------------------------------------------------
# 路径与色板（唯一权威来源）
# ---------------------------------------------------------------------------
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PAGES_DIR = r"C:\Users\GG\.gemini\antigravity\brain\cf86d620-afeb-4ca2-850c-10a29d506402\scratch\pages"
PALETTE_PATH = os.path.join(ROOT, "config", "palette_classic.json")

with open(PALETTE_PATH, "r", encoding="utf-8") as _f:
    PAL = json.load(_f)

# ---------------------------------------------------------------------------
# 唯一几何常量（卡面坐标系，单位 px）
# ---------------------------------------------------------------------------
W, H = 750, 1050
OUTER_R = 52          # 最外层白底圆角半径
MARGIN = 28           # 白边宽度
BODY_R = 36           # 彩色卡身圆角半径
CX, CY = 375, 525     # 圆心
OVAL_RX, OVAL_RY, OVAL_ROT = 296, 338, 46   # 中央白椭圆（半轴 / 旋转角）
SWIRL_SCALE = 0.915   # 云水浪卷整体缩放比

# ---------------------------------------------------------------------------
# 基础颜色工具
# ---------------------------------------------------------------------------
def hex_to_rgb(h: str) -> tuple:
    """'#RRGGBB' / 'RRGGBB' -> (r, g, b)"""
    h = h.lstrip("#")
    return tuple(int(h[i : i + 2], 16) for i in (0, 2, 4))


def svg_to_rgba(svg_str: str) -> Image.Image:
    """把（纯色/纯白）SVG 以 72dpi 渲染为 RGBA 图片。仅用于矢量遮罩，不支持渐变。"""
    doc = pymupdf.open(stream=svg_str.encode("utf-8"), filetype="svg")
    pix = doc[0].get_pixmap(dpi=72, alpha=True)
    return Image.frombytes("RGBA", [pix.width, pix.height], pix.samples)


def svg_to_alpha(svg_str: str) -> Image.Image:
    """取 SVG 渲染结果的 alpha 通道（L 模式）。"""
    return svg_to_rgba(svg_str).split()[3]


# ---------------------------------------------------------------------------
# 唯一纯矢量遮罩（进程内缓存一次）
# ---------------------------------------------------------------------------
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

_SWIRL_LIGHT_SVG = f"""<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}">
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
_SWIRL_FOLD_SVG = f"""<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}">
  <g transform="translate({CX}, {CY}) scale({SWIRL_SCALE}) translate({-CX}, {-CY})" fill="#FFFFFF">
    <path d="M 218 726 C 242 752, 282 778, 354 794 C 392 802, 434 800, 474 790
             C 438 814, 384 832, 326 832 C 286 832, 256 824, 246 818
             C 236 786, 224 756, 218 726 Z"/>
  </g>
</svg>"""

_safe_norm = np.array(MASK_SWIRL_SAFE, dtype=np.float32) / 255.0
MASK_SWIRL_LIGHT = Image.fromarray(
    (np.array(svg_to_alpha(_SWIRL_LIGHT_SVG), dtype=np.float32) * _safe_norm).astype(np.uint8), mode="L"
)
MASK_SWIRL_FOLD = Image.fromarray(
    (np.array(svg_to_alpha(_SWIRL_FOLD_SVG), dtype=np.float32) * _safe_norm).astype(np.uint8), mode="L"
)

# 浪卷透明度：五色单色卡沿用 pilot 口径；wild 必须与 refine_wild_sharp 完全一致
CLASSIC_SWIRL_OPACITY = {"light": 0.85, "fold": 0.65}
WILD_SWIRL_OPACITY = {"light": 0.78, "fold": 0.56}

_DEFAULT_OUTER_STROKE = "#D5DAE2"
_outer_stroke_cache: Dict[str, Image.Image] = {}


def _outer_stroke_layer(stroke_hex: str) -> Image.Image:
    """最外层 2px 描边（带缓存；alpha_composite 不会修改源图，可安全共享）。"""
    if stroke_hex not in _outer_stroke_cache:
        _outer_stroke_cache[stroke_hex] = svg_to_rgba(
            f'<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}">'
            f'<rect x="1" y="1" width="{W-2}" height="{H-2}" rx="{OUTER_R}" ry="{OUTER_R}" '
            f'fill="none" stroke="{stroke_hex}" stroke-width="2"/></svg>'
        )
    return _outer_stroke_cache[stroke_hex]


def solid_masked(hex_color: str, mask_img: Image.Image, opacity: float = 1.0) -> Image.Image:
    """纯色 + 遮罩 alpha -> RGBA（唯一合成原语，不做任何重采样）。"""
    r, g, b = hex_to_rgb(hex_color)
    a = np.clip(np.array(mask_img, dtype=np.float32) * opacity, 0, 255).astype(np.uint8)
    out = Image.new("RGBA", (W, H), (r, g, b, 255))
    out.putalpha(Image.fromarray(a, mode="L"))
    return out


def _make_frame(color_key: str, swirl_opacity: Dict[str, float]) -> Image.Image:
    fm = PAL["frame"]
    ck = PAL["colors"][color_key]
    card = solid_masked(fm["outerBorder"], MASK_OUTER, 1.0)
    card.alpha_composite(_outer_stroke_layer(fm.get("outerStroke", _DEFAULT_OUTER_STROKE)))
    card.alpha_composite(solid_masked(ck["bg"], MASK_BODY, 1.0))
    card.alpha_composite(solid_masked(fm["ovalFill"], MASK_OVAL, 1.0))
    card.alpha_composite(solid_masked(ck["swirlLight"], MASK_SWIRL_LIGHT, swirl_opacity["light"]))
    card.alpha_composite(solid_masked(ck["swirlFold"], MASK_SWIRL_FOLD, swirl_opacity["fold"]))
    return card


_frame_cache: Dict[str, Image.Image] = {}


def make_blank_classic_frame(color_key: str) -> Image.Image:
    """
    五色空白底板（yellow / red / blue / green / wild）。

    * wild 分支与 scripts/refine_wild_sharp.py::make_wild_frame 逐像素一致（0.78 / 0.56 浪卷）。
    * 其余四色沿用 pilot 口径（0.85 / 0.65）。
    返回值每次为独立副本，调用方可安全 alpha_composite 写入。
    """
    if color_key not in PAL["colors"]:
        raise KeyError(f"unknown color_key={color_key!r}; expected one of {sorted(PAL['colors'])}")
    if color_key in _frame_cache:
        return _frame_cache[color_key].copy()
    op = WILD_SWIRL_OPACITY if color_key == "wild" else CLASSIC_SWIRL_OPACITY
    card = _make_frame(color_key, op)
    _frame_cache[color_key] = card
    return card.copy()


def make_card_shell(body_hex: str, outer_stroke: str | None = None) -> Image.Image:
    """
    统一卡壳：750×1050 白边圆角外框 + 指定颜色圆角卡身。
    4 张身份牌（内奸/主公/忠臣/反贼）与统一牌背共用此函数，保证外框几何完全一致。
    """
    fm = PAL["frame"]
    card = solid_masked(fm["outerBorder"], MASK_OUTER, 1.0)
    card.alpha_composite(
        _outer_stroke_layer(outer_stroke if outer_stroke else fm.get("outerStroke", _DEFAULT_OUTER_STROKE))
    )
    card.alpha_composite(solid_masked(body_hex, MASK_BODY, 1.0))
    return card


__all__ = [
    "ROOT", "PAGES_DIR", "PAL", "PALETTE_PATH",
    "W", "H", "OUTER_R", "MARGIN", "BODY_R", "CX", "CY",
    "OVAL_RX", "OVAL_RY", "OVAL_ROT", "SWIRL_SCALE",
    "MASK_OUTER", "MASK_BODY", "MASK_OVAL", "MASK_SWIRL_SAFE",
    "MASK_SWIRL_LIGHT", "MASK_SWIRL_FOLD",
    "CLASSIC_SWIRL_OPACITY", "WILD_SWIRL_OPACITY",
    "hex_to_rgb", "svg_to_rgba", "svg_to_alpha", "solid_masked",
    "make_blank_classic_frame", "make_card_shell",
]
