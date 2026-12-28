# DSH 错误处置规约插件

> 把一套经过对照实验验证的「DSH 错误处置规约」注入每个会话的 system prompt，并叠加自我学习记忆闭环——让会话在思考、回答、处置错误时按结构化错误码分类，不再重复已知的误判。

## 它解决什么问题

DeepSeek Harness（DSH）的错误种类很多：schema 参数错误、工具输出错误、沙箱/审批拒绝、内容拒答、上下文溢出、附件读取失败、存储写入未知态……模型很容易凭报错文本猜错分类，进而做出错误动作：把内容拒答当机械错误重试、把参数错误丢给模型猜、把沙箱拒绝换路绕过。

本项目先系统归纳了这些错误的**结构化处置规则**（"先看 `code`，再决定分类"），用对照实验验证它确实能提升模型的错误处置正确率，再封装成 DSH 插件，让每个会话自动带上这套能力。

## 对照实验（先验证，后封装）

- 8 道错误场景题，A 组裸模型，B 组注入规约全文，匿名交给独立评审按标准答案打分。
- 结果：**A = 11/16，B = 16/16**；差值 5（≥ 预设阈值 4），实验组 16/16（≥ 预设阈值 13/16）。
- 结论：规约确实有效，才进入插件封装。实验细节见 `verify/SCENARIOS.md`、`verify/ANSWER_KEY.md`、`verify/verify_answers.md`。

## 功能全景

### 三层错误防护（逐层收窄）

1. **认知引导**：用 `ctx.systemPrompt.section()` 注册不可插值的规约全文，随每次系统提示词装配注入，覆盖总则、分类速查表、禁止清单、判断口诀，以及运行时/会话/插件类错误。
2. **Hook A · 错误分流卡**（`tools/post-execute`）：工具失败且错误码命中卡表时，按需 prepend 一张「按码处置」提示卡；永不 veto、永不改写结果，成功与未知码零开销。把常驻规约变成「出错时才付 token」的即时提示。
3. **Hook B · 防误重试网关**（`agent/request-error`，`prepend:true`）：抢在 `dsh-llm-retry` 之前；对拒答/凭据/授权/参数类错误直接短路，连 backoff 事件都不发生；上下文溢出与图片卸载放行给内建 compaction；传输/配额/超时维持原 retry 决策。

### P1–P5 自我学习记忆

| 层 | 能力 | 说明 |
|---|---|---|
| P1 | 显式记忆 | 「记住：xxx」/「忘记：xxx」显式存取，关键词命中后按需注入 |
| P2 | 纠正学习 | 从「不对，应该用 X」等反驳句自动提取正确内容，置信度 0.6 |
| P3 | 模式沉淀 | 反复纠正同一主题（≥2 次）归纳为稳定偏好，置信度 0.85 |
| P4 | 知识图谱 | 条目作节点、关键词共写作边，多跳召回强关联但非直接命中的条目 |
| P5 | 全程脱敏 | 私钥/JWT/API Key/邮箱/手机号/身份证/银行卡等不可逆占位符替换，原文不落盘不进 prompt |

### 性能优化

- **写盘节流**：命中计数（hits）累积到内存 buffer，达阈值（默认 10）才原子落盘；内容变更时顺带 flush。可用 `DSH_ERROR_EVOLUTION_HIT_FLUSH_THRESHOLD` 调整。
- **图边缓存**：建边是 O(n²)，按「minEdgeWeight + 条目 id 与排序后 keywords」签名复用，只在签名变化时重建。

### 主动学习与自我纠错策略（本机 DSH 闭环融合）

在错误码处置之外，规约全文追加了本机 DSH 已验证的策略层，随 system prompt 一同注入：

- **主动学习强制路由**：卡住、结果不符、准备换方案/降标准/请用户补充信息时，先调用 `muse-active-learning`。
- **会话防错清单 8 条**：先批处理后返回、需要工具就立即调用、只用当前 SDK 存在的 API、工具名与参数精确、脚本落盘执行、批处理逐项兜异常、信息够就停、范围一次定调。
- **自我进化闭环**：失败轨迹按 `last_line` 增量归纳 → 与 AGENTS.md 规则去重 → 追加新规则 → 写报告与日志；附带 9 个高频失败信号词。
- **回答模式偏好**：自我纠错、绝对诚实（不编造数据/链接/人物）、按场景叠加行业专家/拒绝废话/说人话。

## 测试

十三套测试，**157/157 全通过**（既有纯逻辑单测，也有基于真实 cordis 运行时的集成测试；运行时测试用临时 `DSH_HOME` 隔离）：

| 测试 | 通过 | 测试 | 通过 |
|---|---|---|---|
| test-hooks-logic | 14/14 | test-hooks-runtime | 10/10 |
| test-memory-logic | 17/17 | test-memory-runtime | 9/9 |
| test-correction-logic | 10/10 | test-correction-runtime | 9/9 |
| test-pattern-logic | 9/9 | test-pattern-runtime | 7/7 |
| test-graph-logic | 24/24 | test-graph-runtime | 7/7 |
| test-redact-logic | 20/20 | test-redact-runtime | 5/5 |
| test-hit-buffer-logic | 16/16 | | |

`verify/_env.mjs` 自动定位当前仓库的 `bundle/index.js` 与本机 `@deepseek-ai/cordis`（支持 DSH 与用户目录分盘安装），无需硬编码开发机路径。若自动探测未命中，可设 `DSH_CORDIS_PATH` 指向本机 `cordis/lib/index.js`；`DSH_ERROR_EVOLUTION_BUNDLE` 可覆盖 bundle 入口。

复现命令：

```bash
cd verify
for t in test-*.mjs; do node "$t"; done
```

## 安装与使用

这是一个 DSH 插件 bundle。在 DSH 中通过 **Plugins → Add plugin → 本地目录** 选择 `bundle/` 目录安装；安装后自动生效。

- system prompt section 仅新会话带上（已有会话保留旧 revision）。
- hooks 对当前会话即时生效。
- 记忆用法：
  - 记：`记住：我的项目用 pnpm 不用 npm`
  - 忘：`忘掉：pnpm 那条`
  - 纠正：直接说「不对，应该用 yarn」，无需「记住」前缀，自动沉淀并纠正旧记忆
  - 之后任意会话提到相关关键词，会按需注入；无关话题零注入。

完整功能说明见 `bundle/docs/DETAIL.md`。

## 自主进化学习闭环（脱敏公开版）

本仓库同时收录一套经本机实跑验证、按 P5 全程脱敏导出的自主进化学习规范与工具，供直接复用：

- `AUTO-EVOLUTION.md`：完整规范（现状梳理、A/B/C 三类增量调查、频次约束、100 分制评分、卡片台账、采用后反映与确认、每周回看）
- `USAGE-POLICY.example.md`：使用方针模板（目标、自动化现状、卡点、外部连接、要避免的费用与权限、追加搜索词）
- `AUTO-EVOLUTION-CARDS.example.md`：候选台账模板（卡片字段与调查日志）
- `self-evolve/evolve.py`：增量挖掘失败轨迹的引擎（按 `DSH_HOME` 环境变量定位目录，默认 `<DSH_HOME>` 需自行填写）
- `self-evolve/redaction-report.json`：脱敏命中统计（仅类型与次数，不含原文映射）

所有本机路径、账号、任务/会话 id 与网络地址均已替换为不可逆占位符，不保留可逆映射表。

## 来源

规约正文由 DSH 0.2.2-rc.5 的 `@deepseek-ai/dsh/docs/` 官方文档与运行时源码系统归纳而成，随包存为 `bundle/protocol.txt`；精简版见 `PROTOCOL_SLIM.md`。
