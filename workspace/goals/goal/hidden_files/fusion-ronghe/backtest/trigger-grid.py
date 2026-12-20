#!/usr/bin/env python3
"""触发器四条硬规则网格回放 — 只出报告与推荐档位，不自动采纳（2026-12-06 用户定版）。

用法：python3 trigger-grid.py <state.json 路径> <weekly.json 路径> [run_id] [--dry-run]
- state.json：exportChecks 的工具输出原文（与 weekly-backtest.py 同一份）。
- weekly.json：同轮 weekly-backtest.py 的输出（per_check 带 y 与 status），
  本脚本不重拉 K 线、不重算胜负，直接复用它的已分胜负结论。
- 干跑：加 --dry-run，输出 dryrun-trigger-grid-<RUN_ID>.json/.md。

回放口径（离线、只评已触发的信号）：
- 每条已分胜负判定取三项触发量度：moveAtr（波段幅度，ATR 倍数）、确认根数
  （极值后未创新高/低的已收盘 K 线根数，从信号监控拐点因子 note 文本
  「其后 N 根」按推荐方向解析）、volRatio（确认根量比）。
- 候选档位：ATR 倍数 0.6/0.8/1.0 × 确认根数 2/3 × 量比 0.8/1.0，共 12 组；
  基线为当前线上档位 (0.8, 2, 1.0)。某档位下信号“会触发”当且仅当三项
  全部达标；胜率 = 触发信号中保本（y=0）占比。
- 推荐档位：触发数 ≥10 的档位中保本率最高者；并列时取离基线最近者。
  推荐只是报告结论，采纳须用户点头，本脚本不写任何线上阈值。

已知局限（写进报告，不藏着）：
- 只能看到已经触发的信号：没触发的信号不在样本里，网格量不到漏报
  （false negative），只能量“收紧档位会滤掉多少已触发信号、其中多少是输家”。
- 当前样本只有 12-04→12-06 两天、全是暴跌市，调出来的档位也只适合这一种行情。
- 本轮样本里量比最低 1.03，量比 0.8 与 1.0 两档在样本上完全没有区分度。
- 确认根数靠解析因子 note 文本，解析失败的记录排除在网格外并计数。
"""
import json, os, re, sys, datetime

OUT_DIR = "/home/hatch/workspace/goals/goal/hidden_files/fusion-ronghe/backtest"
BJ = datetime.timezone(datetime.timedelta(hours=8))

ATR_MULTS = (0.6, 0.8, 1.0)
CONFIRM_BARS = (2, 3)
VOL_RATIOS = (0.8, 1.0)
BASELINE = (0.8, 2, 1.0)
MIN_FIRED = 10

def confirm_bars(ana, rec):
    """从信号监控拐点因子 note 文本解析推荐方向的「其后 N 根」确认根数。"""
    for f in ana[rec].get("factors", []):
        if "拐点" in f["name"]:
            note = f.get("note") or ""
            marker = "做多方向" if rec == "long" else "做空方向"
            i = note.find(marker)
            seg = note[i:] if i >= 0 else note
            m = re.search(r"其后\s*(\d+)\s*根", seg)
            if m:
                return int(m.group(1))
    return None

def main():
    if len(sys.argv) < 3:
        print("用法：trigger-grid.py <state.json 路径> <weekly.json 路径> [run_id] [--dry-run]")
        sys.exit(2)
    run_id = (sys.argv[3] if len(sys.argv) > 3 and not sys.argv[3].startswith("--")
              else datetime.datetime.now(BJ).strftime("%Y-%m-%d"))
    dry_run = "--dry-run" in sys.argv

    raw_state = json.load(open(sys.argv[1]))
    data = raw_state.get("data", raw_state)
    checks = {c["id"]: c for c in data.get("checks", [])}
    weekly = json.load(open(sys.argv[2]))
    resolved = [p for p in weekly.get("per_check", []) if p.get("status") == "resolved"]

    rows = []
    excluded = []
    for p in resolved:
        c = checks.get(p["id"])
        if not c or not c.get("anaJson"):
            excluded.append((p["id"], "无判定记录或无 anaJson"))
            continue
        try:
            a = json.loads(c["anaJson"])
        except (TypeError, ValueError):
            excluded.append((p["id"], "anaJson 解析失败"))
            continue
        rec = a.get("recommended")
        if rec not in ("long", "short"):
            excluded.append((p["id"], "无推荐方向"))
            continue
        mv, vr = c.get("moveAtr"), c.get("volRatio")
        bars = confirm_bars(a, rec)
        if mv is None or vr is None or bars is None:
            excluded.append((p["id"], f"缺触发量度 moveAtr={mv} volRatio={vr} 确认根数={bars}"))
            continue
        rows.append({"id": p["id"], "symbol": p["symbol"], "y": p["y"],
                     "moveAtr": float(mv), "volRatio": float(vr), "bars": bars})
    print(f"已分胜负 {len(resolved)} 条，可回放 {len(rows)} 条，排除 {len(excluded)} 条")
    for eid, why in excluded:
        print(f"  [排除] {eid}：{why}")
    if rows:
        print(f"量度范围：moveAtr {min(r['moveAtr'] for r in rows):.2f}–{max(r['moveAtr'] for r in rows):.2f}；"
              f"volRatio {min(r['volRatio'] for r in rows):.2f}–{max(r['volRatio'] for r in rows):.2f}；"
              f"确认根数 {min(r['bars'] for r in rows)}–{max(r['bars'] for r in rows)} 根")

    grid = []
    for atr in ATR_MULTS:
        for bars in CONFIRM_BARS:
            for vol in VOL_RATIOS:
                fired = [r for r in rows
                         if r["moveAtr"] >= atr and r["bars"] >= bars and r["volRatio"] >= vol]
                n = len(fired)
                wins = sum(1 for r in fired if r["y"] == 0)
                losses = n - wins
                filtered_losers = sum(1 for r in rows if r["y"] == 1 and r not in fired)
                filtered_winners = sum(1 for r in rows if r["y"] == 0 and r not in fired)
                grid.append({
                    "atr": atr, "bars": bars, "vol": vol,
                    "baseline": (atr, bars, vol) == BASELINE,
                    "fired": n,
                    "breakeven_rate": (wins / n) if n else None,
                    "stop_rate": (losses / n) if n else None,
                    "wins": wins, "losses": losses,
                    "filtered_losers": filtered_losers,
                    "filtered_winners": filtered_winners,
                })

    base = next(g for g in grid if g["baseline"])
    # 推荐：触发数 ≥10 中保本率最高；并列取离基线最近（改动档位数最少）
    def dist(g):
        return (g["atr"] != BASELINE[0]) + (g["bars"] != BASELINE[1]) + (g["vol"] != BASELINE[2])
    eligible = [g for g in grid if g["fired"] >= MIN_FIRED and g["breakeven_rate"] is not None]
    rec = None
    if eligible:
        best_rate = max(g["breakeven_rate"] for g in eligible)
        rec = min([g for g in eligible if g["breakeven_rate"] == best_rate], key=dist)
    rec_note = ("无推荐：没有档位同时满足触发数 ≥10 与保本率可比" if rec is None else
                (f"推荐档位 ATR {rec['atr']} / 确认 {rec['bars']} 根 / 量比 {rec['vol']}："
                 f"触发 {rec['fired']} 条，保本率 {rec['breakeven_rate']*100:.0f}%"
                 f"（基线 {base['breakeven_rate']*100:.0f}%），"
                 f"滤掉输家 {rec['filtered_losers']} 条、误滤赢家 {rec['filtered_winners']} 条。"
                 f"只报告不自动采纳，采纳须用户点头。"))

    out = {
        "run": f"{'dryrun' if dry_run else 'trigger-grid'} {run_id}",
        "dry_run": dry_run,
        "coverage": {"resolved": len(resolved), "replayed": len(rows),
                     "excluded": len(excluded)},
        "baseline": BASELINE,
        "baseline_row": base,
        "grid": grid,
        "recommendation": rec_note,
        "limitations": [
            "只能看到已触发的信号，量不到漏报（false negative）。",
            f"可回放 {len(rows)} 条、排除 {len(excluded)} 条（缺确认根数等触发量度）；"
            "贝叶斯 v1 后记录普遍缺确认根数，网格结论主要来自旧触发器样本，"
            "不代表当前后验触发器。",
        ],
    }
    os.makedirs(OUT_DIR, exist_ok=True)
    stem = f"{'dryrun-trigger-grid' if dry_run else 'trigger-grid'}-{run_id}"
    with open(f"{OUT_DIR}/{stem}.json", "w") as f:
        json.dump(out, f, ensure_ascii=False, indent=2)

    lines = []
    lines.append(f"# 触发器网格回放 — {run_id}{'（干跑，非正式周报）' if dry_run else ''}")
    lines.append("")
    lines.append("只出报告与推荐档位，不自动采纳；采纳须用户点头。")
    lines.append("")
    lines.append(f"- 覆盖：已分胜负 {len(resolved)} 条，可回放 {len(rows)} 条，排除 {len(excluded)} 条"
                 f"（缺触发量度或解析失败，见 JSON）。")
    lines.append(f"- 基线（当前线上档位 ATR {BASELINE[0]} / 确认 {BASELINE[1]} 根 / 量比 {BASELINE[2]}）："
                 f"触发 {base['fired']} 条，保本率 "
                 f"{base['breakeven_rate']*100:.0f}%" if base["breakeven_rate"] is not None else
                 f"- 基线：触发 {base['fired']} 条，保本率 -")
    lines.append("")
    lines.append("| ATR 倍数 | 确认根数 | 量比 | 触发数 | 保本率 | 止损率 | 滤掉输家 | 误滤赢家 |")
    lines.append("|---:|---:|---:|---:|---:|---:|---:|---:|")
    for g in grid:
        mark = " ←基线" if g["baseline"] else ""
        br = f"{g['breakeven_rate']*100:.0f}%" if g["breakeven_rate"] is not None else "-"
        sr = f"{g['stop_rate']*100:.0f}%" if g["stop_rate"] is not None else "-"
        lines.append(f"| {g['atr']} | {g['bars']} | {g['vol']} | {g['fired']} | {br} | {sr} | "
                     f"{g['filtered_losers']} | {g['filtered_winners']} |{mark}")
    lines.append("")
    lines.append(f"推荐：{rec_note}")
    lines.append("")
    lines.append("局限：")
    for lim in out["limitations"]:
        lines.append(f"- {lim}")
    lines.append("")
    lines.append(f"完整 JSON：{stem}.json。")
    with open(f"{OUT_DIR}/{stem}.md", "w") as f:
        f.write("\n".join(lines) + "\n")
    print("结果已写", f"{OUT_DIR}/{stem}.json", f"{OUT_DIR}/{stem}.md")
    print()
    print("=== 网格对比（基线 ATR 0.8 / 确认 2 根 / 量比 1.0）===")
    for g in grid:
        br = f"{g['breakeven_rate']*100:.0f}%" if g["breakeven_rate"] is not None else "-"
        print(f"ATR {g['atr']} / {g['bars']}根 / 量比 {g['vol']}: 触发 {g['fired']}，"
              f"保本率 {br}，滤掉输家 {g['filtered_losers']}，误滤赢家 {g['filtered_winners']}"
              f"{' ←基线' if g['baseline'] else ''}")
    print()
    print("推荐：", rec_note)

if __name__ == "__main__":
    main()
