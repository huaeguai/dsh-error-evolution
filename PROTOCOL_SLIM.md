# DSH 错误处置规约 · 精简版

凡错误先读结构化字段（code / error.name / error.code / status / isError / finish.kind / stop_reason / runnerFailed / denied），按 code 路由，不按文本猜。机械错误先修机制，不换模型；只有 stop_reason:"refusal"→CONTENT_REFUSED 是内容拒绝，宣告拒答，≠MALFORMED_RESPONSE，不重试换模型。审批/guard/sandbox 拒绝即停，不重试不绕过；取证后用 sandbox_permissions+justification 一次性提权。

## 按处置动作分组
- 参数/schema（INVALID_ARGS/ToolArgsError/INVALID_TOOL_OUTPUT/JsonSchemaError）：按 schema 修必填/类型/enum/const/oneOf/items/required/additionalProperties，null 占位视为未提供；修工具实现/输出 schema/渲染，不原样重试、不改模型、不在 pre-execute 重写。
- 中止/不可用（APPROVAL_REJECTED/CANCELLED/UNAVAILABLE/ABORTED/ABORTED_BEFORE_DISPATCH）：保留取消语义即停；unavailable/cancelled≠放行，custom≠预设目标。
- 工具/服务缺失（UNKNOWN_TOOL/TOOL_CONTEXT_UNAVAILABLE/LSP_UNAVAILABLE）：补可见性/restrict/步骤准入、补 Agent/服务/turn 上下文、注册 LSP 提供方；不猜同名工具、不当拒答。
- 传输网关（HTTP_<n>/网关404/gateway/peer-disposed/gateway/lookup-unavailable/gateway/internal/session/not-found/session/agent-busy）：按 code 路由；404 用两段式 POST /api/<ns>/<method>+具名 args；peer 重取、lookup 补齐、session 按状态，不当业务错误。
- 附件（ATTACHMENT_NOT_FOUND/CORRUPT/READ_FAILED/INVALID_IMAGE/IMAGE_TOO_LARGE）：按具体 code 修路径/损坏/读取/准入，≠UNKNOWN，先捕获 HarnessError 再 AttachmentError。
- 截断（FS_TOO_LARGE/truncated/<response clipped>/max-tokens/lossy/spillPath）：读 spill/完整输出路径/locator，尾≠全文；max-tokens 半成品调用丢弃；job lossy 读 spillPath、wait 收 terminal 再 read，≠中断。
- 存储未知态（unknown-state/sourceDeleted:false）：停止该领域、关闭重开检查，≠原子成功/回滚。
- 运行时：job 用 wait 收 terminal；PTC 按 PtcRunFailure.kind 分支、worker-exit=OOM、错误在 error 字段非 reject；workflow stopReason 非 completed 兑现 error、fatal 重抛；subagent delivery-unavailable 稍后重试/not-resumable 新建；send_message 成功仅 inbox 接受；ManualCompactionErrorCode 中 changed/summary 不写替换、commit 部分变更；schedule_conflict 先 view 再改；incompatible-version/engines.dsh 换语义版本、版本豁免先警告。
- 配置导入/导出冲突（planId/strategy/pathMappings/回滚快照）：文档未覆盖，如实标注，按工具返回处理，不臆造流程。

## 禁止重犯
原样重复非法参数；机械错误当内容拒绝；CONTENT_REFUSED 当机械错误；机械错误换模型；拒绝当网络错误重试或绕过；截断尾当全文；执行半成品调用；按文本猜错；附件一律兜底 UNKNOWN；targetKey 当绝对路径；混淆 FS 三态；只看退出码判 runner；unavailable/cancelled 当放行；存储写入被拒后继续用同一快照。
