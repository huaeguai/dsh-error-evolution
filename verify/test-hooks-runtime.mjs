/**
 * 第二步验证：真实 cordis Context 加载插件后的运行时行为
 * 覆盖：hook 注册、prepend 顺序、post-execute 注入、request-error 短路与放行。
 */
import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'

const CORDIS = 'D:/DeepSeek Harness/022rc5/resources/app/dsh/node_modules/@deepseek-ai/cordis/lib/index.js'
const BUNDLE = 'D:/Ai/dsh/dsh-error-evolution/bundle/index.js'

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

// 构造最小 ctx：提供 systemPrompt service 桩 + 记录注册的 section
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

console.log('\n[运行时] 插件加载与注册')
check('插件导出 name/inject/apply', () => {
  assert.equal(plugin.name, 'dsh-error-evolution')
  assert.ok(Array.isArray(plugin.inject) && plugin.inject.includes('systemPrompt'))
  assert.equal(typeof plugin.apply, 'function')
})
check('systemPrompt.section 注册了规约全文', () => {
  assert.equal(sections.length, 1)
  assert.equal(sections[0].name, 'dsh-error-evolution:protocol')
  assert.equal(sections[0].interpolate, false)
  assert.ok(Buffer.byteLength(sections[0].text, 'utf8') > 10000, '规约全文应 >10KB')
})

// 触发 tools/post-execute waterfall
async function firePostExecute(result) {
  const inner = async () => ({ kind: 'accept', content: [] })
  return ctx.waterfall('tools/post-execute', { name: 'ops_bash' }, result, inner)
}
// 触发 agent/request-error waterfall，注入一个模拟 retry listener 作为下游
function fireRequestError(failureCode) {
  const inner = async () => ({ kind: 'retry' })
  return ctx.waterfall('agent/request-error', {
    failure: { code: failureCode },
    agent: {}, turn: 1, step: 1, provider: 'deepseek', signal: { aborted: false },
  }, inner)
}

console.log('\n[运行时] Hook A · tools/post-execute')
await checkAsync('工具失败 + 命中码 → 注入处置卡，保留 accept', async () => {
  const decision = await firePostExecute({
    isError: true,
    error: { message: 'bad arg', info: { name: 'ToolArgsError', code: 'INVALID_ARGS' } },
    content: [],
  })
  assert.equal(decision.kind, 'accept')
  assert.equal(decision.additionalContexts.length, 1)
  assert.equal(decision.additionalContexts[0].source.kind, 'dsh-error-evolution')
  assert.ok(decision.additionalContexts[0].content[0].text.includes('参数错误'))
})
await checkAsync('工具成功 → 不注入', async () => {
  const decision = await firePostExecute({ isError: false, content: [] })
  assert.equal(decision.additionalContexts, undefined)
})
await checkAsync('工具失败 + 未知码 → 不注入，不改写', async () => {
  const decision = await firePostExecute({
    isError: true,
    error: { message: 'x', info: { name: 'X', code: 'SOME_NEW_CODE' } },
    content: [],
  })
  assert.equal(decision.additionalContexts, undefined)
})

console.log('\n[运行时] Hook B · agent/request-error')
await checkAsync('CONTENT_REFUSED + 下游 retry → 短路成 undefined', async () => {
  const action = await fireRequestError('CONTENT_REFUSED')
  assert.equal(action, undefined)
})
await checkAsync('INVALID_CREDENTIAL + 下游 retry → 短路', async () => {
  const action = await fireRequestError('INVALID_CREDENTIAL')
  assert.equal(action, undefined)
})
await checkAsync('CONTEXT_WINDOW_EXCEEDED + 下游 retry → 放行（compaction 处理）', async () => {
  const action = await fireRequestError('CONTEXT_WINDOW_EXCEEDED')
  assert.ok(action && action.kind === 'retry', '放行码应保留下游 retry')
})
await checkAsync('TIMEOUT + 下游 retry → 放行', async () => {
  const action = await fireRequestError('TIMEOUT')
  assert.ok(action && action.kind === 'retry')
})

console.log('\n[运行时] prepend 顺序验证（我的 hook 是否在 retry 之前）')
await checkAsync('两个 listener 都注册，且我的 hook 置顶拦截', async () => {
  // 单独构造 ctx：先注册一个"下游 retry listener"（模拟 llm-retry），再加载插件（prepend）
  const ctx2 = new Context()
  ctx2.provide('systemPrompt', { section: () => () => {} })
  // 先注册的普通 listener（无 prepend）：无条件返回 retry 且不调 next
  ctx2.on('agent/request-error', () => Promise.resolve({ kind: 'retry' }))
  plugin.apply(ctx2)
  // 我的 hook 用 prepend:true，应排在普通 listener 之前 → CONTENT_REFUSED 短路生效
  const action = await ctx2.waterfall('agent/request-error', {
    failure: { code: 'CONTENT_REFUSED' }, signal: { aborted: false },
  }, async () => ({ kind: 'retry' }))
  assert.equal(action, undefined, 'prepend 未生效：我的 hook 没抢在 retry 之前')
})

console.log(`\n结果：${passed} 项通过${process.exitCode ? '（存在失败）' : '，全部通过'}\n`)
