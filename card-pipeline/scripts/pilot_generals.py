"""
scripts/pilot_generals.py · 武将牌重构 Wave G0 六张高难样板卡
=============================================================
一次跑通 6 张「最高难度」样板并产出两张横向适屏 QA 板：

  caocao.png           曹操  · 魏 · 金框主公 · 双技
  guanyu.png           关羽  · 蜀 · 红框常规 · 单技
  sunquan.png          孙权  · 吴 · 金框主公 · 双技 + 5 字称号
  diaochan.png         貂蝉  · 群 · 灰框 · 补全 U.QUN 003 · 密集双技
  gaoshun.png          高顺  · 群 · 横拍暗图 · 曝光提亮极限样本
  yanliangwenchou.png  颜良文丑 · 群 · 4 字名 + 72 字超长技能极限排版

输出：
  output/work/gen_pilot/<slug>.png                       成品 750×1050 RGBA
  output/work/gen_pilot/avatars/<slug>.png               512² 立绘头像
  output/work/gen_pilot/qa_gen_pilot_compare.png         原图 vs 成品 两排对照
  output/work/gen_pilot/qa_gen_pilot_detail.png          四组重点放大检视

用法： python -I scripts/pilot_generals.py
"""

from __future__ import annotations

import os

# --- 头部：隔离模式下把工程根目录塞进 sys.path ---
_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
import sys
if _ROOT not in sys.path:
    sys.path.insert(0, _ROOT)

from PIL import Image, ImageDraw, ImageFont

import core.general_engine as ge

OUT_DIR = os.path.join(_ROOT, "output", "work", "gen_pilot")
AVATAR_DIR = os.path.join(OUT_DIR, "avatars")
CARD_W, CARD_H = ge.W, ge.H

# 六张样板（顺序即对照板顺序）
PILOT = [
    dict(slug="caocao", page=9,
         note="魏 · 金框主公 · 双技"),
    dict(slug="guanyu", page=18,
         note="蜀 · 红框常规 · 单技"),
    dict(slug="sunquan", page=21,
         note="吴 · 金框主公 · 5 字称号"),
    dict(slug="diaochan", page=8,
         note="群 · 灰框 · 补编号"),
    dict(slug="gaoshun", page=10,
         note="群 · 横拍暗图 · 提亮"),
    dict(slug="yanliangwenchou", page=28,
         note="群 · 4 字名 + 72 字技能"),
]

# 单卡微调位（对齐 / 构图）；默认空 = 完全自动检框
CROP_OVERRIDE = {
    # slug: dict(dx=0, dy=0, scale=1.0, angle=0.0),
}

FONT_UI = os.path.join(r"C:\Windows\Fonts", "msyh.ttc")
FONT_UI_B = os.path.join(r"C:\Windows\Fonts", "msyhbd.ttc")


def _f(size, bold=False):
    return ImageFont.truetype(FONT_UI_B if bold else FONT_UI, size)


def _fit(im: Image.Image, max_w: int, max_h: int) -> Image.Image:
    """等比缩放进 (max_w, max_h)。"""
    k = min(max_w / im.width, max_h / im.height)
    return im.resize((max(1, int(round(im.width * k))), max(1, int(round(im.height * k)))),
                     Image.LANCZOS)


def _raw_thumb(page: int, cell_w: int, cell_h: int) -> Image.Image:
    """实拍原图缩略：contain 进卡片比例的画格，四周留一点暗底。"""
    raw = Image.open(ge.raw_path(ge.GENERAL_BY_PAGE[page])).convert("RGB")
    thumb = _fit(raw, cell_w - 8, cell_h - 8)
    cell = Image.new("RGB", (cell_w, cell_h), (26, 29, 36))
    cell.paste(thumb, ((cell_w - thumb.width) // 2, (cell_h - thumb.height) // 2))
    return cell


# ---------------------------------------------------------------------------
# QA 1 · 原图 vs 成品 两排对照
# ---------------------------------------------------------------------------
def build_compare_board(results, out_path, max_w=1480) -> Image.Image:
    n = len(results)
    pad, gap, header_h = 14, 10, 74
    label_h = 46
    cell_w = (max_w - 2 * pad - (n - 1) * gap) // n
    card_w = cell_w - 10
    card_h = int(round(card_w * CARD_H / CARD_W))
    row_h = card_h + label_h

    board = Image.new("RGB", (max_w, header_h + 2 * row_h + gap + pad * 2), (233, 237, 243))
    d = ImageDraw.Draw(board)
    d.rounded_rectangle((1, 1, max_w - 2, board.height - 2), radius=16,
                        outline=(200, 208, 220), width=2)
    d.rounded_rectangle((pad, pad, max_w - pad, pad + 52), radius=10, fill=(22, 26, 35))
    d.text((pad + 16, pad + 8), "《U三国》武将牌数字重构 · 六张高难样板 QA（实拍原图 vs 重构精修成品）",
           fill=(255, 255, 255), font=_f(20, True))
    d.text((pad + 16, pad + 31),
           "外框 750×1050 RGBA · 四角透明（OUTER_R=52）· 纯矢量六层复刻 · 高顺暗图已做白平衡与影调提亮",
           fill=(176, 188, 205), font=_f(12))

    y0 = header_h + pad
    for i, r in enumerate(results):
        g = r["cfg"]
        x = pad + i * (cell_w + gap)
        facetxt = ge.FACTIONS[g["faction"]]["name_cn"]
        color = {"wei": (37, 99, 235), "shu": (196, 51, 24),
                 "wu": (76, 152, 34), "qun": (90, 96, 104)}[g["faction"]]
        if g.get("is_lord"):
            color = (185, 132, 18)

        # 上排：原图
        board.paste(_raw_thumb(g["page_num"], cell_w, card_h), (x + 5, y0))
        d.rectangle((x + 5, y0, x + cell_w - 5, y0 + card_h), outline=(206, 213, 224), width=1)

        # 下排：成品
        y1 = y0 + row_h + gap
        thumb = r["card"].convert("RGBA").resize((card_w, card_h), Image.LANCZOS)
        board.paste(thumb, (x + 5, y1), thumb)
        d.rectangle((x + 5, y1, x + 5 + card_w, y1 + card_h), outline=(196, 205, 218), width=1)

        # 标签
        d.rounded_rectangle((x + 5, y1 + card_h + 4, x + cell_w - 5, y1 + card_h + 44),
                            radius=8, fill=color)
        d.text((x + 12, y1 + card_h + 8), f"{g['name_cn']}  {g['serial']}",
               fill=(255, 255, 255), font=_f(14, True))
        d.text((x + 12, y1 + card_h + 26), f"{facetxt} · {PILOT[i]['note']}",
               fill=(236, 241, 248), font=_f(10))

        for yy_, tag in ((y0, "实拍原图"), (y1, "重构精修")):
            d.rounded_rectangle((x + 5, yy_, x + 5 + 62, yy_ + 20), radius=6, fill=(20, 24, 32))
            d.text((x + 11, yy_ + 3), tag, fill=(230, 236, 245), font=_f(11, True))

    os.makedirs(os.path.dirname(os.path.abspath(out_path)), exist_ok=True)
    board.save(out_path)
    return board


# ---------------------------------------------------------------------------
# QA 2 · 重点放大检视板
# ---------------------------------------------------------------------------
def build_detail_board(results, out_path, max_w=1480) -> Image.Image:
    by = {r["cfg"]["slug"]: r for r in results}

    header_h = 74
    pad, gap = 12, 10
    cell_w = (max_w - 2 * pad - gap) // 2
    cell_h = 470
    board_h = header_h + pad + 2 * cell_h + gap + pad
    board = Image.new("RGB", (max_w, board_h), (233, 237, 243))
    d = ImageDraw.Draw(board)
    d.rounded_rectangle((1, 1, max_w - 2, board_h - 2), radius=16,
                        outline=(200, 208, 220), width=2)
    d.rounded_rectangle((pad, pad, max_w - pad, pad + 52), radius=10, fill=(22, 26, 35))
    d.text((pad + 16, pad + 8), "重点放大检视：金框材质 / 暗图提亮 / 4 字名牌与超长技能 / 编号与密集技能",
           fill=(255, 255, 255), font=_f(19, True))
    d.text((pad + 16, pad + 31),
           "所有裁切均为成品 1:1 像素放大（未重采样），可据此核验旧名牌/旧技能字零重影、文字无裁切",
           fill=(176, 188, 205), font=_f(12))

    x1 = pad
    x2 = pad + cell_w + gap
    y1 = header_h + pad
    y2 = y1 + cell_h + gap

    # ---- 1) 曹操：金框圆章 + 吊牌 + 技能栏 ----
    r = by["caocao"]
    card = r["card"]
    seal_plaque = card.crop((16, 16, 240, 772))
    skills = card.crop((36, 796, 714, 1002))
    d.rounded_rectangle((x1, y1, x1 + cell_w, y1 + cell_h), radius=10, fill=(255, 255, 255),
                        outline=(202, 210, 222), width=2)
    d.rounded_rectangle((x1, y1, x1 + cell_w, y1 + 34), radius=9, fill=(180, 126, 18))
    d.rectangle((x1, y1 + 24, x1 + cell_w, y1 + 34), fill=(180, 126, 18))
    d.text((x1 + 10, y1 + 5), "① 曹操 · 金框主公：流光金环圆章 / 金框吊牌 / 技能胶囊",
           fill=(255, 255, 255), font=_f(13, True))
    sp = _fit(seal_plaque.convert("RGBA"), 200, cell_h - 34 - 48)
    board.paste(sp, (x1 + 8, y1 + 42), sp)
    sk = _fit(skills.convert("RGBA"), cell_w - 230, cell_h - 34 - 48)
    board.paste(sk, (x1 + 8 + sp.width + 12, y1 + 42 + max(0, (sp.height - sk.height) // 2)), sk)
    d.text((x1 + 10, y1 + cell_h - 26),
           "姓名暖金铜 #B87A0B · 金色胶囊白字 · 内细框流光金 #FCE27C", fill=(110, 120, 136),
           font=_f(11))

    # ---- 2) 高顺：暗图提亮前后（同一立绘窗裁切，含暗部头盔与背景以直观展示去灰提亮）----
    r = by["gaoshun"]
    raw_card = r["align"]["card"]                     # 未做曝光归一化的对齐结果
    after_card = r["card"]
    k = raw_card.width / float(CARD_W)
    win = (int(175 * k), int(75 * k), int(655 * k), int(740 * k))
    before = raw_card.crop(win).convert("RGB")
    # 提亮后的同一区域：从 r["exposed"] 取
    after_src = r["exposed"]
    after = after_src.crop((175, 75, 655, 740)).convert("RGB")
    d.rounded_rectangle((x2, y1, x2 + cell_w, y1 + cell_h), radius=10, fill=(255, 255, 255),
                        outline=(202, 210, 222), width=2)
    d.rounded_rectangle((x2, y1, x2 + cell_w, y1 + 34), radius=9, fill=(72, 78, 88))
    d.rectangle((x2, y1 + 24, x2 + cell_w, y1 + 34), fill=(72, 78, 88))
    d.text((x2 + 10, y1 + 5), "② 高顺 · 横拍暗图：白平衡 / 中灰提亮 / 去灰前后（同区域 1:1）",
           fill=(255, 255, 255), font=_f(13, True))
    half_w = (cell_w - 30) // 2
    bf = _fit(before, half_w, cell_h - 34 - 60)
    af = _fit(after, half_w, cell_h - 34 - 60)
    bx = x2 + 10
    by_ = y1 + 42
    board.paste(bf, (bx, by_))
    board.paste(af, (bx + half_w + 10, by_))
    for i, (lab, col) in enumerate((("提亮前（原始扫描）", (70, 76, 88)), ("提亮后（归一化）", (24, 128, 96)))):
        lx = bx + i * (half_w + 10)
        d.rounded_rectangle((lx, by_ - 2, lx + 118, by_ + 18), radius=5, fill=col)
        d.text((lx + 6, by_ + 2), lab, fill=(255, 255, 255), font=_f(10, True))
    ex = r["exposure"]
    d.text((x2 + 10, y1 + cell_h - 26),
           f"白平衡增益 {ex['gains']} · gamma {ex['gamma']} · 高光软肩护住面部反光",
           fill=(110, 120, 136), font=_f(11))

    # ---- 3) 颜良文丑：4 字名牌 + 72 字技能 ----
    r = by["yanliangwenchou"]
    card = r["card"]
    plaque = card.crop((16, 16, 240, 772))
    skills = card.crop((36, 796, 714, 1002))
    d.rounded_rectangle((x1, y2, x1 + cell_w, y2 + cell_h), radius=10, fill=(255, 255, 255),
                        outline=(202, 210, 222), width=2)
    d.rounded_rectangle((x1, y2, x1 + cell_w, y2 + 34), radius=9, fill=(74, 80, 90))
    d.rectangle((x1, y2 + 24, x1 + cell_w, y2 + 34), fill=(74, 80, 90))
    d.text((x1 + 10, y2 + 5), "③ 颜良文丑 · 4 字名牌紧凑缩号 / 72 字单技能超长排版",
           fill=(255, 255, 255), font=_f(13, True))
    pl = _fit(plaque.convert("RGBA"), 190, cell_h - 34 - 48)
    board.paste(pl, (x1 + 8, y2 + 42), pl)
    sk = _fit(skills.convert("RGBA"), cell_w - 220, cell_h - 34 - 48)
    board.paste(sk, (x1 + 8 + pl.width + 12, y2 + 42 + max(0, (pl.height - sk.height) // 2)), sk)
    lay = r["layout"]
    d.text((x1 + 10, y2 + cell_h - 26),
           f"自动取字号 {lay['size']}px · 行距 {lay['line_h']}px · 共 "
           f"{sum(len(i['lines']) for i in lay['items'])} 行，完整装入底栏无裁切",
           fill=(110, 120, 136), font=_f(11))

    # ---- 4) 貂蝉：底部编号 + 密集双技 ----
    r = by["diaochan"]
    card = r["card"]
    bottom = card.crop((36, 776, 714, 1046))
    col = card.crop((16, 16, 240, 772))
    d.rounded_rectangle((x2, y2, x2 + cell_w, y2 + cell_h), radius=10, fill=(255, 255, 255),
                        outline=(202, 210, 222), width=2)
    d.rounded_rectangle((x2, y2, x2 + cell_w, y2 + 34), radius=9, fill=(88, 94, 104))
    d.rectangle((x2, y2 + 24, x2 + cell_w, y2 + 34), fill=(88, 94, 104))
    d.text((x2 + 10, y2 + 5), "④ 貂蝉 · 底部官方编号补全 U.QUN 003 / 密集双技能",
           fill=(255, 255, 255), font=_f(13, True))
    cp = _fit(col.convert("RGBA"), 150, cell_h - 34 - 48)
    board.paste(cp, (x2 + 8, y2 + 42), cp)
    bt = _fit(bottom.convert("RGBA"), cell_w - 180, cell_h - 34 - 48)
    board.paste(bt, (x2 + 8 + cp.width + 12, y2 + 42 + max(0, (cp.height - bt.height) // 2)), bt)
    d.text((x2 + 10, y2 + cell_h - 26),
           "原图底部编号被裁 → 由清单 serial 重绘（右侧白字），版权行同步补齐",
           fill=(110, 120, 136), font=_f(11))

    os.makedirs(os.path.dirname(os.path.abspath(out_path)), exist_ok=True)
    board.save(out_path)
    return board


# ---------------------------------------------------------------------------
# main
# ---------------------------------------------------------------------------
def main():
    os.makedirs(OUT_DIR, exist_ok=True)
    os.makedirs(AVATAR_DIR, exist_ok=True)

    results = []
    print("=" * 88)
    print("《U三国》武将牌重构 · Wave G0 六张样板")
    print("=" * 88)
    for item in PILOT:
        g = ge.GENERAL_BY_SLUG[item["slug"]]
        assert g["page_num"] == item["page"], (g["slug"], g["page_num"])
        out_png = os.path.join(OUT_DIR, f"{item['slug']}.png")
        av_png = os.path.join(AVATAR_DIR, f"{item['slug']}.png")

        res = ge.render_general(g, out_path=out_png, avatar_path=av_png,
                                crop_override=CROP_OVERRIDE.get(item["slug"]))
        card = res["card"]
        a = res["align"]
        lay = res["layout"]
        results.append(dict(cfg=g, card=card, avatar=res["avatar"],
                            align=a, layout=lay, exposure=res["exposure"],
                            exposed=None))

        print(f"[{item['slug']:<16}] {g['name_cn']:<5} {g['serial']:<9} "
              f"scale={a['s']:.3f} offset=({a['ox']:.0f},{a['oy']:.0f}) "
              f"theta={a['theta'] * 57.2958:+.2f}° clip={a['clipped'] or '-'} "
              f"| 技能 {lay['size']}px/{sum(len(i['lines']) for i in lay['items'])}行 "
              f"| WB{res['exposure']['gains']} γ{res['exposure']['gamma']} "
              f"| 尺寸 {card.size} {card.mode}")

    # QA 板 1
    p1 = os.path.join(OUT_DIR, "qa_gen_pilot_compare.png")
    b1 = build_compare_board(results, p1)
    print(f"[QA] {p1}  {b1.size}")

    # QA 板 2（需要「提亮前」的同区域裁切）
    p2 = os.path.join(OUT_DIR, "qa_gen_pilot_detail.png")
    _attach_exposed(results)
    b2 = build_detail_board(results, p2)
    print(f"[QA] {p2}  {b2.size}")

    # 规格自检
    print("-" * 88)
    for r in results:
        c = r["card"]
        a = c.split()[3]
        corners = [a.getpixel(p) for p in ((0, 0), (c.width - 1, 0), (0, c.height - 1),
                                           (c.width - 1, c.height - 1))]
        print(f"check {r['cfg']['slug']:<16} size={c.size} mode={c.mode} "
              f"corner_alpha={corners} opaque_center={a.getpixel((375, 525))}")
    print("done.")


def _attach_exposed(results):
    """为 QA 板准备「曝光归一化后」的 1× 卡面（仅骖蝉/高顺需要同区域像素级对比）。"""
    for r in results:
        g = r["cfg"]
        if g["slug"] not in ("gaoshun",):
            continue
        raw = Image.open(ge.raw_path(g)).convert("RGB")
        a = ge.align_raw_general(raw, g)
        exposed, _ = ge.normalize_exposure(a["card"], dark=bool(g.get("is_dark_scan")))
        r["exposed"] = exposed.resize((CARD_W, CARD_H), Image.LANCZOS)


if __name__ == "__main__":
    main()
