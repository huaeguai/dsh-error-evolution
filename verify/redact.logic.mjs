/**
 * dsh-error-evolution · 脱敏纯逻辑（与 DSH 运行时解耦，可独立单测）
 *
 * 目标：自我进化全程不落盘、不注入用户敏感信息。
 * 策略：不可逆占位符替换——原文不保留、不做可逆映射表（可逆=原文仍在内存/磁盘，
 * 违背“不碰”）。redact 幂等：脱敏后的文本再次脱敏不再变化。
 *
 * 纯函数，无 fs / 无 DSH 依赖。
 */

const PH = (type) => `[REDACTED:${type}]`

/** Luhn 校验：用于银行卡，避免把普通长数字误判为卡号 */
function luhn(digits) {
  let sum = 0
  let alt = false
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits.charCodeAt(i) - 48
    if (d < 0 || d > 9) return false
    if (alt) { d *= 2; if (d > 9) d -= 9 }
    sum += d
    alt = !alt
  }
  return sum % 10 === 0
}

/** 规则按顺序执行；keep 捕获组前缀保留；validate 命中后再判定是否真脱敏 */
const RULES = [
  // PEM 私钥块（含换行，先处理避免内部片段被别的规则切碎）
  { type: 'PRIVATE_KEY', re: /-----BEGIN (?:[A-Z ]+ )?PRIVATE KEY-----[\s\S]*?-----END (?:[A-Z ]+ )?PRIVATE KEY-----/g },
  // JWT（三段 base64url，前两段以 eyJ 开头）
  { type: 'JWT', re: /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g },
  // 已知厂商 token 前缀
  { type: 'API_KEY', re: /\b(?:sk-[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{20,}|xox[baprs]-[A-Za-z0-9-]{12,}|(?:AKIA|ASIA)[A-Z0-9]{16}|AIza[A-Za-z0-9_-]{20,}|ya29\.[A-Za-z0-9_-]{20,})\b/g },
  // 赋值型密钥：保留 key 名与引号
  { type: 'SECRET', re: /(\b(?:Bearer\s+|api[_-]?key\s*[:=]\s*|access[_-]?token\s*[:=]\s*|refresh[_-]?token\s*[:=]\s*|secret\s*[:=]\s*|password\s*[:=]\s*|passwd\s*[:=]\s*|pwd\s*[:=]\s*))(["']?)([A-Za-z0-9_\-.+\/=]{6,})\2/gi, keep: [1, 2] },
  { type: 'SECRET', re: /((?:密码|密钥|口令|令牌)\s*[:：是为])\s*(["']?)([A-Za-z0-9_\-.+\/=]{4,})\2/g, keep: [1, 2] },
  // URL 内联凭据：保留协议头，尾部 @ 保留
  { type: 'CREDENTIAL', re: /([a-z][a-z0-9+.-]*:\/\/)[^/@\s:]+:[^/@\s]+@/gi, keep: [1], tail: '@' },
  // 邮箱
  { type: 'EMAIL', re: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g },
  // 中国大陆手机号
  { type: 'PHONE', re: /\b1[3-9]\d{9}\b/g },
  // 身份证号（18 位，末位可为 X）；拒绝全同数字避免误伤
  { type: 'ID_CARD', re: /\b\d{17}[\dXx]\b/g, validate: (m) => !/^(\d)\1{16}[\dXx]$/.test(m) },
  // 银行卡（16-19 位，Luhn 校验通过才脱敏）
  { type: 'BANK_CARD', re: /\b\d{16,19}\b/g, validate: (m) => luhn(m) },
]

/**
 * 对文本脱敏。返回 { text, hits:[{type, matched}] }；hits 仅供诊断，不含可用原文映射。
 */
export function redact(text) {
  let out = String(text ?? '')
  const hits = []
  for (const rule of RULES) {
    out = out.replace(rule.re, (...args) => {
      const matched = args[0]
      const groups = args.slice(1, args.length - 2)
      if (rule.validate && !rule.validate(matched, groups)) return matched
      const prefix = (rule.keep ?? []).map(i => groups[i - 1] ?? '').join('')
      const replacement = `${prefix}${PH(rule.type)}${rule.tail ?? ''}`
      hits.push({ type: rule.type, matched })
      return replacement
    })
  }
  return { text: out, hits }
}

/** 便捷：只要脱敏后字符串 */
export function redactText(text) {
  return redact(text).text
}

/**
 * 过滤关键词：落在敏感片段里的词在脱敏文本中已不存在，直接剔除；
 * 占位符自身抽出的通用词（redacted / email 等）保留，无害。
 */
export function redactKeywords(keywords, safeContent) {
  if (!Array.isArray(keywords)) return []
  const safe = String(safeContent ?? '')
  return keywords.filter(k => {
    const s = String(k ?? '')
    return s.length > 0 && safe.includes(s)
  })
}

/**
 * 脱敏一整组记忆条目：content 替换为占位符，keywords 剔除落在敏感片段里的词。
 * 不改入参。返回 { entries, hits:[{id, types}] }，hits 仅诊断用。
 * 这是 store 层双向网关的核心：落盘前 + 读出时都调用，清洗历史遗留数据。
 */
export function redactEntries(entries) {
  const list = Array.isArray(entries) ? entries : []
  const hits = []
  const cleaned = list.map(e => {
    if (!e || typeof e !== 'object') return e
    const safe = redact(e.content)
    if (safe.hits.length > 0) {
      hits.push({ id: e.id, types: [...new Set(safe.hits.map(h => h.type))] })
    }
    return {
      ...e,
      content: safe.text,
      keywords: redactKeywords(e.keywords, safe.text),
    }
  })
  return { entries: cleaned, hits }
}
