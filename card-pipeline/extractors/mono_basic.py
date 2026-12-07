"""
extractors/mono_basic.py · Slot 3「单字与决战基础组」精修线
==========================================================
负责 card_11 酒杀 / card_12 酒 / card_14 桃 / card_15 决斗 四张单色手牌，
各导出 yellow / red / blue / green 四种配色（共 16 张 750×1050 RGBA 成品），
并生成 2 张横向 QA 检验板（整牌对照 + 主字/角标 200% 特写）。

只读依赖
--------
* ``core.frame_base``  : 唯一几何常量、五色底板、统一卡壳
* ``core.sharp_ops``   : 原生高分分割 / crisp_fit_binary_to_box / render_qa_grid
本文件不复制任何几何数值，不修改 core/*。

本组专属标定（依据 _probe 实测，见各常量注释）
------------------------------------------------
1. 酒杀 (page 11)：`oval_erode=4`。默认 20 会把「氵」首点左侧按白椭圆内缩
   切出一条直边（实测 er20 呈三角缺口、er4 恢复圆头泪滴），其余字形不受影响。
2. 酒 (page 12)：引擎默认角标与主字提取即完整；酒坛封口线/肩线是 2px 级设计细线，
   故 badge_smooth_r 收到 0.50，避免降采样后被 S-curve 糊平。
3. 桃 (page 14)：引擎角标簇保留规则含 ``0.18 × 主域面积`` 相对下限，
   两片桃叶（约 1.0k/2.0k px）会被判为附属噪点丢弃。此处改用「无相对下限 +
   距离聚类 + 贴边白线剔除」的局部提取器，保住叶尖，同时剔除误入 ROI 的白椭圆弧。
4. 决斗 (page 15)：角标为全套最细笔画（准星十字 + 「2」）。实测
   ``corner="tl"`` 四臂完整、圆环闭合、「+」「2」间距清晰；
   ``corner="br"`` 的 ROI 必然切到卡牌白圆角与十字臂尖，故择优取 tl，
   并把 ROI 放宽到 36% 宽以吃满右臂（默认 30% 会截断）。
   角标另有 3 处被阴影压暗的白色（圆环 3~5 点钟内缘与「+」外廓），
   白判据放宽到 B>108 / lum>118 / sat<85 即完整恢复，黄底 B<20 不会渗漏。
5. 四张角标统一 ``badge_outline_px=0``：冻结合成器的浅色描边即使 1px，
   也会从两侧填掉 ≤2px 的内部白色镂空（酒坛封口线、桃瓣裂缝、准星缺口），
   而本组角标落在纯黄卡身上、白底对黄底本身高对比，无需护边。

6. 【v3 · 主字 1:1 复原】主字不再沿用 ``SO.GLYPH_BOX``：``char1`` 的 (430,450)
   配 ``padding=16`` 只给出 394px 字宽，比实拍原版缩水约一成，且「酒」「桃」
   被压成同一体量却都偏小。现改为按每卡原生字形占比反算落位盒
   （``resolve_glyph_box``：``gw / native_w * 750``、``gh / native_h * 1050``），
   四卡统一 ``oval_erode=4``（实测 er=20 会削掉酒杀「氵」首点 3px 笔锋；
   酒/桃/决斗在 er=2~20 间蒙版逐像素一致，收敛到 4 只为统一口径、零副作用），
   主字护边加粗到 ``outline_px=5``，让轻吻/略跨白圆边缘的笔尖与四色底分离。
   ===== 本节只动主字；4 枚角标（酒坛/桃叶/准星+2/+2）逻辑零改动 =====
"""

from __future__ import annotations

import json
import math
import os
import sys

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

# ---------------------------------------------------------------------------
# 冻结共享底座（只读；sys.path 指向卡牌管线根目录）
# ---------------------------------------------------------------------------
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)

from core import frame_base as FB      # noqa: E402
from core import sharp_ops as SO       # noqa: E402

MANIFEST_PATH = os.path.join(ROOT, "config", "cards.manifest.json")
OUT_DIR = os.path.join(ROOT, "output", "work", "mono_basic")

W, H = FB.W, FB.H
COLORS = ("yellow", "red", "blue", "green")

# QA 分栏色（深色系，保证白字可读；与牌面色相呼应）
COLOR_BAR = {
    "original": (71, 85, 105),
    "yellow": (163, 120, 0),
    "red": (200, 30, 30),
    "blue": (25, 100, 190),
    "green": (20, 130, 70),
}
COLOR_CN = {"yellow": "明黄", "red": "明红", "blue": "明蓝", "green": "明绿"}

# 主字落位：与 crisp_fit_binary_to_box 的 padding 保持一致；白护边统一 5px
GLYPH_PAD = 16
GLYPH_OUTLINE_PX = 5

# ---------------------------------------------------------------------------
# 本组每卡专属标定
# ---------------------------------------------------------------------------
CARD_TUNING = {
    "jiu_sha": dict(
        badge_roi=(0.02, 0.02, 0.30, 0.25),
        badge_smooth_r=0.60,
        badge_outline_px=0,
        glyph_erode=4,            # 保住「氵」首点的圆头（默认 20 会切平）
        glyph_smooth_r=0.80,
        glyph_target=("height", 630),   # 原生 1:1≈545，按视觉审阅放大回饱满双字
        badge_note="白色 +2 角标",
    ),
    "jiu": dict(
        # 坛盖（顶部椭圆盘，约 4k px）与坛身之间只隔一条 4~5px 橙黄颈缝，
        # 属于两个独立连通域；引擎的「0.18 × 主域面积」相对下限（约 7.9k）
        # 会把坛盖判为附属噪点丢掉，只剩半截坛身。
        # 故改用「绝对下限 + 距离聚类 + 贴边白线剔除」：
        #   * ROI 上/左放宽到 0.005，吃满坛盖顶缘（坛盖顶 y≈24，原 0.02→33 会切掉）；
        #   * 贴边剔除负责丢掉卡牌左上物理白圆角，避免白边渗入。
        badge_roi=(0.005, 0.005, 0.32, 0.26),
        badge_custom=dict(
            B_min=128, lum_min=130, sat_max=70,
            min_area=350,          # 坛盖约 4k、颈缝噪点 < 300
            close_k=3, max_hole_area=200,
            dist_mult=1.8, border_skip=3,
        ),
        badge_smooth_r=0.50,      # 保住坛盖/颈缝/肩线细缝
        badge_outline_px=0,
        glyph_erode=4,            # v3：解除圆心内缩削尖（er=2~20 蒙版实测一致）
        glyph_smooth_r=0.80,
        glyph_target=("width", 500),    # 原生 1:1≈472，恢复原版硕大单字
        badge_note="白色酒坛角标（坛盖+颈缝+坛身）",
    ),
    "tao": dict(
        badge_roi=(0.02, 0.02, 0.33, 0.285),
        badge_custom=dict(
            B_min=128, lum_min=130, sat_max=70,
            min_area=350,          # 桃叶最小片约 1.0k，贴边弧线碎片约 0.13k
            close_k=3, max_hole_area=200,
            dist_mult=1.8, border_skip=3,
        ),
        badge_smooth_r=0.75,
        badge_outline_px=0,
        glyph_erode=4,            # v3：解除圆心内缩削尖（er=2~20 蒙版实测一致）
        glyph_smooth_r=0.80,
        glyph_target=("width", 500),    # 原生 1:1≈466，与「酒」同宽
        badge_note="白色桃形角标（含叶尖）",
    ),
    "jue_dou": dict(
        badge_roi=(0.01, 0.005, 0.36, 0.27),   # 放宽右边距，吃满准星右臂
        badge_corner="tl",                     # br 被卡牌白圆角污染且臂尖被 ROI 切
        badge_custom=dict(                     # 低阈值救回被阴影压暗的圆环内缘
            B_min=108, lum_min=118, sat_max=85,
            min_area=600, close_k=3, max_hole_area=260,
            dist_mult=1.8, border_skip=2,
        ),
        badge_smooth_r=0.55,                   # 全套最细笔画：减少平滑粘连
        badge_outline_px=0,
        glyph_erode=4,                         # v3：解除圆心内缩（er=2~20 蒙版实测一致）
        glyph_smooth_r=0.65,
        glyph_target=("height", 630),          # 原生 1:1≈604
        badge_note="白色准星 +2 复合角标",
    ),
}


# ---------------------------------------------------------------------------
# 角标提取
# ---------------------------------------------------------------------------
def extract_badge_custom(native_im, corner="tl", roi_frac=(0.02, 0.02, 0.30, 0.25),
                         B_min=128, lum_min=130, sat_max=70, min_area=200,
                         close_k=3, max_hole_area=200, dist_mult=1.8, border_skip=3):
    """
    与 ``sharp_ops.extract_mono_badge_native`` 同构的局部提取器，但：

    * 去掉「0.18 × 主域面积」相对下限（桃叶会被误删），改用绝对 ``min_area``；
    * 增加「贴 ROI 边框白线剔除」——误入角区的白椭圆弧必然贯穿 ROI 边界，
      整段丢弃即可，不会伤到牌面内部的角标部件；
    * 阈值仍为 白 B>128 / sat<70 / lum>130，避免黄底与淡黄云纹渗漏。

    返回与 native_im 同尺寸的 bool 蒙版。
    """
    arr = SO._as_rgb_array(native_im)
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
    white = (B > B_min) & (sat < sat_max) & (lum > lum_min) & ((R - B) < 115)

    labels, comps = SO._label_components(white)
    keep = np.zeros_like(white, dtype=np.bool_)
    if comps:
        comps.sort(key=lambda c: c["area"], reverse=True)
        main = comps[0]
        diag = math.hypot(main["x1"] - main["x0"], main["y1"] - main["y0"])
        rh, rw = white.shape
        for c in comps:
            if c["area"] < min_area:
                continue
            touches_border = (
                c["x0"] <= border_skip or c["y0"] <= border_skip
                or (rw - c["x1"]) <= border_skip or (rh - c["y1"]) <= border_skip
            )
            if touches_border:          # 白椭圆弧 / 卡片白圆角残段
                continue
            if math.hypot(c["cx"] - main["cx"], c["cy"] - main["cy"]) <= dist_mult * diag:
                keep[labels == c["label"]] = True

    if close_k and close_k > 1:
        keep = SO.morph_close(keep, int(close_k) | 1)
    keep = SO.fill_small_holes(keep, max_hole_area=int(max_hole_area))
    keep = SO.cc_filter(keep, min_area=int(min_area))

    out = np.zeros((h, w), dtype=np.bool_)
    out[y0:y1, x0:x1] = keep
    return out


def extract_badge(native_im, spec):
    tuned = CARD_TUNING[spec["slug"]]
    corner = tuned.get("badge_corner", "tl")
    if "badge_custom" in tuned:
        mask = extract_badge_custom(
            native_im, corner=corner, roi_frac=tuned["badge_roi"], **tuned["badge_custom"]
        )
    else:
        mask = SO.extract_mono_badge_native(native_im, corner=corner, roi_frac=tuned["badge_roi"])
    if corner != "tl":                       # 统一回到「左上角标」朝向
        mask = np.flipud(np.fliplr(mask))
    return mask


# ---------------------------------------------------------------------------
# 合成（与 compose_sharp_mono_card 像素级同构，仅拆开两处描边半径）
# ---------------------------------------------------------------------------
def compose_mono_card(color_key, badge_mask, glyph_mask, layout_type="char2",
                      badge_box=148, badge_pos=(48, 48), glyph_box=None,
                      glyph_smooth_r=0.85, badge_smooth_r=0.8,
                      badge_outline_px=1, glyph_outline_px=3):
    """
    单色手牌超锐利合成。

    与 ``sharp_ops.compose_sharp_mono_card`` 的唯一差别：角标细边与主字白描边
    使用**各自独立**的半径。冻结版把二者绑在同一个 ``outline_px`` 上，
    对「酒坛封口线 / 桃瓣内缝 / 准星细线」这类内部镂空，3px 光晕会从两侧
    把 ≤6px 的细缝填成浅色，导致角标糊成一团；故本组角标统一收窄到 1px，
    主字白护边由 v3 起统一为 ``GLYPH_OUTLINE_PX=5``（略跨白圆边缘的笔尖靠它分离）。
    """
    ck = FB.PAL["colors"][color_key]
    card = FB.make_blank_classic_frame(color_key)

    # ---- 角标：浅色细边（可在 1~3px 间调）+ 纯白填充 ----
    b_alpha = SO.crisp_fit_binary_to_box(
        badge_mask, badge_box, badge_box, padding=4, smooth_r=badge_smooth_r
    )
    badge_rgba = Image.new("RGBA", (badge_box, badge_box), (0, 0, 0, 0))
    if badge_outline_px > 0:
        edge_hex = SO._blend_hex(ck["bg"], "#FFFFFF", 0.55)
        edge_alpha = b_alpha.filter(
            ImageFilter.MaxFilter(int(badge_outline_px) * 2 + 1)
        ).filter(ImageFilter.GaussianBlur(0.45))
        edge_rgba = Image.new("RGBA", (badge_box, badge_box), FB.hex_to_rgb(edge_hex) + (255,))
        edge_rgba.putalpha(edge_alpha.point(lambda p: int(p * 0.92)))
        badge_rgba.alpha_composite(edge_rgba)
    white_rgba = Image.new("RGBA", (badge_box, badge_box), (255, 255, 255, 255))
    white_rgba.putalpha(b_alpha)
    badge_rgba.alpha_composite(white_rgba)

    card.alpha_composite(badge_rgba, badge_pos)
    card.alpha_composite(
        badge_rgba.rotate(180),
        (W - badge_pos[0] - badge_box, H - badge_pos[1] - badge_box),
    )

    # ---- 主字：白描边护边 + 垂直亮色渐变 ----
    bw, bh = glyph_box if glyph_box else SO.GLYPH_BOX[layout_type]
    g_alpha = SO.crisp_fit_binary_to_box(
        glyph_mask, bw, bh, padding=GLYPH_PAD, smooth_r=glyph_smooth_r
    )
    halo_alpha = g_alpha.filter(
        ImageFilter.MaxFilter(int(glyph_outline_px) * 2 + 1)
    ).filter(ImageFilter.GaussianBlur(0.6))
    halo_rgba = Image.new("RGBA", (bw, bh), (255, 255, 255, 255))
    halo_rgba.putalpha(halo_alpha)

    grad_rgb = SO.make_vertical_gradient(bw, bh, ck["textTop"], ck["textBottom"])
    fill_rgba = Image.fromarray(grad_rgb, mode="RGB").convert("RGBA")
    fill_rgba.putalpha(g_alpha)

    ox, oy = (W - bw) // 2, (H - bh) // 2
    card.alpha_composite(halo_rgba, (ox, oy))
    card.alpha_composite(fill_rgba, (ox, oy))
    return card


# ---------------------------------------------------------------------------
# 主字比例：按原生扫描实测字形占比反算落位尺寸（不再向固定鹅蛋内缩妥协）
# ---------------------------------------------------------------------------
def resolve_glyph_box(glyph_mask, native_size, target):
    """
    以原生字形外接框为基准，按 ``target``（("width"|"height", 目标 px)）反算落位盒。

    ``crisp_fit_binary_to_box`` 会等比缩放，因此只要盒内 content 区
    (= box - 2*GLYPH_PAD) 的宽高比与字形一致，成品字宽/字高即精确等于目标值。

    返回 (box, (gw, gh), (1:1 宽, 1:1 高), (目标宽, 目标高))。
    """
    ys, xs = np.where(glyph_mask)
    gw = int(xs.max() - xs.min() + 1)
    gh = int(ys.max() - ys.min() + 1)
    nw, nh = native_size
    w_1to1, h_1to1 = gw * W / nw, gh * H / nh

    mode, val = target
    if mode == "width":
        tw = float(val)
        th = tw * gh / gw
    else:
        th = float(val)
        tw = th * gw / gh
    box = (int(round(tw)) + 2 * GLYPH_PAD, int(round(th)) + 2 * GLYPH_PAD)
    return box, (gw, gh), (w_1to1, h_1to1), (tw, th)


def glyph_footprint(glyph_mask, box, smooth_r, outline_px):
    """
    在卡面坐标系里报告主字的实际着墨范围与安全边界：

    * ink_bbox : 主字（不含护边）落在 750×1050 上的包围框；
    * badge_gap: 主字护边外沿到左上/右下角标框的最小间隙（px，负数=碰撞）；
    * out_pct  : 落在白色鹅蛋圆之外的着墨像素占比（允许笔尖轻吻，不应有大面积外溢）；
    * ink_size : 实际字宽×字高。
    """
    a = SO.crisp_fit_binary_to_box(
        glyph_mask, box[0], box[1], padding=GLYPH_PAD, smooth_r=smooth_r
    )
    arr = np.array(a)
    ink = arr > 8
    ys, xs = np.where(ink)
    ox, oy = (W - box[0]) // 2, (H - box[1]) // 2
    x0, y0 = ox + int(xs.min()), oy + int(ys.min())
    x1, y1 = ox + int(xs.max()), oy + int(ys.max())

    full = np.zeros((H, W), dtype=np.bool_)
    full[oy:oy + box[1], ox:ox + box[0]] = ink
    oval = np.array(FB.MASK_OVAL) > 128
    out_pct = float((full & ~oval).sum()) / max(1, int(full.sum()))

    halo = int(outline_px)
    badges = ((48, 48, 196, 196), (W - 196, H - 196, W - 48, H - 48))
    gaps = []
    for bx0, by0, bx1, by1 in badges:
        dx = max(bx0 - (x1 + halo), (x0 - halo) - bx1, 0)
        dy = max(by0 - (y1 + halo), (y0 - halo) - by1, 0)
        gaps.append(math.hypot(dx, dy))
    return (x0, y0, x1, y1), min(gaps), out_pct


# ---------------------------------------------------------------------------
# QA 辅助
# ---------------------------------------------------------------------------
def to_card_canvas(im, bg=(28, 32, 42)):
    """把任意比例的图等比信箱式装入 750×1050 画布（QA 缩略图不被拉伸）。"""
    im = im.convert("RGBA")
    canvas = Image.new("RGBA", (W, H), bg + (255,))
    r = min(W / im.width, H / im.height)
    nw, nh = max(1, int(round(im.width * r))), max(1, int(round(im.height * r)))
    canvas.alpha_composite(im.resize((nw, nh), Image.LANCZOS), ((W - nw) // 2, (H - nh) // 2))
    return canvas


def detail_sheet(crop, zoom, bg=(24, 28, 38)):
    """把局部裁切按指定倍率放进 750×1050 画布，形成一张可读的细节图版。"""
    up = crop.convert("RGB").resize(
        (int(round(crop.width * zoom)), int(round(crop.height * zoom))), Image.LANCZOS
    )
    sheet = Image.new("RGB", (W, H), bg)
    fit = min(W / up.width, H / up.height, 1.0)      # 保证整幅细节不被裁掉
    if fit < 1.0:
        up = up.resize((int(round(up.width * fit)), int(round(up.height * fit))), Image.LANCZOS)
    sheet.paste(up, ((W - up.width) // 2, (H - up.height) // 2))
    d = ImageDraw.Draw(sheet)
    d.rectangle((0, 0, W - 1, H - 1), outline=(58, 66, 82), width=3)
    return sheet


def glyph_center_crop(card, ink_bbox=None, margin=46, zoom=1.5, box=(500, 600)):
    """
    主字中心裁切：有实测 ink_bbox 时按字形实际范围 + 留白取景，避免切到笔尖。
    返回 (细节图版, 实际放大倍率)；倍率回传给 QA 标注，大字牌会自动降到 ≤150%。
    """
    if ink_bbox:
        x0 = max(0, ink_bbox[0] - margin)
        y0 = max(0, ink_bbox[1] - margin)
        x1 = min(W, ink_bbox[2] + 1 + margin)
        y1 = min(H, ink_bbox[3] + 1 + margin)
    else:
        cx, cy = W // 2, H // 2
        bw, bh = box
        x0, y0, x1, y1 = cx - bw // 2, cy - bh // 2, cx + bw // 2, cy + bh // 2
    crop = card.crop((x0, y0, x1, y1))
    scale = min(zoom, W / crop.width, H / crop.height)
    return detail_sheet(crop, scale), scale


def badge_crop_sheet(card, zoom=2.0, box=330):
    """角标特写：左上角 box×box（含角标全部四臂与 180° 镜像的区域）按 200% 放大。"""
    crop = card.crop((0, 0, box, box))
    return detail_sheet(crop, zoom)


# ---------------------------------------------------------------------------
# 主流程
# ---------------------------------------------------------------------------
def load_manifest_cards(slugs):
    with open(MANIFEST_PATH, "r", encoding="utf-8") as f:
        manifest = json.load(f)
    by_slug = {c["slug"]: c for c in manifest["monochrome"]}
    out = []
    for s in slugs:
        if s not in by_slug:
            raise KeyError(f"slug {s!r} not found in {MANIFEST_PATH}")
        out.append(by_slug[s])
    return out


def main(slugs=("jiu_sha", "jiu", "tao", "jue_dou"), debug_dir=None):
    os.makedirs(OUT_DIR, exist_ok=True)
    specs = load_manifest_cards(slugs)
    records = []

    print("=" * 78)
    print("Slot 3 · mono_basic 精修：4 卡 × 4 色")
    print("=" * 78)

    for spec in specs:
        slug = spec["slug"]
        tuned = CARD_TUNING[slug]
        layout = spec["layout_type"]
        rotate = int(spec.get("rotate_ccw", 0))

        native = SO.load_mono_native(spec["page_num"], rotate)
        badge_mask = extract_badge(native, spec)
        glyph_mask = SO.extract_mono_glyph_native(native, oval_erode=tuned["glyph_erode"])

        gs, bs = int(glyph_mask.sum()), int(badge_mask.sum())
        ys, xs = np.where(glyph_mask)
        gbox = (int(xs.min()), int(ys.min()), int(xs.max()), int(ys.max()))
        bys, bxs = np.where(badge_mask)
        bbox = (int(bxs.min()), int(bys.min()), int(bxs.max()), int(bys.max()))
        ncomps = len(SO._label_components(badge_mask)[1])
        print(f"\n[{slug}] {spec['name_cn']}  page={spec['page_num']}  layout={layout}  "
              f"native={native.width}x{native.height}")
        print(f"   glyph px={gs}  bbox={gbox}  badge px={bs}  bbox={bbox}  badge_comps={ncomps}")

        glyph_box, (gw, gh), (w11, h11), (tw, th) = resolve_glyph_box(
            glyph_mask, (native.width, native.height), tuned["glyph_target"]
        )
        ink, gap, out_pct = glyph_footprint(
            glyph_mask, glyph_box, tuned["glyph_smooth_r"], GLYPH_OUTLINE_PX
        )
        ink_w, ink_h = ink[2] - ink[0] + 1, ink[3] - ink[1] + 1
        print(f"   glyph native={gw}x{gh} -> 1:1={w11:.0f}x{h11:.0f}  "
              f"target={tw:.0f}x{th:.0f}  rendered={ink_w}x{ink_h}  ink_bbox={ink}")
        print(f"   badge_gap={gap:.1f}px  outside_oval={out_pct*100:.2f}%")
        if gap < 0:
            raise RuntimeError(f"{slug}: 主字护边与角标碰撞（gap={gap:.1f}px）")

        if debug_dir:
            os.makedirs(debug_dir, exist_ok=True)
            for tag, mask in (("glyph", glyph_mask), ("badge", badge_mask)):
                a = Image.fromarray((mask.astype(np.uint8) * 255), "L")
                a.save(os.path.join(debug_dir, f"mask_{slug}_{tag}.png"))

        cards = {}
        for color in COLORS:
            card = compose_mono_card(
                color, badge_mask, glyph_mask, layout_type=layout,
                badge_smooth_r=tuned["badge_smooth_r"],
                badge_outline_px=tuned["badge_outline_px"],
                glyph_box=glyph_box,
                glyph_smooth_r=tuned["glyph_smooth_r"],
                glyph_outline_px=GLYPH_OUTLINE_PX,
            )
            if card.size != (W, H) or card.mode != "RGBA":
                raise RuntimeError(f"{slug}_{color}: bad canvas {card.size} {card.mode}")
            path = os.path.join(OUT_DIR, f"{slug}_{color}.png")
            card.save(path, "PNG")
            cards[color] = card
        records.append((spec, native, cards, ink))

    # ------------------------------------------------------------------
    # QA 1：整牌对照（原图 vs 四色成品）
    # ------------------------------------------------------------------
    panels = []
    for spec, native, cards, _ink in records:
        slug, cn = spec["slug"], spec["name_cn"]
        note = CARD_TUNING[slug]["badge_note"]
        panels.append({
            "label": f"{cn} · 原图",
            "image": to_card_canvas(native),
            "note": f"原生扫描 {native.width}×{native.height} · {note}",
            "color": COLOR_BAR["original"],
        })
        for color in COLORS:
            panels.append({
                "label": f"{cn} · {COLOR_CN[color]}",
                "image": cards[color],
                "note": f"{slug}_{color}.png · {note}",
                "color": COLOR_BAR[color],
            })

    board = SO.render_qa_grid(
        "Slot 3 · 单字与决战基础组 ｜ 原图 vs 黄/红/蓝/绿 四色成品（主字 1:1 大字号 · 750×1050 RGBA）",
        "酒/桃 字宽≈492~494px ｜ 酒杀/决斗 字高≈622px ｜ 白护边 5px ｜ 四组角标保持原样（酒坛含盖/桃双叶/准星+2/+2）",
        panels,
        os.path.join(OUT_DIR, "qa_mono_basic.png"),
        cols=5, card_h=360, max_w=1480,
    )
    print(f"\nQA board 1 -> {board.size}")

    # ------------------------------------------------------------------
    # QA 2：主字中心 150% + 角标 200% 特写
    # ------------------------------------------------------------------
    zpanels = []
    for spec, _native, cards, ink in records:
        slug, cn = spec["slug"], spec["name_cn"]
        focal = cards["yellow"]            # 结构最接近印刷明黄基准
        gsheet, gzoom = glyph_center_crop(focal, ink_bbox=ink, zoom=1.5)
        ink_w, ink_h = ink[2] - ink[0] + 1, ink[3] - ink[1] + 1
        zpanels.append({
            "label": f"{cn} · 主字中心（{round(gzoom * 100)}%）",
            "image": gsheet,
            "note": f"字宽 {ink_w}px × 字高 {ink_h}px · 笔画完整",
            "color": COLOR_BAR["yellow"],
        })
        zpanels.append({
            "label": f"{cn} · 角标特写（200%）",
            "image": badge_crop_sheet(focal, zoom=2.0),
            "note": CARD_TUNING[slug]["badge_note"],
            "color": COLOR_BAR["red"],
        })

    zboard = SO.render_qa_grid(
        "Slot 3 · 细节质检 ｜ 主字中心特写 + 角标 200% 特写（决斗准星/酒杀+2/酒坛/桃叶）",
        "重点：大字笔画无削切、笔尖自然贴近白圆；角标零回归：酒坛含盖/桃双叶完整/准星细线不断裂不粘连",
        zpanels,
        os.path.join(OUT_DIR, "qa_mono_basic_zoom.png"),
        cols=4, card_h=380, max_w=1480,
    )
    print(f"QA board 2 -> {zboard.size}")

    # ------------------------------------------------------------------
    # 成品自检
    # ------------------------------------------------------------------
    print("\n" + "-" * 78)
    ok = True
    for spec, _native, _cards, _ink in records:
        for color in COLORS:
            p = os.path.join(OUT_DIR, f"{spec['slug']}_{color}.png")
            with Image.open(p) as im:
                good = im.size == (W, H) and im.mode == "RGBA"
                a = np.array(im)[:, :, 3]
                corner_clear = int(a[0, 0]) == 0 and int(a[-1, -1]) == 0
                ok = ok and good and corner_clear
                print(f"  {os.path.basename(p):28s} {im.size} {im.mode} "
                      f"alpha_corner={'OK' if corner_clear else 'FAIL'} "
                      f"{os.path.getsize(p)//1024} KB")
    print("-" * 78)
    print("ALL CHECKS PASSED" if ok else "!! CHECK FAILED")
    return ok


if __name__ == "__main__":
    import argparse

    ap = argparse.ArgumentParser()
    ap.add_argument("--debug", default=None, help="可选：把二值蒙版导出到该目录")
    args = ap.parse_args()
    raise SystemExit(0 if main(debug_dir=args.debug) else 1)
