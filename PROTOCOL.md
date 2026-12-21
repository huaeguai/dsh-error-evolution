# DSH 错误处置规约（自我进化知识 · 强制遵守）

来源：对 DeepSeek Harness 0.2.2-rc.5 安装目录下 `@deepseek-ai/dsh/docs/` 官方文档与运行时源码的系统归纳。凡遇到错误，先按本规约分类再处置；禁止凭直觉、凭自然语言文本或凭提供方原文猜错。

## 一、总则（按顺序执行）

1. **先读结构化字段**：`code` / `error.name` / `error.code` / `status` / `isError` / `finish.kind` / `stop_reason` / `runnerFailed` / `denied`。按 code 路由，不按报错文本判断。
2. **分流机械错误与内容拒绝**：机械错误（schema / 工具 / 沙箱 / 网关 / 附件 / 传输 / 上下文）先修机制，不贸然换模型；只有 `stop_reason:"refusal"` → `CONTENT_REFUSED` 才是模型内容拒绝。
3. **策略拒绝不绕过**：审批 / guard / sandbox 拒绝 → 停止，不重试、不换路绕过。确需更宽权限时，先拿到拒绝证据，再用 `sandbox_permissions` + `justification` 请求一次性更宽权限并说明原因。
4. **不重复无效动作**：不原样重复非法参数；不把截断尾部当全文；不忽略 `unknown-state` / `sourceDeleted:false` / `truncated` / `lossy`。

（完整规约见 bundle/protocol.txt，含分类速查表、禁止清单、判断口诀、运行时/会话/插件类错误处置。）
