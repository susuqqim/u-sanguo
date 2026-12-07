"""
scripts/test_ai_generals.py · 武将牌 AI 立绘重绘 + 纯矢量六层卡框 样板对比测试
===============================================================================
将 AI 重绘的无 UI 高清 3:4 立绘直接注入 core/general_engine.py 冻结的纯矢量卡框，
输出成品卡（750×1050 RGBA）、512×512 独立头像，并生成横向适屏对比 QA 板。
"""

from __future__ import annotations

import os
import sys

_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if _ROOT not in sys.path:
    sys.path.insert(0, _ROOT)

import numpy as np
from PIL import Image, ImageDraw, ImageFont, ImageFilter

import core.general_engine as ge
from core.frame_base import MASK_OUTER, svg_to_alpha, solid_masked

ART_DIR = r"C:\Users\GG\.gemini\antigravity\brain\cf86d620-afeb-4ca2-850c-10a29d506402"
WORK_DIR = os.path.join(_ROOT, "output", "work", "gen_ai_test")
RAW_AI_DIR = os.path.join(WORK_DIR, "ai_raw")
CARD_DIR = os.path.join(WORK_DIR, "cards")
AVATAR_DIR = os.path.join(WORK_DIR, "avatars")
PILOT_DIR = os.path.join(_ROOT, "output", "work", "gen_pilot")

ITEMS = [
    dict(
        slug="caocao",
        ai_src=os.path.join(ART_DIR, "caocao_ai_1795965075298.jpg"),
        label="曹操 · 魏 · 金框主公",
        zoom_note="面部/甲胄/天空：去除扫描纸纹与发丝噪点",
        zoom_box=(210, 80, 580, 450),
    ),
    dict(
        slug="gaoshun",
        ai_src=os.path.join(ART_DIR, "gaoshun_ai_1795965103543.jpg"),
        label="高顺 · 群 · 横拍暗图极限样本",
        zoom_note="面罩/火焰/战马：暗拍杂讯彻底蜕变为高清原画",
        zoom_box=(190, 90, 640, 540),
    ),
    dict(
        slug="sunquan",
        ai_src=os.path.join(ART_DIR, "sunquan_ai_1795965111058.jpg"),
        label="孙权 · 吴 · 金框主公（顶部反光重灾区）",
        zoom_note="发冠/面部/背景：彻底抹除原卡顶部密集网点反光",
        zoom_box=(185, 65, 605, 485),
    ),
]


def _f(size: int, bold: bool = False) -> ImageFont.FreeTypeFont:
    p = os.path.join(ge.WIN_FONTS, "msyhbd.ttc" if bold else "msyh.ttc")
    return ImageFont.truetype(p, size)


def _fit(im: Image.Image, max_w: int, max_h: int) -> Image.Image:
    s = min(max_w / im.width, max_h / im.height)
    return im.resize((max(1, int(round(im.width * s))), max(1, int(round(im.height * s)))), Image.LANCZOS)


def compose_ai_art(card: Image.Image, ai_rgb: Image.Image) -> Image.Image:
    """将 AI 重绘的 3:4 无 UI 高清立绘严丝合缝铺入 WIN 内窗（无需旧流苏抹平）。"""
    win = ge.WIN
    dst_w = (win[2] - win[0]) + 4
    # 保持严格等比缩放（ai_rgb 为 3:4，宽铺满 dst_w，高约 dst_w * 4/3 ≈ 835px，远超云水波 y=788）
    scale = dst_w / float(ai_rgb.width)
    dst_h = int(round(ai_rgb.height * scale))
    resized = ai_rgb.resize((dst_w, dst_h), Image.LANCZOS)

    layer = Image.new("RGBA", (ge.W, ge.H), (0, 0, 0, 0))
    layer.paste(resized.convert("RGBA"), (win[0] - 2, win[1] - 2))
    alpha = np.array(layer.split()[3], dtype=np.float32) * ge._MASK_WINDOW_F
    layer.putalpha(Image.fromarray(np.clip(alpha, 0, 255).astype(np.uint8), mode="L"))
    card.alpha_composite(layer)

    # 窗沿轻度内阴影
    ring = svg_to_alpha(
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{ge.W}" height="{ge.H}">'
        f'<rect x="{win[0]}" y="{win[1]}" width="{win[2] - win[0]}" height="{win[3] - win[1]}" '
        f'rx="{ge.WIN_R}" ry="{ge.WIN_R}" fill="none" stroke="#FFFFFF" stroke-width="14"/></svg>'
    )
    soft = np.array(ring.filter(ImageFilter.GaussianBlur(5.5)), dtype=np.float32) / 255.0
    inner_shadow = soft * ge._MASK_WINDOW_F
    card.alpha_composite(
        solid_masked(
            "#0A0D14",
            Image.fromarray(np.clip(inner_shadow * 115, 0, 255).astype(np.uint8), mode="L"),
            0.85,
        )
    )
    return card


def render_ai_general(g_cfg: dict, ai_rgb: Image.Image) -> tuple[Image.Image, Image.Image]:
    """用冻结纯矢量 6 层卡框总装 AI 重绘立绘。"""
    layout = ge.layout_skills(g_cfg)
    card = ge.build_frame(g_cfg)
    card = compose_ai_art(card, ai_rgb)
    card.alpha_composite(ge.build_skill_panel(g_cfg))
    card = ge.draw_inner_border(card, g_cfg)
    card.alpha_composite(ge.build_plaque(g_cfg))
    card.alpha_composite(ge.build_seal(g_cfg))
    card = ge.draw_skills(card, g_cfg, layout)
    card = ge.draw_bottom_bar(card, g_cfg)

    a = np.array(card.split()[3], dtype=np.float32) * (np.array(MASK_OUTER, dtype=np.float32) / 255.0)
    card.putalpha(Image.fromarray(np.clip(a, 0, 255).astype(np.uint8), mode="L"))

    # 512×512 独立高清 AI 头像（取立绘上半身偏右居中区）
    w, h = ai_rgb.size
    side = int(round(w * 0.72))
    x0 = max(0, min(w - side, int(round(w * 0.22))))
    y0 = max(0, int(round(h * 0.03)))
    avatar = ai_rgb.crop((x0, y0, x0 + side, y0 + side)).resize((512, 512), Image.LANCZOS)
    return card, avatar


def build_compare_board(records: list[dict], out_path: str) -> Image.Image:
    """生成 1480px 横向适屏对比板：上排 3 组「原图直修 vs AI重绘成卡」，下排 1:1 质感放大对比。"""
    W = 1480
    pad = 16
    gap = 14
    header_h = 66
    col_w = (W - 2 * pad - 2 * gap) // 3
    top_h = 382
    bot_h = 342
    H = header_h + pad + top_h + gap + bot_h + pad

    board = Image.new("RGB", (W, H), (242, 245, 250))
    d = ImageDraw.Draw(board)

    # 顶栏
    d.rounded_rectangle((pad, pad, W - pad, pad + 52), radius=10, fill=(22, 26, 35))
    d.text((pad + 16, pad + 7), "《U三国》武将牌 AI 立绘重绘试跑 · 原图直修版 vs AI重绘+纯矢量卡框",
           fill=(255, 255, 255), font=_f(19, True))
    d.text((pad + 16, pad + 31),
           "方案：AI 仅 1:1 重绘纯净无 UI 人物原画（零字/零框/零网点反光）+ 冻结纯矢量六层卡框（100% 精准汉字与编号）",
           fill=(176, 188, 205), font=_f(12))

    y_top = header_h + pad
    y_bot = y_top + top_h + gap

    for idx, rec in enumerate(records):
        x0 = pad + idx * (col_w + gap)
        # ---- 上面板：整卡左右对照 ----
        d.rounded_rectangle((x0, y_top, x0 + col_w, y_top + top_h), radius=10,
                            fill=(255, 255, 255), outline=(202, 210, 222), width=2)
        d.rounded_rectangle((x0, y_top, x0 + col_w, y_top + 34), radius=9, fill=(38, 46, 62))
        d.rectangle((x0, y_top + 24, x0 + col_w, y_top + 34), fill=(38, 46, 62))
        d.text((x0 + 12, y_top + 6), f"{idx + 1}. {rec['label']}", fill=(255, 255, 255), font=_f(13, True))

        cw = (col_w - 28) // 2
        ch = top_h - 46
        for j, (tag, tag_col, im) in enumerate((
            ("原图直修版", (78, 86, 102), rec["scan_card"]),
            ("AI重绘成卡", (20, 128, 96), rec["ai_card"]),
        )):
            cx = x0 + 10 + j * (cw + 8)
            cy = y_top + 40
            # 白底棋盘感浅灰底托住圆角透明卡
            card_fit = _fit(im, cw, ch - 26)
            px = cx + (cw - card_fit.width) // 2
            py = cy + 24 + (ch - 26 - card_fit.height) // 2
            board.paste(card_fit, (px, py), card_fit)
            d.rounded_rectangle((cx + 4, cy, cx + 88, cy + 20), radius=5, fill=tag_col)
            d.text((cx + 12, cy + 3), tag, fill=(255, 255, 255), font=_f(11, True))

        # ---- 下面板：1:1 细节放大对照（网点/反光/笔触）----
        d.rounded_rectangle((x0, y_bot, x0 + col_w, y_bot + bot_h), radius=10,
                            fill=(255, 255, 255), outline=(202, 210, 222), width=2)
        d.rounded_rectangle((x0, y_bot, x0 + col_w, y_bot + 30), radius=9, fill=(56, 64, 78))
        d.rectangle((x0, y_bot + 20, x0 + col_w, y_bot + 30), fill=(56, 64, 78))
        d.text((x0 + 10, y_bot + 5), f"局部 1:1 质感放大 · {rec['zoom_note']}",
               fill=(255, 255, 255), font=_f(11, True))

        box = rec["zoom_box"]
        zc_scan = rec["scan_card"].crop(box).convert("RGB")
        zc_ai = rec["ai_card"].crop(box).convert("RGB")
        zw = (col_w - 28) // 2
        zh = bot_h - 46
        for j, (tag, tag_col, zc) in enumerate((
            ("扫描原图直修", (86, 92, 106), zc_scan),
            ("AI  studio 重绘", (20, 128, 96), zc_ai),
        )):
            cx = x0 + 10 + j * (zw + 8)
            cy = y_bot + 38
            zf = _fit(zc, zw, zh - 24)
            px = cx + (zw - zf.width) // 2
            py = cy + 22 + (zh - 24 - zf.height) // 2
            board.paste(zf, (px, py))
            d.rectangle((px, py, px + zf.width - 1, py + zf.height - 1), outline=(190, 198, 210), width=1)
            d.rounded_rectangle((cx + 2, cy, cx + 102, cy + 19), radius=4, fill=tag_col)
            d.text((cx + 8, cy + 2), tag, fill=(255, 255, 255), font=_f(10, True))

    board.save(out_path)
    return board


def main():
    os.makedirs(RAW_AI_DIR, exist_ok=True)
    os.makedirs(CARD_DIR, exist_ok=True)
    os.makedirs(AVATAR_DIR, exist_ok=True)

    records = []
    for item in ITEMS:
        slug = item["slug"]
        g = ge.GENERAL_BY_SLUG[slug]
        ai_rgb = Image.open(item["ai_src"]).convert("RGB")
        ai_rgb.save(os.path.join(RAW_AI_DIR, f"{slug}_ai.png"))

        ai_card, ai_avatar = render_ai_general(g, ai_rgb)
        ai_card_path = os.path.join(CARD_DIR, f"{slug}_ai_card.png")
        ai_avatar_path = os.path.join(AVATAR_DIR, f"{slug}_ai_avatar.png")
        ai_card.save(ai_card_path)
        ai_avatar.save(ai_avatar_path)

        scan_card = Image.open(os.path.join(PILOT_DIR, f"{slug}.png")).convert("RGBA")
        a = ai_card.split()[3]
        corners = [a.getpixel(p) for p in ((0, 0), (ge.W - 1, 0), (0, ge.H - 1), (ge.W - 1, ge.H - 1))]
        print(f"[OK] {slug:<10} ai_src={ai_rgb.size} -> card={ai_card.size} corners={corners} -> {ai_card_path}")
        records.append(dict(**item, scan_card=scan_card, ai_card=ai_card, ai_rgb=ai_rgb))

    qa_work = os.path.join(WORK_DIR, "qa_gen_ai_v1_compare.png")
    qa_art = os.path.join(ART_DIR, "qa_gen_ai_v1_compare.png")
    b = build_compare_board(records, qa_work)
    b.save(qa_art)
    print(f"[QA] {qa_work}  {b.size}")
    print(f"[QA] {qa_art}  {b.size}")


if __name__ == "__main__":
    main()
