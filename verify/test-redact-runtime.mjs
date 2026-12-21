/**
 * 第二步验证：真实 cordis Context 加载插件后，脱敏双向网关的运行时行为
 * 覆盖：写入侧落盘脱敏、读出侧清洗历史遗留、注入不外泄、正常记忆不受影响。
 * 用临时 DSH_HOME 隔离，绝不污染真实记忆库。
 */
import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'
import { mkdtempSync, rmSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const CORDIS = 'D:/DeepSeek Harness/022rc5/resources/app/dsh/node_modules/@deepseek-ai/cordis/lib/index.js'
const BUNDLE = 'D:/Ai/dsh/dsh-error-evolution/bundle/index.js'

// 隔离：必须在 import 插件（进而 import memory.store.js）之前设置 DSH_HOME
const SANDBOX_HOME = mkdtempSync(join(tmpdir(), 'dsh-redact-test-'))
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
const storeText = () => (existsSync(STORE) ? readFileSync(STORE, 'utf8') : '')

function userMsg(text) {
  return { id: `u-${Math.random()}`, role: 'user', content: [{ type: 'text', text }], source: { kind: 'user' } }
}

async function firePreStep(text) {
  const claimed = [userMsg(text)]
  return ctx.waterfall(
    'agent/pre-step',
    { agent: {}, messages: claimed, turn: 1, step: 1, signal: { aborted: false }, modelSelection: {} },
    async () => ({ kind: 'enter', messages: [...claimed, { id: 'rc', role: 'user', content: [] }] }),
  )
}

console.log('\n[运行时 · 写入侧] 落盘前脱敏')
check('「记住：邮箱 xxx」落盘不含明文邮箱', () => {
  ctx.emit('agent/inbox/inserted', { agent: {}, message: userMsg('记住：联系邮箱 zhangsan@example.com 用这个') })
  const raw = storeText()
  assert.ok(raw.includes('[REDACTED:EMAIL]'), '应写占位符')
  assert.ok(!raw.includes('zhangsan@example.com'), '不得含明文邮箱')
})
check('纠正句含密钥时落盘脱敏', () => {
  ctx.emit('agent/inbox/inserted', { agent: {}, message: userMsg('不对，密钥应该用 sk-abc123def456ghi789 这个') })
  const raw = storeText()
  assert.ok(!raw.includes('sk-abc123def456ghi789'), '不得含明文密钥')
})
check('普通记忆正常落盘（不误伤）', () => {
  ctx.emit('agent/inbox/inserted', { agent: {}, message: userMsg('记住：项目用 pnpm 不用 npm') })
  const raw = storeText()
  assert.ok(raw.includes('pnpm'))
  assert.ok(raw.includes('npm'))
})

console.log('\n[运行时 · 读出侧] 历史遗留数据清洗')
check('预置含明文敏感数据的 store 文件', () => {
  // 直接预置一份“历史遗留”store（绕过写入网关），模拟升级前已存敏感数据
  const legacy = {
    version: 1,
    entries: [{
      id: 'legacy-1', content: '记住 contact zhangsan@example.com 的 key sk-abc123def456ghi789',
      keywords: ['contact', 'zhangsan', 'example', 'com', 'abc123def', 'sk', 'key'],
      source: 'inbox', confidence: 1,
      createdAt: new Date().toISOString(), hits: 0, lastHitAt: null,
    }],
  }
  writeFileSync(STORE, JSON.stringify(legacy, null, 2), 'utf8')
  const raw = storeText()
  assert.ok(raw.includes('zhangsan@example.com'), '预置文件确实含明文（基线）')
})
await checkAsync('pre-step 命中 → 注入 content 不含明文，且 store 被回灌清洗', async () => {
  const decision = await firePreStep('contact key 邮箱是啥')
  const injected = decision.messages.filter(m => m.source?.kind === 'dsh-error-evolution-memory')
  assert.ok(injected.length >= 1, '应命中并注入')
  const combined = injected.map(m => m.content[0].text).join('\n')
  assert.ok(!combined.includes('zhangsan@example.com'), '注入不得含明文邮箱')
  assert.ok(!combined.includes('sk-abc123def456ghi789'), '注入不得含明文密钥')
  assert.ok(combined.includes('[REDACTED:EMAIL]'), '注入应含占位符')
  // Hook D 的 saveEntries(recordHits(...)) 会回灌脱敏后的 entries
  const raw = storeText()
  assert.ok(!raw.includes('zhangsan@example.com'), 'store 不得残留明文邮箱')
  assert.ok(!raw.includes('sk-abc123def456ghi789'), 'store 不得残留明文密钥')
})

console.log(`\n结果：${passed} 项全部通过`)
try { rmSync(SANDBOX_HOME, { recursive: true, force: true }) } catch {}
