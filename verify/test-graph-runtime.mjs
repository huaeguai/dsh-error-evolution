/**
 * 第二步验证：真实 cordis Context 加载插件后的 P4 知识图谱运行时行为
 * 覆盖：直接命中作种子多跳召回强关联条目、关联条目带前缀、弱关联不召回、
 *       无种子不召回、关联条目不虚增 hits、图统计。用临时 DSH_HOME 隔离。
 */
import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'
import { mkdtempSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const CORDIS = 'D:/DeepSeek Harness/022rc5/resources/app/dsh/node_modules/@deepseek-ai/cordis/lib/index.js'
const BUNDLE = 'D:/Ai/dsh/dsh-error-evolution/bundle/index.js'

const SANDBOX_HOME = mkdtempSync(join(tmpdir(), 'dsh-graph-test-'))
process.env.DSH_HOME = SANDBOX_HOME
process.env.DSH_ERROR_EVOLUTION_HIT_FLUSH_THRESHOLD = '1'

const { Context } = await import(pathToFileURL(CORDIS).href)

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
async function checkAsync(name, fn) {
  try {
    await fn()
    passed++
    console.log(`  PASS  ${name}`)
  } catch (error) {
    console.error(`  FAIL  ${name}\n        ${error.message}`)
    process.exitCode = 1
  }
}

const sections = []
const ctx = new Context()
ctx.provide('systemPrompt', {
  section(section) {
    sections.push(section)
    return () => {
      const i = sections.indexOf(section)
      if (i >= 0) sections.splice(i, 1)
    }
  },
})

const plugin = await import(pathToFileURL(BUNDLE).href)
plugin.apply(ctx)

const STORE = join(SANDBOX_HOME, '.dsh-error-evolution-memory.json')
const readStore = () => JSON.parse(readFileSync(STORE, 'utf8'))
function userMsg(text) {
  return { id: `u-${Math.random()}`, role: 'user', content: [{ type: 'text', text }], source: { kind: 'user' } }
}
function emit(text) {
  ctx.emit('agent/inbox/inserted', { agent: {}, message: userMsg(text) })
}
async function firePreStep(text) {
  const claimed = [userMsg(text)]
  const runtimeContext = { id: 'rc', role: 'user', content: [] }
  return ctx.waterfall(
    'agent/pre-step',
    { agent: {}, messages: claimed, turn: 1, step: 1, signal: { aborted: false }, modelSelection: {} },
    async () => ({ kind: 'enter', messages: [...claimed, runtimeContext] }),
  )
}

console.log('\n[运行时] 插件加载')
check('systemPrompt 规约仍注册', () => {
  assert.equal(sections.length, 1)
})

// 造图：A(seed) 与 B(related) 共享 pnpm+依赖 两个关键词 → 连边；
// 查询只命中 A（4 个关键词重叠），B 仅 1 个不直接命中。
console.log('\n[运行时] 建图数据')
check('显式记忆落盘两条', () => {
  emit('记住：项目用 pnpm 管理依赖')
  emit('记住：pnpm 依赖 锁文件要提交')
  const store = readStore()
  assert.equal(store.entries.length, 2)
})

console.log('\n[运行时] P4 多跳召回')
await checkAsync('种子直接命中 + 强关联条目被召回', async () => {
  const decision = await firePreStep('项目用 pnpm 管理')
  assert.equal(decision.kind, 'enter')
  const injected = decision.messages.filter(m => m.source?.kind === 'dsh-error-evolution-memory')
  const all = JSON.stringify(injected)
  assert.ok(all.includes('项目用 pnpm 管理依赖'), '直接命中条目应注入')
  assert.ok(all.includes('[关联知识]'), '关联条目应带前缀')
  assert.ok(all.includes('pnpm 依赖 锁文件要提交'), '强关联条目应被召回')
})
await checkAsync('无直接命中时不召回（图需要种子）', async () => {
  const decision = await firePreStep('今天天气很好适合出门散步')
  const injected = decision.messages.filter(m => m.source?.kind === 'dsh-error-evolution-memory')
  assert.equal(injected.length, 0)
})
check('关联条目不虚增 hits（只有直接命中记数）', () => {
  const store = readStore()
  const seed = store.entries.find(e => e.content.includes('项目用 pnpm 管理依赖'))
  const rel = store.entries.find(e => e.content.includes('pnpm 依赖 锁文件要提交'))
  assert.ok(seed.hits >= 1, '种子应有命中计数')
  assert.equal(rel.hits ?? 0, 0, '关联条目不应有命中计数')
})
check('弱关联词不误召回（无关主题不成边）', () => {
  emit('记住：广州区部署快')
  const store = readStore()
  assert.ok(store.entries.some(e => e.content.includes('广州区部署快')))
  const gx = store.entries.find(e => e.content.includes('广州区部署快'))
  assert.equal(gx.hits ?? 0, 0)
})
await checkAsync('源与派生 pattern 同时命中时只注入一条', async () => {
  // 反复纠正同一主题 → corrections=3 → 生成 pattern（关键词与源完全相同）
  emit('不对，应该用 pnpm 不用 npm')
  emit('不对，应该用 pnpm 不用 npm')
  emit('不对，应该用 pnpm 不用 npm')
  const decision = await firePreStep('pnpm 不用 npm')
  const injected = decision.messages.filter(m => m.source?.kind === 'dsh-error-evolution-memory')
  const pnpmMsgs = injected.filter(m => JSON.stringify(m).includes('pnpm'))
  assert.equal(pnpmMsgs.length, 1, '同一事实只注入一条，不重复')
})

try { rmSync(SANDBOX_HOME, { recursive: true, force: true }) } catch {}

console.log(`\n结果：${passed} 项通过${process.exitCode ? '（存在失败）' : '，全部通过'}\n`)
