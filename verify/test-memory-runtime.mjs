/**
 * 第二步验证：真实 cordis Context 加载插件后的 P1 记忆运行时行为
 * 覆盖：hook 注册、inbox 捕获落盘、pre-step 命中注入、forget 删除、公共对话不写盘。
 * 用临时 DSH_HOME 隔离，绝不污染真实记忆库。
 */
import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'
import { mkdtempSync, rmSync, existsSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const CORDIS = 'D:/DeepSeek Harness/022rc5/resources/app/dsh/node_modules/@deepseek-ai/cordis/lib/index.js'
const BUNDLE = 'D:/Ai/dsh/dsh-error-evolution/bundle/index.js'

// 隔离：必须在 import 插件（进而 import memory.store.js）之前设置 DSH_HOME
const SANDBOX_HOME = mkdtempSync(join(tmpdir(), 'dsh-mem-test-'))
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

console.log('\n[运行时] 插件加载与注册')
check('插件导出 name/inject/apply', () => {
  assert.equal(plugin.name, 'dsh-error-evolution')
  assert.equal(typeof plugin.apply, 'function')
})
check('systemPrompt 规约仍注册', () => {
  assert.equal(sections.length, 1)
  assert.ok(sections[0].text.includes('错误'))
})

function userMsg(text) {
  return { id: `u-${Math.random()}`, role: 'user', content: [{ type: 'text', text }], source: { kind: 'user' } }
}

console.log('\n[运行时] Hook C · agent/inbox/inserted 捕获落盘')
check('普通对话不写盘', () => {
  ctx.emit('agent/inbox/inserted', { agent: {}, message: userMsg('今天天气不错') })
  assert.equal(existsSync(STORE), false)
})
check('「记住：xxx」落盘为一条记忆', () => {
  ctx.emit('agent/inbox/inserted', { agent: {}, message: userMsg('记住：我的项目用 pnpm 不用 npm') })
  assert.equal(existsSync(STORE), true)
  const store = JSON.parse(readFileSync(STORE, 'utf8'))
  assert.equal(store.version, 1)
  assert.equal(store.entries.length, 1)
  assert.ok(store.entries[0].content.includes('pnpm'))
})
check('再记一条不同主题', () => {
  ctx.emit('agent/inbox/inserted', { agent: {}, message: userMsg('记住：部署走广州区') })
  const store = JSON.parse(readFileSync(STORE, 'utf8'))
  assert.equal(store.entries.length, 2)
})

console.log('\n[运行时] Hook D · agent/pre-step 命中注入')
async function firePreStep(text) {
  const claimed = [userMsg(text)]
  const runtimeContext = { id: 'rc', role: 'user', content: [] }
  return ctx.waterfall(
    'agent/pre-step',
    { agent: {}, messages: claimed, turn: 1, step: 1, signal: { aborted: false }, modelSelection: {} },
    async () => ({ kind: 'enter', messages: [...claimed, runtimeContext] }),
  )
}
await checkAsync('命中 pnpm → 注入 context message，不 veto', async () => {
  const decision = await firePreStep('这个项目该用 pnpm 还是 npm？')
  assert.equal(decision.kind, 'enter')
  const injected = decision.messages.filter(m => m.source?.kind === 'dsh-error-evolution-memory')
  assert.equal(injected.length, 1)
  assert.ok(injected[0].content[0].text.includes('pnpm'))
})
await checkAsync('无关输入 → 不注入', async () => {
  const decision = await firePreStep('今天吃什么')
  const injected = decision.messages.filter(m => m.source?.kind === 'dsh-error-evolution-memory')
  assert.equal(injected.length, 0)
})

console.log('\n[运行时] Hook C · forget 删除')
check('「忘掉：pnpm」删除对应记忆', () => {
  ctx.emit('agent/inbox/inserted', { agent: {}, message: userMsg('忘掉：pnpm 那条') })
  const store = JSON.parse(readFileSync(STORE, 'utf8'))
  assert.equal(store.entries.length, 1)
  assert.ok(!JSON.stringify(store.entries).includes('pnpm'))
})
await checkAsync('删除后同问题不再注入', async () => {
  const decision = await firePreStep('这个项目该用 pnpm 吗')
  const injected = decision.messages.filter(m => m.source?.kind === 'dsh-error-evolution-memory')
  assert.equal(injected.length, 0)
})

// 清理隔离目录
try { rmSync(SANDBOX_HOME, { recursive: true, force: true }) } catch {}

console.log(`\n结果：${passed} 项通过${process.exitCode ? '（存在失败）' : '，全部通过'}\n`)
