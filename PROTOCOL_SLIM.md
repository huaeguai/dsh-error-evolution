# DSH 错误处置规约 · 精简版

凡错误先读结构化字段（code / error.name / error.code / status / isError / finish.kind / stop_reason / runnerFailed / denied），按 code 路由，不按文本猜。机械错误先修机制，不换模型；只有 stop_reason:"refusal"→CONTENT_REFUSED 是内容拒绝，宣告拒答，≠MALFORMED_RESPONSE，不重试换模型。审批/guard/sandbox 拒绝即停，不重试不绕过；取证后用 sandbox_permissions+justification 一次性提权。

## 按处置动作分组
- 参数/schema（INVALID_ARGS/ToolArgsError/INVALID_TOOL_OUTPUT/JsonSchemaError）：按 schema 修必填/类型/enum/const/oneOf/items/required/additionalProperties，null 占位视为未提供；修工具实现/输出 schema/渲染，不原样重试、不改模型、不在 pre-execute 重写。
- 中止/不可用（APPROVAL_REJECTED/CANCELLED/UNAVAILABLE/ABORTED/ABORTED_BEFORE_DISPATCH）：保留取消语义即停；unavailable/cancelled≠放行，custom≠预设目标。
- 工具/服务缺失（UNKNOWN_TOOL/TOOL_CONTEXT_UNAVAILABLE/LSP_UNAVAILABLE）：补可见性/restrict/步骤准入、补 Agent/服务/turn 上下文、注册 LSP 提供方；不猜同名工具、不当拒答。
- 传输网关（HTTP_<n>/网关404/gateway/peer-disposed/gateway/lookup-unavailable/gateway/internal/session/not-found/session/agent-busy）：按 code 路由；404 用两段式 POST /api/<ns>/<method>+具名 args；peer 重取、lookup 补齐、session 按状态，不当业务错误。
- 附件（ATTACHMENT_NOT_FOUND/CORRUPT/READ_FAILED/INVALID_IMAGE/IMAGE_TOO_LARGE）：按具体 code 修路径/损坏/读取/准入，≠UNKNOWN，先捕获 HarnessError 再 AttachmentError。
- 沙箱（SANDBOX_*/FS_SANDBOX_DENIED/[sandbox:file access denied]/partial）：fail-closed 按基础设施故障；策略拒绝停+取证后一次性提权，不换 shell 绕过；runnerFailed 看非零退出+stderr 致命签名+allowedExitCodes，退出码单独≠证据；partial 要求绝对边界时拒绝，≠full。
- 文件系统（FS_NOT_FOUND/OBSERVED/STALE_VERSION）：createIfAbsent/先观测/重取版本；FS_PATCH_MISMATCH/SAME_TARGET/ALREADY_EXISTS/NOT_DIRECTORY/NOT_REGULAR_FILE/IO_ERROR/PERMISSION_DENIED：ENOENT→NOT_FOUND、EACCES/EPERM→PERMISSION_DENIED、EISDIR→NOT_REGULAR_FILE；targetKey≠绝对路径。
- 截断（FS_TOO_LARGE/truncated/<response clipped>/max-tokens/lossy/spillPath）：读 spill/完整输出路径/locator，尾≠全文；max-tokens 半成品调用丢弃；job lossy 读 spillPath、wait 收 terminal 再 read，≠中断。
- 存储未知态（unknown-state/sourceDeleted:false）：停止该领域、关闭重开检查，≠原子成功/回滚。
- 超时（TOOL_TIMEOUT/TIMEOUT/providerRetryAfterMs/promoteOnTimeout）：quiescence 后 wrapper 恢复 signal；LLM 超时与中止分开；providerRetryAfterMs 仅诊断事实；前台超时转后台 job 用 job_output/job_kill 收集，≠已死。
- 上下文（CONTEXT_WINDOW_EXCEEDED/IMAGE_OFFLOAD_REQUIRED）：按 code 走压缩；按 offloadImages 与 image/offload 记录卸载后重试该 step。
- 运行时：job 用 wait 收 terminal；PTC 按 PtcRunFailure.kind 分支、worker-exit=OOM、错误在 error 字段非 reject；workflow stopReason 非 completed 兑现 error、fatal 重抛；subagent delivery-unavailable 稍后重试/not-resumable 新建/参数权限类按码改；send_message 成功仅 inbox 接受、独立等结果；中断回执 accepted 仅信号接受；mode:unknown 不恢复执行；ManualCompactionErrorCode 中 changed/summary 不写替换、commit 部分变更、persistence 已闭合未 flush；遗留 compaction/start 等闭合、早于 session/end-seed 视为陈旧；未知事件无 ignorable:true 拒绝重建；模型切换摘要失败保留 header 与缩减；skill list 不完整接受子集+警告、name 非 kebab-case 校验；TerminalBackendCleanupError/CLEANUP_FAILED 用 instanceof 或 code、读 spawnError/cleanupError；schedule_conflict 先 view 再改、input-invalid 按 timing 改、unknown-state 批量删后重开重读；投递回执 deliveredAt/messageId 仅收件箱写入；incompatible-version/engines.dsh 换语义版本、版本豁免先警告并取得明确许可；ManagementError unexpected-package 检查 bundle.update==='registry'；profile 模板重建先备份 cordis.patch.yml。
- 配置导入/导出冲突（planId/strategy/pathMappings/回滚快照）：文档未覆盖，如实标注，按工具返回处理，不臆造流程。

## 主动学习与自我纠错（本机 DSH 闭环）
卡住 / 结果不符 / 准备换方案、降标准、请用户付费或补充信息 → 先 `muse-active-learning`；无依赖操作一次 `Promise.all`；要工具立即调用，禁止空参数 finish=error；只用当前 SDK 存在的 API，参数用 object、路径用 `D:/...`；edit 先读原文精确复制 old_string；长脚本落盘再跑；批次逐项 try/catch，web_fetch SSL 失败改 curl -k；信息够就停；范围一次定调，元数据标签不写进回复。失败轨迹按 `last_line` 增量归纳、与 AGENTS.md 去重后固化；答完自我纠错，数据/链接/人物不编造，不知道就说不知道。

## 禁止重犯
原样重复非法参数；机械错误当内容拒绝；CONTENT_REFUSED 当机械错误；机械错误换模型；拒绝当网络错误重试或绕过；截断尾当全文；执行半成品调用；按文本猜错；providerRetryAfterMs 当立即重试；附件一律兜底 UNKNOWN；targetKey 当绝对路径；混淆 FS 三态；以为 resume/fork 后目录授权仍有效；只看退出码判 runner；unavailable/cancelled 当放行；存储写入被拒后继续用同一快照。
