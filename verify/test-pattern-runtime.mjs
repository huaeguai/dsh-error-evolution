/**
 * 第二步验证：真实 cordis Context 加载插件后的 P3 模式沉淀运行时行为
 * 覆盖：反复纠正达阈值生成 pattern、pattern 可被 pre-step 命中、源删除后 pattern 清除、
 *       幂等不重复、普通纠正不触发模式。用临时 DSH_HOME 隔离。
 */
import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'
import { mkdtempSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const CORDIS = 'D:/DeepSeek Harness/022rc5/resources/app/dsh/node_modules/@deepseek-ai/cordis/lib/index.js'
const BUNDLE = 'D:/Ai/dsh/dsh-error-evolution/bundle/index.js'

const SANDBOX_HOME = mkdtempSync(join(tmpdir(), 'dsh-pattern-test-'))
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

console.log('\n[运行时] P3 反复纠正 → 模式沉淀')
check('首次纠正不生成模式', () => {
  emit('不对，应该用 pnpm 不用 npm')
  const store = readStore()
  assert.equal(store.entries.filter(e => e.source === 'pattern').length, 0)
})
check('第二次相近纠正 → corrections 达 2，生成 1 条 pattern', () => {
  emit('不对，应该用 pnpm 不用 npm 还是 pnpm')
  const store = readStore()
  const patterns = store.entries.filter(e => e.source === 'pattern')
  assert.equal(patterns.length, 1)
  assert.ok(patterns[0].content.includes('稳定偏好'))
  assert.ok(patterns[0].content.includes('2 次'))
  assert.equal(patterns[0].confidence, 0.85)
})
check('第三次纠正 → 模式内容更新为 3 次，不重复生成', () => {
  emit('不对，应该用 pnpm 不用 npm 用 pnpm 吧')
  const store = readStore()
  const patterns = store.entries.filter(e => e.source === 'pattern')
  assert.equal(patterns.length, 1)
  assert.ok(patterns[0].content.includes('3 次'))
})

console.log('\n[运行时] 模式注入与清理')
await checkAsync('模式条目可被 pre-step 命中注入', async () => {
  const decision = await firePreStep('这个项目该用 pnpm 不用 npm 还是别的')
  assert.equal(decision.kind, 'enter')
  const injected = decision.messages.filter(m => m.source?.kind === 'dsh-error-evolution-memory')
  assert.ok(injected.length >= 1)
  assert.ok(JSON.stringify(injected).includes('稳定偏好'))
})
check('源纠正被忘掉 → 派生模式清除', () => {
  emit('忘掉：pnpm 那条')
  const store = readStore()
  assert.equal(store.entries.filter(e => e.source === 'pattern').length, 0)
  assert.ok(!JSON.stringify(store.entries).includes('pnpm'))
})

console.log('\n[运行时] 普通纠正不误触发模式')
check('不同主题各纠正一次 → 无模式', () => {
  emit('不对，应该用 yarn')
  emit('其实应该走广州区')
  const store = readStore()
  assert.equal(store.entries.filter(e => e.source === 'pattern').length, 0)
})

try { rmSync(SANDBOX_HOME, { recursive: true, force: true }) } catch {}

console.log(`\n结果：${passed} 项通过${process.exitCode ? '（存在失败）' : '，全部通过'}\n`)
