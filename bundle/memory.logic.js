import { randomUUID } from 'node:crypto'

/**
 * dsh-error-evolution · P1 显式记忆纯逻辑核心（与 DSH 运行时解耦，可独立单测）
 *
 * 闭环：用户显式说"记住：xxx" → 捕获 → 沉淀条目 → 后续输入关键词命中 → 按需注入。
 * 本模块只做纯函数（解析 / 关键词 / 匹配 / 治理 / 注入 / 序列化），
 * fs 读写与事件注册放在 bundle/index.js。
 */

export const MEMORY_SOURCE = Object.freeze({ kind: 'dsh-error-evolution-memory' })

/** 显式记忆指令前缀（只认明确指令，避免把普通对话当记忆） */
const REMEMBER_RE = /^\s*(?:请)?(?:记住|记一下|记下来|记着|存一下|学习一下|学到了|remember(?:\s+this)?|note\s+to\s+self)\s*[:：]?\s*([\s\S]+)$/i
const FORGET_RE = /^\s*(?:忘记|忘掉|删除记忆|移除记忆|forget\s+memory)\s*[:：]?\s*([\s\S]+)$/i

/** 中文 2-gram 常见虚词，不作为关键词 */
const STOPWORDS = new Set([
  '我们', '你们', '他们', '这个', '那个', '一个', '一下', '就是', '可以', '需要', '什么', '怎么',
  '的', '了', '和', '是', '在', '把', '被', '给', '对', '从', '到', '请', '你', '我', '他', '它',
  'the', 'and', 'for', 'you', 'are', 'this', 'that', 'with',
])

/** 从文本抽取关键词：英文/数字整词 + 中文 2-gram */
export function keywordsOf(text) {
  const s = String(text ?? '').toLowerCase()
  const out = new Set()
  for (const m of s.matchAll(/[a-z0-9_]{2,}/g)) out.add(m[0])
  for (const seg of s.match(/[\u4e00-\u9fff]+/g) ?? []) {
    if (seg.length === 1) out.add(seg)
    else for (let i = 0; i + 1 < seg.length; i++) out.add(seg.slice(i, i + 2))
  }
  return [...out].filter(k => !STOPWORDS.has(k))
}

/** 解析一条用户消息是否为显式记忆指令 */
export function parseMemoryCommand(text) {
  const t = String(text ?? '').trim()
  const forget = t.match(FORGET_RE)
  if (forget) {
    const content = forget[1].trim()
    return content.length >= 2 ? { action: 'forget', content, keywords: keywordsOf(content) } : undefined
  }
  const remember = t.match(REMEMBER_RE)
  if (remember) {
    const content = remember[1].trim()
    return content.length >= 2 ? { action: 'add', content, keywords: keywordsOf(content) } : undefined
  }
  return undefined
}

/** 构造一个记忆条目 */
export function makeEntry(content, keywords, options = {}) {
  return {
    id: options.id ?? randomUUID(),
    content: String(content),
    keywords: keywords ?? keywordsOf(content),
    source: options.source ?? 'inbox',
    confidence: options.confidence ?? 1,
    createdAt: options.createdAt ?? new Date().toISOString(),
    hits: options.hits ?? 0,
    lastHitAt: options.lastHitAt ?? null,
  }
}

/** 取一条 UserMessage 的纯文本（content blocks 里 type==='text'） */
export function textOfMessage(message) {
  const blocks = message?.content
  if (!Array.isArray(blocks)) return ''
  return blocks.filter(b => b && b.type === 'text' && typeof b.text === 'string').map(b => b.text).join('\n')
}

/** 用当前输入匹配记忆条目；返回 [{entry, score, matched}] */
export function matchMemories(query, entries, options = {}) {
  const { limit = 3, minScore = 2 } = options
  const q = new Set(keywordsOf(query))
  if (q.size === 0 || !Array.isArray(entries)) return []
  return entries
    .map(entry => {
      const matched = (entry.keywords ?? []).filter(k => q.has(k))
      return { entry, score: matched.length, matched }
    })
    .filter(x => x.score >= minScore)
    .sort((a, b) => b.score - a.score || (b.entry.hits ?? 0) - (a.entry.hits ?? 0))
    .slice(0, limit)
}

/** 把一条记忆渲染成注入用的 context UserMessage */
export function makeContextMessage(entry, idFactory = randomUUID) {
  const when = entry.createdAt ? `，记住于 ${entry.createdAt}` : ''
  const text = `[已记住的知识 · 与你的问题相关]\n${entry.content}\n（来源 ${entry.source ?? 'inbox'}${when}；这是被记住的事实/偏好，请在实际回答中采纳）`
  return { id: idFactory(), role: 'user', content: [{ type: 'text', text }], source: { ...MEMORY_SOURCE } }
}

/** observe-and-enrich：把命中记忆插到 PreStepDecision.enter.messages 中，不 veto */
export function injectMemoryIntoDecision(decision, claimedMessages, matched, idFactory = randomUUID) {
  if (decision?.kind !== 'enter' || !Array.isArray(matched) || matched.length === 0) return decision
  const additions = matched.map(m => makeContextMessage(m.entry, idFactory))
  const claimedSet = new Set(claimedMessages ?? [])
  const lastClaimed = decision.messages.findLastIndex(msg => claimedSet.has(msg))
  const at = lastClaimed >= 0 ? lastClaimed + 1 : decision.messages.length
  return { ...decision, messages: decision.messages.toSpliced(at, 0, ...additions) }
}

/** 治理：过期衰减 + 容量淘汰（按 hits 高者优先，其次新者） */
export function applyGovernance(entries, options = {}) {
  const { maxEntries = 200, maxAgeDays = 30, now = Date.now() } = options
  const fresh = (entries ?? []).filter(e => {
    const t = Date.parse(e?.createdAt)
    return !Number.isFinite(t) || now - t <= maxAgeDays * 86400000
  })
  return fresh
    .sort((a, b) => (b.hits ?? 0) - (a.hits ?? 0) || Date.parse(b.createdAt) - Date.parse(a.createdAt))
    .slice(0, maxEntries)
}

/** 命中后更新计数（返回新数组，不改入参） */
export function recordHits(entries, matched, now = new Date().toISOString()) {
  const ids = new Set((matched ?? []).map(m => m.entry.id))
  return (entries ?? []).map(e => ids.has(e.id) ? { ...e, hits: (e.hits ?? 0) + 1, lastHitAt: now } : e)
}

/** 序列化 / 反序列化（JSON round-trip，纯函数） */
export function serializeStore(entries) {
  return JSON.stringify({ version: 1, entries: entries ?? [] }, null, 2)
}
export function deserializeStore(json) {
  try {
    const parsed = JSON.parse(json)
    if (!parsed || parsed.version !== 1 || !Array.isArray(parsed.entries)) return []
    return parsed.entries.filter(e => e && typeof e.content === 'string' && Array.isArray(e.keywords))
  } catch {
    return []
  }
}

/** 按内容删除（forget 指令用），返回 {entries, removed} */
export function removeByQuery(entries, query) {
  const q = new Set(keywordsOf(query))
  const kept = []
  const removed = []
  for (const e of entries ?? []) {
    const hit = (e.keywords ?? []).filter(k => q.has(k)).length
    if (hit >= 1) removed.push(e)
    else kept.push(e)
  }
  return { entries: kept, removed }
}
