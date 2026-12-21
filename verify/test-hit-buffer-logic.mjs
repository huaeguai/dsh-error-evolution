/**
 * 写盘节流纯逻辑单测：hit-buffer.logic.mjs
 * 覆盖：空 buffer、累积计数、不改入参、忽略无 id、阈值判定、合并落盘、清空、不改入参。
 */
import assert from 'node:assert/strict'
import { emptyHitBuffer, accumulateHitBuffer, shouldFlushHitBuffer, mergeHitBuffer, DEFAULT_HIT_FLUSH_THRESHOLD } from './hit-buffer.logic.mjs'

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

const entry = (id, hits = 0) => ({ id, content: `记 ${id}`, keywords: [id], hits, lastHitAt: null })
const match = id => ({ entry: entry(id), score: 1 })

console.log('\n[空 buffer]')
check('emptyHitBuffer 形状正确', () => {
  assert.deepEqual(emptyHitBuffer(), { counts: {}, total: 0 })
})

console.log('\n[累积]')
check('累积单条命中', () => {
  const b = accumulateHitBuffer(emptyHitBuffer(), [match('a')])
  assert.deepEqual(b, { counts: { a: 1 }, total: 1 })
})
check('同一 id 多次命中累加', () => {
  const b = accumulateHitBuffer(emptyHitBuffer(), [match('a'), match('a'), match('b')])
  assert.deepEqual(b, { counts: { a: 2, b: 1 }, total: 3 })
})
check('在已有 buffer 上继续累积', () => {
  const b1 = accumulateHitBuffer(emptyHitBuffer(), [match('a')])
  const b2 = accumulateHitBuffer(b1, [match('a'), match('c')])
  assert.deepEqual(b2, { counts: { a: 2, c: 1 }, total: 3 })
})
check('不改入参 buffer（不可变）', () => {
  const b1 = accumulateHitBuffer(emptyHitBuffer(), [match('a')])
  const snapshot = JSON.stringify(b1)
  accumulateHitBuffer(b1, [match('b')])
  assert.equal(JSON.stringify(b1), snapshot)
})
check('忽略无 id 的命中（关联条目不虚增）', () => {
  const b = accumulateHitBuffer(emptyHitBuffer(), [{ entry: { id: '' } }, { entry: null }, { score: 1 }, null, match('a')])
  assert.deepEqual(b, { counts: { a: 1 }, total: 1 })
})
check('matched 为空/缺失返回空 buffer', () => {
  assert.deepEqual(accumulateHitBuffer(emptyHitBuffer(), []), { counts: {}, total: 0 })
  assert.deepEqual(accumulateHitBuffer(emptyHitBuffer(), null), { counts: {}, total: 0 })
})

console.log('\n[阈值]')
check('默认阈值常量为 10', () => {
  assert.equal(DEFAULT_HIT_FLUSH_THRESHOLD, 10)
})
check('未达阈值不 flush，达到则 flush', () => {
  const b = accumulateHitBuffer(emptyHitBuffer(), Array.from({ length: 9 }, () => match('a')))
  assert.equal(shouldFlushHitBuffer(b), false)
  const b2 = accumulateHitBuffer(b, [match('a')])
  assert.equal(shouldFlushHitBuffer(b2), true)
})
check('自定义阈值', () => {
  const b = accumulateHitBuffer(emptyHitBuffer(), [match('a'), match('a')])
  assert.equal(shouldFlushHitBuffer(b, { threshold: 2 }), true)
  assert.equal(shouldFlushHitBuffer(b, { threshold: 3 }), false)
})
check('空 buffer 永不 flush', () => {
  assert.equal(shouldFlushHitBuffer(emptyHitBuffer()), false)
})

console.log('\n[合并落盘]')
check('合并计数到对应条目，清空 buffer', () => {
  const entries = [entry('a', 3), entry('b', 1)]
  const buffer = { counts: { a: 2 }, total: 2 }
  const { entries: out, buffer: cleared } = mergeHitBuffer(entries, buffer, '2026-01-01T00:00:00.000Z')
  assert.equal(out[0].hits, 5)
  assert.equal(out[0].lastHitAt, '2026-01-01T00:00:00.000Z')
  assert.equal(out[1].hits, 1)
  assert.equal(out[1].lastHitAt, null)
  assert.deepEqual(cleared, { counts: {}, total: 0 })
})
check('不改入参 entries 与 buffer', () => {
  const entries = [entry('a', 3)]
  const buffer = { counts: { a: 2 }, total: 2 }
  const es = JSON.stringify(entries)
  const bs = JSON.stringify(buffer)
  mergeHitBuffer(entries, buffer)
  assert.equal(JSON.stringify(entries), es)
  assert.equal(JSON.stringify(buffer), bs)
})
check('空 buffer 合并返回原 entries（同引用）与空 buffer', () => {
  const entries = [entry('a', 3)]
  const { entries: out, buffer } = mergeHitBuffer(entries, emptyHitBuffer())
  assert.equal(out, entries)
  assert.deepEqual(buffer, { counts: {}, total: 0 })
})
check('buffer 中含不存在的 id 不影响结果', () => {
  const entries = [entry('a', 1)]
  const { entries: out } = mergeHitBuffer(entries, { counts: { ghost: 5 }, total: 5 })
  assert.deepEqual(out, entries)
})
check('entries 为 null 时空安全', () => {
  const { entries: out } = mergeHitBuffer(null, emptyHitBuffer())
  assert.deepEqual(out, [])
})

console.log(`\n结果：${passed} 项全部通过`)
