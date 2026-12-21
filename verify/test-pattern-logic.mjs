/**
 * 第一步验证：P3 模式沉淀纯逻辑单测（不依赖 DSH 运行时）
 */
import assert from 'node:assert/strict'
import { syncPatterns, patternStats, PATTERN_SOURCE, PATTERN_CONFIDENCE, DEFAULT_MIN_CORRECTIONS } from './pattern.logic.mjs'

let passed = 0
function check(name, fn) {
  try {
    fn()
    passed++
    console.log(`  PASS  ${name}`)
  } catch (error) {
    console.error(`  FAIL  ${name}\n        ${error.message}`)
    process.exitCode = 1
  }
}

const entry = (over = {}) => ({
  id: over.id ?? `e-${Math.random()}`,
  content: over.content ?? '用 pnpm 不用 npm',
  keywords: over.keywords ?? ['pnpm', 'npm', '用'],
  source: over.source ?? 'correction',
  confidence: over.confidence ?? 0.6,
  corrections: over.corrections ?? 0,
  createdAt: over.createdAt ?? '2026-01-01T00:00:00.000Z',
  hits: over.hits ?? 0,
  lastHitAt: null,
})

console.log('\n[P3 · 归纳] 反复纠正 → 模式条目')
check('corrections 未达阈值 → 无模式', () => {
  const r = syncPatterns([entry({ corrections: 1, id: 'a' })], { now: '2026-02-01' })
  assert.equal(r.added, 0)
  assert.equal(r.entries.length, 1)
})
check('corrections 达阈值 → 生成一条 pattern', () => {
  const r = syncPatterns([entry({ corrections: 2, id: 'a' })], { now: '2026-02-01' })
  assert.equal(r.added, 1)
  assert.equal(r.entries.length, 2)
  const p = r.entries.find(e => e.source === PATTERN_SOURCE)
  assert.equal(p.confidence, PATTERN_CONFIDENCE)
  assert.equal(p.patternOf, 'a')
  assert.ok(p.content.includes('2 次'))
})
check('阈值可配置', () => {
  const r = syncPatterns([entry({ corrections: 3, id: 'a' })], { minCorrections: 4, now: '2026-02-01' })
  assert.equal(r.added, 0)
})
check('显式记忆(corrections 0)不生成模式', () => {
  const r = syncPatterns([entry({ source: 'inbox', confidence: 1, corrections: 0, id: 'a' })], { now: '2026-02-01' })
  assert.equal(r.added, 0)
})

console.log('\n[P3 · 派生视图] 全量重算不陈旧')
check('重算第二次不产生新变化（幂等）', () => {
  const first = syncPatterns([entry({ corrections: 2, id: 'a' })], { now: '2026-02-01' })
  const second = syncPatterns(first.entries, { now: '2026-02-01' })
  assert.equal(second.changed, false)
  assert.equal(second.added, 1) // 重建但内容一致
  assert.equal(second.entries.length, 2)
})
check('纠正次数上升 → 模式内容更新', () => {
  const first = syncPatterns([entry({ corrections: 2, id: 'a' })], { now: '2026-02-01' })
  const second = syncPatterns([entry({ corrections: 3, id: 'a' })], { now: '2026-03-01' })
  assert.equal(second.changed, true)
  assert.ok(second.entries.find(e => e.source === PATTERN_SOURCE).content.includes('3 次'))
})
check('纠正次数回落/源条目删除 → 旧模式被清除', () => {
  const first = syncPatterns([entry({ corrections: 2, id: 'a' }), entry({ corrections: 2, id: 'b' })], { now: '2026-02-01' })
  assert.equal(first.entries.filter(e => e.source === PATTERN_SOURCE).length, 2)
  // 模拟「源 b 被 forget」：从完整视图里移除 b 的源条目及其派生 pattern，再重算
  const withoutB = first.entries.filter(e => e.id !== 'b' && e.patternOf !== 'b')
  const second = syncPatterns(withoutB, { now: '2026-03-01' })
  assert.equal(second.entries.filter(e => e.source === PATTERN_SOURCE).length, 1)
  assert.equal(second.removed, 1) // 输入里仅剩 a 的旧 pattern，被丢弃重建
})
check('已有 pattern 条目不会被当源重复归纳', () => {
  const first = syncPatterns([entry({ corrections: 2, id: 'a' })], { now: '2026-02-01' })
  const second = syncPatterns(first.entries, { now: '2026-03-01' })
  assert.equal(second.entries.filter(e => e.source === PATTERN_SOURCE).length, 1)
})

console.log('\n[P3 · 诊断] 统计')
check('patternStats 正确分类来源', () => {
  const r = syncPatterns([
    entry({ corrections: 2, id: 'a' }),
    entry({ corrections: 0, id: 'b', source: 'inbox' }),
  ], { now: '2026-02-01' })
  const s = patternStats(r.entries)
  assert.equal(s.total, 3)
  assert.equal(s.patterns, 1)
  assert.equal(s.sources.correction, 1)
  assert.equal(s.sources.inbox, 1)
  assert.equal(s.sources[PATTERN_SOURCE], 1)
})

console.log(`\n结果：${passed} 项通过${process.exitCode ? '（存在失败）' : '，全部通过'}\n`)
