import { keywordsOf } from './memory.logic.js'

/**
 * dsh-error-evolution · P3 模式沉淀纯逻辑核心
 *
 * 同一主题被反复纠正（corrections ≥ 阈值）→ 归纳为一条「稳定偏好」模式条目，
 * source='pattern'，confidence=0.85。模式是源纠正条目的派生视图：每次落盘后
 * 全量重算（先删旧 pattern 再重建），保证不陈旧。复用 P1 存储与 pre-step 注入通道。
 */

export const PATTERN_SOURCE = 'pattern'
export const PATTERN_CONFIDENCE = 0.85
export const DEFAULT_MIN_CORRECTIONS = 2

const isPattern = (entry) => entry?.source === PATTERN_SOURCE

function patternContent(entry, corrections) {
  return `[稳定偏好·已反复确认 ${corrections} 次] ${entry.content}`
}

/** 全量重算模式派生视图；返回 {entries, changed, added, removed, kept} */
export function syncPatterns(entries, options = {}) {
  const { minCorrections = DEFAULT_MIN_CORRECTIONS, now = new Date().toISOString() } = options
  const list = Array.isArray(entries) ? entries : []
  const base = list.filter(e => !isPattern(e))
  const patterns = []
  for (const entry of base) {
    const corrections = entry.corrections ?? 0
    if (corrections < minCorrections) continue
    const kw = (entry.keywords ?? []).length ? entry.keywords : keywordsOf(entry.content)
    if (kw.length === 0) continue
    patterns.push({
      id: `pat:${entry.id}`,
      content: patternContent(entry, corrections),
      keywords: [...kw],
      source: PATTERN_SOURCE,
      confidence: PATTERN_CONFIDENCE,
      createdAt: now,
      hits: 0,
      lastHitAt: null,
      patternOf: entry.id,
    })
  }
  const oldPatternIds = new Set(list.filter(isPattern).map(e => e.id))
  const newPatternIds = new Set(patterns.map(e => e.id))
  const changed =
    oldPatternIds.size !== newPatternIds.size ||
    [...oldPatternIds].some(id => !newPatternIds.has(id)) ||
    patterns.some(p => {
      const old = list.find(e => e.id === p.id)
      return !old || old.content !== p.content || old.confidence !== p.confidence
    })
  return {
    entries: [...base, ...patterns],
    changed,
    added: patterns.length,
    removed: oldPatternIds.size,
    kept: base.length,
  }
}

/** 只读诊断统计 */
export function patternStats(entries) {
  const list = Array.isArray(entries) ? entries : []
  const patterns = list.filter(isPattern)
  return {
    total: list.length,
    patterns: patterns.length,
    sources: list.reduce((acc, e) => {
      const s = e.source ?? 'inbox'
      acc[s] = (acc[s] ?? 0) + 1
      return acc
    }, {}),
  }
}
