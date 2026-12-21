/**
 * 第二步验证：真实 cordis Context 加载插件后的 P2 纠正学习运行时行为
 * 覆盖：反驳句落盘、更新已有记忆、普通对话不写盘、显式优先、纠正后记忆可被 pre-step 命中。
 * 用临时 DSH_HOME 隔离，绝不污染真实记忆库。
 */
import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'
import { mkdtempSync, rmSync, existsSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const CORDIS = 'D:/DeepSeek Harness/022rc5/resources/app/dsh/node_modules/@deepseek-ai/cordis/lib/index.js'
const BUNDLE = 'D:/Ai/dsh/dsh-error-evolution/bundle/index.js'

const SANDBOX_HOME = mkdtempSync(join(tmpdir(), 'dsh-correction-test-'))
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

console.log('\n[运行时] 插件加载与注册')
check('插件导出 name/inject/apply', () => {
  assert.equal(plugin.name, 'dsh-error-evolution')
  assert.equal(typeof plugin.apply, 'function')
})
check('systemPrompt 规约仍注册', () => {
  assert.equal(sections.length, 1)
  assert.ok(sections[0].text.includes('错误'))
})

console.log('\n[运行时] Hook C · 纠正句落盘')
check('普通对话/指令不写盘', () => {
  emit('把按钮改成红色')
  emit('今天天气不错')
  assert.equal(existsSync(STORE), false)
})
check('「不对，应该用 X」落盘为 correction 记忆', () => {
  emit('不对，应该用 pnpm 不用 npm')
  assert.equal(existsSync(STORE), true)
  const store = readStore()
  assert.equal(store.entries.length, 1)
  assert.equal(store.entries[0].source, 'correction')
  assert.equal(store.entries[0].confidence, 0.6)
  assert.ok(store.entries[0].content.includes('pnpm'))
})
check('「其实应该 X」新增另一条', () => {
  emit('其实应该走广州区')
  const store = readStore()
  assert.equal(store.entries.length, 2)
  assert.ok(JSON.stringify(store.entries).includes('广州'))
})

console.log('\n[运行时] 纠正更新已有记忆')
check('相近纠正 → 更新而非新增', () => {
  emit('不对，应该用 yarn 不用 npm')
  const store = readStore()
  const pnpmLike = store.entries.filter(e => e.source !== 'pattern' && (JSON.stringify(e).includes('yarn') || JSON.stringify(e).includes('pnpm')))
  assert.equal(pnpmLike.length, 1)
  assert.ok(pnpmLike[0].content.includes('yarn'))
  assert.ok(pnpmLike[0].corrections >= 1)
})
check('显式记忆(1.0)不被纠正降置信度', () => {
  emit('记住：正式环境走广州区')
  const store = readStore()
  const explicit = store.entries.find(e => e.source === 'inbox' && JSON.stringify(e).includes('广州'))
  assert.ok(explicit, '应存在显式记忆条目')
  assert.equal(explicit.confidence, 1)
})

console.log('\n[运行时] Hook D · 纠正后记忆可被命中注入')
await checkAsync('纠正内容进入 pre-step 匹配', async () => {
  const decision = await firePreStep('这个项目该用 yarn 还是 npm')
  assert.equal(decision.kind, 'enter')
  const injected = decision.messages.filter(m => m.source?.kind === 'dsh-error-evolution-memory')
  assert.ok(injected.length >= 1, '应至少注入一条纠正记忆')
  assert.ok(JSON.stringify(injected).includes('yarn'))
})

console.log('\n[运行时] 显式优先与去重')
check('显式指令不会被当作纠正重复落盘', () => {
  const before = readStore().entries.length
  emit('记住：构建用 turbo')
  const after = readStore().entries.length
  assert.equal(after, before + 1)
  const added = readStore().entries.find(e => JSON.stringify(e).includes('turbo'))
  assert.ok(added, '应存在包含 turbo 的条目')
  assert.equal(added.source, 'inbox')
})

try { rmSync(SANDBOX_HOME, { recursive: true, force: true }) } catch {}

console.log(`\n结果：${passed} 项通过${process.exitCode ? '（存在失败）' : '，全部通过'}\n`)
