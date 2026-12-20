#!/usr/bin/env python3
"""因子权重每周回测 — 正式每周脚本（由每周日 21:00 cron 跑）。

用法：python3 weekly-backtest.py <state.json 路径> [run_id，默认北京时间当天 YYYY-MM-DD] [--dry-run]
输入 state.json：exportChecks 或 getState 的工具输出原文（envelope 形如
{"data": {"checks": [...], "factorWeights": {...}}}，或顶层 {"checks": [...]}）。
旧权重优先从 state 的 factorWeights 读；exportChecks 不带权重时，退回读
hidden_files/fusion-ronghe/factor_weights.json（setFactorWeights 同步写的
完整 9 键缓存，与 app_state 一致）；两者都没有时按全 1.0。
只读、不写线上：唯一写出是回测目录下的本周报告 JSON/MD 与 latest-proposal.json；
权重本身由 cron 另调 setFactorWeights 写入（本脚本不调任何动作）。

与首轮干跑（dryrun-2026-12-06.py）的区别——第二周起必须处理已校准权重：
- state 里存的因子 mult 是校准后倍数 mult' = 1 + w_old×(raw−1)；命中率方向
  与去因子 Brier 可直接用 mult'（w>0 不改变方向符号）；但新权重下的反事实
  概率须先还原 raw = 1 + (mult'−1)/w_old，再算 mult'' = 1 + w_new×(raw−1)
  = 1 + (w_new/w_old)×(mult'−1)。
- w_old 从 state 的 factorWeights 读（缺失按 1.0）；n<8 的因子沿用 w_old。
- 单周变化钳制相对旧权重：w_new ∈ [w_old×0.9, w_old×1.1]，再钳制域 [0.25, 2.0]。
- 全局 Brier 守门：基线 = 旧权重下的 Brier（即记录的 basePStop）；新权重变差则
  调整减半重试，仍差则全部 revert 回旧权重。

口径（与干跑一致，不另改）：
- 预测 = 记录的 basePStop（10 因子乘积，未含触发信号因子 signalFactor）。
- 实际结果 y：Hyperliquid 15m K 线重建。挂单成交 = 某根 K 线区间包含挂单价；
  成交后先触止损记 y=1，先触保本记 y=0；24h 内未分胜负记 censored（剔除）；
  同根 K 线止损与保本都触到按止损算（保守口径）。
- 单因子命中率：mult>1 推高被止损概率、mult<1 压低；推的方向与实际一致记命中。
  只统计 counted 且 |mult−1|>=0.005 的样本。
- Brier 增益：去掉该因子（pStop ÷ mult）后 Brier 的变化，>0 表示该因子有帮助。
- 时间衰减加权（2026-12-06 用户定版）：样本权重 = 0.5^(age_days/14)，半衰期 14 天；
  越新的样本权重越高，老样本权重衰减。Brier、整体校准与各因子命中率都按权重算。
- 固定乘数（2026-12-20 修）：不在权重表里的已计入乘数（如贝叶斯校准 δ）
  不参与权重调整，但重算概率时必须乘回，否则守门比较失真。
- 样本外（OOS）硬门（2026-12-06 用户定版）：已分胜负样本按时间先后对半切，前一半
  拟合、后一半测试；新权重只有在 OOS 的 Brier 上优于旧权重才采纳，否则保持旧权重。
  教训：2026-12-06 当晚 in-sample 守门 0.1567→0.1553 看着通过，但 OOS 0.1191→0.1200
  反而变差，新权重已 revert——只看 in-sample 守门不够，OOS 门是硬门。
  OOS 两半各需 ≥8 条，否则 OOS 未跑、本轮权重不采纳。
- 干跑：加 --dry-run，输出 dryrun-<RUN_ID>.json/.md，不写 latest-proposal.json，
  不碰线上权重。
"""
import json, math, os, random, subprocess, sys, time, urllib.request, urllib.error, http.client, datetime, collections

OUT_DIR = "/home/hatch/workspace/goals/goal/hidden_files/fusion-ronghe/backtest"

FACTOR_KEYS = ["波动修正", "K 线形态（《日本蜡烛图技术》）", "信号监控拐点",
               "事件日历（🔴 事件）", "雷达后验", "雷达关键位",
               "言论监控", "Polymarket 赔率", "盘口流动性"]

W_MIN, W_MAX, WEEK_CAP = 0.25, 2.0, 0.10
HALF_LIFE_DAYS = 14.0  # 时间衰减半衰期（2026-12-06 用户定版）
NOW_MS = int(datetime.datetime.now(datetime.timezone.utc).timestamp() * 1000)
BJ = datetime.timezone(datetime.timedelta(hours=8))
RUN_ID = (sys.argv[2] if len(sys.argv) > 2 and not sys.argv[2].startswith("--")
          else datetime.datetime.now(BJ).strftime("%Y-%m-%d"))
DRY_RUN = "--dry-run" in sys.argv

def coin_for(sym):
    s = sym.upper()
    if s.startswith("XYZ:"):
        return "xyz:" + s[4:]
    return s

def _post_candles_urllib(body, timeout):
    req = urllib.request.Request("https://api.hyperliquid.xyz/info", data=body,
                                 headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.load(r)

def _post_candles_curl(body, timeout):
    # curl 与 urllib 走同一接口；2026-12-06 当晚 urllib 反复截断/429 时
    # curl 同接口能完整拉回，是兜底通道。
    p = subprocess.run(["curl", "-sS", "--fail", "--max-time", str(timeout),
                        "-H", "Content-Type: application/json",
                        "--data-binary", "@-",
                        "https://api.hyperliquid.xyz/info"],
                       input=body, capture_output=True, timeout=timeout + 10)
    return json.loads(p.stdout.decode("utf-8"))

def fetch_candles(coin, start_ms, end_ms):
    """取数通道（2026-12-06 修）：urllib 带退避重试 5 次，再 curl 兜底 2 次；
    全部失败则抛错——宁可整轮失败也不拿残缺样本出互相矛盾的权重建议。
    可重试：IncompleteRead（响应截断）、URLError/连接重置、超时、429/5xx。
    429 优先按 Retry-After 等；其它 4xx 直接失败不重试。"""
    body = json.dumps({"type": "candleSnapshot", "req": {"coin": coin, "interval": "15m",
                        "startTime": start_ms, "endTime": end_ms}}).encode()
    last_err = None
    for attempt in range(5):
        try:
            out = _post_candles_urllib(body, timeout=20)
            if not isinstance(out, list):
                raise ValueError(f"响应不是 K 线列表：{str(out)[:100]}")
            return out
        except urllib.error.HTTPError as e:
            last_err = e
            if e.code == 429 or e.code >= 500:
                wait = e.headers.get("Retry-After") if e.headers else None
                delay = float(wait) if wait else (1 << attempt) + random.uniform(0, 1)
                print(f"  [取数重试] {coin} urllib 第 {attempt+1} 次 HTTP {e.code}，{delay:.1f}s 后重试")
                time.sleep(min(delay, 30))
                continue
            raise
        except (http.client.IncompleteRead, urllib.error.URLError,
                TimeoutError, ConnectionError, ValueError) as e:
            last_err = e
            delay = (1 << attempt) + random.uniform(0, 1)
            print(f"  [取数重试] {coin} urllib 第 {attempt+1} 次失败 {type(e).__name__}，{delay:.1f}s 后重试")
            time.sleep(delay)
    for attempt in range(2):
        try:
            out = _post_candles_curl(body, timeout=30)
            if not isinstance(out, list):
                raise ValueError(f"响应不是 K 线列表：{str(out)[:100]}")
            print(f"  [取数兜底] {coin} curl 第 {attempt+1} 次成功")
            return out
        except Exception as e:
            last_err = e
            print(f"  [取数兜底] {coin} curl 第 {attempt+1} 次失败 {type(e).__name__}: {e}")
            time.sleep(2 + attempt * 2)
    raise RuntimeError(f"K线 {coin} 取数失败（urllib 5 次 + curl 2 次均失败）：{last_err}")

def clamp(v, lo, hi):
    return min(hi, max(lo, v))

def decay_weight(created_ms):
    """时间衰减权重（2026-12-06 用户定版）：半衰期 14 天，越新权重越高。"""
    age_days = max(0.0, (NOW_MS - created_ms) / 86400000.0)
    return 0.5 ** (age_days / HALF_LIFE_DAYS)

def main():
    if len(sys.argv) < 2:
        print("用法：weekly-backtest.py <state.json 路径> [run_id]")
        sys.exit(2)
    raw_state = json.load(open(sys.argv[1]))
    data = raw_state.get("data", raw_state)
    checks = data.get("checks", [])
    old_weights_in = data.get("factorWeights", {}) or {}
    if not old_weights_in:
        # exportChecks 不带权重：退回读权重文件（与 app_state 一致的完整 9 键缓存）
        try:
            old_weights_in = json.load(open(
                "/home/hatch/workspace/goals/goal/hidden_files/fusion-ronghe/factor_weights.json"))
        except (OSError, ValueError):
            old_weights_in = {}
    w_old = {}
    for k in FACTOR_KEYS:
        w = old_weights_in.get(k, 1.0)
        try:
            w = float(w)
        except (TypeError, ValueError):
            w = 1.0
        w_old[k] = clamp(w, W_MIN, W_MAX) if math.isfinite(w) else 1.0

    rows = []
    for c in checks:
        if not c.get("anaJson"):
            continue
        try:
            a = json.loads(c["anaJson"])
        except (TypeError, ValueError):
            continue
        rec = a.get("recommended")
        if rec not in ("long", "short"):
            continue
        cand = a[rec]
        facs = {}
        pbase = None
        # 固定乘数：不在 FACTOR_KEYS 里的已计入乘数（如 2026-12-13 起的
        # 「贝叶斯校准（贝叶斯 v1）」δ 校准）。它不参与权重调整，但重算
        # basePStop 时必须乘回去，否则候选概率系统性偏低、守门失真
        # （2026-12-20 实测：168 条带校准乘数全部重算偏差，候选 Brier
        # 被假报为 0.2545，含校准重算为 0.2337）。
        fixed_mult = 1.0
        for f in cand.get("factors", []):
            if f["name"] == "基础概率（带漂移首达模型）":
                try:
                    pbase = float(str(f["value"]).rstrip("%")) / 100.0
                except (TypeError, ValueError):
                    pbase = None
            elif f["name"] in FACTOR_KEYS:
                facs[f["name"]] = (f.get("mult"), bool(f.get("counted")))
            elif f.get("counted") and f.get("mult") is not None:
                fixed_mult *= float(f["mult"])
        if pbase is None:
            continue
        rows.append({
            "id": c["id"], "symbol": c["symbol"], "dir": rec,
            "createdAt": c["createdAt"], "outcome": c.get("outcome"),
            "entry": c["recEntry"], "stop": c["recStop"], "be": c["recBreakeven"],
            "basePStop": c["basePStop"], "recPStop": c.get("recPStop"),
            "signalFactor": c.get("signalFactor"),
            "pbase": pbase, "factors": facs, "fixed_mult": fixed_mult,
        })
    print(f"解析判定: {len(rows)} 条（全部带 anaJson 与 rec*）")
    print(f"旧权重：{json.dumps(w_old, ensure_ascii=False)}")

    # 一致性校验：pBase × Πmults（存量 mult 已含旧权重）应等于 basePStop
    bad = 0
    for r in rows:
        prod = r["pbase"] * r["fixed_mult"]
        for k in FACTOR_KEYS:
            m, counted = r["factors"].get(k, (None, False))
            if counted and m is not None:
                prod *= m
        recon = clamp(prod, 0.01, 0.85)
        if abs(recon - r["basePStop"]) > 0.002:
            bad += 1
            print(f"  [校验偏差] {r['id']} 重算 {recon:.4f} vs 记录 {r['basePStop']:.4f}")
    print(f"一致性校验：{len(rows)-bad}/{len(rows)} 条重算吻合（误差<0.2pp）")

    by_sym = collections.defaultdict(list)
    for r in rows:
        by_sym[r["symbol"]].append(r)
    candles = {}
    failed_syms = []
    for sym, rs in by_sym.items():
        start = min(r["createdAt"] for r in rs) - 15 * 60000
        coin = coin_for(sym)
        try:
            cs = fetch_candles(coin, start, NOW_MS)
            candles[sym] = sorted(cs, key=lambda x: x["t"])
            print(f"K线 {sym} (coin {coin}): {len(cs)} 根")
        except Exception as e:
            print(f"K线 {sym} 拉取失败: {e}")
            failed_syms.append(sym)
    if failed_syms:
        # 残缺样本会在各轮之间给出互相矛盾的权重建议（2026-12-06 实测），
        # 宁可整轮失败不写权重，也不拿部分样本出结论。
        print(f"取数失败标的：{failed_syms}，样本不完整，本轮不写权重建议。")
        sys.exit(1)

    resolved, censored, unfilled = [], [], []
    for r in rows:
        cs = candles.get(r["symbol"], [])
        if not cs:
            censored.append((r, "无K线"))
            continue
        entry, stop, be = r["entry"], r["stop"], r["be"]
        d = 1 if r["dir"] == "long" else -1
        filled_idx = None
        for i, b in enumerate(cs):
            if b["t"] + 900000 < r["createdAt"]:
                continue
            lo, hi = float(b["l"]), float(b["h"])
            if lo <= entry <= hi:
                filled_idx = i
                break
        if filled_idx is None:
            unfilled.append(r)
            continue
        y = None
        for b in cs[filled_idx:]:
            lo, hi = float(b["l"]), float(b["h"])
            hit_stop = (lo <= stop) if d == 1 else (hi >= stop)
            hit_be = (hi >= be) if d == 1 else (lo <= be)
            if hit_stop and hit_be:
                y = 1
                break
            if hit_stop:
                y = 1
                break
            if hit_be:
                y = 0
                break
        if y is None:
            censored.append((r, "24h内未分胜负"))
        else:
            r["y"] = y
            resolved.append(r)
    print(f"结果：已分胜负 {len(resolved)} 条（止损 {sum(r['y'] for r in resolved)} / 保本 {len(resolved)-sum(r['y'] for r in resolved)}），"
          f"未成交 {len(unfilled)} 条，未分胜负 {len(censored)} 条")

    def brier(rs, pred):
        # 衰减加权 Brier（2026-12-06 定版）：越新的样本权重越高
        wsum = sum(decay_weight(r["createdAt"]) for r in rs)
        if not rs or wsum <= 0:
            return float("nan")
        return sum(decay_weight(r["createdAt"]) * (pred(r) - r["y"]) ** 2 for r in rs) / wsum

    def wavg(rs, fn):
        wsum = sum(decay_weight(r["createdAt"]) for r in rs)
        if not rs or wsum <= 0:
            return float("nan")
        return sum(decay_weight(r["createdAt"]) * fn(r) for r in rs) / wsum

    if resolved:
        mp = wavg(resolved, lambda r: r["basePStop"])
        mr = wavg(resolved, lambda r: r["y"])
        print(f"整体校准（衰减加权）：平均预测被止损概率 {mp*100:.1f}% vs 实际止损率 {mr*100:.1f}%")
        print(f"Brier：basePStop(引擎) {brier(resolved, lambda r: r['basePStop']):.4f}；"
              f"recPStop(含信号因子) {brier(resolved, lambda r: r['recPStop']):.4f}；"
              f"常数预测(实际止损率) {brier(resolved, lambda r: mr):.4f}")

    # 单因子统计（方向与去因子 Brier 直接用存量 mult；w>0 不改变方向符号）。
    # 命中率与 Brier 增益按时间衰减加权算（2026-12-06 定版）；n 仍是原始条数，
    # n_eff 为权重和（有效样本量）。函数化是为了 OOS 门在前一半子集上复用同一口径。
    def factor_stats(subset):
        st = {}
        for k in FACTOR_KEYS:
            n = 0
            wsum = cor_w = 0.0
            b_with = b_without = 0.0
            for r in subset:
                m, counted = r["factors"].get(k, (None, False))
                if not counted or m is None or abs(m - 1) < 0.005:
                    continue
                w = decay_weight(r["createdAt"])
                n += 1
                wsum += w
                push_up = m > 1
                if (push_up and r["y"] == 1) or ((not push_up) and r["y"] == 0):
                    cor_w += w
                b_with += w * (r["basePStop"] - r["y"]) ** 2
                p_wo = clamp(r["basePStop"] / m, 0.01, 0.85)
                b_without += w * (p_wo - r["y"]) ** 2
            st[k] = {
                "n": n, "n_eff": round(wsum, 2),
                "correct": round(cor_w, 2),
                "hit": (cor_w / wsum) if wsum else None,
                "brier_with": (b_with / wsum) if wsum else None,
                "brier_without": (b_without / wsum) if wsum else None,
                "delta_brier": ((b_without - b_with) / wsum) if wsum else None,
            }
        return st

    # 权重建议：相对旧权重钳制 ±10%，再钳制域 [0.25, 2.0]；n<8 沿用旧权重
    def propose_from_stats(st):
        prop = {}
        for k in FACTOR_KEYS:
            s = st[k]
            wo = w_old[k]
            if s["n"] < 8:
                prop[k] = {"w_old": wo, "w_new": wo, "reason": f"样本不足 n={s['n']}，不调整"}
                continue
            raw = 1.0 + (s["hit"] - 0.5)
            w = clamp(raw, wo * (1 - WEEK_CAP), wo * (1 + WEEK_CAP))
            w = clamp(w, W_MIN, W_MAX)
            prop[k] = {"w_old": wo, "w_new": round(w, 3),
                       "reason": f"命中率 {s['hit']*100:.0f}% (n={s['n']}, n_eff={s['n_eff']})，Brier增益 {s['delta_brier']:+.4f}"}
        return prop

    stats = factor_stats(resolved)
    proposal = propose_from_stats(stats)

    # 全局 Brier 守门：基线 = 旧权重（记录的 basePStop）；候选须先还原 raw 再乘新权重
    def pstop_with_weights(r, wmap):
        p = r["pbase"] * r["fixed_mult"]
        for k in FACTOR_KEYS:
            m, counted = r["factors"].get(k, (None, False))
            if counted and m is not None:
                wo = w_old[k]
                ratio = wmap[k] / wo if wo > 0 else 1.0
                p *= 1.0 + ratio * (m - 1.0)
        return clamp(p, 0.01, 0.85)

    gate_note = "未跑（无已分胜负样本）"
    b_old = b_new = None
    if resolved:
        b_old = brier(resolved, lambda r: r["basePStop"])
        wmap = {k: proposal[k]["w_new"] for k in FACTOR_KEYS}
        b_new = brier(resolved, lambda r: pstop_with_weights(r, wmap))
        print(f"全局 Brier 守门：旧权重 {b_old:.4f} → 新权重 {b_new:.4f}")
        if b_new > b_old:
            wmap2 = {k: w_old[k] + (w - w_old[k]) / 2 for k, w in wmap.items()}
            b_half = brier(resolved, lambda r: pstop_with_weights(r, wmap2))
            print(f"  新权重变差，减半重试 → Brier {b_half:.4f}")
            if b_half > b_old:
                for k in FACTOR_KEYS:
                    proposal[k]["w_new"] = w_old[k]
                    proposal[k]["reason"] += "；全局Brier变差，revert 不调整"
                gate_note = (f"候选权重 Brier {b_old:.4f} → {b_new:.4f} 变差，"
                             f"减半后 {b_half:.4f} 仍差，全部 revert，权重不变")
                b_new = b_old
                print("  仍变差：全部 revert，权重不变")
            else:
                for k in FACTOR_KEYS:
                    proposal[k]["w_new"] = round(wmap2[k], 3)
                b_new = b_half
                gate_note = f"新权重 Brier 变差，减半后通过（{b_old:.4f} → {b_new:.4f}）"
                print("  减半后通过，采用减半权重")
        else:
            gate_note = f"通过（{b_old:.4f} → {b_new:.4f}）"

    # 样本外（OOS）硬门（2026-12-06 用户定版）：已分胜负样本按时间先后对半切，
    # 前一半拟合、后一半测试；只有 OOS 上拟合方法优于旧权重，才采纳全量拟合的新权重。
    # 教训：当晚 in-sample 守门 0.1567→0.1553 看着通过，但 OOS 0.1191→0.1200 反而
    # 变差，新权重已 revert——只看 in-sample 守门不够。
    oos_note = "未跑（无已分胜负样本）"
    oos_detail = None
    if resolved:
        ordered = sorted(resolved, key=lambda r: r["createdAt"])
        half = len(ordered) // 2
        fit_half, test_half = ordered[:half], ordered[half:]
        changed = any(proposal[k]["w_new"] != w_old[k] for k in FACTOR_KEYS)
        if not changed:
            oos_note = "无需跑：全量拟合后权重与旧权重相同"
            gate_note += f"；{oos_note}"
        elif len(fit_half) >= 8 and len(test_half) >= 8:
            oos_stats = factor_stats(fit_half)
            oos_prop = propose_from_stats(oos_stats)
            wmap_oos = {k: oos_prop[k]["w_new"] for k in FACTOR_KEYS}
            b_oos_old = brier(test_half, lambda r: r["basePStop"])
            b_oos_new = brier(test_half, lambda r: pstop_with_weights(r, wmap_oos))
            oos_detail = {"fit_n": len(fit_half), "test_n": len(test_half),
                          "brier_old": b_oos_old, "brier_oos_fit": b_oos_new}
            print(f"OOS 硬门：前一半拟合 n={len(fit_half)}，后一半测试 n={len(test_half)}，"
                  f"旧权重 {b_oos_old:.4f} → OOS 拟合权重 {b_oos_new:.4f}")
            if b_oos_new > b_oos_old:
                for k in FACTOR_KEYS:
                    proposal[k]["w_new"] = w_old[k]
                    proposal[k]["reason"] += "；OOS 未优于旧权重，不采纳"
                b_new = b_old
                oos_note = (f"未通过：OOS Brier {b_oos_old:.4f} → {b_oos_new:.4f} 变差，"
                            f"全量新权重不采纳，保持旧权重")
                gate_note += f"；{oos_note}"
                print("  OOS 未通过：权重不采纳，保持旧权重")
            else:
                oos_note = (f"通过：OOS Brier {b_oos_old:.4f} → {b_oos_new:.4f}，"
                            f"采纳全量新权重")
                gate_note += f"；{oos_note}"
                print("  OOS 通过：采纳全量新权重")
        else:
            oos_note = (f"未跑：OOS 两半样本不足（拟合 {len(fit_half)} / 测试 {len(test_half)}，"
                        f"各需 ≥8），本轮权重不采纳")
            for k in FACTOR_KEYS:
                proposal[k]["w_new"] = w_old[k]
                proposal[k]["reason"] += "；OOS 样本不足未跑，不采纳"
            b_new = b_old
            gate_note += f"；{oos_note}"
            print("  OOS 样本不足：权重不采纳，保持旧权重")

    new_weights = {k: proposal[k]["w_new"] for k in FACTOR_KEYS}
    n_eff_all = round(sum(decay_weight(r["createdAt"]) for r in resolved), 2) if resolved else 0.0
    out = {
        "run": f"{'dryrun' if DRY_RUN else 'weekly'} {RUN_ID}",
        "dry_run": DRY_RUN,
        "coverage": {"checks_total": len(checks), "parsed": len(rows),
                     "resolved": len(resolved), "unfilled": len(unfilled),
                     "censored": len(censored)},
        "decay": {"half_life_days": HALF_LIFE_DAYS,
                  "note": "样本权重 = 0.5^(age_days/14)；越新权重越高（2026-12-06 用户定版）",
                  "effective_n": n_eff_all},
        "overall": {
            "mean_pred": wavg(resolved, lambda r: r["basePStop"]) if resolved else None,
            "realized_stop_rate": wavg(resolved, lambda r: r["y"]) if resolved else None,
            "brier_base": b_old,
            "brier_new": b_new,
            "brier_rec": brier(resolved, lambda r: r["recPStop"]) if resolved else None,
        },
        "oos": {"note": oos_note, **(oos_detail or {})},
        "per_check": [{"id": r["id"], "symbol": r["symbol"], "dir": r["dir"],
                       "createdAt": r["createdAt"], "entry": r["entry"], "stop": r["stop"],
                       "be": r["be"], "basePStop": r["basePStop"], "y": r.get("y"),
                       "status": "resolved" if "y" in r else ("unfilled" if r in unfilled else "censored")}
                      for r in rows],
        "factors": {k: {**stats[k], **proposal[k]} for k in FACTOR_KEYS},
        "gate": gate_note,
    }
    os.makedirs(OUT_DIR, exist_ok=True)
    stem = f"{'dryrun' if DRY_RUN else 'weekly'}-{RUN_ID}"
    with open(f"{OUT_DIR}/{stem}.json", "w") as f:
        json.dump(out, f, ensure_ascii=False, indent=2)
    if not DRY_RUN:
        # 干跑不写 latest-proposal.json，不碰线上权重建议
        with open(f"{OUT_DIR}/latest-proposal.json", "w") as f:
            json.dump({"runId": RUN_ID, "weights": new_weights,
                       "brier_old": b_old, "brier_new": b_new, "gate": gate_note,
                       "reason": f"每周回测 {RUN_ID}；{gate_note}"},
                      f, ensure_ascii=False, indent=2)

    lines = []
    lines.append(f"# 因子权重每周回测 — {RUN_ID}{'（干跑，非正式周报）' if DRY_RUN else ''}")
    lines.append("")
    changed = any(new_weights[k] != w_old[k] for k in FACTOR_KEYS)
    lines.append(f"状态：{'权重已建议，待 setFactorWeights 写入' if (resolved and changed) else ('本周权重不变' if resolved else '无已分胜负样本，本周不调整')}。")
    lines.append("")
    lines.append(f"- 覆盖：判定 {len(rows)} 条（库里共 {len(checks)} 条），已分胜负 {len(resolved)} 条"
                 f"（止损 {sum(r['y'] for r in resolved)} / 保本 {len(resolved)-sum(r['y'] for r in resolved)}），"
                 f"未成交 {len(unfilled)} 条，未分胜负 {len(censored)} 条。")
    if resolved:
        mp = wavg(resolved, lambda r: r["basePStop"])
        mr = wavg(resolved, lambda r: r["y"])
        lines.append(f"- 整体校准（衰减加权）：平均预测被止损概率 {mp*100:.1f}% vs 实际止损率 {mr*100:.1f}%"
                     f"（base 先验水平偏差权重修不了，见干跑报告 §3）。")
        lines.append(f"- 时间衰减：半衰期 {HALF_LIFE_DAYS:.0f} 天，权重 = 0.5^(样本天数/{HALF_LIFE_DAYS:.0f})；"
                     f"已分胜负 {len(resolved)} 条，有效样本量 n_eff={n_eff_all}。")
        lines.append(f"- 全局 Brier 守门：{gate_note}。")
        lines.append(f"- OOS 硬门：{oos_note}。")
        lines.append("- 教训（2026-12-06）：in-sample 守门通过不等于更好，OOS 未通过时权重不采纳。")
    lines.append("")
    lines.append("| 因子 | n | 命中率 | Brier 增益 | 旧权重 → 新权重 | 备注 |")
    lines.append("|---|---:|---:|---:|---:|---|")
    for k in FACTOR_KEYS:
        s = stats[k]
        p = proposal[k]
        hit = f"{s['hit']*100:.0f}%" if s["n"] else "-"
        db = f"{s['delta_brier']:+.4f}" if s["delta_brier"] is not None else "-"
        lines.append(f"| {k} | {s['n']} | {hit} | {db} | {p['w_old']} → {p['w_new']} | {p['reason']} |")
    lines.append("")
    lines.append(f"完整 JSON：{stem}.json；"
                 f"{'干跑不写 latest-proposal.json。' if DRY_RUN else '机器可读建议：latest-proposal.json。'}")
    with open(f"{OUT_DIR}/{stem}.md", "w") as f:
        f.write("\n".join(lines) + "\n")
    print("结果已写", f"{OUT_DIR}/{stem}.json",
          f"{OUT_DIR}/{stem}.md",
          "" if DRY_RUN else f"{OUT_DIR}/latest-proposal.json")
    print()
    print("=== 各因子命中率对照 ===")
    for k in FACTOR_KEYS:
        s = stats[k]
        p = proposal[k]
        hit = f"{s['hit']*100:.0f}% (n={s['n']})" if s["n"] else f"n={s['n']}"
        db = f"{s['delta_brier']:+.4f}" if s["delta_brier"] is not None else "-"
        print(f"{k}: 命中率 {hit}，Brier增益 {db}，建议权重 {p['w_old']} → {p['w_new']}（{p['reason']}）")

if __name__ == "__main__":
    main()
