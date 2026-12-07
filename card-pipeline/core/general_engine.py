"""
core/general_engine.py · 《U三国》32 张武将牌「忠实复刻 + 纯矢量规格化」重构引擎
==================================================================================
职责
----
把 `assets/raw_generals/char_XX.jpg`（实拍原生 ~1535×2200）重构为 750×1050 RGBA
数字武将牌，规格与 64 张手牌 / 身份牌 / 牌背 100% 一致（共享 `frame_base.MASK_OUTER`）。

六层结构
--------
L1 势力渐变外框（满出血）+ 内细圆角框            —— 纯矢量遮罩 + numpy 渐变
L2 立绘：自动检框对齐 → 曝光/白平衡归一化 → 裁入圆角立绘窗（另出 512² 头像）
L3 左上势力圆章（主公升级流光亮金环）
L4 左侧竖排名牌吊牌（奶白底 + 双线描边 + 中国结流苏穗饰）
L5 底部羽化技能栏 + 技能胶囊 + 高清矢量技能文本（自动折行 / 自动字号）
L6 底部版权与官方编号（补全被裁切的编号）

实现约束（与冻结底座一致）
--------------------------
* PyMuPDF 不支持 SVG 渐变：只用来渲染「纯色圆角/路径」遮罩；渐变 / 羽化 / 投影 /
  合成全部走 numpy + PIL。
* 几何常量一律从 `core.frame_base` 取（W/H/OUTER_R/MASK_OUTER），禁止重复定义。
* 对齐用「象牙名牌吊牌」做锚点：吊牌是每张扫描件里最稳定、最高对比的印刷元素，
  由它反解 (scale, ox, oy)，再用立绘窗四边线做局部精修（可叠加 crop_override 手调）。
"""

from __future__ import annotations

import json
import math
import os
import sys
from collections import deque
from typing import Dict, List, Optional, Sequence, Tuple

import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFont

_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if _ROOT not in sys.path:  # 支持 `python -I scripts/xxx.py` 的隔离模式
    sys.path.insert(0, _ROOT)

from core.frame_base import (  # noqa: E402  (冻结底座：唯一几何与遮罩来源)
    H, MASK_OUTER, OUTER_R, W, hex_to_rgb, solid_masked, svg_to_alpha,
)
from core.sharp_ops import make_vertical_gradient  # noqa: E402

# ============================================================================
# A. 路径 / 清单 / 字体
# ============================================================================
MANIFEST_PATH = os.path.join(_ROOT, "config", "generals.manifest.json")
ART_CONFIG_PATH = os.path.join(_ROOT, "config", "generals.art.json")
RAW_DIR = os.path.join(_ROOT, "assets", "raw_generals")
AI_DIR = os.path.join(_ROOT, "assets", "ai_generals")
FONT_DIR = os.path.join(_ROOT, "assets", "fonts")
WIN_FONTS = r"C:\Windows\Fonts"

with open(MANIFEST_PATH, "r", encoding="utf-8") as _f:
    _MANIFEST = json.load(_f)

GENERALS: List[dict] = _MANIFEST["generals"]
FACTIONS: Dict[str, dict] = _MANIFEST["meta"]["factions"]
LORD_GOLD: dict = _MANIFEST["meta"]["lord_gold"]
GENERAL_BY_SLUG: Dict[str, dict] = {g["slug"]: g for g in GENERALS}
GENERAL_BY_PAGE: Dict[int, dict] = {g["page_num"]: g for g in GENERALS}


def raw_path(g_cfg: dict) -> str:
    """页码 → 原生实拍图路径（char_XX.jpg 与 page_num 一致）。"""
    return os.path.join(RAW_DIR, "char_%02d.jpg" % int(g_cfg["page_num"]))


def ai_art_path(g_cfg: dict) -> str:
    """武将 slug → 规范化入库的无 UI 高清重绘立绘路径（896×1200 WEBP）。"""
    return os.path.join(AI_DIR, f"{g_cfg['slug']}.webp")


_font_cache: Dict[Tuple[str, int], ImageFont.FreeTypeFont] = {}
_glyph_font_cache: Dict[str, object] = {}


def _resolve_font_path(name: str) -> str:
    if name.startswith("system:"):
        return os.path.join(WIN_FONTS, name.split(":", 1)[1])
    return os.path.join(FONT_DIR, name)


def _font(name: str, size: int) -> ImageFont.FreeTypeFont:
    """加载字体（带缓存）。name 为 assets/fonts 内文件名，或 system:xxx.ttc。"""
    key = (name, int(size))
    if key in _font_cache:
        return _font_cache[key]
    path = _resolve_font_path(name)
    try:
        f = ImageFont.truetype(path, int(size))
    except OSError:
        f = ImageFont.truetype(os.path.join(WIN_FONTS, "msyh.ttc"), int(size))
    _font_cache[key] = f
    return f


def _font_has_glyph(name: str, ch: str) -> bool:
    """使用 PyMuPDF 精确校验 TTF/OTF 字库是否包含字符 ch，杜绝缺字豆腐块。"""
    if name not in _glyph_font_cache:
        import pymupdf
        path = _resolve_font_path(name)
        _glyph_font_cache[name] = pymupdf.Font(fontfile=path) if os.path.exists(path) else None
    ff = _glyph_font_cache[name]
    if ff is None:
        return True
    return ff.has_glyph(ord(ch)) != 0


# 实测择优：拙楷粗壮（姓名/势力章）；手书瘦挺（称号）；雅黑（技能正文）
FONT_NAME = "JiangXiZhuoKai.ttf"
FONT_NAME_FALLBACK = "system:STKAITI.TTF"   # 拙楷缺字（如「惇」）时无缝回退华文楷体+微加粗
FONT_SEAL = "JiangXiZhuoKai.ttf"
FONT_TITLE = "ShouShuTi.ttf"
FONT_BODY = "system:msyh.ttc"
FONT_BODY_BOLD = "system:msyhbd.ttc"

# ============================================================================
# B. 版面几何（单位：750×1050 卡面坐标；char_09 实拍逐像素测绘）
# ============================================================================
WIN = (64, 52, 686, 984)          # 内细框 / 立绘窗（1:1 匹配实体卡彩边宽度，杜绝旧卡双层露边）
WIN_R = 26

SEAL_CX, SEAL_CY, SEAL_R = 112.0, 102.0, 74.0   # 势力圆章圆心 / 外半径（完全盖住旧章及边角）

PLQ = (65, 136, 161, 646)         # 名牌吊牌（w=96，经典折角盾底，100% 吞没原卡旧牌底角）
PLQ_R = 16
PLQ_TIP_Y = 682                   # 吊牌盾尖（100% 覆盖旧牌盾底尖，留流苏空间）
PLQ_CX = (PLQ[0] + PLQ[2]) / 2.0

NAME_TOP, NAME_BOT = 204.0, 404.0     # 姓名竖排区间（圆章下沿 176 下留白 28px，对称舒适）
TITLE_TOP, TITLE_BOT = 426.0, 620.0   # 称号竖排区间

PANEL_WAVE = [(64, 756), (125, 784), (210, 775), (310, 764), (425, 762),
              (525, 770), (615, 782), (686, 788)]   # 技能栏上沿云水波
PANEL_FEATHER = 30                # 上沿羽化高度
PANEL_OPACITY = 1.0               # 底板 100% 纯实心不透明（杜绝旧扫描字任何透出）

SKILL_PILL_X = 56                 # 技能胶囊微跨左内框线（忠实原版版式）
SKILL_PILL_H = 38
SKILL_TEXT_GAP = 14               # 胶囊 → 正文间距
SKILL_TEXT_X1 = 668               # 正文右界（距右内框留白 18px）
SKILL_TOP = 830                   # 正文块起始
SKILL_BOTTOM = 968                # 正文块底线

BAR_Y = 1014                      # 底部版权/编号基线
COPYRIGHT = "™ & © 2024 游卡桌游"

# 对齐锚点：名牌吊牌「亮部内框」的卡面坐标基准矩形（char_09 测绘）
CANON_PLAQUE = (81.0, 180.0, 160.0, 622.0)
PRIOR_SCALE = 1535.0 / W          # 数据集先验比例（扫描 DPI 基本一致）

NO_LINE_START = set("，。；、）】》”』！？：,.!?:;)]}%·")
NO_LINE_END = set("（【《“‘『([{")


# ============================================================================
# C. 通用绘图原语（numpy + PIL，无 SVG 渐变）
# ============================================================================
def _hex_mix(a_hex: str, b_hex: str, t: float) -> Tuple[int, int, int]:
    a, b = hex_to_rgb(a_hex), hex_to_rgb(b_hex)
    return tuple(int(round(a[i] * (1 - t) + b[i] * t)) for i in range(3))


def _shade(rgb: Sequence[int], k: float) -> Tuple[int, int, int]:
    """k<1 压暗，k>1 提亮（按 255 饱和）。"""
    return tuple(int(np.clip(c * k, 0, 255)) for c in rgb[:3])


def _rgba(rgb: Sequence[int], a: int = 255) -> Tuple[int, int, int, int]:
    return (int(rgb[0]), int(rgb[1]), int(rgb[2]), int(a))


def _ss(size: Tuple[int, int], painter, ss: int = 4) -> Image.Image:
    """超采样绘制小饰件 → LANCZOS 降采样，得到平滑边缘的 RGBA 图层。"""
    w, h = size
    canvas = Image.new("RGBA", (w * ss, h * ss), (0, 0, 0, 0))
    painter(ImageDraw.Draw(canvas), ss)
    return canvas.resize((w, h), Image.LANCZOS)


def _grad_rgb(w: int, h: int, top_hex: str, bottom_hex: str) -> np.ndarray:
    """垂直渐变 (h,w,3) uint8。"""
    return make_vertical_gradient(w, h, top_hex, bottom_hex)


def _shadow(alpha: Image.Image, offset=(3, 5), blur=7.0, opacity=0.30) -> Image.Image:
    """由 alpha 生成柔和投影图层（四周留白，便于 alpha_composite 落位）。"""
    pad = int(math.ceil(blur * 2.2))
    w, h = alpha.size
    canvas = Image.new("L", (w + 2 * pad, h + 2 * pad), 0)
    canvas.paste(alpha, (pad + offset[0], pad + offset[1]))
    canvas = canvas.filter(ImageFilter.GaussianBlur(blur))
    a = np.array(canvas, dtype=np.float32) * opacity
    out = Image.new("RGBA", canvas.size, (12, 14, 20, 255))
    out.putalpha(Image.fromarray(np.clip(a, 0, 255).astype(np.uint8), mode="L"))
    return out


def _rounded_mask(x0: int, y0: int, x1: int, y1: int, r: int,
                  size=(W, H)) -> Image.Image:
    """纯矢量圆角矩形遮罩（alpha）。"""
    return svg_to_alpha(
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{size[0]}" height="{size[1]}">'
        f'<rect x="{x0}" y="{y0}" width="{x1 - x0}" height="{y1 - y0}" rx="{r}" ry="{r}" '
        f'fill="#FFFFFF"/></svg>')


MASK_WINDOW = _rounded_mask(WIN[0], WIN[1], WIN[2], WIN[3], WIN_R)
_MASK_WINDOW_F = np.array(MASK_WINDOW, dtype=np.float32) / 255.0


# ============================================================================
# D. 卡面定位：名牌吊牌锚点 + 立绘窗四边线精修
# ============================================================================
def _downscale(im: Image.Image, width: int) -> Tuple[np.ndarray, float]:
    w, h = im.size
    sc = width / float(w)
    sm = im.resize((int(round(w * sc)), int(round(h * sc))), Image.BILINEAR)
    return np.array(sm, dtype=np.float32), sc


def _components(mask: np.ndarray) -> List[dict]:
    """4-邻域连通域（只要统计量，不依赖 scipy）。"""
    h, w = mask.shape
    seen = np.zeros((h, w), dtype=bool)
    comps: List[dict] = []
    ys, xs = np.where(mask)
    for y0, x0 in zip(ys.tolist(), xs.tolist()):
        if seen[y0, x0]:
            continue
        q = deque([(y0, x0)])
        seen[y0, x0] = True
        area = 0
        ymin = ymax = y0
        xmin = xmax = x0
        while q:
            y, x = q.popleft()
            area += 1
            if y < ymin:
                ymin = y
            elif y > ymax:
                ymax = y
            if x < xmin:
                xmin = x
            elif x > xmax:
                xmax = x
            for ny, nx in ((y - 1, x), (y + 1, x), (y, x - 1), (y, x + 1)):
                if 0 <= ny < h and 0 <= nx < w and mask[ny, nx] and not seen[ny, nx]:
                    seen[ny, nx] = True
                    q.append((ny, nx))
        comps.append(dict(area=area, y0=ymin, y1=ymax + 1, x0=xmin, x1=xmax + 1))
    return comps


def detect_plaque_box(raw_im: Image.Image) -> Optional[Tuple[float, float, float, float]]:
    """
    检测象牙名牌吊牌的「亮部内框」（原生像素坐标）。

    判据：高亮度 + 低饱和 + 细高长条 + 位于左侧；阈值分三档自适应，兼容暗扫描件。
    """
    arr, sc = _downscale(raw_im, 380)
    sh, sw, _ = arr.shape
    lum = 0.299 * arr[:, :, 0] + 0.587 * arr[:, :, 1] + 0.114 * arr[:, :, 2]
    sat = arr.max(axis=2) - arr.min(axis=2)
    best = None
    for thr in (178.0, 166.0, 152.0):
        m = (lum > thr) & (sat < 56)
        m[: int(sh * 0.02)] = False
        m[:, int(sw * 0.58):] = False
        cands = [c for c in _components(m)
                 if c["area"] > 0.004 * sh * sw
                 and (c["y1"] - c["y0"]) > 1.8 * (c["x1"] - c["x0"])
                 and (c["y1"] - c["y0"]) > 0.20 * sh
                 and c["x0"] < 0.45 * sw]
        if cands:
            cands.sort(key=lambda c: -c["area"])
            best = cands[0]
            break
    if best is None:
        return None
    k = 1.0 / sc
    return (best["x0"] * k, best["y0"] * k, best["x1"] * k, best["y1"] * k)


def _grad_mag(im: Image.Image) -> np.ndarray:
    a = np.array(im.convert("L"), dtype=np.float32)
    gx = np.zeros_like(a)
    gy = np.zeros_like(a)
    gx[:, 1:-1] = np.abs(a[:, 2:] - a[:, :-2])
    gy[1:-1, :] = np.abs(a[2:, :] - a[:-2, :])
    return gx + gy


def _bilinear(g: np.ndarray, xs: np.ndarray, ys: np.ndarray) -> np.ndarray:
    h, w = g.shape
    xs = np.clip(xs, 0, w - 1.001)
    ys = np.clip(ys, 0, h - 1.001)
    x0 = xs.astype(np.int32)
    y0 = ys.astype(np.int32)
    fx = xs - x0
    fy = ys - y0
    return (g[y0, x0] * (1 - fx) * (1 - fy) + g[y0, x0 + 1] * fx * (1 - fy)
            + g[y0 + 1, x0] * (1 - fx) * fy + g[y0 + 1, x0 + 1] * fx * fy)


def _card_to_photo(u, v, s, ox, oy, theta):
    c, sn = math.cos(theta), math.sin(theta)
    return ox + s * (c * u - sn * v), oy + s * (sn * u + c * v)


def _window_response(gmag: np.ndarray, s: float, ox: float, oy: float, theta: float) -> float:
    """立绘窗四边线在梯度图上的响应（越大越贴合）。只取直线段，避开圆角。"""
    x0, y0, x1, y1 = WIN
    inset = WIN_R + 8
    total = 0.0
    for (ua, va, ub, vb) in ((x0 + inset, y0, x1 - inset, y0),
                             (x0 + inset, y1, x1 - inset, y1),
                             (x0, y0 + inset, x0, y1 - inset),
                             (x1, y0 + inset, x1, y1 - inset)):
        us = np.linspace(ua, ub, 110)
        vs = np.linspace(va, vb, 110)
        px, py = _card_to_photo(us, vs, s, ox, oy, theta)
        total += float(np.mean(_bilinear(gmag, px, py)))
    return total


def _plaque_rotation(raw_im: Image.Image, pbox) -> float:
    """
    由名牌吊牌左右两侧亮部边界线的斜率估计整卡旋转角（弧度）。

    吊牌是 ~900px 高的长条，对旋转极其敏感（1° ≈ 16px 位移），
    比在整幅纹理噪声里搜窗线稳定得多。
    """
    bx0, by0, bx1, by1 = pbox
    pad = 12
    box = (max(0, int(bx0) - pad), max(0, int(by0) - pad),
           min(raw_im.width, int(bx1) + pad), min(raw_im.height, int(by1) + pad))
    crop = raw_im.crop(box).convert("L")
    arr = np.array(crop, dtype=np.float32)
    h, w = arr.shape
    if h < 40 or w < 10:
        return 0.0
    lum = arr
    thr = max(140.0, float(np.quantile(lum, 0.60)))
    m = lum > thr
    rows = np.arange(int(h * 0.18), int(h * 0.82))
    lefts, rights = [], []
    for y in rows:
        xs = np.where(m[y])[0]
        if xs.size:
            lefts.append((y, xs[0]))
            rights.append((y, xs[-1]))
    if len(lefts) < 40:
        return 0.0

    def slope(pts):
        p = np.array(pts, dtype=np.float64)
        med = np.median(p[:, 1])
        keep = np.abs(p[:, 1] - med) < max(3.0, 0.08 * (p[:, 1].max() - p[:, 1].min()))
        p = p[keep]
        if len(p) < 20:
            return None
        A = np.stack([p[:, 0], np.ones(len(p))], axis=1)
        sol, *_ = np.linalg.lstsq(A, p[:, 1], rcond=None)
        return float(sol[0])

    sl = [s_ for s_ in (slope(lefts), slope(rights)) if s_ is not None]
    if not sl:
        return 0.0
    return float(np.clip(math.atan(float(np.median(sl))), -0.06, 0.06))


def _estimate_affine(pbox, raw_im):
    """
    吊牌锚点 → (s, ox, oy, theta)，不做几何猜测：
      * 旋转取吊牌左右边线斜率（稳健）；
      * 比例只用吊牌「高度」（宽度会被旋转引起的 bbox 膨胀污染）；
      * 位置以吊牌盒中心对齐（旋转矩形的 bbox 中心即其几何中心）。
    """
    bx0, by0, bx1, by1 = pbox
    cx0, cy0, cx1, cy1 = CANON_PLAQUE
    cw, chh = cx1 - cx0, cy1 - cy0
    theta = _plaque_rotation(raw_im, pbox)
    bw, bh = bx1 - bx0, by1 - by0
    # 旋转矩形 bbox 高度 = h·cosθ + w·|sinθ|
    s = bh / max(chh * math.cos(theta) + cw * abs(math.sin(theta)), 1e-3)
    s = float(np.clip(s, PRIOR_SCALE * 0.78, PRIOR_SCALE * 1.50))
    ccx, ccy = (cx0 + cx1) / 2.0, (cy0 + cy1) / 2.0
    pcx, pcy = (bx0 + bx1) / 2.0, (by0 + by1) / 2.0
    ox = pcx - s * (math.cos(theta) * ccx - math.sin(theta) * ccy)
    oy = pcy - s * (math.sin(theta) * ccx + math.cos(theta) * ccy)
    return s, ox, oy, theta


def _override_affine(s, ox, oy, theta, crop_override=None):
    """
    叠加人工微调。语义：画面围绕卡面中心缩放 k、旋转 da、再整体平移 (dx, dy)。
        T'(u) = T(c + k·R(da)·(u-c)) + (dx, dy)
    展开后仍是一个相似变换：s' = s·k，θ' = θ+da，o' = ... 见下。
    """
    if not crop_override:
        return s, ox, oy, theta
    dx = float(crop_override.get("dx", 0.0))
    dy = float(crop_override.get("dy", 0.0))
    k = float(crop_override.get("scale", 1.0))
    da = math.radians(float(crop_override.get("angle", 0.0)))

    cxc, cyc = W / 2.0, H / 2.0
    s2, th2 = s * k, theta + da
    c0, s0 = math.cos(theta), math.sin(theta)
    c1, s1 = math.cos(th2), math.sin(th2)
    # o' = o + s·R(θ)·c - s'·R(θ')·c + (dx, dy)
    ox2 = (ox + s * (c0 * cxc - s0 * cyc) - s2 * (c1 * cxc - s1 * cyc) + dx)
    oy2 = (oy + s * (s0 * cxc + c0 * cyc) - s2 * (s1 * cxc + c1 * cyc) + dy)
    return s2, ox2, oy2, th2


def rectify(raw_im: Image.Image, s: float, ox: float, oy: float, theta: float,
            size: Tuple[int, int]) -> Image.Image:
    """
    photo → 卡面坐标 重采样。先做边缘延展填充，避免裁切件出现黑边。

    PIL PERSPECTIVE 的 8 参数在 g=h=0 时即仿射，映射「输出(卡面) → 输入(照片)」：
        X = a·x + b·y + c ,  Y = d·x + e·y + f
    正变换 p = o + s·R(θ)·u 直接可用（u 为目标/输出，p 为源/输入）：
        a = s·cosθ, b = -s·sinθ, c = ox ;  d = s·sinθ, e = s·cosθ, f = oy
    """
    pad = int(round(max(raw_im.size) * 0.22))
    big = Image.new("RGB", (raw_im.width + 2 * pad, raw_im.height + 2 * pad))
    big.paste(raw_im, (pad, pad))
    # 四边延展（numpy edge 填充，比纯色黑边自然得多）
    arr = np.array(big)
    arr[:pad] = arr[pad]
    arr[-pad:] = arr[-pad - 1]
    arr[:, :pad] = arr[:, pad][:, None, :]
    arr[:, -pad:] = arr[:, -pad - 1][:, None, :]
    src = Image.fromarray(arr)
    ox, oy = ox + pad, oy + pad

    c, sn = math.cos(theta), math.sin(theta)
    k_out = size[0] / float(W)          # 输出像素 / 卡面单位（2× 超采样时为 2）
    coeffs = (s * c / k_out, -s * sn / k_out, ox,
              s * sn / k_out, s * c / k_out, oy, 0.0, 0.0)
    return src.transform(size, Image.PERSPECTIVE, coeffs, Image.BICUBIC)


def align_raw_general(raw_im: Image.Image, g_cfg: dict,
                      crop_override: Optional[dict] = None) -> dict:
    """
    自动检框 + 对齐：把实拍整卡精确映射到 750×1050 规范坐标系。

    流程：吊牌锚点反解 (s, ox, oy) → 立绘窗四边线精修（含小微旋转）→ 叠加人工 override
          → 原生 2× 重采样（立绘仍有 ~1320×1888 可用细节）。

    返回 dict：card(1500×2100 RGB) / s / ox / oy / theta / plaque_box / clipped
    """
    pbox = detect_plaque_box(raw_im)
    if pbox is None:  # 极端兜底：整图视作卡面
        s = raw_im.width / float(W)
        s, ox, oy, theta = s, 0.0, 0.0, 0.0
        pbox = (CANON_PLAQUE[0] * s, CANON_PLAQUE[1] * s,
                CANON_PLAQUE[2] * s, CANON_PLAQUE[3] * s)
    else:
        s, ox, oy, theta = _estimate_affine(pbox, raw_im)

    s, ox, oy, theta = _override_affine(s, ox, oy, theta, crop_override)
    card = rectify(raw_im, s, ox, oy, theta, (W * 2, H * 2))

    u_min = -ox / max(s, 1e-3)
    u_max = (raw_im.width - ox) / max(s, 1e-3)
    v_min = -oy / max(s, 1e-3)
    v_max = (raw_im.height - oy) / max(s, 1e-3)
    clipped = []
    if ox < 0:
        clipped.append("left")
    if oy < 0:
        clipped.append("top")
    if ox + s * W > raw_im.width:
        clipped.append("right")
    if oy + s * H > raw_im.height:
        clipped.append("bottom")
    return dict(card=card, s=s, ox=ox, oy=oy, theta=theta,
                plaque_box=pbox, clipped=clipped,
                valid_uv=(u_min, v_min, u_max, v_max))


# ============================================================================
# E. 曝光 / 白平衡归一化（暗扫描件提亮，绝不拉爆高光）
# ============================================================================
def _shoulder(x: np.ndarray, knee: float = 0.80, power: float = 1.35) -> np.ndarray:
    """高光软肩：knee 以上平滑压缩，1.0 仍映射到 1.0。"""
    out = x.copy()
    hi = x > knee
    t = (x[hi] - knee) / (1.0 - knee)
    out[hi] = knee + (1.0 - knee) * (1.0 - np.power(1.0 - t, 1.0 / power))
    return out


def normalize_exposure(card_rgb: Image.Image, dark: bool = False) -> Tuple[Image.Image, dict]:
    """
    纸白参考 → 通道增益白平衡 + 中灰 Gamma 提亮 + 高光软肩 + 轻度去噪锐化。

    纸白参考取高亮低饱和像素（纸面/技能栏/吊牌）的 95 分位，稳健于阴影与反光。
    """
    a = np.asarray(card_rgb, dtype=np.float32)
    lum = 0.299 * a[:, :, 0] + 0.587 * a[:, :, 1] + 0.114 * a[:, :, 2]
    sat = a.max(axis=2) - a.min(axis=2)

    # 纸白采样（`>=` 而非 `>`：过曝件里 20% 以上像素恰好是 255，否则样本会为空）
    paper = (lum >= np.quantile(lum, 0.80)) & (sat < 46) & (lum > 120)
    if paper.sum() < 500:
        paper = lum >= np.quantile(lum, 0.97)
    if paper.sum() < 100:
        paper = np.ones(lum.shape, dtype=bool)
    ref = np.array([np.quantile(a[:, :, i][paper], 0.95) for i in range(3)], dtype=np.float32)
    ref = np.maximum(ref, 30.0)
    gains = np.clip(np.array([251.0, 249.0, 245.0], dtype=np.float32) / ref, 0.80, 1.62)
    b = a * gains

    bl = 0.299 * b[:, :, 0] + 0.587 * b[:, :, 1] + 0.114 * b[:, :, 2]
    mid = (bl > 38) & (bl < 210)
    cur_mid = float(np.median(bl[mid])) / 255.0 if mid.sum() > 500 else 0.42
    tgt_mid = 0.545 if dark else 0.515
    gamma = float(np.clip(math.log(max(tgt_mid, 1e-3)) / math.log(max(cur_mid, 1e-3)),
                          0.66, 1.12))
    b = 255.0 * np.power(np.clip(b, 0, 255) / 255.0, gamma)

    if dark:  # 灰雾件补一点 S 形对比
        n = np.clip(b / 255.0, 0.0, 1.0)
        b = np.clip(0.5 + (n - 0.5) * 1.10, 0.0, 1.0) * 255.0

    b = _shoulder(np.clip(b / 255.0, 0.0, 1.0)) * 255.0
    out = Image.fromarray(np.clip(b, 0, 255).astype(np.uint8), mode="RGB")
    out = Image.blend(out, out.filter(ImageFilter.MedianFilter(3)), 0.20)
    out = out.filter(ImageFilter.UnsharpMask(radius=1.5, percent=46, threshold=3))
    return out, dict(ref=[round(float(v), 1) for v in ref],
                     gains=[round(float(v), 3) for v in gains],
                     gamma=round(gamma, 3))


# ============================================================================
# F. Layer 1 · 势力渐变外框 + 内细圆角框
# ============================================================================
def build_frame(g_cfg: dict) -> Image.Image:
    """满出血势力渐变卡身（MASK_OUTER）+ 立体打光 + 内细圆角框（主公流光亮金）。"""
    fac = FACTIONS[g_cfg["faction"]]
    lord = bool(g_cfg.get("is_lord"))
    # 主公同样保留所属势力色外框（否则看不出魏蓝/蜀红/吴绿/群灰归属）
    top, bot = fac["frame_top"], fac["frame_bottom"]

    grad = _grad_rgb(W, H, top, bot).astype(np.float32)
    yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)
    glow = np.clip(1.0 - np.sqrt(((xx - W * 0.5) / (W * 0.80)) ** 2 +
                                 ((yy - H * 0.02) / (H * 0.44)) ** 2), 0.0, 1.0) ** 1.5
    grad += glow[:, :, None] * 24.0
    grad -= np.clip((yy - H * 0.55) / (H * 0.55), 0.0, 1.0)[:, :, None] ** 1.2 * 14.0

    body = Image.fromarray(np.clip(grad, 0, 255).astype(np.uint8), mode="RGB").convert("RGBA")
    body.putalpha(MASK_OUTER)
    card = body

    # 外缘极细压暗边，避免在浅色背景上"发飘"；主公加一道鎏金外缘线
    edge = svg_to_alpha(f'<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}">'
                        f'<rect x="1" y="1" width="{W - 2}" height="{H - 2}" rx="{OUTER_R}" '
                        f'ry="{OUTER_R}" fill="none" stroke="#FFFFFF" stroke-width="2.6"/></svg>')
    card.alpha_composite(solid_masked("#000000", edge, 0.14 if lord else 0.16))
    if lord:
        gold_edge = svg_to_alpha(
            f'<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}">'
            f'<rect x="3.2" y="3.2" width="{W - 6.4}" height="{H - 6.4}" rx="{OUTER_R - 2}" '
            f'ry="{OUTER_R - 2}" fill="none" stroke="#FFFFFF" stroke-width="2.2"/></svg>')
        card.alpha_composite(solid_masked("#F6D268", gold_edge, 0.92))

    return card


def draw_inner_border(card: Image.Image, g_cfg: dict) -> Image.Image:
    """在立绘与白底技能栏之上叠绘锐利内细圆角框（主公流光亮金），零模糊压痕。"""
    fac = FACTIONS[g_cfg["faction"]]
    lord = bool(g_cfg.get("is_lord"))
    stroke_hex = LORD_GOLD["inner_stroke"] if lord else fac["inner_stroke"]
    width = 3.4 if lord else 2.6
    inner = svg_to_alpha(
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}">'
        f'<rect x="{WIN[0]}" y="{WIN[1]}" width="{WIN[2] - WIN[0]}" height="{WIN[3] - WIN[1]}" '
        f'rx="{WIN_R}" ry="{WIN_R}" fill="none" stroke="#FFFFFF" stroke-width="{width}"/></svg>')
    if lord:
        halo = inner.filter(ImageFilter.GaussianBlur(2.8))
        card.alpha_composite(solid_masked("#FFD75A", halo, 0.45))
    card.alpha_composite(solid_masked(stroke_hex, inner, 0.98))

    inner_dark = svg_to_alpha(
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}">'
        f'<rect x="{WIN[0] + 2.8}" y="{WIN[1] + 2.8}" width="{WIN[2] - WIN[0] - 5.6}" '
        f'height="{WIN[3] - WIN[1] - 5.6}" rx="{WIN_R - 2}" ry="{WIN_R - 2}" fill="none" '
        f'stroke="#FFFFFF" stroke-width="1.2"/></svg>')
    card.alpha_composite(solid_masked("#1B2230", inner_dark, 0.20))
    return card


# ============================================================================
# G. Layer 2 · 立绘（纯净无边过扫铺满 + 旧流苏局部抹平 + 内圆角窗裁切）
# ============================================================================
def _inpaint_old_tassel(layer_rgba: Image.Image) -> Image.Image:
    """用左右邻近立绘像素平滑水平插值抹平矢量流苏背后的窄条旧扫描流苏残影。"""
    arr = np.array(layer_rgba, dtype=np.float32)
    y0, y1 = 672, 772
    cx = int(round(PLQ_CX))
    # 仅修补矢量流苏正背后极窄条带 [cx-18, cx+18]，避免在旁边留下软糊方块
    xl_ref0, xl_ref1 = max(WIN[0] + 1, cx - 32), max(WIN[0] + 5, cx - 19)
    xr_ref0, xr_ref1 = min(WIN[2] - 5, cx + 19), min(WIN[2] - 1, cx + 32)
    xi0, xi1 = xl_ref1, xr_ref0
    if xi1 <= xi0 + 4:
        return layer_rgba

    # 每行取左右干净参考中位数，垂直轻度平滑防条纹
    left_c = np.median(arr[y0:y1, xl_ref0:xl_ref1, :3], axis=1)
    right_c = np.median(arr[y0:y1, xr_ref0:xr_ref1, :3], axis=1)
    k = np.exp(-0.5 * (np.arange(-6, 7) / 2.6) ** 2).astype(np.float32)
    k /= k.sum()
    for ch in range(3):
        left_c[:, ch] = np.convolve(np.pad(left_c[:, ch], 6, mode="edge"), k, mode="valid")
        right_c[:, ch] = np.convolve(np.pad(right_c[:, ch], 6, mode="edge"), k, mode="valid")

    w_span = xi1 - xi0
    t = np.linspace(0.0, 1.0, w_span, dtype=np.float32)[None, :, None]
    fill = left_c[:, None, :] * (1.0 - t) + right_c[:, None, :] * t

    # 平滑羽化掩码：水平边缘 8px 羽化，顶部与底部 10px 羽化
    mx = np.ones(w_span, dtype=np.float32)
    fx = min(9, w_span // 4)
    ramp_x = np.linspace(0.0, 1.0, fx, dtype=np.float32)
    ramp_x = ramp_x * ramp_x * (3.0 - 2.0 * ramp_x)
    mx[:fx] = ramp_x
    mx[-fx:] = ramp_x[::-1]

    my = np.ones(y1 - y0, dtype=np.float32)
    fy = 10
    ramp_y = np.linspace(0.0, 1.0, fy, dtype=np.float32)
    ramp_y = ramp_y * ramp_y * (3.0 - 2.0 * ramp_y)
    my[:fy] = ramp_y
    my[-fy:] = ramp_y[::-1]

    m = (my[:, None] * mx[None, :])[:, :, None]
    arr[y0:y1, xi0:xi1, :3] = arr[y0:y1, xi0:xi1, :3] * (1.0 - m) + fill * m
    return Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8), mode="RGBA")


def _art_src_rect(valid_uv: Optional[Tuple[float, float, float, float]] = None
                  ) -> Tuple[float, float, float, float]:
    """
    计算原生卡面中「纯净立绘内窗」源区域（单位：750×1050）：
    严格剥离原卡印刷外彩边与旧内细框线，同时受 valid_uv 约束杜绝任何边缘像素拉丝。
    """
    u_min, v_min, u_max, v_max = valid_uv if valid_uv is not None else (0.0, 0.0, float(W), float(H))
    src_x0 = max(76.0, u_min + 2.5)
    src_x1 = min(662.0, u_max - 2.5)
    src_y0 = max(55.0, v_min + 2.5)
    # 若极端裁切使宽过窄，保证至少 480px 有效宽
    if src_x1 - src_x0 < 480.0:
        src_x0, src_x1 = max(0.0, u_min + 2.0), min(float(W), u_max - 2.0)
    dst_w = float((WIN[2] - WIN[0]) + 4)
    dst_h = float((WIN[3] - WIN[1]) + 4)
    k_art = dst_w / max(src_x1 - src_x0, 200.0)
    src_y1 = src_y0 + dst_h / k_art
    return src_x0, src_y0, src_x1, src_y1


def compose_illustration(card: Image.Image, card_native: Image.Image,
                         valid_uv: Optional[Tuple[float, float, float, float]] = None
                         ) -> Image.Image:
    """
    等比无拉丝过扫裁入内圆角窗（剥离旧双层边框）+ 抹平旧流苏 + 极轻内阴影。
    """
    k = card_native.width / float(W)
    sx0, sy0, sx1, sy1 = _art_src_rect(valid_uv)
    dst_w = (WIN[2] - WIN[0]) + 4
    dst_h = (WIN[3] - WIN[1]) + 4
    # 使用精确浮点 box 裁切重采样（PIL Image.resize(box=...) 支持亚像素精度）
    crop = card_native.resize(
        (dst_w, dst_h), Image.LANCZOS,
        box=(sx0 * k, sy0 * k, sx1 * k, sy1 * k)
    )

    layer = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    layer.paste(crop.convert("RGBA"), (WIN[0] - 2, WIN[1] - 2))
    layer = _inpaint_old_tassel(layer)
    alpha = np.array(layer.split()[3], dtype=np.float32) * _MASK_WINDOW_F
    layer.putalpha(Image.fromarray(np.clip(alpha, 0, 255).astype(np.uint8), mode="L"))
    card.alpha_composite(layer)

    # 窗沿内阴影（14px），让立绘"嵌"进框里
    ring = svg_to_alpha(
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}">'
        f'<rect x="{WIN[0]}" y="{WIN[1]}" width="{WIN[2] - WIN[0]}" height="{WIN[3] - WIN[1]}" '
        f'rx="{WIN_R}" ry="{WIN_R}" fill="none" stroke="#FFFFFF" stroke-width="14"/></svg>')
    soft = np.array(ring.filter(ImageFilter.GaussianBlur(5.5)), dtype=np.float32) / 255.0
    inner_shadow = soft * _MASK_WINDOW_F
    card.alpha_composite(solid_masked(
        "#0A0D14",
        Image.fromarray(np.clip(inner_shadow * 115, 0, 255).astype(np.uint8), mode="L"), 0.85))
    return card


# ============================================================================
# H. Layer 3 · 左上势力圆章
# ============================================================================
def build_seal(g_cfg: dict) -> Image.Image:
    """双层立体圆章：外环（势力渐变 / 主公流光金）+ 内盘 + 居中书法势力字。"""
    fac = FACTIONS[g_cfg["faction"]]
    lord = bool(g_cfg.get("is_lord"))
    R = SEAL_R
    pad = 26
    size = int(R * 2 + pad * 2)
    c = size / 2.0

    if lord:
        outer_top, outer_bot = LORD_GOLD["seal_inner"], LORD_GOLD["seal_ring"]
        disc_top, disc_bot = LORD_GOLD["seal_inner"], LORD_GOLD["seal_outer"]
        text_rgb = (255, 250, 232)
    else:
        outer_top = fac["seal_inner"]
        outer_bot = fac["seal_outer"]
        disc_top, disc_bot = fac["seal_inner"], fac["seal_outer"]
        text_rgb = (255, 255, 255)

    img = Image.new("RGBA", (size, size), (0, 0, 0, 0))

    def disc_layer(r_out: float, r_in: float, top_hex: str, bot_hex: str) -> Image.Image:
        grad = _grad_rgb(size, size, top_hex, bot_hex).astype(np.float32)
        yy, xx = np.mgrid[0:size, 0:size].astype(np.float32)
        d = np.sqrt((xx - c * 0.74) ** 2 + (yy - c * 0.64) ** 2) / (size * 0.58)
        grad += np.clip(1.0 - d, 0, 1)[:, :, None] * 34.0
        dd = np.sqrt((xx - c) ** 2 + (yy - c) ** 2)
        alpha = ((dd <= r_out) & (dd >= r_in)).astype(np.float32) * 255.0
        a_img = Image.fromarray(alpha.astype(np.uint8), mode="L").filter(
            ImageFilter.GaussianBlur(0.7))
        tile = Image.new("RGBA", (size, size), (0, 0, 0, 0))
        tile.paste(Image.fromarray(np.clip(grad, 0, 255).astype(np.uint8), mode="RGB"),
                   (0, 0), a_img)
        return tile

    img.alpha_composite(disc_layer(R, R - 7.5, outer_top, outer_bot))     # 外环
    img.alpha_composite(disc_layer(R - 10.5, 0.0, disc_top, disc_bot))    # 内盘

    # 内盘暗色磨砂衬底（白字更清楚）
    murk = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    ImageDraw.Draw(murk).ellipse((c - (R - 15), c - (R - 15), c + (R - 15), c + (R - 15)),
                                 fill=_rgba(_shade(hex_to_rgb(outer_bot), 0.70), 152))
    img.alpha_composite(murk.filter(ImageFilter.GaussianBlur(1.2)))

    # 顶部月牙高光
    gloss = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    ImageDraw.Draw(gloss).ellipse((c - R * 0.74, c - R * 0.90, c + R * 0.74, c - R * 0.04),
                                  fill=(255, 255, 255, 58))
    gloss = gloss.filter(ImageFilter.GaussianBlur(2.6))
    disc_mask = Image.new("L", (size, size), 0)
    ImageDraw.Draw(disc_mask).ellipse((c - R, c - R, c + R, c + R), fill=255)
    img.paste(gloss, (0, 0), Image.composite(gloss.split()[3],
                                             Image.new("L", (size, size), 0), disc_mask))

    # 势力书法字（白字 + 压暗浮雕投影）
    ch = fac["name_cn"]
    font = _font(FONT_SEAL, int(round(R * 1.18)))
    sh = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    ImageDraw.Draw(sh).text((c + 2.4, c + 3.4), ch, font=font, fill=(0, 0, 0, 125), anchor="mm")
    img.alpha_composite(sh.filter(ImageFilter.GaussianBlur(1.7)))
    ImageDraw.Draw(img).text((c, c - R * 0.02), ch, font=font, fill=_rgba(text_rgb, 255),
                             anchor="mm")

    # 内盘细亮环
    ring = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    ImageDraw.Draw(ring).ellipse((c - (R - 11), c - (R - 11), c + (R - 11), c + (R - 11)),
                                 outline=(255, 255, 255, 108), width=2)
    img.alpha_composite(ring)

    # 落位（含柔和投影）
    out = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    shadow = _shadow(img.split()[3], offset=(2, 5), blur=8.0, opacity=0.34)
    out.alpha_composite(shadow, (int(round(SEAL_CX - shadow.width / 2.0)),
                                 int(round(SEAL_CY - shadow.height / 2.0))))
    out.alpha_composite(img, (int(round(SEAL_CX - size / 2.0)),
                              int(round(SEAL_CY - size / 2.0))))
    return out


# ============================================================================
# I. Layer 4 · 竖排名牌吊牌 + 流苏穗饰
# ============================================================================
PLQ_OY = PLQ[1] - 6.0   # 吊牌局部画布在卡面上的 y 偏移


def _plaque_top_y(x: float) -> float:
    """吊牌顶边：紧贴势力圆章下弧再下移 7px（被圆章完全遮住）。"""
    x0, y0, x1, y1 = PLQ
    dx = x - SEAL_CX
    arc = SEAL_CY + math.sqrt(max(SEAL_R ** 2 - dx * dx, 0.0)) - 7.0
    return min(max(arc, y0 - 2.0), y0 + 48.0)


def _plaque_outline() -> List[Tuple[float, float]]:
    """吊牌轮廓：顶边贴合圆章下弧 + 直边 + 下端收尖（polygon 填充与描边复用）。"""
    x0, y0, x1, y1 = PLQ
    pts: List[Tuple[float, float]] = []
    xs = list(range(int(x0), int(x1) + 1, 2))
    if xs[-1] != int(x1):
        xs.append(int(x1))
    for x in xs:                                    # 顶边（藏在圆章之下）
        pts.append((float(x), _plaque_top_y(x)))
    pts.append((x1, y1))                            # 右侧直下至盾肩（吞没旧名牌底角）
    steps = 22
    for i in range(1, steps):                       # 右半饱满圆盾收尖
        t = i / steps
        px = (1 - t) ** 2 * x1 + 2 * (1 - t) * t * (x1 - 2.0) + t ** 2 * PLQ_CX
        py = (1 - t) ** 2 * y1 + 2 * (1 - t) * t * (y1 + 22.0) + t ** 2 * PLQ_TIP_Y
        pts.append((px, py))
    pts.append((PLQ_CX, PLQ_TIP_Y))
    for i in range(1, steps):                       # 左半饱满圆盾收尖
        t = i / steps
        px = (1 - t) ** 2 * PLQ_CX + 2 * (1 - t) * t * (x0 + 2.0) + t ** 2 * x0
        py = (1 - t) ** 2 * PLQ_TIP_Y + 2 * (1 - t) * t * (y1 + 22.0) + t ** 2 * y1
        pts.append((px, py))
    pts.append((x0, y1))
    return pts


def _char_font(font_name: str, size: int, ch: str) -> Tuple[ImageFont.FreeTypeFont, int]:
    """按字符返回 (字体对象, 补重描边宽度)；主字库缺字时无缝回退至华文楷体+轻描边。"""
    if _font_has_glyph(font_name, ch):
        return _font(font_name, size), 0
    fb_name = FONT_NAME_FALLBACK if font_name == FONT_NAME else FONT_BODY
    sw = max(1, int(round(size * 0.018))) if fb_name == FONT_NAME_FALLBACK else 0
    return _font(fb_name, size), sw


def _fit_vertical(text: str, font_name: str, top: float, bot: float,
                  max_size: int, max_w: Optional[float] = None
                  ) -> Tuple[int, float]:
    """竖排文字自适应：字号同时受「格高」与「吊牌净宽」约束，4 字名绝不溢出。返回 (fs, step)。"""
    avail = bot - top
    n = max(1, len(text))
    fs = int(round(min(max_size, avail / n * 0.96)))
    while fs > 10:
        step = avail / n
        ok = True
        for ch in text:
            f, sw = _char_font(font_name, fs, ch)
            bb = f.getbbox(ch, stroke_width=sw)
            if (bb[3] - bb[1]) > step * 0.94 or (max_w and (bb[2] - bb[0]) > max_w):
                ok = False
                break
        if ok:
            return fs, step
        fs -= 2
    return 10, avail / n


def build_plaque(g_cfg: dict) -> Image.Image:
    """奶白象牙吊牌（≥98% 不透明，彻底盖住旧名牌）+ 异形双线描边 + 姓名/称号 + 流苏。"""
    fac = FACTIONS[g_cfg["faction"]]
    lord = bool(g_cfg.get("is_lord"))
    border_hex = LORD_GOLD["plaque_border"] if lord else fac["plaque_border"]
    name_hex = LORD_GOLD["name_color"] if lord else "#1E222B"
    title_hex = LORD_GOLD["title_color"] if lord else fac["text_accent"]

    outline = _plaque_outline()
    x0, y0, x1, y1 = PLQ
    tw = 200
    th = int(PLQ_TIP_Y - y0 + 14)
    ox, oy = x0 - (tw - (x1 - x0)) / 2.0, PLQ_OY
    local = [(px - ox, py - oy) for px, py in outline]

    plaque = Image.new("RGBA", (tw, th), (0, 0, 0, 0))
    base = _grad_rgb(tw, th, "#FFFDF8", "#F4E9D4").astype(np.float32)
    yy, xx = np.mgrid[0:th, 0:tw].astype(np.float32)
    base += np.clip(1.0 - np.abs(xx - tw * 0.30) / (tw * 0.62), 0, 1)[:, :, None] * 6.0
    base -= np.clip((yy / th) * 8.0, 0, 8.0)[:, :, None]

    mask = Image.new("L", (tw, th), 0)
    ImageDraw.Draw(mask).polygon(local, fill=255)
    plaque.paste(Image.fromarray(np.clip(base, 0, 255).astype(np.uint8), mode="RGB"), (0, 0), mask)

    border = Image.new("RGBA", (tw, th), (0, 0, 0, 0))
    ImageDraw.Draw(border).line(local + [local[0]], fill=_rgba(hex_to_rgb(border_hex), 255),
                                width=4, joint="curve")
    plaque.alpha_composite(border)
    # 内侧一道 1px 白亮线（向形心内缩 4.5%，形成原版那种"双线"精致感）
    cxl = sum(px for px, _ in local) / len(local)
    cyl = sum(py for _, py in local) / len(local)
    hair = Image.new("RGBA", (tw, th), (0, 0, 0, 0))
    inset = [(cxl + (px - cxl) * 0.955, cyl + (py - cyl) * 0.955) for px, py in local]
    ImageDraw.Draw(hair).line(inset + [inset[0]], fill=(255, 255, 255, 165), width=1,
                              joint="curve")
    plaque.alpha_composite(hair.filter(ImageFilter.GaussianBlur(0.4)))

    cx_local = PLQ_CX - ox
    d = ImageDraw.Draw(plaque)

    # ---- 姓名（竖排，自适应字号 + 净宽约束 + 单字缺字自动回退楷体；4 字名绝不溢出）----
    net_w = (x1 - x0) - 26.0            # 吊牌净宽（扣双线描边与留白）
    name = g_cfg["name_cn"]
    name_col = _rgba(hex_to_rgb(name_hex), 255)
    nfs, step = _fit_vertical(name, FONT_NAME, NAME_TOP - oy, NAME_BOT - oy, 84, max_w=net_w)
    for i, ch in enumerate(name):
        yc = (NAME_TOP - oy) + step * (i + 0.5)
        cf, sw = _char_font(FONT_NAME, nfs, ch)
        if sw > 0:
            d.text((cx_local, yc), ch, font=cf, fill=name_col,
                   stroke_width=sw, stroke_fill=name_col, anchor="mm")
        else:
            d.text((cx_local, yc), ch, font=cf, fill=name_col, anchor="mm")

    # ---- 分割：仅留一枚极小圆点（原版无竖线，绝不压字）----
    sep_local = ((NAME_BOT - oy) + (TITLE_TOP - oy)) / 2.0
    if (TITLE_TOP - oy) - (NAME_BOT - oy) >= 10.0:
        dot_r = 2.1
        dm = _rgba(_hex_mix(border_hex, "#000000", 0.06), 165)
        d.ellipse((cx_local - dot_r, sep_local - dot_r,
                   cx_local + dot_r, sep_local + dot_r), fill=dm)

    # ---- 称号（竖排，2–5 字自适应）----
    title = g_cfg["title_cn"]
    title_col = _rgba(hex_to_rgb(title_hex), 242)
    tfs, tstep = _fit_vertical(title, FONT_TITLE, TITLE_TOP - oy, TITLE_BOT - oy, 50,
                               max_w=net_w - 6.0)
    for i, ch in enumerate(title):
        yc = (TITLE_TOP - oy) + tstep * (i + 0.5)
        cf, sw = _char_font(FONT_TITLE, tfs, ch)
        if sw > 0:
            d.text((cx_local, yc), ch, font=cf, fill=title_col,
                   stroke_width=sw, stroke_fill=title_col, anchor="mm")
        else:
            d.text((cx_local, yc), ch, font=cf, fill=title_col, anchor="mm")

    out = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    shadow = _shadow(plaque.split()[3], offset=(3, 5), blur=7.5, opacity=0.30)
    out.alpha_composite(shadow, (int(round(ox - (shadow.width - tw) / 2.0)),
                                 int(round(oy - (shadow.height - th) / 2.0))))
    out.alpha_composite(plaque, (int(round(ox)), int(round(oy))))
    out.alpha_composite(build_tassel(g_cfg))
    return out


def build_tassel(g_cfg: dict) -> Image.Image:
    """吊牌下端的中国结挂坠：连珠 + 结头 + 渐变穗身（势力色 / 主公金）。"""
    fac = FACTIONS[g_cfg["faction"]]
    lord = bool(g_cfg.get("is_lord"))
    main_hex = LORD_GOLD["tassel"] if lord else fac["pill_bottom"]
    deep = _shade(hex_to_rgb(main_hex), 0.70)
    light = _shade(hex_to_rgb(main_hex), 1.22)

    tw, th = 54, 92
    img = Image.new("RGBA", (tw, th), (0, 0, 0, 0))
    cx = tw / 2.0
    d = ImageDraw.Draw(img)

    d.line((cx, 0, cx, 8), fill=_rgba(deep, 235), width=3)
    d.ellipse((cx - 6.6, 4, cx + 6.6, 17), fill=_rgba(_shade(hex_to_rgb(main_hex), 0.55), 255))
    d.ellipse((cx - 5.2, 6.0, cx + 5.2, 15.0), fill=_rgba(light, 235))

    body: List[Tuple[float, float]] = []
    steps = 24
    for i in range(steps + 1):
        t = i / steps
        half = 3.6 + 7.6 * math.sin(min(1.0, t * 1.30) * math.pi * 0.5) - 2.0 * t ** 3
        body.append((cx - half, 18 + t * 64))
    for i in range(steps, -1, -1):
        t = i / steps
        half = 3.6 + 7.6 * math.sin(min(1.0, t * 1.30) * math.pi * 0.5) - 2.0 * t ** 3
        body.append((cx + half, 18 + t * 64))

    grad = _grad_rgb(tw, th, "#%02X%02X%02X" % light, "#%02X%02X%02X" % deep).astype(np.float32)
    bmask = Image.new("L", (tw, th), 0)
    bd = ImageDraw.Draw(bmask)
    bd.polygon(body, fill=255)
    bd.ellipse((cx - 10.0, 15, cx + 10.0, 29), fill=255)
    bd.ellipse((cx - 9.0, 76, cx + 9.0, 90), fill=255)
    img.paste(Image.fromarray(np.clip(grad, 0, 255).astype(np.uint8), mode="RGB"), (0, 0), bmask)

    for dx in (-4, 0, 4):
        d.line((cx + dx, 26, cx + dx * 1.3, 80), fill=_rgba(deep, 74), width=1)
    d.line((cx - 4.5, 26, cx - 6.0, 78), fill=(255, 255, 255, 92), width=2)

    out = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    out.alpha_composite(img, (int(round(PLQ_CX - tw / 2)), int(round(PLQ_TIP_Y - 14))))
    return out


# ============================================================================
# J. Layer 5 · 羽化技能栏 + 技能胶囊 + 矢量技能文本
# ============================================================================
def _wave_curve() -> np.ndarray:
    """技能栏上沿云水波（逐列 y，已做一维高斯平滑）。"""
    xs = np.arange(W, dtype=np.float32)
    ctrl_x = np.array([p[0] for p in PANEL_WAVE], dtype=np.float32)
    ctrl_y = np.array([p[1] for p in PANEL_WAVE], dtype=np.float32)
    yw = np.interp(xs, ctrl_x, ctrl_y)
    k = np.exp(-0.5 * (np.arange(-9, 10) / 3.4) ** 2)
    k /= k.sum()
    return np.convolve(np.pad(yw, 9, mode="edge"), k, mode="valid")


_WAVE_Y = _wave_curve()


def build_skill_panel(g_cfg: dict) -> Image.Image:
    """柔白技能栏：上沿 30px 羽化 + 98.8% 不透明 + 一道势力色云水细线。"""
    fac = FACTIONS[g_cfg["faction"]]
    lord = bool(g_cfg.get("is_lord"))
    accent = LORD_GOLD["pill_bottom"] if lord else fac["text_accent"]

    yy = np.arange(H, dtype=np.float32)[:, None]
    t = (yy - (_WAVE_Y[None, :] - PANEL_FEATHER)) / float(PANEL_FEATHER)
    a = np.clip(t, 0.0, 1.0)
    a = (a * a * (3.0 - 2.0 * a)) * PANEL_OPACITY
    alpha = np.clip(a * 255.0 * _MASK_WINDOW_F, 0, 255)

    grad = _grad_rgb(W, H, "#FFFFFF", "#F7F9FC").astype(np.float32)
    layer = Image.fromarray(np.clip(grad, 0, 255).astype(np.uint8), mode="RGB").convert("RGBA")
    layer.putalpha(Image.fromarray(alpha.astype(np.uint8), mode="L"))
    out = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    out.alpha_composite(layer)

    line = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    pts = [(float(x), float(_WAVE_Y[x])) for x in range(WIN[0], WIN[2] + 1)]
    ImageDraw.Draw(line).line(pts, fill=_rgba(_hex_mix(accent, "#FFFFFF", 0.16), 172),
                              width=2, joint="curve")
    line = line.filter(ImageFilter.GaussianBlur(0.45))
    la = np.array(line.split()[3], dtype=np.float32) * _MASK_WINDOW_F
    line.putalpha(Image.fromarray(np.clip(la, 0, 255).astype(np.uint8), mode="L"))
    out.alpha_composite(line)
    return out


_pill_cache: Dict[Tuple[str, bool, str, int], Image.Image] = {}


def _pill(g_cfg: dict, text: str, size: int) -> Image.Image:
    """势力渐变（主公流光金）技能胶囊，右端小旗尖，粗白字居中。"""
    fac = FACTIONS[g_cfg["faction"]]
    lord = bool(g_cfg.get("is_lord"))
    key = (g_cfg["faction"], lord, text, int(size))
    if key in _pill_cache:
        return _pill_cache[key].copy()

    if lord:
        top, bot = "#C98A1A", "#A66A08"      # 沉稳鎏金：白字对比充足
    else:
        top, bot = fac["pill_top"], fac["pill_bottom"]
    font = _font(FONT_BODY_BOLD, size)
    tw = font.getlength(text)
    w = int(round(tw + size * 1.34 + 14))
    h = SKILL_PILL_H
    tip = 9

    def paint(d: ImageDraw.ImageDraw, ss: int):
        ww, hh = w * ss, h * ss
        d.rounded_rectangle((0, 0, ww - tip * ss, hh), radius=hh // 2, fill=(255, 255, 255, 255))
        d.polygon([(ww - tip * ss - 2, 0), (ww - 1, hh / 2.0), (ww - tip * ss - 2, hh)],
                  fill=(255, 255, 255, 255))

    shape = _ss((w, h), paint, ss=4)
    grad = _grad_rgb(w, h, top, bot).astype(np.float32)
    yy = np.mgrid[0:h, 0:w][0].astype(np.float32)
    grad += np.clip(1.0 - np.abs(yy - h * 0.24) / (h * 0.55), 0, 1)[:, :, None] * 26.0
    body = Image.fromarray(np.clip(grad, 0, 255).astype(np.uint8), mode="RGB").convert("RGBA")
    body.putalpha(shape.split()[3])

    tile = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    tile.alpha_composite(body)
    ed = ImageDraw.Draw(tile)
    ed.rounded_rectangle((1, 1, w - tip - 2, h - 2), radius=h // 2 - 1,
                         outline=(255, 255, 255, 88), width=1)
    if lord:  # 极淡深金细边，压出胶囊轮廓
        ed.rounded_rectangle((1, 1, w - tip - 2, h - 2), radius=h // 2 - 1,
                             outline=(120, 78, 6, 90), width=1)
    ed.text((w / 2.0 - tip / 2.0 + 1, h / 2.0 + 1.4), text, font=font,
            fill=(28, 22, 12, 110), anchor="mm")
    ed.text((w / 2.0 - tip / 2.0, h / 2.0), text, font=font,
            fill=(255, 255, 255, 255), anchor="mm")
    _pill_cache[key] = tile
    return tile.copy()


def _char_styles(desc: str) -> List[Tuple[str, str]]:
    """把技能原文切成 (字, 样式)；限定技/锁定技 加粗强调，【…】 牌名用势力色微提亮。"""
    kw = ("限定技", "锁定技")
    styles: List[Tuple[str, str]] = []
    in_bracket = 0
    i = 0
    while i < len(desc):
        hit = next((k for k in kw if desc.startswith(k, i)), None)
        if hit and not in_bracket:
            styles.extend((ch, "kw") for ch in hit)
            i += len(hit)
            continue
        ch = desc[i]
        if ch == "【":
            in_bracket += 1
        st = "card" if in_bracket else "normal"
        styles.append((ch, st))
        if ch == "】" and in_bracket:
            in_bracket -= 1
        i += 1
    return styles


def _wrap_styles(styles: List[Tuple[str, str]], fonts: Dict[str, ImageFont.FreeTypeFont],
                 max_w: float) -> List[List[Tuple[str, str, float]]]:
    """按字宽贪心折行：避行首标点、避行末开引号、不在 【…】 内断行。"""
    group_of: List[Optional[int]] = [None] * len(styles)
    stack: List[int] = []
    gid = 0
    for i, (ch, _) in enumerate(styles):
        if ch in "【（《“‘([{":
            gid += 1
            stack.append(gid)
            group_of[i] = stack[-1]
        elif ch in "】）》”’)]}" and stack:
            group_of[i] = stack[-1]
            stack.pop()
        elif stack:
            group_of[i] = stack[-1]

    lines: List[List[Tuple[str, str, float]]] = []
    cur: List[Tuple[str, str, float]] = []
    cur_w = 0.0
    i, n = 0, len(styles)
    while i < n:
        ch, st = styles[i]
        wch = fonts[st].getlength(ch)
        if cur_w + wch > max_w and cur:
            # 1) 优先保证成对括号（如【杀】【酒杀】【决斗】）整体不拆行
            g = group_of[i]
            if g is not None:
                start = i
                while start > 0 and group_of[start - 1] == g:
                    start -= 1
                if start < i and (i - start) < len(cur):
                    # 检查整组括号长度是否能放入下一行
                    end = i
                    while end + 1 < n and group_of[end + 1] == g:
                        end += 1
                    gw = sum(fonts[s].getlength(c) for c, s in styles[start:end + 1])
                    if gw <= max_w + 0.01:
                        cur = cur[: len(cur) - (i - start)]
                        lines.append(cur)
                        cur, cur_w = [], 0.0
                        i = start
                        continue
            # 2) 避行首标点：把行尾一个字符（若行尾是闭括号则带整组括号）带到下一行，绝不拆裂括号对
            if ch in NO_LINE_START and len(cur) > 1:
                g_prev = group_of[i - 1] if i > 0 else None
                if g_prev is not None:
                    start = i - 1
                    while start > 0 and group_of[start - 1] == g_prev:
                        start -= 1
                    cnt = i - start
                    if 0 < cnt < len(cur):
                        gw = sum(x[2] for x in cur[-cnt:]) + wch
                        if gw <= max_w + 0.01:
                            moved = cur[-cnt:]
                            cur = cur[:-cnt]
                            lines.append(cur)
                            cur = moved
                            cur_w = sum(x[2] for x in cur)
                            continue
                moved = [cur.pop()]
                while cur and cur[-1][0] in NO_LINE_END and len(cur) > 1:
                    moved.insert(0, cur.pop())
                lines.append(cur)
                cur = moved
                cur_w = sum(x[2] for x in cur)
                continue
            # 3) 避行末开括号/开引号
            if cur[-1][0] in NO_LINE_END and len(cur) > 1:
                moved = cur.pop()
                lines.append(cur)
                cur, cur_w = [moved], moved[2]
                continue
            lines.append(cur)
            cur, cur_w = [], 0.0
            continue
        cur.append((ch, st, wch))
        cur_w += wch
        i += 1
    if cur:
        lines.append(cur)
    return lines


def layout_skills(g_cfg: dict) -> dict:
    """
    技能排版求解：字号 26→19 自适应，取能 100% 装进底栏的最大字号。
    返回 dict(size, line_h, gap, items, total_h)。
    """
    skills = g_cfg.get("skills", [])
    avail_h = SKILL_BOTTOM - SKILL_TOP
    if not skills:
        return dict(size=22, line_h=32, gap=10, items=[], total_h=0.0)

    best = None
    for size in range(26, 18, -1):
        gap = max(8, int(round(size * 0.40)))
        for ratio in (1.44, 1.38, 1.32):
            line_h = int(round(size * ratio))
            fonts = {"normal": _font(FONT_BODY, size), "card": _font(FONT_BODY, size),
                     "kw": _font(FONT_BODY_BOLD, size)}
            items, total, ok = [], 0.0, True
            for s in skills:
                pill = _pill(g_cfg, s["name"], max(18, size - 1))
                text_x0 = SKILL_PILL_X + pill.width + SKILL_TEXT_GAP
                max_w = SKILL_TEXT_X1 - text_x0
                if max_w < 140:
                    ok = False
                    break
                lines = _wrap_styles(_char_styles(s["desc"]), fonts, max_w)
                items.append(dict(name=s["name"], pill=pill, text_x0=text_x0, lines=lines))
                total += len(lines) * line_h
            if not ok:
                continue
            total += gap * max(0, len(items) - 1)
            if total <= avail_h:
                best = dict(size=size, line_h=line_h, gap=gap, items=items, total_h=total)
                break
        if best:
            break

    if best is None:  # 兜底：最小字号硬排（极端超长文案）
        size, gap, line_h = 18, 8, 24
        fonts = {"normal": _font(FONT_BODY, size), "card": _font(FONT_BODY, size),
                 "kw": _font(FONT_BODY_BOLD, size)}
        items, total = [], 0.0
        for s in skills:
            pill = _pill(g_cfg, s["name"], size - 1)
            text_x0 = SKILL_PILL_X + pill.width + SKILL_TEXT_GAP
            lines = _wrap_styles(_char_styles(s["desc"]), fonts, SKILL_TEXT_X1 - text_x0)
            items.append(dict(name=s["name"], pill=pill, text_x0=text_x0, lines=lines))
            total += len(lines) * line_h
        total += gap * max(0, len(items) - 1)
        best = dict(size=size, line_h=line_h, gap=gap, items=items, total_h=total)
    return best


def draw_skills(card: Image.Image, g_cfg: dict, layout: dict) -> Image.Image:
    """把胶囊 + 技能正文画到卡面（整体垂直居中于可用区）。"""
    fac = FACTIONS[g_cfg["faction"]]
    lord = bool(g_cfg.get("is_lord"))
    body_color = (28, 32, 40)
    kw_color = LORD_GOLD["name_color"] if lord else fac["text_accent"]
    card_color = LORD_GOLD["title_color"] if lord else fac["text_accent"]
    size, line_h, gap = layout["size"], layout["line_h"], layout["gap"]
    fonts = {"normal": _font(FONT_BODY, size), "card": _font(FONT_BODY, size),
             "kw": _font(FONT_BODY_BOLD, size)}
    colors = {"normal": body_color,
              "card": _hex_mix(card_color, "#000000", 0.08),
              "kw": hex_to_rgb(kw_color)}

    y = SKILL_TOP + max(0.0, (SKILL_BOTTOM - SKILL_TOP - layout["total_h"]) / 2.0)
    text_layer = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    d = ImageDraw.Draw(text_layer)
    for item in layout["items"]:
        pill = item["pill"]
        px = SKILL_PILL_X
        py = int(round(y + line_h * 0.52 - pill.height / 2.0))
        shadow = _shadow(pill.split()[3], offset=(1, 2), blur=3.0, opacity=0.28)
        card.alpha_composite(shadow, (px - (shadow.width - pill.width) // 2,
                                      py - (shadow.height - pill.height) // 2))
        card.alpha_composite(pill, (px, py))

        for li, line in enumerate(item["lines"]):
            base_y = y + li * line_h + line_h * 0.76
            pen = item["text_x0"]
            i = 0
            while i < len(line):
                st = line[i][1]
                j = i
                while j < len(line) and line[j][1] == st:
                    j += 1
                seg = line[i:j]
                d.text((pen, base_y), "".join(c for c, _, _ in seg), font=fonts[st],
                       fill=_rgba(colors[st], 255), anchor="ls")
                pen += sum(w for _, _, w in seg)
                i = j
        y += len(item["lines"]) * line_h + gap
    card.alpha_composite(text_layer)
    return card


# ============================================================================
# K. Layer 6 · 底部版权 / 官方编号
# ============================================================================
def draw_bottom_bar(card: Image.Image, g_cfg: dict) -> Image.Image:
    band = svg_to_alpha(f'<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}">'
                        f'<rect x="0" y="990" width="{W}" height="60" fill="#FFFFFF"/></svg>')
    card.alpha_composite(solid_masked("#1A1D26", band, 0.14))

    overlay = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    d = ImageDraw.Draw(overlay)
    d.text((WIN[0] + 4, BAR_Y), COPYRIGHT, font=_font(FONT_BODY, 15),
           fill=(255, 255, 255, 190), anchor="lm")
    d.text((WIN[2] - 4, BAR_Y), g_cfg["serial"], font=_font(FONT_BODY_BOLD, 16),
           fill=(255, 255, 255, 242), anchor="rm")
    card.alpha_composite(overlay)
    return card


# ============================================================================
# L. 总装 + 头像
# ============================================================================
def make_general_card(g_cfg: dict, card_native: Image.Image,
                      layout: Optional[dict] = None,
                      valid_uv: Optional[Tuple[float, float, float, float]] = None,
                      include_bottom_bar: bool = False
                      ) -> Tuple[Image.Image, dict]:
    """六层总装 → 750×1050 RGBA（四角透明由 MASK_OUTER 兜底；默认不印版权与编号）。"""
    if layout is None:
        layout = layout_skills(g_cfg)

    card = build_frame(g_cfg)
    card = compose_illustration(card, card_native, valid_uv=valid_uv)
    card.alpha_composite(build_skill_panel(g_cfg))
    card = draw_inner_border(card, g_cfg)
    card.alpha_composite(build_plaque(g_cfg))
    card.alpha_composite(build_seal(g_cfg))
    card = draw_skills(card, g_cfg, layout)
    if include_bottom_bar:
        card = draw_bottom_bar(card, g_cfg)

    a = np.array(card.split()[3], dtype=np.float32) * (np.array(MASK_OUTER, dtype=np.float32) / 255.0)
    card.putalpha(Image.fromarray(np.clip(a, 0, 255).astype(np.uint8), mode="L"))
    return card, layout


def make_general_avatar(card_native: Image.Image, g_cfg: dict, size: int = 512,
                        valid_uv: Optional[Tuple[float, float, float, float]] = None) -> Image.Image:
    """从原生 2× 卡面纯净立绘区裁出 512² 人物上半身头像（躲开吊牌、圆章与旧边框）。"""
    k = card_native.width / float(W)
    sx0, sy0, sx1, _ = _art_src_rect(valid_uv)
    fx, fy, half = g_cfg.get("avatar_focus", (425.0, 336.0, 236.0))
    x0 = max(sx0 + 100.0, fx - half)
    y0 = max(sy0 + 4.0, fy - half)
    x1 = min(sx1 - 2.0, x0 + half * 2)
    y1 = min(745.0, y0 + half * 2)
    side = min(x1 - x0, y1 - y0)
    box = (int(round(x0 * k)), int(round(y0 * k)),
           int(round((x0 + side) * k)), int(round((y0 + side) * k)))
    return card_native.crop(box).resize((size, size), Image.LANCZOS).convert("RGB")


def render_general(g_cfg: dict, out_path: Optional[str] = None,
                   avatar_path: Optional[str] = None,
                   avatar_size: int = 512,
                   crop_override: Optional[dict] = None,
                   layout: Optional[dict] = None) -> dict:
    """
    端到端：原图 → 对齐 → 曝光归一化 → 六层总装（+ 头像）。
    返回 dict(card, avatar, align, exposure, layout)。
    """
    raw = Image.open(raw_path(g_cfg)).convert("RGB")
    align = align_raw_general(raw, g_cfg, crop_override=crop_override)
    card_native, ex = normalize_exposure(align["card"], dark=bool(g_cfg.get("is_dark_scan")))

    vuv = align.get("valid_uv")
    card, layout = make_general_card(g_cfg, card_native, layout=layout, valid_uv=vuv)
    avatar = make_general_avatar(card_native, g_cfg, size=avatar_size, valid_uv=vuv)

    if out_path:
        os.makedirs(os.path.dirname(os.path.abspath(out_path)), exist_ok=True)
        card.save(out_path)
    if avatar_path:
        os.makedirs(os.path.dirname(os.path.abspath(avatar_path)), exist_ok=True)
        avatar.save(avatar_path)
    return dict(card=card, avatar=avatar, align=align, exposure=ex, layout=layout)


# ============================================================================
# M. AI 重绘高清立绘直通总装（无旧卡扫描残影，支持单卡构图/头像微调）
# ============================================================================
def compose_ai_illustration(card: Image.Image, ai_rgb: Image.Image,
                            scale: float = 1.0,
                            offset_x: float = 0.0,
                            offset_y: float = 0.0) -> Image.Image:
    """
    将 3:4 无 UI 高清立绘严丝合缝铺入 WIN 内窗（单次亚像素 Lanczos 重采样）。
    参数：
      scale    : >= 1.0，相对内窗铺满宽度的放大倍率；若 offset_x 需要更多水平余量将自动兜底。
      offset_x : 卡面像素，正值=人物向右移（避让左侧铭牌），负值=向左移。
      offset_y : 卡面像素，负值=人物向上提（收紧头顶留白），正值=向下移。
    """
    aw, ah = float(ai_rgb.width), float(ai_rgb.height)
    dst_w = float((WIN[2] - WIN[0]) + 4)          # 626px（左右各 2px 出血）
    base_rh = ah * (dst_w / aw)                   # 896x1200 -> 838.39px（远超云水波 y=788）
    min_vis_h = 770.0                             # 覆盖 y=50..820（云水波最低 788 + 32px 安全余量）

    req_sx = 1.0 + (2.0 * abs(float(offset_x))) / dst_w
    eff_scale = max(float(scale), req_sx, 1.0)
    rw = dst_w * eff_scale
    rh = base_rh * eff_scale

    # 取景窗左上角（缩放图坐标系）
    vx0 = (rw - dst_w) / 2.0 - float(offset_x)
    vx0 = max(0.0, min(rw - dst_w, vx0))

    vy0 = (rh - base_rh) * 0.25 - float(offset_y)
    max_vy0 = max(0.0, rh - min_vis_h)
    vy0 = max(0.0, min(max_vy0, vy0))

    vis_h_f = min(float((WIN[3] - WIN[1]) + 4), rh - vy0)
    out_w = int(round(dst_w))
    out_h = int(round(vis_h_f))

    # 反算原图亚像素裁切框，一次 Lanczos 重采样避免二次模糊
    sx0 = vx0 * (aw / rw)
    sy0 = vy0 * (ah / rh)
    sx1 = (vx0 + dst_w) * (aw / rw)
    sy1 = (vy0 + vis_h_f) * (ah / rh)

    crop = ai_rgb.resize((out_w, out_h), Image.LANCZOS, box=(sx0, sy0, sx1, sy1))
    layer = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    layer.paste(crop.convert("RGBA"), (WIN[0] - 2, WIN[1] - 2))
    alpha = np.array(layer.split()[3], dtype=np.float32) * _MASK_WINDOW_F
    layer.putalpha(Image.fromarray(np.clip(alpha, 0, 255).astype(np.uint8), mode="L"))
    card.alpha_composite(layer)

    # 窗沿轻度内阴影（14px），与扫描直修路径完全统一
    ring = svg_to_alpha(
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}">'
        f'<rect x="{WIN[0]}" y="{WIN[1]}" width="{WIN[2] - WIN[0]}" height="{WIN[3] - WIN[1]}" '
        f'rx="{WIN_R}" ry="{WIN_R}" fill="none" stroke="#FFFFFF" stroke-width="14"/></svg>')
    soft = np.array(ring.filter(ImageFilter.GaussianBlur(5.5)), dtype=np.float32) / 255.0
    inner_shadow = soft * _MASK_WINDOW_F
    card.alpha_composite(solid_masked(
        "#0A0D14",
        Image.fromarray(np.clip(inner_shadow * 115, 0, 255).astype(np.uint8), mode="L"), 0.85))
    return card


def make_ai_avatar(ai_rgb: Image.Image,
                   avatar_box: Optional[Sequence[float]] = None,
                   size: int = 512) -> Image.Image:
    """
    从 896×1200 无 UI 高清立绘裁出正方形人物头像（默认 512×512 RGB）。
    avatar_box = [cx_ratio, cy_ratio, side_width_ratio]：
      - cx_ratio: 相对原画宽度的水平中心（默认 0.52）
      - cy_ratio: 相对原画高度的垂直中心（默认 0.31）
      - side_width_ratio: 正方形边长占原画宽度的比例（默认 0.68）
    """
    w, h = float(ai_rgb.width), float(ai_rgb.height)
    cx_r, cy_r, side_r = avatar_box if avatar_box is not None else (0.52, 0.31, 0.68)
    side = max(128.0, min(w, h, w * float(side_r)))
    x0 = max(0.0, min(w - side, w * float(cx_r) - side / 2.0))
    y0 = max(0.0, min(h - side, h * float(cy_r) - side / 2.0))
    return ai_rgb.resize((size, size), Image.LANCZOS,
                         box=(x0, y0, x0 + side, y0 + side)).convert("RGB")


def make_ai_general_card(g_cfg: dict, ai_rgb: Image.Image,
                         art_cfg: Optional[dict] = None,
                         layout: Optional[dict] = None,
                         include_bottom_bar: bool = False) -> Tuple[Image.Image, dict]:
    """纯矢量总装 AI 重绘立绘 → 750×1050 RGBA（四角严格透明；默认不印版权与编号）。"""
    if layout is None:
        layout = layout_skills(g_cfg)
    cfg = art_cfg or {}

    card = build_frame(g_cfg)
    card = compose_ai_illustration(
        card, ai_rgb,
        scale=float(cfg.get("scale", 1.0)),
        offset_x=float(cfg.get("offset_x", 0.0)),
        offset_y=float(cfg.get("offset_y", 0.0)),
    )
    card.alpha_composite(build_skill_panel(g_cfg))
    card = draw_inner_border(card, g_cfg)
    card.alpha_composite(build_plaque(g_cfg))
    card.alpha_composite(build_seal(g_cfg))
    card = draw_skills(card, g_cfg, layout)
    if include_bottom_bar:
        card = draw_bottom_bar(card, g_cfg)

    a = np.array(card.split()[3], dtype=np.float32) * (np.array(MASK_OUTER, dtype=np.float32) / 255.0)
    card.putalpha(Image.fromarray(np.clip(a, 0, 255).astype(np.uint8), mode="L"))
    return card, layout


def render_ai_general(g_cfg: dict,
                      ai_src: Optional[str] = None,
                      out_path: Optional[str] = None,
                      avatar_path: Optional[str] = None,
                      avatar_size: int = 512,
                      art_cfg: Optional[dict] = None,
                      layout: Optional[dict] = None,
                      include_bottom_bar: bool = False) -> dict:
    """
    AI 立绘直通端到端渲染：加载 896×1200 无 UI 立绘 → 纯矢量总装 + 512² 头像。
    返回 dict(card, avatar, layout, src_path)。
    """
    src = ai_src or ai_art_path(g_cfg)
    ai_rgb = Image.open(src).convert("RGB")
    card, layout = make_ai_general_card(
        g_cfg, ai_rgb, art_cfg=art_cfg, layout=layout, include_bottom_bar=include_bottom_bar
    )
    avatar_box = (art_cfg or {}).get("avatar")
    avatar = make_ai_avatar(ai_rgb, avatar_box=avatar_box, size=avatar_size)

    if out_path:
        os.makedirs(os.path.dirname(os.path.abspath(out_path)), exist_ok=True)
        card.save(out_path)
    if avatar_path:
        os.makedirs(os.path.dirname(os.path.abspath(avatar_path)), exist_ok=True)
        avatar.save(avatar_path)
    return dict(card=card, avatar=avatar, layout=layout, src_path=src)


__all__ = [
    "GENERALS", "GENERAL_BY_SLUG", "GENERAL_BY_PAGE", "FACTIONS", "LORD_GOLD",
    "raw_path", "ai_art_path", "detect_plaque_box", "align_raw_general", "rectify",
    "normalize_exposure", "build_frame", "compose_illustration", "compose_ai_illustration",
    "build_seal", "build_plaque", "build_tassel", "build_skill_panel", "layout_skills",
    "draw_skills", "draw_bottom_bar", "make_general_card", "make_general_avatar",
    "make_ai_general_card", "make_ai_avatar", "render_general", "render_ai_general",
    "WIN", "WIN_R", "SEAL_CX", "SEAL_CY", "SEAL_R", "PLQ",
]
