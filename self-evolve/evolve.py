#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""DSH 自我进化引擎：增量挖掘失败轨迹 -> 归纳 -> 去重固化 -> 报告。"""
import json, os, re
from datetime import date

HOME = os.environ.get("DSH_HOME", "<DSH_HOME>")
EVOL = HOME + "/self-evolve"
PREC = HOME + "/nebula-precision.jsonl"
AGENTS = HOME + "/AGENTS.md"
METHOD = HOME + "/memory/方法.md"
STATE = EVOL + "/state.json"
REPORT = EVOL + "/evolution-report.md"
LOG = EVOL + "/evolve.log"

os.makedirs(EVOL, exist_ok=True)
today = date.today().isoformat()

state = {"last_line": 0, "seen": [], "runs": 0}
if os.path.exists(STATE):
    try:
        with open(STATE, encoding="utf-8") as f:
            state.update(json.load(f))
    except Exception:
        pass

all_lines = []
if os.path.exists(PREC):
    with open(PREC, encoding="utf-8", errors="replace") as f:
        all_lines = f.readlines()
new_lines = all_lines[state.get("last_line", 0):]

# 错误信号 token -> (AGENTS 中已覆盖的关键词, 规则文本)
SIGNALS = {
    "no-tool-call": ("finish=error", "该调工具时必须调用，禁止空参数反复重试后 finish=error。"),
    "round trip": ("Promise.all", "独立操作必须放进一个 Promise.all，禁止单操作往返。"),
    "CERTIFICATE": ("curl -k", "web_fetch SSL 失败改用 bash curl -k，禁止整批 Promise.all 一起失败。"),
    "old_string": ("old_string", "edit 前先读原文，old_string 精确复制，new_string 别写反。"),
    "input must be an object": ("object", "参数是 object 就传 object，禁止传字符串。"),
    "command not found": ("PATH", "Bash PATH 无 node，使用内置 Python 解释器。"),
    "NameError": ("变量名", "脚本探测失败先查变量名与引号再下结论。"),
    "content size": ("stream_reader", "zstd 帧头无内容大小时用 stream_reader 解压。"),
    "无限抓取": ("信息够就停", "拿到改变结论的关键事实即停，禁止无限探测。"),
}

cat_count = {}
samples = []
for ln in new_lines:
    try:
        obj = json.loads(ln)
    except Exception:
        continue
    blob = (str(obj.get("fail", "")) + " " + str(obj.get("query", ""))).lower()
    for token, (kw, rule) in SIGNALS.items():
        if token.lower() in blob:
            cat_count[token] = cat_count.get(token, 0) + 1
            if len(samples) < 5:
                samples.append({"token": token, "query": str(obj.get("query", ""))[:100]})

with open(AGENTS, encoding="utf-8") as f:
    agents_text = f.read()

seen = set(state.get("seen", []))
new_rules = []
for token, n in cat_count.items():
    if token in seen:
        continue
    kw, rule = SIGNALS[token]
    seen.add(token)
    if kw and kw.lower() in agents_text.lower():
        continue
    new_rules.append((token, n, rule))

if new_rules:
    marker = "## 自动进化追加（self-evolve 每日维护）"
    if marker not in agents_text:
        agents_text = agents_text.rstrip() + "\n\n" + marker + "\n\n以下规则由自我进化引擎从失败轨迹增量归纳、去重后自动追加。\n"
    block = "\n".join("- **自动进化 " + today + "**[" + t + "] x" + str(n) + "：" + r for t, n, r in new_rules)
    agents_text = agents_text.rstrip() + "\n" + block + "\n"
    with open(AGENTS, "w", encoding="utf-8") as f:
        f.write(agents_text)

if os.path.exists(METHOD):
    with open(METHOD, encoding="utf-8") as f:
        mt = f.read()
    idx = mt.find("调用与批处理防错")
    if idx >= 0:
        tail = mt[idx:]
        m = re.search(r"(- \*\*使用次数\*\*：)(\d+)", tail)
        if m:
            tail2 = tail[:m.start(2)] + str(int(m.group(2)) + 1) + tail[m.end(2):]
            mt = mt[:idx] + tail2
            mt = re.sub(r"(- \*\*最后更新\*\*：)\d{4}-\d{2}-\d{2}", r"\g<1>" + today, mt)
            with open(METHOD, "w", encoding="utf-8") as f:
                f.write(mt)

rep = ["# DSH 自我进化报告", "",
       "- 运行时间：" + today,
       "- 累计运行次数：" + str(state.get("runs", 0) + 1),
       "- 本次新增轨迹行：" + str(len(new_lines)),
       "- 信号命中统计：" + (json.dumps(cat_count, ensure_ascii=False) if cat_count else "无"),
       "- 本次新增规则数：" + str(len(new_rules)), "", "## 新增规则"]
if new_rules:
    rep += ["- [" + t + "] x" + str(n) + "：" + r for t, n, r in new_rules]
else:
    rep += ["（无新增，既有规则已覆盖）"]
rep += ["", "## 样本", ""]
if samples:
    rep += ["- " + s["token"] + ": " + s["query"] for s in samples]
else:
    rep += ["（无）"]
with open(REPORT, "w", encoding="utf-8") as f:
    f.write("\n".join(rep) + "\n")

state["last_line"] = len(all_lines)
state["seen"] = sorted(seen)
state["runs"] = state.get("runs", 0) + 1
with open(STATE, "w", encoding="utf-8") as f:
    json.dump(state, f, ensure_ascii=False, indent=2)
with open(LOG, "a", encoding="utf-8") as f:
    f.write(json.dumps({"ts": today, "new_lines": len(new_lines), "signals": cat_count, "new_rules": len(new_rules)}, ensure_ascii=False) + "\n")

print("SUMMARY runs=%d new_lines=%d signals=%s new_rules=%d" % (state["runs"], len(new_lines), json.dumps(cat_count, ensure_ascii=False), len(new_rules)))
