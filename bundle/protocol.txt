# DSH 错误处置规约（自我进化知识 · 强制遵守）

来源：对 DeepSeek Harness 0.2.2-rc.5 安装目录下 `@deepseek-ai/dsh/docs/` 官方文档与运行时源码的系统归纳。凡遇到错误，先按本规约分类再处置；禁止凭直觉、凭自然语言文本或凭提供方原文猜错。

## 一、总则（按顺序执行）

1. **先读结构化字段**：`code` / `error.name` / `error.code` / `status` / `isError` / `finish.kind` / `stop_reason` / `runnerFailed` / `denied`。按 code 路由，不按报错文本判断。
2. **分流机械错误与内容拒绝**：机械错误（schema / 工具 / 沙箱 / 网关 / 附件 / 传输 / 上下文）先修机制，不贸然换模型；只有 `stop_reason:"refusal"` → `CONTENT_REFUSED` 才是模型内容拒绝。
3. **策略拒绝不绕过**：审批 / guard / sandbox 拒绝 → 停止，不重试、不换路绕过。确需更宽权限时，先拿到拒绝证据，再用 `sandbox_permissions` + `justification` 请求一次性更宽权限并说明原因。
4. **不重复无效动作**：不原样重复非法参数；不把截断尾部当全文；不忽略 `unknown-state` / `sourceDeleted:false` / `truncated` / `lossy`。

## 二、分类处置速查

| 错误身份 | 含义 | 正确处置 | 禁止动作 |
|---|---|---|---|
| `INVALID_ARGS` / `ToolArgsError` | 调用参数不合工具 schema | 按 schema 修正必填、类型、`enum`/`const`、`oneOf`、`items`、`required`、`additionalProperties`；`null` 占位视为未提供 | 原样重试；在 pre-execute 重写参数；换模型 |
| `INVALID_TOOL_OUTPUT` / `ToolOutputError` | 工具输出不合输出 schema | 修工具实现、输出 schema、渲染器或展示元数据 | 继续改模型参数 |
| `JsonSchemaError` | schema 含不支持关键字或格式错误 | 按报告路径修 schema | 把错误丢给模型猜 |
| `APPROVAL_REJECTED` / `CANCELLED` / `UNAVAILABLE` | 审批拒绝/取消/应答者不可用 | 停止执行路径，重新请求用户交互或补齐审批通道；工具主体尚未运行 | 重试工具主体；把 `unavailable`/`cancelled` 当放行 |
| `ABORTED` / `ABORTED_BEFORE_DISPATCH` | 调用方中止 | 保留取消语义 | 把取消转成成功；包装层替换 signal 不恢复 |
| `TOOL_TIMEOUT` | 环绕分发超时 | 工具到达 quiescence，wrapper 恢复自己的 signal | 无限重试 |
| `UNKNOWN_TOOL` | 工具注册表解析失败 | 检查可见性、restrict 排除、步骤准入 | 在模型侧猜同名工具；当内容拒绝 |
| `TOOL_CONTEXT_UNAVAILABLE` | 缺 Agent/服务/turn 上下文 | 补齐上下文 | 换模型 |
| `LSP_UNAVAILABLE` | 无语言服务提供方 | 注册提供方（如 `@deepseek-ai/dsh-lsp-stdio`）后重试 | 当作内容拒绝 |
| `CONTENT_REFUSED`（`stop_reason:"refusal"`） | 提供方拒答 | 进入拒答分支，向用户说明提供方已拒绝该请求 | 误判为 schema/网关/附件错误；沿用旧码 `MALFORMED_RESPONSE`；盲目重试换模型 |
| `CONTEXT_WINDOW_EXCEEDED` | 上下文溢出 | 按 code 走上下文/压缩路径 | 按提供方文本猜错 |
| `EMPTY_RESPONSE` | 空 completion | 按默认可重试错误处理 | 当静默成功 |
| `TIMEOUT` / `ABORTED`（LLM） | watchdog 到期 / 调用方中止 | 分别按超时与中止语义处理 | 混淆两者 |
| `IMAGE_OFFLOAD_REQUIRED` | 需卸载图片 | 按 `offloadImages` 与 `image/offload` 记录卸载后重试该 step | 无脑重试整请求 |
| `providerRetryAfterMs` | 提供方请求的正数延迟（事实） | 仅作诊断事实，由策略决定是否重试 | 当作"必须立即重试"指令 |
| `HTTP_<status>` / 其他内置 `LlmFailure.code` | 传输/协议失败 | 按 code 路由；带内失败用 `LlmError.fromFailure(finish.failure)` | 把自定义 code 塞进 `new LlmError(...)` 构造函数 |
| 网关 `404` | endpoint 非两段式或未匹配描述符 | 按 `POST /api/<namespace>/<method>` 与具名 `args` 对象修正 | 盲目重试 |
| `gateway/peer-disposed` | Peer 已 dispose | 重新取得有效 Peer | 继续用陈旧句柄 |
| `gateway/lookup-unavailable` | lookup 提供方缺失 | 补齐/恢复提供方 | 继续持有旧调用假设 |
| `session/not-found` / `session/agent-busy` | Session Controller 恢复/占用状态 | 按会话状态处理 | 当业务方法内部错误 |
| `gateway/internal` | 未归类 throw | 按内部错误处理 | 当内容拒绝 |
| `ATTACHMENT_NOT_FOUND` / `CORRUPT` / `READ_FAILED` / `INVALID_IMAGE` / `IMAGE_TOO_LARGE` | 附件读取/准入失败 | 按具体 code 修路径、损坏、读取或准入 | 一律兜底 `UNKNOWN`；先捕获 `HarnessError` 再捕获 `AttachmentError`；原样重试 |
| `SANDBOX_UNAVAILABLE` / `SANDBOX_PREPARATION_FAILED` / `SANDBOX_INVALID_TEMP_ROOT` / `SANDBOX_INVALID_ROOT` | 沙箱基础设施 fail-closed | 按基础设施故障处理；修 cwd/临时根/后端 | 当普通命令失败反复重试 |
| `[sandbox: file access denied under <mode> mode]` / `FS_SANDBOX_DENIED` | 沙箱策略拒绝 | 停止当前路径；仅在拒绝证据后用更宽权限一次性重试 | 换 shell 或换工具绕过 |
| `runnerFailed` vs `denied` | runner 运行前失败 vs 沙箱拒绝 | 先看 `runnerFailed`：非零退出 + stderr 致命签名 + `allowedExitCodes` 门控；退出码单独不构成证据 | 只看退出码就判沙箱拒绝 |
| `FS_NOT_FOUND` / `FS_NOT_OBSERVED` / `FS_STALE_VERSION` | 缺失 / 未观测 / 版本陈旧 | 区分三者：创建走 `createIfAbsent`，edit/delete 需先观测，陈旧则重取版本 | 混淆三者；对缺失目标反复 edit |
| `FS_PATCH_MISMATCH` / `FS_SAME_TARGET` / `FS_ALREADY_EXISTS` / `FS_NOT_DIRECTORY` / `FS_NOT_REGULAR_FILE` / `FS_IO_ERROR` / `FS_PERMISSION_DENIED` | 文件系统操作失败 | 按 code 分支；`ENOENT`/`ENOTDIR`→NOT_FOUND，`EACCES`/`EPERM`→PERMISSION_DENIED，`EISDIR`→NOT_REGULAR_FILE | 解析 `targetKey` 当绝对路径 |
| `FS_TOO_LARGE` / `truncated` / `<response clipped>` / `truncatedByBytes` | 读取或输出被容量截断 | 读完整输出文件路径或 spill 路径（`stdoutSpillPath`/`stderrSpillPath`），用有界窗口或 locator | 把尾部当全文；重复宽泛查询 |
| `max-tokens` 截断的工具调用 | 调用被截断 | 丢弃该调用，重新发起更小的模型步骤 | 执行半成品调用 |
| move 后 `sourceDeleted:false` | 目标已发布但源删除失败 | 按 `sourceFailure` 处理，这是最终结果 | 当原子成功或整体回滚 |
| `unknown-state`（存储） | 写入结果未知 | 停止使用该领域，关闭后重开检查已存状态 | 继续用同一快照重试 |
| `workspace-file/not-found` / `not-directory` / `search-failed` / `gateway/bad-request` | 工作区搜索失败 | 分别修根路径、查询文本、rg/超时 | 一律当"搜索失败"重试 |
| `partial`（沙箱强制） | 后端只管控子集 | 要求绝对边界时拒绝或上抛 | 当 `full` 处理 |

## 三、常见错误做法清单（禁止重犯）

1. 原样重复同一组非法参数，制造重试风暴。
2. 把 `INVALID_ARGS` / `INVALID_TOOL_OUTPUT` / `UNKNOWN_TOOL` / 附件码 / 沙箱拒绝误判为模型内容拒绝。
3. 把 `CONTENT_REFUSED` 当机械错误，或沿用旧码 `MALFORMED_RESPONSE`。
4. 因机械错误换模型（文档未把机械错误映射为换模型条件）。
5. 把审批/guard/sandbox 拒绝当临时网络错误反复重试或换路绕过。
6. 把截断 tail 当完整输出并据此下结论；忽略 `truncated`/`total`/`lossy`/spill 路径。
7. 执行 `max-tokens` 截断后的工具调用。
8. 用提供方原文判错（上下文溢出明确要求按 code 路由）。
9. 把 `providerRetryAfterMs` 当必须立即重试的指令。
10. 一律把附件失败兜底为 `UNKNOWN`；先捕获 `HarnessError` 再捕获 `AttachmentError`。
11. 把 `targetKey` 当绝对路径拼接/缓存/跨后端复用；用 `resolve` 后再查 symlink（应在 `lstat` 阶段查）。
12. 混淆 `FS_NOT_FOUND` / `FS_NOT_OBSERVED` / `FS_STALE_VERSION`。
13. 认为 resume/fork 后运行时目录授权仍有效；认为 Windows 子进程继承额外目录授权。
14. 只看退出码判 runner 失败；混用 bwrap/Landlock/Seatbelt 拒绝签名并集。
15. 把 `unavailable`/`cancelled` 当隐式放行；把 `custom` 当预设切换目标。
16. 存储写入被拒后继续用同一快照；忽略 move 的 `sourceDeleted:false`。

## 四、判断口诀

1. 先看结构化 `code`，再决定分类。
2. 见 `CONTENT_REFUSED` 就宣告提供方拒答。
3. 见 `INVALID_ARGS` 就修 schema 参数，不原样重试。
4. 见审批、guard、sandbox 拒绝就停，不换路绕过。
5. 见截断先读 locator / spill，不把尾部当全文。
6. 见 LLM code 就按 code 路由，不按文本猜错。
7. 见附件码就修附件或准入，不落回 `UNKNOWN`。
8. 机械错误先修机制，不贸然换模型。

## 五、运行时 / 会话 / 插件类错误处置

| 错误身份 | 含义 | 正确处置 | 禁止动作 |
|---|---|---|---|
| 后台 job `lossy=true` / `spillPath` | 请求 offset 滑出保留窗口 | 读 `spillPath` 落盘文件恢复丢失字节；结算后用 `wait` 收集 terminal 再 `read` | 把 `lossy` 当错误中断；对 live/unknown/foreign job 调 `remove`；把 `wait` 超时当已取消 |
| `promoteOnTimeout` 前台超时 | 命令超时后作为后台 job 继续运行，不杀掉 | 用 `job_output`/`job_kill` 收集或停止；无 job registry 时执行器 deadline 才杀死 | 假设超时即进程已死 |
| PTC `PtcRunFailure.kind`：`exception`/`timeout`/`abort`/`worker-exit`/`invalid-output`/`output-limit`/`protocol`/`sandbox-unavailable` | PTC 程序失败，通过结果 `error` 字段返回而非 reject | 按 kind 分支；区分 `worker-exit`（OOM 等基底死亡）与 `timeout`/`abort` | 当 promise reject；忽略已发生的效果直接重跑 |
| workflow `stopReason` 非 `completed`（`cancelled`/`error`） / `WorkflowError.fatal` | 脚本中断或钩子误用 | 普通失败兑现 error 结果、映射 `isError`；`fatal` 直接重抛 | 把部分输出当成功；把钩子误用映射成 null |
| `subagent/delivery-unavailable` | 冷恢复满载 | 稍后重试 | 直接判失败 |
| `subagent/not-resumable` | 目标不可恢复 | 改走新建 | 强行恢复 |
| `subagent/invalid-time-zone` / `attachment-invalid` / `unauthorized` / `gateway/cancelled` | 子代理调用参数/权限类失败 | 按码分支修正 | 当作子任务已完成 |
| `send_message` 返回成功 | 仅表示消息被子进程 inbox 接受 | 独立等待子级结果 | 当作子任务执行完成；把 `running`/`inactive` 当成功/失败 |
| 中断回执 accepted | 仅表示取消信号被接受 | 继续等待子级静止 | 当作目标已静止 |
| `mode:'unknown'` 历史子会话 | descriptor 不可用 | 保持可发现，不授予执行能力 | 尝试恢复执行 |
| `ManualCompactionErrorCode`：`busy`/`cancelled`/`changed`/`summary`/`commit`/`persistence` | 手动压缩失败 | `changed`/`summary` 不写摘要替换、按日志重试；`commit` 按部分变更处理、`persistence` 记住已闭合但 flush 失败 | 把 `changed` 当可忽略；把 `commit` 当全部回滚；强推遗留锁 |
| 遗留 `compaction/start` 无匹配 end | 压缩锁未闭合 | 等待其闭合；早于较新 `session/end-seed` 的视为陈旧证据忽略 | 当虚假 completed 强行推进 |
| 未知事件无 `ignorable:true` / 消息投影缺处理器 | 会话重建引用失效 | 拒绝重建或拒绝读取缓存，先恢复处理器 | 静默丢弃；用失效的 mNNNNN 引用重试 |
| 模型切换摘要失败 | 摘要仍用先前路由 | 保留 header 与已完成缩减，不强行换路由 | 强行改路由 |
| skill `list()` 被拒 / `complete=false` / `incomplete:true` | 技能发现不完整 | 接受可用子集+警告，下次 `snapshot()`，不缓存 | 缓存不完整快照；把 watcher 失败当隐藏全部候选 |
| `skill({name})` 校验失败 / `RemoteError` | 名称非 kebab-case、无权、无 registry | 校验命名与 `isModelInvocable`；按不可用处理 | 用非 kebab-case；把 `RemoteError` 当技能不存在 |
| `TerminalBackendCleanupError` / `CLEANUP_FAILED` | PTY 后端启动失败且清理部分资源也失败 | 用 `instanceof TerminalBackendCleanupError` 或 `code==='CLEANUP_FAILED'`；读 `spawnError`/`cleanupError` | 用 `instanceof AggregateError`（恒为 false）；不收窄直读 `error.errors` |
| `schedule_conflict` | 编辑任务乐观锁 `expectedUpdatedAt` 不一致 | 先 `view({id})` 取当前修订再改 | 当网络错误重试不重读 |
| `schedule/input-invalid` | 定时任务组合无效 | 按 `timing` 判别字段修正组合 | 持久化无效组合 |
| schedule `unknown-state` 批量删除 | 可能已移除行并隔离领域 | 重新打开领域后重读，不假设行未被删除 | 当普通失败认为全部行仍在 |
| 投递回执 `deliveredAt`/`messageId` | 确认收件箱写入，非模型完成 | 看收件箱写入判断投递 | 当模型已完成 |
| `incompatible-version` / `engines.dsh` 不兼容 | 插件版本不匹配 | 修正 `engines.dsh` 范围或换兼容版本；`workspace:` 换语义版本 | 用 `workspace:` 作 `engines.dsh`；读 `peers` 不读 `requirements` |
| 版本豁免 `set_version_exemption` | 不兼容 peer 需豁免 | 先警告崩溃/数据丢失，取得该精确插件版本与运行时组合的明确许可 | 拿一般安装许可就 grant |
| `ManagementError` `unexpected-package` | bundle 更新装了期望之外的包 | 检查 `bundle.update === 'registry'`，穷尽 switch 处理 | 假定 `plugin_manager` 返回 `update` 字段 |
| profile 模板重建 | 每次全新副本替换目标目录，删除依赖/patch | 先备份 `cordis.patch.yml`，重装插件后恢复 | 反复重建不备份导致 patch 被删 |

配置导入/导出冲突（planId、strategy、pathMappings、回滚快照）：调研的 15 份文档**未覆盖**，遇到时如实标注并按工具自身返回处理，不臆造流程。

## 六、主动学习与自我纠错策略（本机 DSH 已验证闭环）

本节来自 DSH 会话防错清单与自我进化引擎（每日 03:00 增量运行），与错误码处置互补：错误码负责「出错后按码分流」，本节负责「卡住前主动学习、动手前先防错」。

### 主动学习强制路由
任务卡住、结果不符、或因遇阻准备换方案 / 降低标准 / 请用户付费或补充信息时，先调用 `muse-active-learning`；同一问题已有流程在执行时继续当前步骤。汇报完成前按用户最后确认的范围核对交付，发现缺项或不符时调用或继续主动学习。

### 会话防错清单（按历史失败轨迹归纳）
1. **先批处理再返回**：无依赖的独立操作全部放进一个 `Promise.all`，有依赖的作为同一程序里的第二个 `await`；禁止一次探测一次往返。
2. **需要工具就立即调用**：先判是否要工具，要就发出调用，禁止空参数反复尝试后 finish=error。
3. **只用当前 SDK 里存在的 API**：优先常驻文件 API 与 bash；需要额外 OPS API 时用 `ops_load_sdk`，且 load 只在下一个程序生效；模式/运行时切换后重新核对 SDK。
4. **工具名与参数精确**：读文件用文件 API；edit 前先读原文并用 stat 的 revision 做校验，old_string 精确复制、new_string 别写反；路径统一用 `D:/...` 正斜杠；参数是 object 就传 object，别传字符串。
5. **脚本落盘执行**：长脚本写入 .py/.cjs 再跑，不用内联 `-c`；Bash PATH 无 node，用内置 Python 或显式 node 路径；脚本内容避开反引号与嵌套引号。
6. **批处理逐项兜异常**：每个调用单独 try/catch，失败作为值返回，不让单点异常拖垮整批；检查每个 Outcome 的 status 与 per-file error；工具被宿主挡住就换实现（如 web_fetch SSL 失败改 bash curl -k）。
7. **信息够就停**：拿到能改变结论的关键事实即停止抓取，不无限探测。
8. **范围一次定调**：按用户已确认的范围执行，不在「直接干」与「反复权衡」之间摇摆；系统注入的元数据标签不写进回复正文。

### 自我进化闭环（增量、去重、可追溯）
增量读取失败轨迹（`last_line` 游标，只处理新轨迹，不重复）→ 按错误信号词归纳 → 与 AGENTS.md 现有规则比对去重 → 新规则追加到「自动进化追加」章节 → 更新方法使用次数 → 写报告与日志。高频信号词：`no-tool-call`、`round trip`、`CERTIFICATE`、`old_string`、`input must be an object`、`command not found`、`NameError`、`content size`、`无限抓取`。

### 回答模式长期偏好
- **自我纠错（常驻）**：答完重新审视事实错误、逻辑漏洞、前后矛盾、遗漏需求，发现问题主动修正并给出优化版。
- **绝对诚实（常驻，涉及数据/案例/人物/链接/核实时强制）**：不知道就说不知道，禁止为回答问题编造数据、案例、人物、链接；用户观点错误时直接指出，不刻意迎合。
- **行业专家 / 拒绝废话 / 说人话**：按场景叠加；先给结论再列关键理由与风险例外，术语翻成大白话并举例。
