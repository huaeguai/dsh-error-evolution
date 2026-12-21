/**
 * 第一步验证：P1 显式记忆纯逻辑单测（不依赖 DSH 运行时）
 */
import assert from 'node:assert/strict'
import {
  keywordsOf, parseMemoryCommand, makeEntry, textOfMessage, matchMemories,
  makeContextMessage, injectMemoryIntoDecision, applyGovernance, recordHits,
  serializeStore, deserializeStore, removeByQuery, MEMORY_SOURCE,
} from './memory.logic.mjs'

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

console.log('\n[P1 · 捕获] 显式指令解析')
check('识别「记住：xxx」→ add', () => {
  const r = parseMemoryCommand('记住：我的项目用 pnpm 不用 npm')
  assert.equal(r.action, 'add')
  assert.ok(r.content.includes('pnpm'))
  assert.ok(r.keywords.length > 0)
})
check('识别「请记住 / remember」→ add', () => {
  assert.equal(parseMemoryCommand('请记住：部署走广州区').action, 'add')
  assert.equal(parseMemoryCommand('remember: use tailwind').action, 'add')
})
check('识别「忘记 / forget memory」→ forget', () => {
  assert.equal(parseMemoryCommand('忘掉：pnpm 那条').action, 'forget')
  assert.equal(parseMemoryCommand('forget memory: tailwind').action, 'forget')
})
check('普通对话不误捕获', () => {
  assert.equal(parseMemoryCommand('今天天气不错'), undefined)
  assert.equal(parseMemoryCommand('记住'), undefined)
})
check('关键词提取：英文整词 + 中文 2-gram', () => {
  const k = keywordsOf('我的项目用 pnpm 不用 npm')
  assert.ok(k.includes('pnpm'))
  assert.ok(k.some(x => x.includes('项目')))
})

console.log('\n[P1 · 沉淀] 条目构造与序列化')
const e1 = makeEntry('我的项目用 pnpm 不用 npm', undefined, { id: 'm1', source: 'inbox', createdAt: new Date().toISOString() })
check('makeEntry 字段完整', () => {
  assert.equal(e1.id, 'm1')
  assert.equal(e1.hits, 0)
  assert.ok(e1.keywords.includes('pnpm'))
})
check('JSON round-trip 不丢条目', () => {
  const back = deserializeStore(serializeStore([e1]))
  assert.equal(back.length, 1)
  assert.equal(back[0].content, e1.content)
})
check('损坏 JSON 安全降级为空', () => {
  assert.deepEqual(deserializeStore('{bad'), [])
  assert.deepEqual(deserializeStore('{"version":9,"entries":[]}'), [])
})

console.log('\n[P1 · 复用] 关键词匹配与注入')
check('命中「pnpm 项目」→ 匹配到 pnpm 记忆', () => {
  const matched = matchMemories('这个项目该用 pnpm 还是 npm', [e1], { minScore: 2 })
  assert.ok(matched.length >= 1)
  assert.equal(matched[0].entry.id, 'm1')
  assert.ok(matched[0].score >= 2)
})
check('无关输入不命中', () => {
  assert.equal(matchMemories('今天吃什么', [e1], { minScore: 2 }).length, 0)
})
check('摄取文本抽取', () => {
  const msg = { content: [{ type: 'text', text: '项目用 pnpm' }, { type: 'image', url: 'x' }] }
  assert.equal(textOfMessage(msg), '项目用 pnpm')
})
let seq = 0
const idf = () => `ctx-${++seq}`
check('注入到 enter.messages，不 veto', () => {
  const claimed = [{ id: 'u1', role: 'user', content: [{ type: 'text', text: '这个项目该用 pnpm 吗' }] }]
  const runtimeContext = { id: 'rc', role: 'user', content: [] }
  const decision = { kind: 'enter', messages: [...claimed, runtimeContext] }
  const matched = matchMemories('这个项目该用 pnpm 吗', [e1], { minScore: 2 })
  const out = injectMemoryIntoDecision(decision, claimed, matched, idf)
  assert.equal(out.kind, 'enter')
  assert.equal(out.messages.length, 3)
  assert.equal(out.messages[1].source.kind, MEMORY_SOURCE.kind)
  assert.ok(out.messages[1].content[0].text.includes('pnpm'))
})
check('reject 决策不被注入', () => {
  const out = injectMemoryIntoDecision({ kind: 'reject' }, [], [{ entry: e1 }], idf)
  assert.equal(out.kind, 'reject')
})

console.log('\n[P1 · 治理] 命中计数 / 过期 / 容量 / 删除')
check('recordHits 累加计数且不改入参', () => {
  const next = recordHits([e1], [{ entry: e1 }], '2026-01-01')
  assert.equal(next[0].hits, 1)
  assert.equal(next[0].lastHitAt, '2026-01-01')
  assert.equal(e1.hits, 0)
})
check('过期条目被淘汰', () => {
  const old = makeEntry('old', ['old'], { id: 'old', createdAt: '2020-01-01T00:00:00Z' })
  const out = applyGovernance([e1, old], { now: Date.parse('2026-01-01') })
  assert.equal(out.length, 1)
  assert.equal(out[0].id, 'm1')
})
check('容量超限按 hits 保留', () => {
  const high = makeEntry('high', ['h'], { id: 'high', hits: 9, createdAt: new Date().toISOString() })
  const out = applyGovernance([e1, high], { maxEntries: 1, now: Date.now() })
  assert.equal(out[0].id, 'high')
})
check('forget 按关键词删除', () => {
  const r = removeByQuery([e1], 'pnpm')
  assert.equal(r.removed.length, 1)
  assert.equal(r.entries.length, 0)
})

console.log(`\n结果：${passed} 项通过${process.exitCode ? '（存在失败）' : '，全部通过'}\n`)
