/**
 * 第一步验证：纯逻辑单元测试（不依赖 DSH 运行时）
 * 覆盖：错误码→处置卡、失败码提取、decision 注入、retry 改写三大分支。
 */
import assert from 'node:assert/strict'
import {
  ERROR_CARDS,
  cardForCode,
  toolErrorCode,
  enrichPostToolDecision,
  NON_RETRYABLE_CODES,
  PASS_THROUGH_CODES,
  reconcileRequestErrorAction,
} from './hooks.logic.mjs'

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

console.log('\n[Hook A] 错误码 → 处置卡')
check('命中码返回非空文本', () => {
  for (const code of ['INVALID_ARGS', 'FS_NOT_FOUND', 'CONTEXT_WINDOW_EXCEEDED', 'CONTENT_REFUSED']) {
    // CONTENT_REFUSED 不在 A 表里属预期（它走 Hook B），这里只校验命中的确有文本
    const card = cardForCode(code)
    if (['CONTENT_REFUSED'].includes(code)) {
      assert.equal(card, undefined, 'CONTENT_REFUSED 不应出现在工具分流卡表')
    } else {
      assert.ok(typeof card === 'string' && card.length > 0, `${code} 应有处置卡`)
    }
  }
})
check('未知码 / 空码返回 undefined', () => {
  assert.equal(cardForCode('TOTALLY_UNKNOWN_CODE'), undefined)
  assert.equal(cardForCode(''), undefined)
  assert.equal(cardForCode(undefined), undefined)
  assert.equal(cardForCode(null), undefined)
})
check('鞋式卡表数量与规模', () => {
  assert.ok(Object.keys(ERROR_CARDS).length >= 30, `卡表应有足够覆盖，实际 ${Object.keys(ERROR_CARDS).length}`)
})

console.log('\n[Hook A] 工具失败码提取')
check('成功结果不提取错误码', () => {
  assert.equal(toolErrorCode({ isError: false, content: [] }), undefined)
  assert.equal(toolErrorCode({ isError: true, error: {} }), undefined)
  assert.equal(toolErrorCode({ isError: true, error: { info: {} } }), undefined)
})
check('失败结果提取 info.code', () => {
  assert.equal(toolErrorCode({ isError: true, error: { info: { code: 'FS_NOT_FOUND' } } }), 'FS_NOT_FOUND')
})
check('非字符串 code 忽略', () => {
  assert.equal(toolErrorCode({ isError: true, error: { info: { code: 123 } } }), undefined)
})

console.log('\n[Hook A] decision 注入（永不 veto）')
check('命中卡时 prepend 一张 UserMessage 并保留下游字段', () => {
  const downstream = { kind: 'accept', content: [{ type: 'text', text: '原始结果' }], value: 7 }
  const out = enrichPostToolDecision(downstream, cardForCode('INVALID_ARGS'))
  assert.equal(out.kind, 'accept')
  assert.equal(out.value, 7)
  assert.deepEqual(out.content, downstream.content)
  assert.equal(out.additionalContexts.length, 1)
  const msg = out.additionalContexts[0]
  assert.equal(msg.role, 'user')
  assert.equal(msg.source.kind, 'dsh-error-evolution')
  assert.equal(msg.source.form, 'notice')
  assert.ok(msg.content[0].text.includes('参数错误'))
})
check('未命中卡时不注入、不改写', () => {
  const downstream = { kind: 'accept', content: [] }
  const out = enrichPostToolDecision(downstream, undefined)
  assert.deepEqual(out, downstream)
})
check('已有 additionalContexts 时新卡置顶且保留原上下文', () => {
  const prior = { id: 'prior', role: 'user', content: [{ type: 'text', text: '旧上下文' }], source: { kind: 'x' } }
  const out = enrichPostToolDecision({ kind: 'accept', additionalContexts: [prior] }, cardForCode('FS_NOT_FOUND'))
  assert.equal(out.additionalContexts.length, 2)
  assert.equal(out.additionalContexts[1], prior)
  assert.ok(out.additionalContexts[0].content[0].text.includes('文件缺失'))
})

console.log('\n[Hook B] 防误重试网关')
check('语义类错误的 retry 被短路', () => {
  for (const code of NON_RETRYABLE_CODES) {
    const out = reconcileRequestErrorAction(code, { kind: 'retry' })
    assert.equal(out, undefined, `${code} 的 retry 必须被短路`)
  }
})
check('语义类错误的非 retry 决策原样保留', () => {
  assert.equal(reconcileRequestErrorAction('CONTENT_REFUSED', undefined), undefined)
  const t = { kind: 'retry' }
  // 只有 retry 被短路；undefined 保留
  assert.equal(reconcileRequestErrorAction('CONTENT_REFUSED', undefined), undefined)
})
check('放行码无条件保留下游决策', () => {
  for (const code of PASS_THROUGH_CODES) {
    const retry = { kind: 'retry' }
    assert.equal(reconcileRequestErrorAction(code, retry), retry, `${code} 必须放行 retry`)
  }
})
check('传输/配额/超时类 retryChoice 原样保留', () => {
  for (const code of ['TIMEOUT', 'TRANSPORT', 'SERVER', 'QUOTA', 'RATE_LIMIT', 'EMPTY_RESPONSE', 'MALFORMED_RESPONSE', 'STREAM_CLOSED']) {
    const retry = { kind: 'retry' }
    assert.equal(reconcileRequestErrorAction(code, retry), retry, `${code} 的 retry 应保留`)
  }
})
check('未知码原样保留（不误伤）', () => {
  const retry = { kind: 'retry' }
  assert.equal(reconcileRequestErrorAction('SOME_NEW_CODE', retry), retry)
  assert.equal(reconcileRequestErrorAction(undefined, retry), retry)
})

console.log(`\n结果：${passed} 项通过${process.exitCode ? '（存在失败）' : '，全部通过'}\n`)
