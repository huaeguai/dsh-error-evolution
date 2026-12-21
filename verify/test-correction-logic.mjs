/**
 * 第一步验证：P2 纠正学习纯逻辑单测（不依赖 DSH 运行时）
 */
import assert from 'node:assert/strict'
import { parseCorrection, mergeCorrection, CORRECTION_SOURCE, CORRECTION_CONFIDENCE } from './correction.logic.mjs'
import { makeEntry } from './memory.logic.mjs'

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

console.log('\n[P2 · 捕获] 纠正句识别')
check('「不对，应该用 X」→ 提取 X', () => {
  const r = parseCorrection('不对，应该用 pnpm 不用 npm')
  assert.ok(r)
  assert.equal(r.action, 'correct')
  assert.ok(r.content.includes('pnpm'))
  assert.equal(r.confidence, CORRECTION_CONFIDENCE)
})
check('「不是 npm，是 pnpm」→ 提取正确项', () => {
  const r = parseCorrection('不是 npm，是 pnpm')
  assert.ok(r)
  assert.ok(/pnpm/.test(r.content))
})
check('「不要用 npm，用 pnpm」→ 提取后半', () => {
  const r = parseCorrection('不要用 npm，用 pnpm')
  assert.ok(r)
  assert.ok(/pnpm/.test(r.content))
})
check('「其实应该 X」→ 提取', () => {
  const r = parseCorrection('其实应该走广州区')
  assert.ok(r)
  assert.ok(r.content.includes('广州'))
})
check('「说错了，正确的是 X」→ 提取', () => {
  const r = parseCorrection('说错了，正确的是走广州区')
  assert.ok(r)
  assert.ok(r.content.includes('广州'))
})
check('显式指令优先时不重复捕获', () => {
  assert.equal(parseCorrection('记住：用 pnpm', true), undefined)
})
check('普通指令/疑问句不误捕获', () => {
  assert.equal(parseCorrection('把按钮改成红色'), undefined)
  assert.equal(parseCorrection('今天天气不错'), undefined)
  assert.equal(parseCorrection('不对'), undefined)
})

console.log('\n[P2 · 沉淀] 纠正合并（更新 vs 新增）')
check('无相近条目 → 新增，source=correction', () => {
  const r = mergeCorrection([], parseCorrection('不对，应该用 pnpm'), makeEntry)
  assert.equal(r.kind, 'add')
  assert.equal(r.entries[0].source, CORRECTION_SOURCE)
  assert.equal(r.entries[0].confidence, CORRECTION_CONFIDENCE)
})
check('相近条目 → 更新内容而非重复', () => {
  const first = mergeCorrection([], parseCorrection('不对，应该用 pnpm 不用 npm'), makeEntry)
  const second = mergeCorrection(first.entries, parseCorrection('不对，应该用 yarn 不用 npm'), makeEntry, { now: '2026-01-01' })
  assert.equal(second.kind, 'update')
  assert.equal(second.entries.length, 1)
  assert.ok(second.entries[0].content.includes('yarn'))
  assert.equal(second.entries[0].corrections, 2) // 首次 add 计 1，第二次 update 再 +1
})
check('显式记忆(1.0)被纠正不会降置信度', () => {
  const explicit = makeEntry('我的项目用 pnpm 不用 npm', undefined, { source: 'inbox', confidence: 1 })
  const r = mergeCorrection([explicit], parseCorrection('不对，应该用 pnpm 不用 npm'), makeEntry)
  assert.equal(r.kind, 'update')
  assert.equal(r.entries[0].confidence, 1)
})

console.log(`\n结果：${passed} 项通过${process.exitCode ? '（存在失败）' : '，全部通过'}\n`)
