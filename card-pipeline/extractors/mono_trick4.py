"""
extractors/mono_trick4.py · Wave 1.1 / Slot 4 「四字单色锦囊组」精修
=====================================================================
负责 config/cards.manifest.json 中 group == "mono_trick4" 的 3 张单色手牌：

  card_13 tie_suo_lian_huan  铁索连环（左上白色锁链双环角标）
  card_16 dou_zhuan_xing_yi  斗转星移（左上双向反转箭头，四字占椭圆比例最大）
  card_17 le_bu_si_shu       乐不思蜀（深暗黄 + 物理白边，左上禁止符号）

产出 12 张 750×1050 RGBA 成品（yellow / red / blue / green）与 2 张 QA 检验板。

字号口径（v2，按实拍原版 1:1）
--------------------------------
旧版把白圆心内缩 20px 当字形安全区，四字外围笔尖被削掉，字面比原版缩水 10%+。
现改为：白圆心检测 erode_px=0（仅保留检测器内建 1px 收边）后再轻微外扩，
用逐卡校准的高色差判据取纯橙笔画，完全不吃外沿笔尖；落盒尺寸直接按原生占比
(gw/native_w*750, gh/native_h*1050) 反算，即 1:1 还原原版饱满字面。

冻结约束：几何常量与 5 色底板 100% 来自 core.frame_base，
形态学 / 原生高分提取 / 落盒 / 质检全部来自 core.sharp_ops，本文件不修改 core。
"""

from __future__ import annotations

import os
import sys

import numpy as np
from PIL import Image, ImageFilter

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)

from core.frame_base import W, H, PAL  # noqa: E402
from core import sharp_ops as so  # noqa: E402

OUT_DIR = os.path.join(ROOT, "output", "work", "mono_trick4")
COLORS = ("yellow", "red", "blue", "green")
COLOR_CN = {"yellow": "明黄", "red": "明红", "blue": "明蓝", "green": "明绿"}
COLOR_BAR = {"yellow": (185, 129, 0), "red": (183, 35, 26),
             "blue": (27, 95, 193), "green": (23, 128, 61)}

GLYPH_PAD = 16          # 与 core.compose_sharp_mono_card 内 crisp_fit padding 一致
GLYPH_SMOOTH_R = 1.0      # 1:1 大字边缘微平滑，压住扫描锯齿又不糊笔尖
GLYPH_HALO_PX = 5       # 主字白护边（旧 3px 太细，探出椭圆的笔尖需要更饱满的护边）
BADGE_OUTLINE_PX = 2    # 角标护边保持已验收口径（不可回归）

# ---------------------------------------------------------------------------
# 逐卡精修参数
#   * badge_max_hole_area = 0：禁用内部补洞。锁链环内空洞 / 环间细缝、
#     禁止符号圆环与斜杠的空隙全部是真实设计结构，任何补洞都会把它们填成实心。
#   * glyph_*：纯橙笔画判据。逐卡按实测卡身/字形色差校准——
#     card_13/16 黄底 R-G≈32~35、字 R-G≈80+，可用高阈值；
#     card_17 深暗黄底 R-G≈25、字 R-G≈40，必须改用 G 通道（字 G≈120，底 G≈169）分离。
#   * glyph_w_min/max：1:1 原生宽度落位区间（px @750×1050）。
# ---------------------------------------------------------------------------
CARDS = [
    dict(
        page_num=13,
        slug="tie_suo_lian_huan",
        name_cn="铁索连环",
        badge_roi=(0.02, 0.02, 0.30, 0.195),
        badge_min_area=120,
        badge_close_k=1,          # 关掉闭运算，保住环间 1~3px 细缝
        badge_max_hole=0,         # 锁链双环镂空绝不可填
        badge_box=148,
        badge_smooth_r=0.55,
        glyph_dg=55, glyph_db=120, glyph_gmax=200, glyph_bmax=175,
        glyph_reach=13,
        glyph_w_min=565, glyph_w_max=585,
        zoom_note="锁链双环镂空 + 环间细缝",
    ),
    dict(
        page_num=16,
        slug="dou_zhuan_xing_yi",
        name_cn="斗转星移",
        badge_roi=(0.005, 0.005, 0.31, 0.19),
        badge_min_area=120,
        badge_close_k=3,
        badge_max_hole=0,         # 箭头尾部与箭身之间不得被填平
        badge_box=148,
        badge_smooth_r=0.7,
        glyph_dg=52, glyph_db=120, glyph_gmax=205, glyph_bmax=175,
        glyph_reach=13,
        glyph_w_min=575, glyph_w_max=585,
        zoom_note="双向箭头锐利分离",
    ),
    dict(
        page_num=17,
        slug="le_bu_si_shu",
        name_cn="乐不思蜀",
        badge_roi=(0.02, 0.02, 0.30, 0.195),
        badge_min_area=120,
        badge_close_k=3,
        badge_max_hole=0,         # 禁止符号圆环 + 斜杠内空洞必须锐利镂空
        badge_box=148,
        badge_smooth_r=0.6,
        glyph_dg=33, glyph_db=100, glyph_gmax=150, glyph_bmax=120,
        glyph_reach=13,
        glyph_w_min=548, glyph_w_max=575,
        zoom_note="禁止符号镂空 + 暗黄去底洁净",
    ),
]


# ---------------------------------------------------------------------------
# 原生图预处理：干净剥离实体白色物理外框残留（只裁 1~18px 的扫描仪白/灰边条）
# ---------------------------------------------------------------------------
def trim_scanner_border(im: Image.Image, max_px: int = 18, body_frac: float = 0.35) -> Image.Image:
    """深暗黄扫描件（card_17）左右/底边常残留物理白边；按卡身色占比逐列/行裁除。"""
    arr = np.array(im, dtype=np.float32)
    m = so._mono_body_mask(arr)
    h, w = m.shape
    left = 0
    while left < max_px and m[:, left].mean() < body_frac:
        left += 1
    right = w - 1
    while right > w - 1 - max_px and m[:, right].mean() < body_frac:
        right -= 1
    top = 0
    while top < max_px and m[top, :].mean() < body_frac:
        top += 1
    bottom = h - 1
    while bottom > h - 1 - max_px and m[bottom, :].mean() < body_frac:
        bottom -= 1
    if (left, top, right, bottom) == (0, 0, w - 1, h - 1):
        return im
    return im.crop((left, top, right + 1, bottom + 1))


# ---------------------------------------------------------------------------
# 字形提取：白圆心不内缩（仅抵回检测器 1px 内缩）+ 轻微外扩，接住探出圆边的笔尖
# ---------------------------------------------------------------------------
def extract_glyph_native(native: Image.Image, cfg: dict) -> np.ndarray:
    arr = so._as_rgb_array(native)
    h, w, _ = arr.shape
    R, G, B = arr[:, :, 0], arr[:, :, 1], arr[:, :, 2]
    lum = 0.299 * R + 0.587 * G + 0.114 * B

    oval = so.detect_mono_oval_native(arr, erode_px=0)
    oval = so.morph_dilate(oval, 3)                       # 抵回 detect 内建 MinFilter(3)
    reach = so.morph_dilate(oval, int(cfg["glyph_reach"]))

    g = (
        ((R - G) > cfg["glyph_dg"])
        & ((R - B) > cfg["glyph_db"])
        & (G < cfg["glyph_gmax"])
        & (B < cfg["glyph_bmax"])
        & (lum > 55)
        & reach
    )
    g[: int(h * 0.05), :] = False
    g[int(h * 0.95) :, :] = False
    g[:, : int(w * 0.04)] = False
    g[:, int(w * 0.96) :] = False

    labels, comps = so._label_components(g)
    if not comps:
        raise RuntimeError(f"{cfg['slug']}: empty glyph mask")
    main_area = max(c["area"] for c in comps)
    floor = max(180.0, 0.02 * main_area)
    keep = [c["label"] for c in comps if c["area"] >= floor]
    g = np.isin(labels, keep)
    g = so.morph_close(g, 3)
    g = so.fill_small_holes(g, max_hole_area=240)
    return g


def glyph_box_for(glyph: np.ndarray, native_size, cfg: dict) -> tuple:
    """按原生字形 1:1 占比反算落盒（crisp_fit 会再留 GLYPH_PAD 与 4px 紧致边）。"""
    ys, xs = np.where(glyph)
    gw, gh = xs.max() - xs.min() + 1, ys.max() - ys.min() + 1
    nw, nh = native_size
    target_w = gw / nw * W
    target_w = min(max(target_w, cfg["glyph_w_min"]), cfg["glyph_w_max"])
    target_h = target_w * gh / gw
    # crisp_fit 内部：crop = bbox + 4px pad，按 min((bw-2p)/crop_w, (bh-2p)/crop_h) 缩放
    bw = int(round(target_w * (gw + 8) / gw)) + 2 * GLYPH_PAD + 1
    bh = int(round(target_h * (gh + 8) / gh)) + 2 * GLYPH_PAD + 1
    return (bw, bh), (target_w, target_h), (gw, gh)


# ---------------------------------------------------------------------------
# 合成：底板 + 角标完全走 core（BADGE_OUTLINE_PX 与旧版一致，零回归），
#       主字单独叠加更强的白护边（core 的 outline_px 是角标/主字共用，不能直接调大）。
# ---------------------------------------------------------------------------
def compose_card(color_key: str, badge: np.ndarray, glyph: np.ndarray,
                 glyph_box: tuple, badge_box: int, badge_smooth_r: float):
    """返回 (成品 RGBA, 主字 alpha)。"""
    empty = np.zeros(glyph.shape, dtype=np.bool_)
    card = so.compose_sharp_mono_card(
        color_key, badge, empty,
        layout_type="char4",
        badge_box=badge_box,
        badge_pos=(48, 48),
        glyph_box=glyph_box,
        glyph_smooth_r=GLYPH_SMOOTH_R,
        badge_smooth_r=badge_smooth_r,
        outline_px=BADGE_OUTLINE_PX,
    )

    bw, bh = glyph_box
    ck = PAL["colors"][color_key]
    g_alpha = so.crisp_fit_binary_to_box(glyph, bw, bh, padding=GLYPH_PAD,
                                         smooth_r=GLYPH_SMOOTH_R)

    halo = g_alpha.filter(ImageFilter.MaxFilter(GLYPH_HALO_PX * 2 + 1)).filter(
        ImageFilter.GaussianBlur(0.6))
    halo_rgba = Image.new("RGBA", (bw, bh), (255, 255, 255, 255))
    halo_rgba.putalpha(halo)

    grad_rgb = so.make_vertical_gradient(bw, bh, ck["textTop"], ck["textBottom"])
    fill_rgba = Image.fromarray(grad_rgb, mode="RGB").convert("RGBA")
    fill_rgba.putalpha(g_alpha)

    ox, oy = (W - bw) // 2, (H - bh) // 2
    card.alpha_composite(halo_rgba, (ox, oy))
    card.alpha_composite(fill_rgba, (ox, oy))
    return card, g_alpha


# ---------------------------------------------------------------------------
# 单卡精修
# ---------------------------------------------------------------------------
def build_card(cfg: dict) -> dict:
    native = so.load_mono_native(cfg["page_num"], rotate_ccw=0)
    native = trim_scanner_border(native)

    glyph = extract_glyph_native(native, cfg)
    badge = so.extract_mono_badge_native(
        native,
        corner="tl",
        roi_frac=cfg["badge_roi"],
        min_area=cfg["badge_min_area"],
        close_k=cfg["badge_close_k"],
        max_hole_area=cfg["badge_max_hole"],
    )

    gy, gx = np.where(glyph)
    by, bx = np.where(badge)
    if len(gy) == 0 or len(by) == 0:
        raise RuntimeError(f"{cfg['slug']}: empty glyph/badge mask")

    box, (tw, th), (gw, gh) = glyph_box_for(glyph, native.size, cfg)
    print(
        f"[{cfg['slug']}] native={native.size} "
        f"glyph={int(glyph.sum())}px bbox={gw}x{gh} (native) -> 1:1 target={tw:.0f}x{th:.0f}px "
        f"box={box} | badge={int(badge.sum())}px"
    )

    images = {}
    for color in COLORS:
        card, g_alpha = compose_card(
            color, badge, glyph, box, cfg["badge_box"], cfg["badge_smooth_r"]
        )
        if color == "yellow":
            aa = np.array(g_alpha) > 127
            ays, axs = np.where(aa)
            print(f"    glyph layer bbox = {axs.max() - axs.min() + 1} x {ays.max() - ays.min() + 1} px "
                  f"(target {tw:.0f}x{th:.0f}), in-box x[{axs.min()},{axs.max()}] y[{ays.min()},{ays.max()}]")
        if card.size != (W, H) or card.mode != "RGBA":
            raise RuntimeError(f"{cfg['slug']}_{color}: {card.size} {card.mode}")
        path = os.path.join(OUT_DIR, f"{cfg['slug']}_{color}.png")
        card.save(path)
        images[color] = card

    return dict(cfg=cfg, native=native, images=images, glyph_box=box,
                glyph_native=(gw, gh), target=(tw, th))


# ---------------------------------------------------------------------------
# QA 装配辅助
# ---------------------------------------------------------------------------
def _source_panel(native: Image.Image) -> Image.Image:
    """把原生扫描件放进 750×1050 画布（等比缩放 + 中性留边），供 QA 拼图统一比例。"""
    canvas = Image.new("RGB", (W, H), (226, 231, 238))
    s = min(W / native.width, H / native.height) * 0.98
    nw, nh = max(1, int(native.width * s)), max(1, int(native.height * s))
    canvas.paste(native.resize((nw, nh), Image.LANCZOS), ((W - nw) // 2, (H - nh) // 2))
    return canvas


def _glyph_panel(card: Image.Image, glyph_box) -> Image.Image:
    """四字主体裁切：以安全盒为中心裁切并放到 750×1050 画布上放大展示。"""
    bw, bh = glyph_box
    ox, oy = (W - bw) // 2, (H - bh) // 2
    m = 26
    crop = card.crop((max(0, ox - m), max(0, oy - m),
                      min(W, ox + bw + m), min(H, oy + bh + m))).convert("RGB")
    canvas = Image.new("RGB", (W, H), (240, 243, 247))
    s = (W - 20) / crop.width
    nw, nh = W - 20, int(crop.height * s)
    if nh > H - 20:
        s = (H - 20) / crop.height
        nh, nw = H - 20, int(crop.width * s)
    canvas.paste(crop.resize((nw, nh), Image.LANCZOS), ((W - nw) // 2, (H - nh) // 2))
    return canvas


def _badge_zoom_panel(card: Image.Image, factor: int = 3) -> Image.Image:
    """角标特写：左上 200×280 区块 ×3 放大（切片比例与卡面一致，无变形）。"""
    crop = card.crop((26, 26, 226, 306)).convert("RGB")
    return crop.resize((200 * factor, 280 * factor), Image.LANCZOS)


# ---------------------------------------------------------------------------
# 主流程
# ---------------------------------------------------------------------------
def main() -> None:
    os.makedirs(OUT_DIR, exist_ok=True)
    results = [build_card(cfg) for cfg in CARDS]

    # ---- QA 1：原图 vs 4 色成品（3 行 × 5 列）----
    panels = []
    for res in results:
        cfg = res["cfg"]
        panels.append(
            dict(label=f"{cfg['name_cn']} · 原图", image=_source_panel(res["native"]),
                 note="扫描原生面", color=(71, 85, 105))
        )
        for color in COLORS:
            panels.append(
                dict(label=f"{cfg['name_cn']} · {COLOR_CN[color]}",
                     image=res["images"][color], note=f"{cfg['slug']}_{color}.png",
                     color=COLOR_BAR[color])
            )
    so.render_qa_grid(
        "Slot4 四字单色锦囊组 · 原图 / 四色成品对照（字号 1:1）",
        "card_13 / card_16 / card_17　｜　750×1050 RGBA　｜　字面 1:1 "
        "829×745→565×508 · 827×741→575×515 · 737×667→548×496 px",
        panels,
        os.path.join(OUT_DIR, "qa_mono_trick4.png"),
        cols=5,
        card_h=340,
        max_w=1480,
    )

    # ---- QA 2：上排 = 3 张牌四字主体裁切，下排 = 3 张牌角标 ×300% 特写 ----
    glyph_panels, badge_panels = [], []
    for res in results:
        cfg = res["cfg"]
        yellow = res["images"]["yellow"]
        glyph_panels.append(
            dict(label=f"{cfg['name_cn']} · 四字主体（1:1）",
                 image=_glyph_panel(yellow, res["glyph_box"]),
                 note=f"安全盒 {res['glyph_box'][0]}×{res['glyph_box'][1]} · 外沿笔尖零裁切",
                 color=(30, 41, 59))
        )
        badge_panels.append(
            dict(label=f"{cfg['name_cn']} · 角标 ×300%", image=_badge_zoom_panel(yellow),
                 note=cfg["zoom_note"], color=(37, 99, 235))
        )
    so.render_qa_grid(
        "Slot4 四字单色锦囊 · 1:1 字形（上排）+ 角标 ×300%（下排）",
        "重点：外沿笔尖零裁切 · 白护边 5px 锐利 · 锁链镂空 / 箭头分离 / 禁止符号镂空",
        glyph_panels + badge_panels,
        os.path.join(OUT_DIR, "qa_mono_trick4_zoom.png"),
        cols=3,
        card_h=430,
        max_w=1480,
    )

    print("\n== 成品清单 ==")
    for res in results:
        for color in COLORS:
            p = os.path.join(OUT_DIR, f"{res['cfg']['slug']}_{color}.png")
            with Image.open(p) as im:
                im.load()
                print(f"  {os.path.basename(p):38s} {im.size} {im.mode}")


if __name__ == "__main__":
    main()
