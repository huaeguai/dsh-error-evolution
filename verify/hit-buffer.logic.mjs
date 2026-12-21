/**
 * dsh-error-evolution · 写盘节流纯逻辑（与 DSH 运行时解耦，可独立单测）
 *
 * 背景：Hook D 每轮命中记忆都会 saveEntries(recordHits(...))，高频对话下
 * 每次都是一次原子写（applyGovernance + mkdir + write + rename）。hits 只是
 * 统计值，延迟落盘不影响注入内容。本模块把命中计数先累积在不可变 buffer，
 * 达阈值才合并落盘；记忆内容变更（add/forget/correct）时顺带 flush，避免丢失。
 *
 * 纯函数，无 fs；buffer 用普通对象（JSON 友好、可快照）。
 */

export const DEFAULT_HIT_FLUSH_THRESHOLD = 10

export function emptyHitBuffer() {
  return { counts: {}, total: 0 }
}

/** 累积本轮命中（只记直接命中，关联条目不记）。返回新 buffer，不改入参。 */
export function accumulateHitBuffer(buffer, matched, options = {}) {
  const counts = { ...(buffer?.counts ?? {}) }
  let total = buffer?.total ?? 0
  for (const m of matched ?? []) {
    const id = m?.entry?.id
    if (!id) continue
    counts[id] = (counts[id] ?? 0) + 1
    total += 1
  }
  return { counts, total }
}

/** 是否达到落盘阈值 */
export function shouldFlushHitBuffer(buffer, options = {}) {
  const { threshold = DEFAULT_HIT_FLUSH_THRESHOLD } = options
  return (buffer?.total ?? 0) >= threshold
}

/**
 * 把 buffer 合并进 entries 的 hits，返回 { entries, buffer: 空 }。
 * 不改入参 entries；同一 id 的多次命中一次性累加，lastHitAt 统一为 now。
 */
export function mergeHitBuffer(entries, buffer, now = new Date().toISOString()) {
  const counts = buffer?.counts ?? {}
  if (Object.keys(counts).length === 0) {
    return { entries: entries ?? [], buffer: emptyHitBuffer() }
  }
  const merged = (entries ?? []).map(e => {
    const n = counts[e.id]
    return n ? { ...e, hits: (e.hits ?? 0) + n, lastHitAt: now } : e
  })
  return { entries: merged, buffer: emptyHitBuffer() }
}
