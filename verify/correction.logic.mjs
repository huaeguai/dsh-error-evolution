import { keywordsOf } from './memory.logic.mjs'

/**
 * dsh-error-evolution · P2 纠正学习纯逻辑核心（与 DSH 运行时解耦，可独立单测）
 *
 * 闭环：用户纠正模型（「不对，应该用 X」「不是 npm，是 pnpm」）→ 自动从反驳句
 * 提取「正确内容」沉淀为记忆，置信度低于显式记忆（推断有不确定性）。
 * 保守策略：只认句首反驳标记 + 明确正确内容，普通指令/疑问句不捕获。
 * 复用 P1 的 keywordsOf / makeEntry / matchMemories / store / 注入通道。
 */

export const CORRECTION_SOURCE = 'correction'
export const CORRECTION_CONFIDENCE = 0.6

/**
 * 纠正模式表：每条 { re, pick }
 * pick 从 match 结果里取「正确内容」组索引。
 */
const CORRECTION_PATTERNS = [
  // 不对/错了/说错了 +（应该/是/要用）+ 正确内容
  { re: /^\s*(?:不对|错了|错误|不对啊|说错了|搞错了|弄错了|错了吧)[，,。!！\s]*(?:应该是|应该用|应当用|应该用|是|要用|正确的是|正确做法是|其实|正确的是)?\s*(.+)$/, pick: 1 },
  // 其实/实际上 + 正确内容
  { re: /^\s*(?:其实|实际上|正确地说|我说的是|正确的是)\s*(?:应该是|应该用|是|要用)?\s*(.+)$/, pick: 1 },
  // 用X，不是Y / 是X，不是Y → 取 X（前半）
  { re: /^\s*(.+?)[，,]\s*(?:不是|不对)[，,]?\s*(?:而是|应该是|要用|是)?\s*(.+)$/, pick: 1 },
  // 不要用/别/不是 X，而是/应该/要用 Y → 取 Y（后半）
  { re: /^\s*(?:不要|别|不是|不用)\s*.{1,40}?[，,]\s*(?:而是|应该|要用|要|是|用)\s*(.+)$/, pick: 1 },
]

/** 明显不是「可记住事实」的片段（疑问、过短、纯情绪） */
function rejectContent(content) {
  if (content.length < 2) return true
  if (/[?？]$/.test(content) && !/[。!！]/.test(content)) return true
  if (/^(嗯|哦|啊|好吧|行|好的|对|是的)[，,。!！\s]*$/.test(content)) return true
  return false
}

/** 清洗提取出的正确内容：去尾标点、去残留引导词 */
function cleanContent(raw) {
  return String(raw ?? '')
    .trim()
    .replace(/[。!！]+$/, '')
    .replace(/^(?:应该是|应该用|应当|要用|是)\s*/, '')
    .trim()
}

/**
 * 解析一条用户消息是否为「纠正」。
 * @param text 当前用户消息文本
 * @param isExplicit 该消息是否已被 P1 识别为显式记忆/忘记指令（是则跳过，避免重复）
 * @returns {action:'correct', content, keywords, confidence, matchedPattern} | undefined
 */
export function parseCorrection(text, isExplicit = false) {
  if (isExplicit) return undefined
  const t = String(text ?? '').trim()
  for (let i = 0; i < CORRECTION_PATTERNS.length; i++) {
    const { re, pick } = CORRECTION_PATTERNS[i]
    const m = t.match(re)
    if (!m) continue
    const content = cleanContent(m[pick])
    if (rejectContent(content)) continue
    const kw = keywordsOf(content)
    if (kw.length === 0) continue
    return { action: 'correct', content, keywords: kw, confidence: CORRECTION_CONFIDENCE, matchedPattern: i }
  }
  return undefined
}

/**
 * 把纠正结果并入记忆条目数组：若已有相近关键词条目，则更新其内容与置信度（纠正优先），
 * 否则新增一条。返回 {entries, changed, kind:'update'|'add'}。
 */
export function mergeCorrection(entries, correction, makeEntry, options = {}) {
  const list = Array.isArray(entries) ? entries : []
  const q = new Set(correction.keywords)
  // 跳过 P3 派生 pattern 条目：纠正只作用于真实源条目，避免更新被下次重算丢弃
  const idx = list.findIndex(e => {
    if (e?.source === 'pattern') return false
    const overlap = (e.keywords ?? []).filter(k => q.has(k)).length
    return overlap >= Math.max(2, Math.ceil(q.size * 0.6))
  })
  if (idx >= 0) {
    const next = list.slice()
    const old = next[idx]
    next[idx] = {
      ...old,
      content: correction.content,
      keywords: correction.keywords,
      source: CORRECTION_SOURCE,
      confidence: Math.max(old.confidence ?? 0, correction.confidence),
      correctedAt: options.now ?? new Date().toISOString(),
      corrections: (old.corrections ?? 0) + 1,
    }
    return { entries: next, changed: true, kind: 'update' }
  }
  const now = options.now ?? new Date().toISOString()
  // 一条 correction 来源的条目本身就代表发生了一次纠正，首次计 1
  const entry = {
    ...makeEntry(correction.content, correction.keywords, {
      source: CORRECTION_SOURCE,
      confidence: correction.confidence,
      createdAt: now,
    }),
    corrections: 1,
    correctedAt: now,
  }
  return { entries: [...list, entry], changed: true, kind: 'add' }
}
