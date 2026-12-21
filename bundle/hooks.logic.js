import { randomUUID } from 'node:crypto'

/**
 * dsh-error-evolution · 两个 hook 的纯逻辑核心（与 DSH 运行时解耦，可独立单测）
 *
 * Hook A · tools/post-execute 错误分流卡
 *   - 输入：ToolExecutionResult（失败时 result.error.info.code 可读）
 *   - 输出：一张按错误码命中的「处置提示卡」文本；成功或未知码返回 undefined
 *   - 永不 veto、永不改写结果，只经 additionalContexts 注入
 *
 * Hook B · agent/request-error 防误重试网关
 *   - 输入：LlmFailure.code + 下游 RequestErrorAction
 *   - 输出：改写后的 RequestErrorAction：语义类错误的 retry 被短路成 undefined
 *   - 必须 prepend:true 抢在 dsh-llm-retry 之前
 */

export const ERROR_SOURCE = Object.freeze({ kind: 'dsh-error-evolution' })

/** Hook A: 错误码 → 精简处置卡（单一职责，按码 O(1) 命中） */
export const ERROR_CARDS = Object.freeze({
  // 参数 / schema
  INVALID_ARGS: '参数错误：按工具 schema 修正必填/类型/enum/const/oneOf/items/required/additionalProperties；null 占位视为未提供。不要原样重试，不要在 pre-execute 重写参数。',
  ToolArgsError: '参数错误：按工具 schema 修正必填/类型/enum/const/oneOf/items/required/additionalProperties；null 占位视为未提供。不要原样重试。',
  INVALID_TOOL_OUTPUT: '工具输出不合 schema：修工具实现、输出 schema 或渲染元数据，不要继续改模型参数。',
  ToolOutputError: '工具输出不合 schema：修工具实现、输出 schema 或渲染元数据，不要继续改模型参数。',
  JsonSchemaError: 'schema 格式错误：按报告路径修 schema，移除不支持的关键字，不要把错误丢给模型猜。',
  // 工具 / 服务缺失
  UNKNOWN_TOOL: '工具未注册：检查可见性、restrict 排除、步骤准入；不要猜同名工具，不要当内容拒绝。',
  TOOL_CONTEXT_UNAVAILABLE: '缺少 Agent/服务/turn 上下文：补齐上下文，不要换模型。',
  LSP_UNAVAILABLE: '无语言服务提供方：注册 LSP 提供方（如 @deepseek-ai/dsh-lsp-stdio）后重试，不要当拒答。',
  // 中止 / 不可用
  APPROVAL_REJECTED: '审批被拒：停止该路径，不重试、不绕过；确需更宽权限时先取证再用 sandbox_permissions + justification 一次性申请。',
  CANCELLED: '已取消：保留取消语义，不把取消当成功。',
  UNAVAILABLE: '应答者不可用：停止并补齐审批通道；unavailable 不等于放行。',
  ABORTED: '调用方中止：保留取消语义，不把中止转成成功。',
  ABORTED_BEFORE_DISPATCH: '分发前中止：保留取消语义，不包装信号伪装恢复。',
  TOOL_TIMEOUT: '工具分发超时：工具已到 quiescence，wrapper 恢复自身 signal；不要无限重试。',
  // 上下文 / 图片卸载
  CONTEXT_WINDOW_EXCEEDED: '上下文溢出：按 code 走压缩路径，不按提供方文本猜错。',
  IMAGE_OFFLOAD_REQUIRED: '需卸载图片：按 offloadImages 与 image/offload 记录卸载后重试该 step，不要无脑重试整请求。',
  // 附件
  ATTACHMENT_NOT_FOUND: '附件路径不存在：修路径，不要兜底为 UNKNOWN。',
  ATTACHMENT_CORRUPT: '附件损坏：重新获取有效附件，不要原样重试。',
  ATTACHMENT_READ_FAILED: '附件读取失败：按具体 code 修读取，不要兜底为 UNKNOWN。',
  INVALID_IMAGE: '图片无效：按具体 code 修图片准入，不要兜底为 UNKNOWN。',
  IMAGE_TOO_LARGE: '图片过大：按准入上限处理，不要兜底为 UNKNOWN。',
  // 沙箱
  SANDBOX_UNAVAILABLE: '沙箱基础设施不可用：按基础设施故障处理，不要当普通命令失败反复重试。',
  SANDBOX_PREPARATION_FAILED: '沙箱准备失败：修 cwd/临时根/后端，不要反复重试。',
  SANDBOX_INVALID_TEMP_ROOT: '临时根无效：修临时根配置。',
  SANDBOX_INVALID_ROOT: '根路径无效：修根路径配置。',
  FS_SANDBOX_DENIED: '沙箱策略拒绝：停止当前路径，仅在取证后用更宽权限一次性重试，不换 shell 绕过。',
  // 文件系统
  FS_NOT_FOUND: '文件缺失：创建走 createIfAbsent；edit/delete 需先观测，不要对缺失目标反复 edit。',
  FS_NOT_OBSERVED: '文件未观测：先观测再 edit/delete。',
  FS_STALE_VERSION: '版本陈旧：重取版本后再写，不要用旧快照。',
  FS_PATCH_MISMATCH: '补丁不匹配：按 code 分支重取版本。',
  FS_ALREADY_EXISTS: '目标已存在：不要重复创建。',
  FS_NOT_DIRECTORY: '目标不是目录：修正路径类型。',
  FS_NOT_REGULAR_FILE: '目标不是普通文件：修正路径类型。',
  FS_PERMISSION_DENIED: '权限被拒：EACCES/EPERM → PERMISSION_DENIED，按权限处理。',
  FS_IO_ERROR: 'IO 错误：按 FS_IO_ERROR 分支处理。',
  // 截断
  FS_TOO_LARGE: '读取被容量截断：读完整输出路径或 spill 路径，用有界窗口，不要把尾部当全文。',
  TRUNCATED: '输出被截断：读 spill/完整输出路径，不要把尾部当全文。',
  // 存储未知态
  UNKNOWN_STATE: '存储写入结果未知：停止使用该领域，关闭后重开检查，不要用同一快照重试。',
  // 配置
  INVALID_CONFIG: '配置无效：按 timing/字段修正组合，不要持久化无效组合。',
  INCOMPATIBLE_VERSION: '版本不兼容：修正 engines.dsh 范围或换兼容版本，不要用 workspace: 作 engines.dsh。',
})

/** Hook A 纯函数：给定失败码，返回处置卡文本；成功/未知码返回 undefined */
export function cardForCode(code) {
  if (typeof code !== 'string' || code.length === 0) return undefined
  return ERROR_CARDS[code] ?? undefined
}

/** Hook A 纯函数：从 ToolExecutionResult 里提取错误码（失败路径 result.error.info.code） */
export function toolErrorCode(result) {
  if (!result || result.isError !== true) return undefined
  const info = result.error?.info
  if (!info || typeof info !== 'object') return undefined
  return typeof info.code === 'string' ? info.code : undefined
}

/**
 * Hook A 纯函数：给定下游 PostToolDecision 与命中卡，构造注入后的 decision。
 * 永不 veto：保留下游 kind/content/value，只 prepend 一张 UserMessage 到 additionalContexts。
 */
export function enrichPostToolDecision(downstream, card) {
  const base = downstream && typeof downstream === 'object' ? downstream : { kind: 'accept' }
  if (!card) return base
  const message = {
    id: randomUUID(),
    role: 'user',
    content: [{ type: 'text', text: card }],
    source: { ...ERROR_SOURCE, form: 'notice', summary: 'error-handling-card' },
  }
  return { ...base, additionalContexts: [message, ...(base.additionalContexts ?? [])] }
}

/**
 * Hook B 常量：语义类失败码——这些是「修机制/宣告拒答」类，绝不能被 llm-retry 当成普通传输错误重试。
 * 与 LLM_FAILURE_CODES 对齐：CONTENT_REFUSED 是拒答（≠MALFORMED_RESPONSE）；凭据/授权/参数类修机制即可。
 */
export const NON_RETRYABLE_CODES = Object.freeze(new Set([
  'CONTENT_REFUSED',
  'INVALID_CREDENTIAL',
  'MISSING_CREDENTIAL',
  'ACCOUNT_SIGN_IN_REQUIRED',
  'ACCOUNT_TOKEN_INVALID',
  'AUTH',
  'INVALID_REQUEST',
  'INVALID_CONFIG',
  'UNKNOWN_MODEL',
  'MODEL_UNSUPPORTED',
  'NO_ADAPTER',
  'NO_CREDENTIAL_STORE',
  'NO_DISCOVERY',
  'UNSUPPORTED_CONTENT',
  'UNSUPPORTED_OPTION',
  'UNSUPPORTED_REASONING_EFFORT',
]))

/** 必须放行给内建恢复的码：上下文溢出与图片卸载由 compaction 插件处理，不能短路。 */
export const PASS_THROUGH_CODES = Object.freeze(new Set([
  'CONTEXT_WINDOW_EXCEEDED',
  'IMAGE_OFFLOAD_REQUIRED',
]))

/**
 * Hook B 纯函数（前置短路）：语义类错误在 prepend 位置直接返回 undefined，
 * 不调用 next() —— 这样连 dsh-llm-retry 的 backoff 事件与休眠副作用都不会发生。
 * 放行码与未知码返回 false，继续 next() 让内建 compaction/retry 工作。
 */
export function shouldShortCircuitRequestError(failureCode) {
  return typeof failureCode === 'string' && NON_RETRYABLE_CODES.has(failureCode)
}

/**
 * Hook B 纯函数：给定 failure.code 与下游 RequestErrorAction，返回改写后的 action。
 * 规则：
 *   1) 放行码（CONTEXT_WINDOW_EXCEEDED / IMAGE_OFFLOAD_REQUIRED）无条件保留下游决策；
 *   2) 语义类码若下游决定 retry，短路成 undefined（不重试、不换模型）；
 *   3) 其余码（传输/配额/超时等 retryChoice）原样保留下游决策。
 */
export function reconcileRequestErrorAction(failureCode, downstreamAction) {
  if (typeof failureCode !== 'string') return downstreamAction
  if (PASS_THROUGH_CODES.has(failureCode)) return downstreamAction
  if (NON_RETRYABLE_CODES.has(failureCode)) {
    if (downstreamAction && downstreamAction.kind === 'retry') return undefined
  }
  return downstreamAction
}
