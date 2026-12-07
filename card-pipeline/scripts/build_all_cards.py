#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""
build_all_cards.py · Wave 1.2 终版打包与完整性验收
==================================================
一次性完成：
  1) png-2x / webp-2x / webp-1x 三档导出（64 张）；
  2) cards.assets.json 游戏引擎资产清单（含 sha256 / bytes / 牌库用量）；
  3) dist/qa/ 四张宽屏验收总览图（中文标注，≤1480 宽一屏可览）；
  4) 全量硬校验（数量 / 尺寸 / 模式 / 透明角 / 中心不透明 / 牌库总数）。

输入严格采集：
  * 52 单色：work/mono_elem_a|mono_elem_b|mono_basic|mono_trick4；
  * 7 黑底：work/wild_sharp_fix（外科精修终版，禁止回退 wild_id_back 旧版）；
  * 4 身份 + 1 牌背：work/wild_id_back。
"""

from __future__ import annotations

import hashlib
import json
import os
import shutil
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from core.sharp_ops import load_mono_native  # noqa: E402

WORK = ROOT / "output" / "work"
DIST = ROOT / "output" / "dist"
PNG2X, WEBP2X, WEBP1X, QADIR = DIST / "png-2x", DIST / "webp-2x", DIST / "webp-1x", DIST / "qa"
MANIFEST = json.loads((ROOT / "config" / "cards.manifest.json").read_text(encoding="utf-8"))

W2, H2 = 750, 1050
W1, H1 = 375, 525
COLOR_CN = {"yellow": "黄", "red": "红", "blue": "蓝", "green": "绿"}
CAMP = {"zhugong": "暖色方", "zhongchen": "暖色方", "fanzei": "冷色方", "neijian": "冷色方"}
FONT_DIR = r"C:\Windows\Fonts"


def font(size: int, bold: bool = True) -> ImageFont.FreeTypeFont:
    for name in (("msyhbd.ttc", "msyh.ttc", "simhei.ttf") if bold else ("msyh.ttc", "simhei.ttf")):
        p = os.path.join(FONT_DIR, name)
        if os.path.exists(p):
            try:
                return ImageFont.truetype(p, size)
            except OSError:
                pass
    return ImageFont.load_default()


def sha256(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


# ---------------------------------------------------------------------------
# 1. 资产注册表（权威来源映射）
# ---------------------------------------------------------------------------
def build_registry() -> list[dict]:
    items: list[dict] = []

    for m in MANIFEST["monochrome"]:
        for color in m["colors"]:
            src = WORK / m["group"] / f"{m['slug']}_{color}.png"
            assert src.is_file(), f"缺少单色母版: {src}"
            items.append({
                "id": f"{m['slug']}_{color}", "slug": m["slug"], "name_cn": m["name_cn"],
                "type": "monochrome", "color": color, "deck_count": m["count_per_color"],
                "src": src, "page_num": m["page_num"], "rotate_ccw": m["rotate_ccw"],
            })

    for w in MANIFEST["wild"]:
        src = WORK / "wild_sharp_fix" / f"{w['slug']}_wild.png"
        assert src.is_file(), f"缺少黑底精修终版: {src}"
        assert src.parent.name == "wild_sharp_fix", "黑底必须取自 wild_sharp_fix"
        items.append({
            "id": f"{w['slug']}_wild", "slug": w["slug"], "name_cn": w["name_cn"],
            "type": "wild", "color": "wild", "deck_count": w["count"],
            "src": src, "page_num": w["page_num"], "rotate_ccw": 0,
        })

    identities = []
    for ident in MANIFEST["identity"]:
        src = WORK / "wild_id_back" / f"{ident['id']}.png"
        assert src.is_file(), f"缺少身份牌: {src}"
        identities.append({
            "id": ident["id"], "slug": ident["slug"], "name_cn": ident["name_cn"],
            "camp": CAMP[ident["slug"]], "src": src,
        })

    back_src = WORK / "wild_id_back" / "card_back.png"
    assert back_src.is_file(), f"缺少牌背: {back_src}"
    card_back = {"id": "card_back", "name_cn": "统一牌背", "src": back_src}

    assert len(items) == 59 and len(identities) == 4
    return items, identities, card_back


# ---------------------------------------------------------------------------
# 2. 三档导出
# ---------------------------------------------------------------------------
def export_all(hands, identities, back):
    for d in (PNG2X, WEBP2X, WEBP1X, QADIR):
        d.mkdir(parents=True, exist_ok=True)
        for p in d.iterdir():
            if p.is_file():
                p.unlink()

    assets = hands + identities + [back]

    def job(a):
        src = a["src"]
        stem = src.stem
        png_dst = PNG2X / src.name
        shutil.copy2(src, png_dst)  # 母版字节级复制
        im = Image.open(png_dst)
        im.load()
        assert (im.size, im.mode) == ((W2, H2), "RGBA"), f"母版异常: {png_dst} {im.size} {im.mode}"
        im.save(WEBP2X / f"{stem}.webp", "WEBP", quality=92, method=6, alpha_quality=100)
        im.resize((W1, H1), Image.LANCZOS).save(
            WEBP1X / f"{stem}.webp", "WEBP", quality=90, method=6, alpha_quality=100)

    # WebP method=6 单张约 5s，按 CPU 并行（I/O + C 编码均释放 GIL）
    with ThreadPoolExecutor(max_workers=min(12, os.cpu_count() or 4)) as ex:
        list(ex.map(job, assets))


# ---------------------------------------------------------------------------
# 3. cards.assets.json
# ---------------------------------------------------------------------------
def build_manifest_json(hands, identities, back):
    def paths(stem):
        return {"png_2x": f"png-2x/{stem}.png", "webp_2x": f"webp-2x/{stem}.webp",
                "webp_1x": f"webp-1x/{stem}.webp"}

    def entry(a):
        p = paths(a["src"].stem)
        return {
            "paths": p,
            "bytes_png_2x": (DIST / p["png_2x"]).stat().st_size,
            "bytes_webp_2x": (DIST / p["webp_2x"]).stat().st_size,
            "bytes_webp_1x": (DIST / p["webp_1x"]).stat().st_size,
            "sha256": sha256(DIST / p["png_2x"]),
        }

    hand_cards = []
    for h in hands:
        hand_cards.append({
            "id": h["id"], "slug": h["slug"], "name_cn": h["name_cn"], "type": h["type"],
            "color": h["color"], "color_cn": COLOR_CN.get(h["color"], "多色"),
            "deck_count": h["deck_count"],
            "width": W2, "height": H2, **entry(h),
        })

    id_cards = [{
        "id": i["id"], "slug": i["slug"], "name_cn": i["name_cn"], "camp": i["camp"],
        "width": W2, "height": H2, **entry(i),
    } for i in identities]

    back_card = {
        "id": "card_back", "name_cn": back["name_cn"], "width": W2, "height": H2,
        **entry(back),
    }

    def dir_bytes(d: Path) -> int:
        return sum(p.stat().st_size for p in d.iterdir() if p.is_file())

    def size_obj(n: int) -> dict:
        return {"bytes": n, "kb": round(n / 1024, 1), "mb": round(n / 1024 / 1024, 2)}

    sizes = {"png_2x": size_obj(dir_bytes(PNG2X)), "webp_2x": size_obj(dir_bytes(WEBP2X)),
             "webp_1x": size_obj(dir_bytes(WEBP1X))}
    sizes["all_formats"] = size_obj(sum(v["bytes"] for v in sizes.values()))

    doc = {
        "meta": {
            "title": "《U三国》数字资产量产线 · 游戏就绪资产清单",
            "version": "1.2.0",
            "task_key": "u3k:dist-cards",
            "generated_at": time.strftime("%Y-%m-%d %H:%M:%S"),
            "canvas_2x": [W2, H2], "canvas_1x": [W1, H1],
            "format": {"png_2x": "PNG RGBA lossless", "webp_2x": "WebP RGBA q=92 method=6",
                       "webp_1x": "WebP RGBA q=90 method=6, LANCZOS downscale"},
            "sha256_of": "png-2x 母版字节",
            "naming_rule": {
                "monochrome_face": "{slug}_{color}.png", "wild_face": "{slug}_wild.png",
                "identity_face": "identity_{slug}.png", "card_back": "card_back.png",
            },
            "source_masters": {
                "monochrome": "output/work/mono_elem_a|mono_elem_b|mono_basic|mono_trick4",
                "wild": "output/work/wild_sharp_fix (外科精修终版)",
                "identity_and_back": "output/work/wild_id_back",
            },
            "paths_base": "output/dist/",
        },
        "stats": {
            "total_unique_assets": len(hand_cards) + len(id_cards) + 1,
            "unique_hand_faces": len(hand_cards),
            "hand_deck_total": sum(c["deck_count"] for c in hand_cards),
            "monochrome_deck_total": sum(c["deck_count"] for c in hand_cards if c["type"] == "monochrome"),
            "wild_deck_total": sum(c["deck_count"] for c in hand_cards if c["type"] == "wild"),
            "unique_monochrome_faces": sum(1 for c in hand_cards if c["type"] == "monochrome"),
            "unique_wild_faces": sum(1 for c in hand_cards if c["type"] == "wild"),
            "identity_count": len(id_cards),
            "card_back_count": 1,
            "sizes": sizes,
        },
        "hand_cards": hand_cards,
        "identities": id_cards,
        "card_back": back_card,
    }
    (DIST / "cards.assets.json").write_text(
        json.dumps(doc, ensure_ascii=False, indent=2), encoding="utf-8")
    return doc


# ---------------------------------------------------------------------------
# 4. 全量硬校验
# ---------------------------------------------------------------------------
def validate(doc):
    expected_png = {c["paths"]["png_2x"].split("/")[-1] for c in doc["hand_cards"]}
    expected_png |= {c["paths"]["png_2x"].split("/")[-1] for c in doc["identities"]}
    expected_png |= {doc["card_back"]["paths"]["png_2x"].split("/")[-1]}
    assert len(expected_png) == 64

    for d in (PNG2X, WEBP2X, WEBP1X):
        files = sorted(p.name for p in d.iterdir() if p.is_file())
        assert len(files) == 64, f"{d.name} 文件数 {len(files)} != 64"
    assert {p.name for p in PNG2X.glob("*.png")} == expected_png
    stems_w2 = {p.stem for p in WEBP2X.glob("*.webp")}
    stems_w1 = {p.stem for p in WEBP1X.glob("*.webp")}
    assert stems_w2 == stems_w1 == {n.rsplit(".", 1)[0] for n in expected_png}

    for d in (PNG2X, WEBP2X):
        for p in sorted(d.iterdir()):
            im = Image.open(p)
            im.load()
            assert im.size == (W2, H2), f"{p.name} 尺寸 {im.size}"
            assert im.mode == "RGBA", f"{p.name} 模式 {im.mode}"
            assert all(im.getpixel(xy)[3] == 0 for xy in ((0, 0), (W2 - 1, 0), (0, H2 - 1), (W2 - 1, H2 - 1))), \
                f"{p.name} 四角非透明"
            assert im.getpixel((W2 // 2, H2 // 2))[3] == 255, f"{p.name} 中心非不透明"

    for p in sorted(WEBP1X.iterdir()):
        im = Image.open(p)
        assert im.size == (W1, H1), f"{p.name} 尺寸 {im.size}"
        assert im.mode == "RGBA", f"{p.name} 模式 {im.mode}"

    st = doc["stats"]
    assert sum(c["deck_count"] for c in doc["hand_cards"]) == 108
    assert len(doc["hand_cards"]) == 59 and len(doc["identities"]) == 4
    assert st["hand_deck_total"] == 108 and st["monochrome_deck_total"] == 92
    assert st["wild_deck_total"] == 16 and st["total_unique_assets"] == 64
    assert st["card_back_count"] == 1 and st["identity_count"] == 4
    assert len({c["sha256"] for c in doc["hand_cards"]}) == 59, "手牌 sha256 存在重复"


# ---------------------------------------------------------------------------
# 5. 宽屏 QA 总览图
# ---------------------------------------------------------------------------
def fit_card(im_or_path, w, h):
    """等比完整装入 w×h 白底单元（不裁切、透明角自然透白）。"""
    im = im_or_path if isinstance(im_or_path, Image.Image) else Image.open(im_or_path)
    im = im.convert("RGBA")
    scale = min(w / im.width, h / im.height)
    nw, nh = max(1, int(round(im.width * scale))), max(1, int(round(im.height * scale)))
    im = im.resize((nw, nh), Image.LANCZOS)
    cell = Image.new("RGB", (w, h), (255, 255, 255))
    cell.paste(im, ((w - nw) // 2, (h - nh) // 2), im)
    return cell


def paste_card(board, im, x, y, w, h, radius=6):
    d = ImageDraw.Draw(board)
    d.rounded_rectangle((x - 2, y - 2, x + w + 1, y + h + 1), radius=radius,
                        fill=(255, 255, 255), outline=(203, 213, 225), width=1)
    board.paste(fit_card(im, w, h), (x, y))


def new_board(w, h, title, subtitle):
    board = Image.new("RGB", (w, h), (235, 239, 245))
    d = ImageDraw.Draw(board)
    d.rounded_rectangle((1, 1, w - 2, h - 2), radius=14, outline=(203, 213, 225), width=2)
    d.rounded_rectangle((16, 12, w - 16, 78), radius=10, fill=(24, 28, 38))
    d.text((32, 18), title, fill=(255, 255, 255), font=font(20))
    d.text((33, 48), subtitle, fill=(203, 213, 225), font=font(12, False))
    return board, d


def qa_01_mono_compare(hands):
    """13 种单色：上排实拍原图 / 下排明黄精修成品，13 列一屏。"""
    types = MANIFEST["monochrome"]
    M, RL, CW, CH, GAP = 20, 64, 96, 134, 10
    head, x0 = 84, 20 + 64
    names_y = 100 + CH + 5
    y2 = names_y + 18 + 5
    bw = x0 + 13 * CW + 12 * GAP + M
    bh = y2 + CH + M
    board, d = new_board(bw, bh, "QA-01｜13 种单色手牌：实拍原图 vs 明黄精修成品",
                         "上排＝扫描实拍原图（原生分辨率还原），下排＝明黄精修成品 750×1050 RGBA；同一列即同一牌种")

    for label, y, accent in (("实拍\n原图", 100, (71, 85, 105)), ("明黄\n精修", y2, (185, 110, 20))):
        d.rounded_rectangle((M, y, M + 56, y + CH), radius=8, fill=accent)
        d.text((M + 28, y + CH // 2 - 18), label.split("\n")[0], fill="white", font=font(13), anchor="mm")
        d.text((M + 28, y + CH // 2 + 12), label.split("\n")[1], fill="white", font=font(13), anchor="mm")

    for i, m in enumerate(types):
        x = x0 + i * (CW + GAP)
        orig = load_mono_native(m["page_num"], m["rotate_ccw"])
        refined = WORK / m["group"] / f"{m['slug']}_yellow.png"
        paste_card(board, orig, x, 100, CW, CH)
        paste_card(board, refined, x, y2, CW, CH)
        d.text((x + CW // 2, names_y + 9), m["name_cn"], fill=(15, 23, 42),
               font=font(11), anchor="mm")
        d.line((x + 8, names_y + 18, x + CW - 8, names_y + 18), fill=(203, 213, 225), width=1)

    board.save(QADIR / "qa_01_mono13_compare.png")
    return board


def qa_02_wild_id_back(hands, identities, back):
    """7 黑底 + 4 身份 + 1 牌背：2 行 × 6 列。"""
    wilds = [h for h in hands if h["type"] == "wild"]
    cells = ([("黑底·" + h["name_cn"], h["src"], "黑底精修终版", (30, 41, 59)) for h in wilds]
             + [("身份·" + i["name_cn"], i["src"], i["camp"], (122, 84, 40)) for i in identities]
             + [("牌背·统一牌背", back["src"], "统一牌背", (8, 118, 145))])
    assert len(cells) == 12

    M, GAP, CW, CH, LAB = 20, 14, 200, 280, 26
    bw = M + 6 * CW + 5 * GAP + M
    bh = 96 + 2 * (LAB + CH) + GAP + M
    board, d = new_board(bw, bh, "QA-02｜7 张黑底手牌（精修终版）+ 4 张身份牌 + 统一牌背",
                         "全部为 750×1050 RGBA 成品；黑底系列取自 wild_sharp_fix 外科精修终版，身份牌含暖/冷色阵营")

    for idx, (label, src, note, accent) in enumerate(cells):
        r, c = divmod(idx, 6)
        x = M + c * (CW + GAP)
        y = 96 + r * (LAB + CH + GAP)
        d.rounded_rectangle((x, y, x + CW, y + LAB), radius=6, fill=accent)
        d.text((x + 10, y + 5), label, fill="white", font=font(12))
        paste_card(board, src, x + 4, y + LAB, CW - 8, CH)

    board.save(QADIR / "qa_02_wild7_id4_back.png")
    return board


def qa_03_all_matrix(hands):
    """52 单色矩阵（13×4）+ 底部 7 黑底，全 59 面一屏。"""
    M, CW, CH, GAP = 20, 78, 109, 8
    matrix_w = 13 * CW + 12 * GAP
    bw = matrix_w + 2 * M
    sec_a, y_a = 88, 112
    y_end_a = y_a + 4 * (CH + 20) + 3 * 6
    sec_b, y_b = y_end_a + 8, y_end_a + 34
    CH2, CW2, GAP2 = 150, 107, 12
    bh = y_b + CH2 + 24 + M
    board, d = new_board(bw, bh, "QA-03｜全副 59 张独特手牌矩阵（牌库 108 张 · 完整卡面）",
                         "上部 13 种单色 × 4 色 = 52 面（每色 23 张 → 92 张）；底部 7 张黑底多色 16 张；合计 108 张")

    d.text((M, sec_a), "A｜13 种单色手牌 × 4 色 = 52 张独特牌面（黄/红/蓝/绿）",
           fill=(30, 41, 59), font=font(13))
    d.text((bw - M, sec_a + 1), "单色牌库 92 张", fill=(100, 116, 139), font=font(11), anchor="ra")

    for ci, m in enumerate(MANIFEST["monochrome"]):
        x = M + ci * (CW + GAP)
        for ri, color in enumerate(m["colors"]):
            y = y_a + ri * (CH + 20 + 6)
            src = WORK / m["group"] / f"{m['slug']}_{color}.png"
            paste_card(board, src, x, y, CW, CH)
            d.text((x + CW // 2, y + CH + 9), f"{m['name_cn']}·{COLOR_CN[color]}",
                   fill=(51, 65, 85), font=font(10), anchor="mm")

    d.text((M, sec_b), "B｜7 张黑底多色手牌（外科精修终版）· 牌库 16 张",
           fill=(30, 41, 59), font=font(13))
    d.text((bw - M, sec_b + 1), "59 面 / 108 张", fill=(100, 116, 139), font=font(11), anchor="ra")

    wilds = [h for h in hands if h["type"] == "wild"]
    total_w = len(wilds) * CW2 + (len(wilds) - 1) * GAP2
    xw = (bw - total_w) // 2
    for i, h in enumerate(wilds):
        x = xw + i * (CW2 + GAP2)
        paste_card(board, h["src"], x, y_b, CW2, CH2)
        d.text((x + CW2 // 2, y_b + CH2 + 12), h["name_cn"], fill=(15, 23, 42),
               font=font(11), anchor="mm")

    board.save(QADIR / "qa_03_all59_hand_matrix.png")
    return board


def build_qa(hands, identities, back):
    qa_01 = qa_01_mono_compare(hands)
    qa_02 = qa_02_wild_id_back(hands, identities, back)
    qa_03 = qa_03_all_matrix(hands)
    shutil.copy2(WORK / "wild_sharp_fix" / "qa_wild_4fixes_zoom.png",
                 QADIR / "qa_04_wild_4fixes_zoom.png")

    for name, im in (("qa_01", qa_01), ("qa_02", qa_02), ("qa_03", qa_03)):
        assert im.width <= 1480, f"{name} 宽 {im.width} > 1480"
        assert im.height <= 920, f"{name} 高 {im.height} > 920"
    return {"qa_01": qa_01.size, "qa_02": qa_02.size, "qa_03": qa_03.size}


# ---------------------------------------------------------------------------
def main():
    t0 = time.perf_counter()
    print("== Wave 1.2 打包开始 ==")
    hands, identities, back = build_registry()
    export_all(hands, identities, back)
    doc = build_manifest_json(hands, identities, back)
    validate(doc)
    qa_sizes = build_qa(hands, identities, back)

    st = doc["stats"]
    print("\n== 验收结果 ==")
    print(f"独特资产 {st['total_unique_assets']} | 手牌面 {st['unique_hand_faces']} "
          f"(单色 {st['unique_monochrome_faces']} + 黑底 {st['unique_wild_faces']})")
    print(f"牌库总量 {st['hand_deck_total']} = 单色 {st['monochrome_deck_total']} + 黑底 {st['wild_deck_total']}")
    print(f"身份牌 {st['identity_count']} | 牌背 {st['card_back_count']}")
    for k, v in st["sizes"].items():
        print(f"  {k:12s} {v['mb']:7.2f} MB ({v['bytes']} B)")
    print(f"QA 图: qa_01 {qa_sizes['qa_01']} | qa_02 {qa_sizes['qa_02']} | qa_03 {qa_sizes['qa_03']}")
    print(f"耗时 {time.perf_counter() - t0:.1f}s")
    print(f"输出目录: {DIST}")


if __name__ == "__main__":
    main()
