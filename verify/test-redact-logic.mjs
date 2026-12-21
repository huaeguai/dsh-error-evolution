/**
 * 第一步验证：脱敏纯逻辑单测（不依赖 DSH 运行时）
 */
import assert from 'node:assert/strict'
import { redact, redactText, redactKeywords, redactEntries } from './redact.logic.mjs'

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

console.log('\n[脱敏 · 敏感类型识别]')
check('API Key（sk- 前缀）被替换为占位符', () => {
  const r = redact('记住：我的 key 是 sk-abc123def456ghi789')
  assert.ok(r.text.includes('[REDACTED:API_KEY]'))
  assert.ok(!r.text.includes('sk-abc123def456ghi789'))
  assert.ok(r.hits.some(h => h.type === 'API_KEY'))
})
check('GitHub token 被替换', () => {
  const r = redact('token ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789 别记')
  assert.ok(r.text.includes('[REDACTED:API_KEY]'))
  assert.ok(!r.text.includes('ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'))
})
check('邮箱被替换', () => {
  const r = redact('记住邮箱 zhangsan@example.com 谢谢')
  assert.ok(r.text.includes('[REDACTED:EMAIL]'))
  assert.ok(!r.text.includes('zhangsan@example.com'))
})
check('手机号被替换', () => {
  const r = redact('手机 13800138000 是我的')
  assert.ok(r.text.includes('[REDACTED:PHONE]'))
  assert.ok(!r.text.includes('13800138000'))
})
check('身份证号被替换', () => {
  const r = redact('身份证 110101199003074512 记一下')
  assert.ok(r.text.includes('[REDACTED:ID_CARD]'))
})
check('赋值型密码被替换（保留 key 名）', () => {
  const r = redact('password=SuperSecret123 记住')
  assert.ok(r.text.includes('password=[REDACTED:SECRET]'))
  assert.ok(!r.text.includes('SuperSecret123'))
})
check('中文密码赋值被替换', () => {
  const r = redact('密码是 Abcd1234xyz 记住')
  assert.ok(r.text.includes('密码是[REDACTED:SECRET]'))
  assert.ok(!r.text.includes('Abcd1234xyz'))
})
check('Bearer token 被替换', () => {
  const r = redact('用 Bearer eyJhbGciOiJIUzI1NiJ9 访问')
  assert.ok(r.text.includes('Bearer [REDACTED:SECRET]'))
})
check('JWT 被替换', () => {
  const r = redact('jwt=eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.SflKxwRJSMeKKF2QT4fwpMe')
  assert.ok(r.text.includes('[REDACTED:JWT]'))
})
check('URL 内联凭据被替换（保留协议头与 @）', () => {
  const r = redact('地址 https://admin:pa55w0rd@db.example.com/x')
  assert.ok(r.text.includes('https://[REDACTED:CREDENTIAL]@db.example.com'))
  assert.ok(!r.text.includes('pa55w0rd'))
})
check('PEM 私钥块被替换', () => {
  const r = redact('-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA\n-----END RSA PRIVATE KEY-----')
  assert.ok(r.text.includes('[REDACTED:PRIVATE_KEY]'))
  assert.ok(!r.text.includes('MIIEowIBAAKCAQEA'))
})
check('银行卡（Luhn 合法）被替换', () => {
  const r = redact('卡号 4111111111111111 记下来')
  assert.ok(r.text.includes('[REDACTED:BANK_CARD]'))
})

console.log('\n[脱敏 · 不误伤正常内容]')
check('普通项目/工具记忆不受影响', () => {
  assert.equal(redactText('记住：项目用 pnpm 不用 npm'), '记住：项目用 pnpm 不用 npm')
  assert.equal(redactText('用广州区，延迟更低'), '用广州区，延迟更低')
})
check('普通 13 位时间戳不被当银行卡', () => {
  assert.equal(redactText('时间戳 1700000000000'), '时间戳 1700000000000')
})
check('非 Luhn 的 16 位数字不被误判银行卡', () => {
  assert.equal(redactText('编号 1234567890123456'), '编号 1234567890123456')
})
check('全同数字不被当身份证', () => {
  assert.equal(redactText('编号 111111111111111111'), '编号 111111111111111111')
})

console.log('\n[脱敏 · 幂等性]')
check('脱敏结果再次脱敏不再变化', () => {
  const once = redactText('记住 zhangsan@example.com 与 sk-abc123def456ghi789')
  const twice = redactText(once)
  assert.equal(twice, once)
})

console.log('\n[脱敏 · 关键词过滤]')
check('落在敏感片段里的关键词被剔除', () => {
  const safe = redactText('token sk-abc123def456ghi789 邮箱 zhangsan@example.com')
  const kws = redactKeywords(['token', 'sk', 'abc123def', 'zhangsan', 'example', 'com'], safe)
  assert.ok(kws.includes('token'))
  assert.ok(!kws.includes('abc123def'))
  assert.ok(!kws.includes('zhangsan'))
})

console.log('\n[脱敏 · 条目级网关]')
check('redactEntries 脱敏 content 并清洗 keywords', () => {
  const entries = [{
    id: 'e1',
    content: '记住 zhangsan@example.com 与 sk-abc123def456ghi789',
    keywords: ['zhangsan', 'example', 'com', 'abc123def', 'sk'],
    source: 'inbox',
  }]
  const r = redactEntries(entries)
  assert.ok(!r.entries[0].content.includes('zhangsan@example.com'))
  assert.ok(!r.entries[0].content.includes('sk-abc123'))
  assert.ok(!r.entries[0].keywords.includes('zhangsan'))
  assert.ok(!r.entries[0].keywords.includes('abc123def'))
  assert.equal(r.entries[0].source, 'inbox', '其他字段保持不变')
  assert.equal(entries[0].content.includes('zhangsan@example.com'), true, '不修改入参')
  assert.ok(r.hits.some(h => h.id === 'e1'))
})
check('redactEntries 对干净条目幂等', () => {
  const entries = [{ id: 'e2', content: '项目用 pnpm 不用 npm', keywords: ['pnpm', 'npm'] }]
  const r = redactEntries(entries)
  assert.equal(r.entries[0].content, '项目用 pnpm 不用 npm')
  assert.deepEqual(r.entries[0].keywords, ['pnpm', 'npm'])
  assert.equal(r.hits.length, 0)
})

console.log(`\n结果：${passed} 项全部通过`)
