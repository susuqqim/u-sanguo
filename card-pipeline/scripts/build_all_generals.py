#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""
scripts/build_all_generals.py · 《U三国》32 张武将牌 AI 立绘 + 纯矢量卡框 合成与终版打包流水线
==================================================================================================
一条命令完成：
  1) 源图规范化同步：将 `D:\\kk\\u三国\\图` 下 32 张 896×1200 重绘立绘按 `generals.art.json`
     映射到 `assets/ai_generals/<slug>.webp`（不修改原目录，自动处理别名）；
  2) 纯矢量六层总装：调用 `core/general_engine.py` 冻结引擎生成 32 张 750×1050 RGBA 母版与
     32 张 512×512 独立人物头像（落盘 `output/work/gen_ai_final/`）；
  3) 多档游戏资产导出（落盘 `output/dist/generals/`）：
       - png-2x/<slug>.png        (750×1050 RGBA 母版)
       - webp-2x/<slug>.webp      (750×1050 RGBA, q=92, method=6, alpha_quality=100)
       - webp-1x/<slug>.webp      (375×525 RGBA,  q=90, method=6, alpha_quality=100)
       - portraits-webp/<slug>.webp (512×512 RGB, q=90, method=6 选将/回合头像)
       - art-webp/<slug>.webp     (896×1200 RGB 无框高清立绘，供详情/技能特写弹窗使用)
       - generals.assets.json     (完整游戏数值/技能/路径/bytes/sha256 权威清单)
  4) 宽屏高清 QA 验收总览图（≤1480px 宽，中文标注，落盘 `output/dist/generals/qa/`）：
       - qa_gen_01_wei.png / qa_gen_02_shu.png / qa_gen_03_wu.png / qa_gen_04_qun.png
       - qa_gen_05_all32_matrix.png
       - qa_gen_06_all32_portraits.png
  5) 全量硬断言校验（数量 / 势力配比 / 主公数 / 尺寸 / RGBA / 四角透明 / 中心不透明 /
     技能括号完整无断行 / 零文字溢出）。
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import shutil
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Dict, List, Tuple

import numpy as np
from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import core.general_engine as ge  # noqa: E402

CONFIG_ART = ROOT / "config" / "generals.art.json"
AI_DIR = ROOT / "assets" / "ai_generals"
WORK_DIR = ROOT / "output" / "work" / "gen_ai_final"
WORK_CARDS = WORK_DIR / "cards"
WORK_AVATARS = WORK_DIR / "avatars"

DIST_DIR = ROOT / "output" / "dist" / "generals"
PNG2X = DIST_DIR / "png-2x"
WEBP2X = DIST_DIR / "webp-2x"
WEBP1X = DIST_DIR / "webp-1x"
PORTRAITS_WEBP = DIST_DIR / "portraits-webp"
ART_WEBP = DIST_DIR / "art-webp"
QA_DIR = DIST_DIR / "qa"

W2, H2 = 750, 1050
W1, H1 = 375, 525
PORTRAIT_SIZE = 512
FONT_DIR = r"C:\Windows\Fonts"

FACTION_ORDER = [
    ("wei", "魏 · 8将（主公：曹操）", (38, 92, 178)),
    ("shu", "蜀 · 8将（主公：刘备）", (196, 56, 30)),
    ("wu", "吴 · 8将（主公：孙权）", (72, 138, 34)),
    ("qun", "群 · 8将（主公：袁绍）", (84, 90, 98)),
]


def font(size: int, bold: bool = True) -> ImageFont.FreeTypeFont:
    names = ("msyhbd.ttc", "msyh.ttc", "simhei.ttf") if bold else ("msyh.ttc", "simhei.ttf")
    for name in names:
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


def load_art_config() -> dict:
    return json.loads(CONFIG_ART.read_text(encoding="utf-8"))


def get_general_art_cfg(art_config: dict, slug: str) -> dict:
    cfg = dict(art_config.get("defaults", {}))
    ov = art_config.get("overrides", {}).get(slug, {})
    cfg.update(ov)
    return cfg


def ordered_generals() -> List[dict]:
    """按势力（魏→蜀→吴→群）+ 官方编号有序排列 32 名武将。"""
    fac_rank = {k: i for i, (k, _, _) in enumerate(FACTION_ORDER)}

    def serial_num(s: str) -> int:
        m = re.search(r"(\d+)$", s)
        return int(m.group(1)) if m else 999

    return sorted(ge.GENERALS, key=lambda g: (fac_rank[g["faction"]], serial_num(g["serial"])))


# ---------------------------------------------------------------------------
# 1. 源图规范化同步
# ---------------------------------------------------------------------------
def sync_ai_art(art_config: dict) -> Dict[str, str]:
    src_dir = Path(art_config["meta"]["source_dir"])
    aliases = art_config.get("filename_aliases", {})
    exp_w, exp_h = art_config["meta"]["expected_size"]
    AI_DIR.mkdir(parents=True, exist_ok=True)

    mapping_log: Dict[str, str] = {}
    copied = 0
    for g in ordered_generals():
        slug = g["slug"]
        src_name = aliases.get(slug, f"{g['name_cn']}.webp")
        src_path = src_dir / src_name
        dst_path = AI_DIR / f"{slug}.webp"
        assert src_path.is_file(), f"缺少重绘原画: {src_path} (武将: {g['name_cn']} / {slug})"

        # 仅当目标不存在或字节内容变化时复制
        if (not dst_path.is_file()) or (dst_path.stat().st_size != src_path.stat().st_size) or (
            sha256(dst_path) != sha256(src_path)
        ):
            shutil.copy2(src_path, dst_path)
            copied += 1

        with Image.open(dst_path) as im:
            assert im.size == (exp_w, exp_h), f"原画尺寸异常: {dst_path} -> {im.size} != {(exp_w, exp_h)}"
        mapping_log[slug] = src_name

    print(f"[SYNC] 32/32 原画校验通过（本次更新 {copied} 张） -> {AI_DIR}")
    return mapping_log


# ---------------------------------------------------------------------------
# 2. 全量渲染母版 + 头像（含排版硬校验）
# ---------------------------------------------------------------------------
def check_layout_integrity(g_cfg: dict, layout: dict) -> List[str]:
    """检查技能文本是否出现括号断行、行首禁标点或超出技能栏高度，以及铭牌字形是否完整。"""
    issues: List[str] = []
    avail_h = ge.SKILL_BOTTOM - ge.SKILL_TOP
    if layout["total_h"] > avail_h + 1.0:
        issues.append(f"技能总高度 {layout['total_h']:.1f}px 超过可用区 {avail_h:.1f}px")
    for ch in g_cfg["name_cn"]:
        f, _ = ge._char_font(ge.FONT_NAME, 48, ch)
        if f is None:
            issues.append(f"姓名缺字: {ch}")
    for item in layout["items"]:
        for li, line in enumerate(item["lines"]):
            txt = "".join(c for c, _, _ in line)
            if txt and txt[0] in ge.NO_LINE_START:
                issues.append(f"技能[{item['name']}] 第{li + 1}行出现行首禁标点: {txt}")
            for op, cl in (("【", "】"), ("（", "）"), ("(", ")"), ("“", "”")):
                if txt.count(op) != txt.count(cl):
                    issues.append(f"技能[{item['name']}] 第{li + 1}行出现断裂括号 {op}{cl}: {txt}")
    return issues


def render_generals(art_config: dict, only_slugs: set[str] | None = None) -> Dict[str, dict]:
    WORK_CARDS.mkdir(parents=True, exist_ok=True)
    WORK_AVATARS.mkdir(parents=True, exist_ok=True)

    t0 = time.perf_counter()
    records: Dict[str, dict] = {}
    all_issues: List[str] = []

    gens = ordered_generals()
    for idx, g in enumerate(gens, 1):
        slug = g["slug"]
        if only_slugs and slug not in only_slugs:
            continue
        art_cfg = get_general_art_cfg(art_config, slug)
        out_card = WORK_CARDS / f"{slug}.png"
        out_avatar = WORK_AVATARS / f"{slug}.png"

        res = ge.render_ai_general(
            g,
            ai_src=str(AI_DIR / f"{slug}.webp"),
            out_path=str(out_card),
            avatar_path=str(out_avatar),
            avatar_size=PORTRAIT_SIZE,
            art_cfg=art_cfg,
        )
        card = res["card"]
        avatar = res["avatar"]
        layout = res["layout"]

        # 单卡硬校验
        assert card.size == (W2, H2) and card.mode == "RGBA", f"卡面异常: {slug} {card.size} {card.mode}"
        assert avatar.size == (PORTRAIT_SIZE, PORTRAIT_SIZE) and avatar.mode == "RGB", f"头像异常: {slug}"
        corners = [
            card.getpixel((0, 0))[3],
            card.getpixel((W2 - 1, 0))[3],
            card.getpixel((0, H2 - 1))[3],
            card.getpixel((W2 - 1, H2 - 1))[3],
        ]
        assert corners == [0, 0, 0, 0], f"四角未透明: {slug} {corners}"
        center_a = card.getpixel((W2 // 2, H2 // 2))[3]
        assert center_a == 255, f"中心不透明校验失败: {slug} alpha={center_a}"

        issues = check_layout_integrity(g, layout)
        if issues:
            for msg in issues:
                all_issues.append(f"{g['name_cn']}({slug}): {msg}")

        line_cnt = sum(len(it["lines"]) for it in layout["items"])
        records[slug] = {
            "card_path": out_card,
            "avatar_path": out_avatar,
            "layout_size": layout["size"],
            "layout_lines": line_cnt,
            "layout_total_h": round(layout["total_h"], 1),
            "art_cfg": art_cfg,
        }
        flag = " [主公]" if g["is_lord"] else ""
        print(
            f"  [{idx:02d}/32] {g['serial']:9s} {g['name_cn']:4s}{flag:5s} "
            f"| font={layout['size']}px lines={line_cnt} h={layout['total_h']:.0f}/{ge.SKILL_BOTTOM - ge.SKILL_TOP:.0f} "
            f"| scale={art_cfg.get('scale', 1.0):.2f} dx={art_cfg.get('offset_x', 0):+.0f} dy={art_cfg.get('offset_y', 0):+.0f}"
        )

    assert not all_issues, "排版校验发现问题:\n  " + "\n  ".join(all_issues)
    print(f"[RENDER] 完成 {len(records)} 张母版+头像渲染，耗时 {time.perf_counter() - t0:.1f}s，0 排版告警")
    return records


# ---------------------------------------------------------------------------
# 3. 打包导出 dist/generals/ + generals.assets.json
# ---------------------------------------------------------------------------
def export_dist(art_config: dict, mapping_log: Dict[str, str], render_meta: Dict[str, dict]) -> dict:
    t0 = time.perf_counter()
    for d in (PNG2X, WEBP2X, WEBP1X, PORTRAITS_WEBP, ART_WEBP, QA_DIR):
        d.mkdir(parents=True, exist_ok=True)
        for p in d.iterdir():
            if p.is_file():
                p.unlink()

    gens = ordered_generals()

    def job(g: dict):
        slug = g["slug"]
        src_card = WORK_CARDS / f"{slug}.png"
        src_avatar = WORK_AVATARS / f"{slug}.png"
        src_art = AI_DIR / f"{slug}.webp"
        assert src_card.is_file() and src_avatar.is_file() and src_art.is_file()

        png_dst = PNG2X / f"{slug}.png"
        shutil.copy2(src_card, png_dst)

        im = Image.open(png_dst)
        im.load()
        assert (im.size, im.mode) == ((W2, H2), "RGBA")
        im.save(WEBP2X / f"{slug}.webp", "WEBP", quality=92, method=6, alpha_quality=100)
        im.resize((W1, H1), Image.LANCZOS).save(
            WEBP1X / f"{slug}.webp", "WEBP", quality=90, method=6, alpha_quality=100
        )

        av = Image.open(src_avatar)
        av.load()
        assert (av.size, av.mode) == ((PORTRAIT_SIZE, PORTRAIT_SIZE), "RGB")
        av.save(PORTRAITS_WEBP / f"{slug}.webp", "WEBP", quality=90, method=6)

        shutil.copy2(src_art, ART_WEBP / f"{slug}.webp")

    with ThreadPoolExecutor(max_workers=min(12, os.cpu_count() or 4)) as ex:
        list(ex.map(job, gens))

    # 构建权威清单 generals.assets.json
    items = []
    for g in gens:
        slug = g["slug"]
        paths = {
            "png_2x": f"png-2x/{slug}.png",
            "webp_2x": f"webp-2x/{slug}.webp",
            "webp_1x": f"webp-1x/{slug}.webp",
            "portrait_webp": f"portraits-webp/{slug}.webp",
            "art_webp": f"art-webp/{slug}.webp",
        }
        items.append({
            "id": g["id"],
            "slug": slug,
            "serial": g["serial"],
            "page_num": g["page_num"],
            "name_cn": g["name_cn"],
            "title_cn": g["title_cn"],
            "faction": g["faction"],
            "faction_cn": ge.FACTIONS[g["faction"]]["name_cn"],
            "gender": g["gender"],
            "is_lord": bool(g["is_lord"]),
            "skills": g["skills"],
            "art_source_file": mapping_log.get(slug, f"{g['name_cn']}.webp"),
            "art_transform": get_general_art_cfg(art_config, slug),
            "paths": paths,
            "bytes": {
                "png_2x": (DIST_DIR / paths["png_2x"]).stat().st_size,
                "webp_2x": (DIST_DIR / paths["webp_2x"]).stat().st_size,
                "webp_1x": (DIST_DIR / paths["webp_1x"]).stat().st_size,
                "portrait_webp": (DIST_DIR / paths["portrait_webp"]).stat().st_size,
                "art_webp": (DIST_DIR / paths["art_webp"]).stat().st_size,
            },
            "sha256": {
                "png_2x": sha256(DIST_DIR / paths["png_2x"]),
                "art_webp": sha256(DIST_DIR / paths["art_webp"]),
            },
        })

    totals = {
        k: sum(it["bytes"][k] for it in items)
        for k in ("png_2x", "webp_2x", "webp_1x", "portrait_webp", "art_webp")
    }
    manifest_out = {
        "schema_version": "1.0.0",
        "game": "U三国（2024 游卡桌游正版）",
        "asset_type": "generals",
        "canvas_2x": {"width": W2, "height": H2, "outer_r": ge.OUTER_R, "mode": "RGBA"},
        "canvas_1x": {"width": W1, "height": H1, "mode": "RGBA"},
        "portrait_size": {"width": PORTRAIT_SIZE, "height": PORTRAIT_SIZE, "mode": "RGB"},
        "art_size": {"width": 896, "height": 1200, "mode": "RGB"},
        "counts": {
            "total": len(items),
            "lords": sum(1 for it in items if it["is_lord"]),
            "by_faction": {
                fk: sum(1 for it in items if it["faction"] == fk) for fk, _, _ in FACTION_ORDER
            },
        },
        "total_bytes": totals,
        "generals": items,
    }
    (DIST_DIR / "generals.assets.json").write_text(
        json.dumps(manifest_out, ensure_ascii=False, indent=2), encoding="utf-8"
    )
    print(
        f"[DIST] 32 武将全档导出完成 ({time.perf_counter() - t0:.1f}s) | "
        f"png-2x={totals['png_2x']/1048576:.2f}MB, webp-2x={totals['webp_2x']/1048576:.2f}MB, "
        f"webp-1x={totals['webp_1x']/1048576:.2f}MB, portraits={totals['portrait_webp']/1048576:.2f}MB"
    )
    return manifest_out


# ---------------------------------------------------------------------------
# 4. 生成 6 张横向适屏（≤1480px）高清 QA 验收图
# ---------------------------------------------------------------------------
def _paste_card_with_shadow(board: Image.Image, card_rgba: Image.Image, x: int, y: int, w: int, h: int):
    thumb = card_rgba.resize((w, h), Image.LANCZOS)
    # 轻微卡片投影让圆角清晰可见
    sh = Image.new("RGBA", (w + 12, h + 12), (0, 0, 0, 0))
    sh_a = thumb.split()[3].point(lambda v: int(v * 0.22))
    sh.paste((18, 24, 38, 255), (6, 8), sh_a)
    board_rgba = board.convert("RGBA")
    board_rgba.alpha_composite(sh, (x - 4, y - 3))
    board_rgba.alpha_composite(thumb, (x, y))
    board.paste(board_rgba.convert("RGB"))


def build_qa_boards(out_dir: Path) -> List[Path]:
    out_dir.mkdir(parents=True, exist_ok=True)
    gens = ordered_generals()
    saved: List[Path] = []

    # A. 四势力独立高清图（每张 2 行 × 4 列 = 8 张大卡，1480px 宽，清晰可见每个汉字与人物细节）
    for fi, (fk, title, accent) in enumerate(FACTION_ORDER, 1):
        sub = [g for g in gens if g["faction"] == fk]
        W = 1480
        pad, gap_x, gap_y = 20, 20, 18
        header_h = 58
        cw = (W - 2 * pad - 3 * gap_x) // 4   # 345px
        ch = int(round(cw * H2 / W2))         # 483px
        cap_h = 26
        H = header_h + pad + 2 * (ch + cap_h) + gap_y + pad

        board = Image.new("RGB", (W, H), (238, 242, 248))
        d = ImageDraw.Draw(board)
        d.rounded_rectangle((pad, 10, W - pad, 54), radius=10, fill=accent)
        d.text(
            (pad + 16, 20),
            f"《U三国》AI重绘+纯矢量卡框 成品验收 · {title}（750×1050 RGBA · 圆角透明）",
            fill=(255, 255, 255), font=font(19, True),
        )

        for idx, g in enumerate(sub):
            r, c = divmod(idx, 4)
            x = pad + c * (cw + gap_x)
            y = header_h + pad + r * (ch + cap_h + gap_y)
            card = Image.open(WORK_CARDS / f"{g['slug']}.png").convert("RGBA")
            _paste_card_with_shadow(board, card, x, y, cw, ch)
            d = ImageDraw.Draw(board)
            tag = " ★主公金框" if g["is_lord"] else ""
            lbl = f"{g['name_cn']} · {g['title_cn']}{tag}"
            d.text((x + 4, y + ch + 5), lbl, fill=(32, 38, 50), font=font(14, True))

        p = out_dir / f"qa_gen_{fi:02d}_{fk}.png"
        board.save(p)
        saved.append(p)

    # B. 全套 32 武将一屏总览矩阵（4 行 × 8 列，每行一个势力，1480px 宽）
    W = 1480
    pad, gap_x, gap_y = 16, 10, 14
    header_h = 54
    cw = (W - 2 * pad - 7 * gap_x) // 8       # 172px
    ch = int(round(cw * H2 / W2))             # 241px
    cap_h = 20
    H = header_h + pad + 4 * (ch + cap_h) + 3 * gap_y + pad
    board = Image.new("RGB", (W, H), (236, 240, 247))
    d = ImageDraw.Draw(board)
    d.rounded_rectangle((pad, 10, W - pad, 48), radius=9, fill=(24, 30, 42))
    d.text(
        (pad + 14, 18),
        "《U三国》32 武将牌全套终版总览矩阵（按 魏 / 蜀 / 吴 / 群 四行排列 · 全量 AI 重绘 + 纯矢量卡框）",
        fill=(255, 255, 255), font=font(18, True),
    )
    for fi, (fk, _, accent) in enumerate(FACTION_ORDER):
        sub = [g for g in gens if g["faction"] == fk]
        for ci, g in enumerate(sub):
            x = pad + ci * (cw + gap_x)
            y = header_h + pad + fi * (ch + cap_h + gap_y)
            card = Image.open(WORK_CARDS / f"{g['slug']}.png").convert("RGBA")
            _paste_card_with_shadow(board, card, x, y, cw, ch)
            d = ImageDraw.Draw(board)
            star = "★" if g["is_lord"] else ""
            d.text((x + 2, y + ch + 3), f"{star}{g['name_cn']} · {g['title_cn']}",
                   fill=accent, font=font(12, True))
    p_mat = out_dir / "qa_gen_05_all32_matrix.png"
    board.save(p_mat)
    saved.append(p_mat)

    # C. 32 武将独立头像（512×512）一屏全览图（4 行 × 8 列）
    W = 1480
    pad, gap_x, gap_y = 16, 12, 14
    header_h = 54
    aw = (W - 2 * pad - 7 * gap_x) // 8       # 170px
    cap_h = 22
    H = header_h + pad + 4 * (aw + cap_h) + 3 * gap_y + pad
    board = Image.new("RGB", (W, H), (26, 30, 38))
    d = ImageDraw.Draw(board)
    d.rounded_rectangle((pad, 10, W - pad, 48), radius=9, fill=(44, 52, 68))
    d.text(
        (pad + 14, 18),
        "《U三国》32 武将独立游戏头像全览（512×512 portraits-webp · 供选将/回合头像/气泡使用）",
        fill=(255, 255, 255), font=font(18, True),
    )
    for fi, (fk, _, accent) in enumerate(FACTION_ORDER):
        sub = [g for g in gens if g["faction"] == fk]
        for ci, g in enumerate(sub):
            x = pad + ci * (aw + gap_x)
            y = header_h + pad + fi * (aw + cap_h + gap_y)
            av = Image.open(WORK_AVATARS / f"{g['slug']}.png").convert("RGB").resize((aw, aw), Image.LANCZOS)
            board.paste(av, (x, y))
            d.rectangle((x, y, x + aw - 1, y + aw - 1), outline=accent, width=3)
            star = "★ " if g["is_lord"] else ""
            d.text((x + 2, y + aw + 4), f"{star}{g['name_cn']} ({g['slug']})",
                   fill=(232, 236, 244), font=font(12, True))
    p_av = out_dir / "qa_gen_06_all32_portraits.png"
    board.save(p_av)
    saved.append(p_av)

    print(f"[QA] 生成 {len(saved)} 张验收总览图 -> {out_dir}")
    return saved


# ---------------------------------------------------------------------------
# 5. 全量终验硬校验
# ---------------------------------------------------------------------------
def verify_dist():
    assert (DIST_DIR / "generals.assets.json").is_file()
    data = json.loads((DIST_DIR / "generals.assets.json").read_text(encoding="utf-8"))
    assert data["counts"]["total"] == 32
    assert data["counts"]["lords"] == 4
    assert all(v == 8 for v in data["counts"]["by_faction"].values())

    for folder, exp_count, ext in (
        (PNG2X, 32, ".png"),
        (WEBP2X, 32, ".webp"),
        (WEBP1X, 32, ".webp"),
        (PORTRAITS_WEBP, 32, ".webp"),
        (ART_WEBP, 32, ".webp"),
    ):
        files = [p for p in folder.iterdir() if p.is_file() and p.suffix == ext]
        assert len(files) == exp_count, f"{folder} 数量异常: {len(files)} != {exp_count}"

    # 逐一解码检查 webp-2x / webp-1x / portraits 规格
    for it in data["generals"]:
        with Image.open(DIST_DIR / it["paths"]["webp_2x"]) as im:
            assert (im.size, im.mode) == ((W2, H2), "RGBA")
        with Image.open(DIST_DIR / it["paths"]["webp_1x"]) as im:
            assert (im.size, im.mode) == ((W1, H1), "RGBA")
        with Image.open(DIST_DIR / it["paths"]["portrait_webp"]) as im:
            assert im.size == (PORTRAIT_SIZE, PORTRAIT_SIZE)

    print("[VERIFY] ALL CHECKS PASSED: 32/32 武将牌（png-2x / webp-2x / webp-1x / portraits / art / JSON）100% 合规！")


def main():
    parser = argparse.ArgumentParser(description="《U三国》32 武将牌合成与终版打包流水线")
    parser.add_argument("--no-sync", action="store_true", help="跳过从 D:\\kk\\u三国\\图 同步，直接使用 assets/ai_generals")
    parser.add_argument("--only", type=str, default="", help="仅重渲指定 slug（逗号分隔），用于快速微调")
    parser.add_argument("--skip-dist", action="store_true", help="仅渲染 work/ 与 QA 图，不导出 dist/generals")
    args = parser.parse_args()

    art_config = load_art_config()
    mapping_log: Dict[str, str] = {}
    if not args.no_sync:
        mapping_log = sync_ai_art(art_config)

    only_slugs = {s.strip() for s in args.only.split(",") if s.strip()} or None
    render_meta = render_generals(art_config, only_slugs=only_slugs)

    if only_slugs or args.skip_dist:
        build_qa_boards(WORK_DIR / "qa")
    else:
        export_dist(art_config, mapping_log, render_meta)
        build_qa_boards(QA_DIR)
        verify_dist()


if __name__ == "__main__":
    main()
