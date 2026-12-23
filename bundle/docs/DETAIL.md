# DSH 错误处置规约插件

把《DSH 错误处置规约》注册为 Host 侧 system prompt section，使每个会话在回答与思考错误处置时都按结构化错误码分类，避免重犯本项目已归纳的误判。

## 作用

三层防护，逐层收窄：

1. **认知引导**（system prompt section）：以 `ctx.systemPrompt.section()` 注册不可插值的规约全文，随每次系统提示词装配注入，覆盖总则、分类速查、禁止清单、判断口诀及运行时 / 会话 / 插件类错误。
2. **Hook A · 错误分流卡**（`tools/post-execute`）：工具失败且 `result.error.info.code` 命中卡表时，按需 prepend 一张「按码处置」提示卡到 `additionalContexts`。永不 veto、永不改写结果；成功与未知码零开销。这把常驻规约变成「出错时才付 token」的即时提示。
3. **Hook B · 防误重试网关**（`agent/request-error`，`prepend:true`）：抢在 `dsh-llm-retry` 之前。对语义类错误（拒答 / 凭据 / 授权 / 参数）直接短路，连 backoff 事件与休眠副作用都不发生；`CONTEXT_WINDOW_EXCEEDED` / `IMAGE_OFFLOAD_REQUIRED` 放行给内建 compaction；传输 / 配额 / 超时类维持原 retry 决策。

## P1 显式记忆（自我学习起步）

在三层错误防护之外，新增一条显式记忆闭环，四层结构：

1. **捕获**（`agent/inbox/inserted`，emit）：用户说「记住：xxx」「请记住」「remember: xxx」→ add；「忘掉：xxx」「forget memory: xxx」→ forget。只认明确前缀，普通对话绝不写盘。
2. **沉淀**：条目 `{content, keywords, source, createdAt, hits, lastHitAt}` 落到 `$DSH_HOME/.dsh-error-evolution-memory.json`，原子写（tmp + rename），加载时做过期衰减（30 天）与容量淘汰（200 条，按 hits 优先）。
3. **复用**（`agent/pre-step`，waterfall）：observe-and-enrich，用当前输入文本做关键词命中（英文整词 + 中文 2-gram，命中 ≥2 才注入，最多 3 条），命中则把 context message 插入 `enter.messages`，不 veto。命中计数落盘，越常用越保留。
4. **治理**：`forget` 按关键词删除；损坏 JSON 安全降级为空；命中计数驱动淘汰。

关键词提取与匹配、注入、治理全部是纯函数（`memory.logic.js`），fs 读写隔离在 `memory.store.js`。

## P2 纠正学习（从反馈自动沉淀）

在 P1 显式记忆之上，新增无需显式指令的纠正学习闭环，复用同一存储与注入通道：

1. **捕获**（`agent/inbox/inserted`，与 P1 同一 Hook C）：用户说「不对，应该用 X」「不是 npm，是 pnpm」「不要用 npm，用 pnpm」「其实应该 X」「说错了，正确的是 X」等反驳句 → 自动提取「正确内容」沉淀。**保守策略**：只认句首反驳标记 + 明确正确内容，普通指令 / 疑问句 / 情绪词不捕获；显式「记住/忘记」优先，二者不重复落盘。
2. **沉淀**：纠正条目 `source='correction'`、`confidence=0.6`（低于显式记忆 1.0，反映推断的不确定性）。与已有记忆关键词重叠 ≥ max(2, ⌈新关键词数×0.6⌉) 时**更新**该条目（内容纠正、置信度取高、记录 `corrections` 次数与 `correctedAt`），否则新增。纠正不会降低显式记忆的置信度。
3. **复用**：与 P1 共用 `agent/pre-step` 注入通道，纠正后的记忆同样可被相关关键词命中注入，无需额外 hook。

纠正模式识别与合并是纯函数（`correction.logic.js`），运行时测试用临时 DSH_HOME 隔离，验证落盘、更新、不误捕获、显式优先、纠正后可注入。

## P3 模式沉淀（反复纠正 → 稳定偏好）

在 P2 之上，把「反复纠正同一主题」归纳为稳定的模式条目，作为源纠正条目的派生视图：

1. **触发**：每次记忆落盘（显式 add / forget / 纠正）统一走 `persist`，全量重算模式视图。
2. **归纳**：某源条目 `corrections ≥ 2` 时，生成一条 `source='pattern'` 条目，内容标注「稳定偏好·已反复确认 N 次」，`confidence=0.85`（介于纠正 0.6 与显式 1.0 之间）。纠正次数上升则内容更新，源条目被忘掉则派生模式自动清除。
3. **派生视图**：全量重算（先删所有旧 pattern 再按当前源重建），保证不陈旧；纠正合并跳过 pattern 条目，避免更新被重算丢弃。pattern 复用 P1 的关键词命中与 pre-step 注入通道。

归纳逻辑是纯函数（`pattern.logic.js`），运行时测试验证阈值触发、幂等、源删除清理、模式注入。

## P4 知识图谱（条目关联成网 → 多跳召回）

在 P1–P3 的记忆条目之上，把「条目」当节点、「关键词共现」当边建图；直接命中的条目作种子，沿边做多跳召回，把「关键词不直接命中但强关联」的条目也带出来：

1. **建图**：两条目共享关键词数 ≥ `minEdgeWeight`（默认 2）才连边，权重=共享数；无自环、无重复边。
2. **多跳召回**：从种子 BFS，逐跳分数按 `decay`（默认 0.5）衰减；只召回 `confidence ≥ 0.5` 的条目；种子自身不入召回；`maxNodes` 限流。
3. **扩展召回**：`expandRecall` 合并直接命中与关联，Jaccard ≥ 0.8 的高相似候选跳过（防止 pattern 派生视图与源条目重复注入）；关联条目加 `[关联知识] ` 前缀并标 `related`，`maxRelated`（默认 2）限流。
4. **克制的副作用**：命中计数只记直接命中种子，关联条目不虚增 hits；弱关联（不成边）与无种子（无直接命中）都不召回。

图逻辑是纯函数（`graph.logic.js`），运行时测试验证建边阈值、多跳扩展、衰减、限流、去重复、前缀、hits 不虚增。

## P5 全程脱敏（不碰用户敏感信息）

自我进化全流程不接触用户敏感信息原文，采用不可逆占位符替换——原文既不落盘也不进 prompt，且不做可逆映射表（可逆即等于原文仍留在内存/磁盘，违背"不碰"原则）。

1. **双向网关**：在 store 层统一拦截——`saveEntries` 落盘前脱敏、`loadEntries` 读出时脱敏（兜底升级前遗留的明文数据），一处覆盖显式记忆、纠正、模式、图谱全部写入/读取路径。
2. **敏感类型**：私钥（PEM）、JWT、`sk-`/`ghp_`/`AKIA`/`AIza` 等 API Key、密钥/口令/令牌赋值、URL 内联凭据、邮箱、手机号、18 位身份证、通过 Luhn 校验的银行卡号；各自替换为 `[REDACTED:类型]`。
3. **保形与不误伤**：保留凭据的 key 名、URL 协议头与尾部 `@`，便于阅读上下文；银行卡需过 Luhn 校验、身份证拒绝全同数字，避免误伤普通数字串；替换幂等，重复执行不叠加。
4. **关键词同步**：落盘时剔除落在敏感片段里的关键词，防止明文从关键词侧泄漏。

脱敏逻辑是纯函数（`redact.logic.js`），运行时测试用临时 DSH_HOME 隔离，验证写入侧落盘脱敏、历史遗留明文回灌清洗、注入不含明文、普通记忆不误伤。

## 主动学习与自我纠错策略（认知引导增强）

`protocol.txt` 除错误码处置外，追加了本机 DSH 已验证的策略层，随 system prompt 注入，与三层防护互补（错误码负责「出错后按码分流」，本节负责「卡住前主动学习、动手前先防错」）：

1. **主动学习强制路由**：任务卡住、结果不符、或因遇阻准备换方案 / 降低标准 / 请用户付费或补充信息时，先调用 `muse-active-learning`；同一问题已有流程在执行时继续当前步骤。
2. **会话防错清单 8 条**：先批处理再返回、需要工具就立即调用、只用当前 SDK 存在的 API、工具名与参数精确、脚本落盘执行、批处理逐项兜异常、信息够就停、范围一次定调。
3. **自我进化闭环**：按 `last_line` 增量读失败轨迹 → 信号词归纳 → 与 AGENTS.md 去重 → 追加新规则 → 写报告与日志；覆盖 `no-tool-call`、`round trip`、`CERTIFICATE`、`old_string`、`input must be an object`、`command not found`、`NameError`、`content size`、`无限抓取` 等高频信号。
4. **回答模式偏好**：自我纠错、绝对诚实、按场景叠加行业专家 / 拒绝废话 / 说人话。

## 性能优化（写盘节流 + 图边缓存）

- **写盘节流**：命中计数（hits）只是统计值，延迟落盘不影响注入内容。每轮 pre-step 的命中先累积到内存 buffer，达阈值（默认 10）才一次性原子写；记忆内容变更（记/忘/纠正）时顺带 flush，避免统计丢失。落盘时基于最新快照合并，不覆盖期间的内容变更。阈值可用环境变量 `DSH_ERROR_EVOLUTION_HIT_FLUSH_THRESHOLD` 调整。
- **图边缓存**：建边是 O(n²)，而记忆条目在多轮 pre-step 之间通常不变。边缓存按「minEdgeWeight + 每个条目的 id 与排序后 keywords」签名复用，只在签名变化时重建；hits/confidence/content 变化不使缓存失效，节点始终取最新快照，召回排序与置信过滤仍用实时值。

两者均为可选/闭包内状态，不改变外部行为；纯逻辑分别是 `hit-buffer.logic.js` 与 `graph.logic.js` 的 `createGraphEdgeCache`/`graphSignature`。

## 用法

安装后自动生效；system prompt section 仅新会话带上（已有会话保留旧 revision），hook 对当前会话即时生效。

记忆用法示例：
- 记：`记住：我的项目用 pnpm 不用 npm`
- 忘：`忘掉：pnpm 那条`
- 纠正：直接说「不对，应该用 yarn」，无需「记住」前缀，自动沉淀并纠正旧记忆
- 之后任意会话提到相关关键词，会按需注入该记忆；无关话题零注入。

## 两步验证

- 第一步 · 纯逻辑单测：`test-hooks-logic.mjs` 14/14（错误码→卡、decision 注入、retry 改写）+ `test-memory-logic.mjs` 17/17（指令解析、关键词、匹配、注入、治理、序列化）。
- 第二步 · 真实 cordis 运行时：`test-hooks-runtime.mjs` 10/10（注入、短路、放行、prepend 顺序）+ `test-memory-runtime.mjs` 9/9（用临时 DSH_HOME 隔离，验证捕获落盘、命中注入、forget 删除、公共对话不写盘）。
- P2 纠正学习：`test-correction-logic.mjs` 10/10（反驳句识别、合并更新）+ `test-correction-runtime.mjs` 9/9（落盘、更新、不误捕获、显式优先、纠正后可注入）。
- P3 模式沉淀：`test-pattern-logic.mjs` 9/9（阈值触发、幂等、源删除清理）+ `test-pattern-runtime.mjs` 7/7（反复纠正触发、模式更新、可注入、源删除清理）。
- P4 知识图谱：`test-graph-logic.mjs` 24/24（建图阈值、多跳、衰减、限流、去重、前缀、直接命中内部去重、边缓存复用/失效/签名）+ `test-graph-runtime.mjs` 7/7（种子召回强关联、无种子不召回、hits 不虚增、弱关联不误召回、源与 pattern 不重复注入）。
- P5 全程脱敏：`test-redact-logic.mjs` 20/20（敏感类型识别、不误伤、幂等、关键词过滤、条目级网关）+ `test-redact-runtime.mjs` 5/5（写入侧落盘脱敏、历史遗留明文清洗、注入不外泄、普通记忆不误伤）。
- 性能优化：`test-hit-buffer-logic.mjs` 16/16（累积、不可变、忽略无 id、阈值判定、合并落盘、空安全）。十三套合计 157/157 通过。

运行时测试通过 `verify/_env.mjs` 自动探测本机 cordis 与 bundle 路径（支持 `DSH_CORDIS_PATH` / `DSH_ERROR_EVOLUTION_BUNDLE` 覆盖），任意机器 clone 后可直接跑通 157/157，不再依赖开发机绝对路径。

## 验证

对照实验：8 道错误场景题，A 组裸模型、B 组注入规约全文，匿名交给独立评审按标准答案打分。结果 A=11/16、B=16/16，达到预设阈值（差值 ≥ 4 且实验组 ≥ 13/16），确认规约有效后才封装为本插件。

## 来源

规约正文由本安装 DSH 0.2.2-rc.5 的 `@deepseek-ai/dsh/docs/` 官方文档与运行时源码系统归纳而成，随包存为 `protocol.txt`。
