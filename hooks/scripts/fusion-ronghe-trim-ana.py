#!/usr/bin/env python3
"""精简 anaJson：长 anaJson（约 7k）经 agent 工具调用间歇损坏/校验失败，
导致通知已发、判定未落库（2026-12-09 起多次，12-15 19:30 SPCX 又一例）。
核查员落库前先把运行器输出文件过本脚本，传精简版（约 1.5-2.5k）：
去掉 factorWeights，非推荐方向 factors 清空，推荐方向 factors 只留
name/mult/value，数值原样保留（服务端仍从 anaJson 推导 rec*，不手抄）。
用法：python3 fusion-ronghe-trim-ana.py <ana.json文件>  # stdout 打印一行精简 JSON
"""
import json
import sys


def trim(ana: dict) -> dict:
    out = {k: v for k, v in ana.items() if k != "factorWeights"}
    rec = out.get("recommended")
    for side in ("long", "short"):
        s = out.get(side)
        if not isinstance(s, dict):
            continue
        if side == rec and isinstance(s.get("factors"), list):
            s["factors"] = [
                {k: f.get(k) for k in ("name", "mult", "value") if k in f}
                for f in s["factors"]
                if isinstance(f, dict)
            ]
        else:
            s["factors"] = []
    return out


if __name__ == "__main__":
    with open(sys.argv[1], encoding="utf-8") as fh:
        ana = json.load(fh)
    sys.stdout.write(json.dumps(trim(ana), ensure_ascii=False, separators=(",", ":")) + "\n")
