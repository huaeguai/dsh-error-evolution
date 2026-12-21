import { readFileSync } from 'node:fs'
import {
  cardForCode,
  toolErrorCode,
  enrichPostToolDecision,
  shouldShortCircuitRequestError,
  reconcileRequestErrorAction,
} from './hooks.logic.js'
import {
  parseMemoryCommand,
  textOfMessage,
  makeEntry,
  matchMemories,
  injectMemoryIntoDecision,
  removeByQuery,
} from './memory.logic.js'
import { loadEntries, saveEntries } from './memory.store.js'
import { parseCorrection, mergeCorrection } from './correction.logic.js'
import { syncPatterns } from './pattern.logic.js'
import { expandRecall, createGraphEdgeCache } from './graph.logic.js'
import {
  emptyHitBuffer,
  accumulateHitBuffer,
  shouldFlushHitBuffer,
  mergeHitBuffer,
} from './hit-buffer.logic.js'

export const name = 'dsh-error-evolution'

export const inject = ['systemPrompt']

// 规约全文随包分发，避免 {{...}} 被当作插值变量。
const PROTOCOL = readFileSync(new URL('./protocol.txt', import.meta.url), 'utf8')

export function apply(ctx) {
  // 性能：hits 写盘节流阈值。默认 10（生产）；测试可设 1 关闭节流，保持
  // 「命中即落盘」的既有语义。buffer 与图边缓存都是本插件实例的闭包状态。
  const hitFlushThreshold = (() => {
    const raw = Number(process.env.DSH_ERROR_EVOLUTION_HIT_FLUSH_THRESHOLD)
    return Number.isFinite(raw) && raw > 0 ? raw : 10
  })()
  let hitBuffer = emptyHitBuffer()
  const graphCache = createGraphEdgeCache()

  // 认知引导：规约全文常驻 system prompt（已验证 16/16 场景）。
  ctx.effect(() => ctx.systemPrompt.section({
    name: 'dsh-error-evolution:protocol',
    order: 10300,
    text: PROTOCOL,
    interpolate: false,
  }))

  // Hook A · tools/post-execute 错误分流卡
  // observe-and-enrich，永不 veto：先取下游决策，仅在工具失败且错误码命中时
  // prepend 一张「按码处置」提示卡到 additionalContexts。
  ctx.on('tools/post-execute', async (_exec, result, next) => {
    const downstream = await next()
    const code = toolErrorCode(result)
    if (code === undefined) return downstream
    const card = cardForCode(code)
    if (card === undefined) return downstream
    return enrichPostToolDecision(downstream, card)
  })

  // Hook B · agent/request-error 防误重试网关
  // prepend:true 抢在 dsh-llm-retry / compaction 之前（waterfall outermost-first）。
  // 语义类错误（拒答/凭据/授权/参数）直接 return undefined，连 retry 的 backoff
  // 事件与休眠副作用都不发生；放行码与未知码走 next()，其后用 reconcile 兜底，
  // 防止下游误把语义类错误判成 retry。
  ctx.on('agent/request-error', (payload, next) => {
    const code = payload?.failure?.code
    if (shouldShortCircuitRequestError(code)) return Promise.resolve(undefined)
    return Promise.resolve(next()).then((action) => reconcileRequestErrorAction(code, action))
  }, true)

  // ---- P1 显式记忆 ----

  // 保存入口：任何记忆变更后，先把节流中的 hits 合并进当前快照（避免统计丢失），
  // 再统一重算 P3 模式派生视图，最后落盘。内容变更是 flush 的第二时机。
  const persist = (entries) => {
    const merged = mergeHitBuffer(entries, hitBuffer)
    hitBuffer = merged.buffer
    const synced = syncPatterns(merged.entries)
    saveEntries(synced.entries)
  }

  // Hook C · agent/inbox/inserted（emit）：捕获用户「显式记住/忘记」与「纠正」并落盘。
  // emit 模式无 next，纯旁路副作用；显式指令只认明确前缀，纠正只认反驳句，
  // 普通对话/指令不写盘。P1 显式优先，未命中才走 P2 纠正，二者不重复。
  ctx.on('agent/inbox/inserted', ({ message }) => {
    const text = textOfMessage(message)
    const command = parseMemoryCommand(text)
    if (command !== undefined) {
      const entries = loadEntries()
      if (command.action === 'add') {
        entries.push(makeEntry(command.content, command.keywords, { source: 'inbox' }))
      } else {
        const result = removeByQuery(entries, command.content)
        if (result.removed.length === 0) return
        persist(result.entries)
        return
      }
      persist(entries)
      return
    }
    // P2 纠正学习：显式指令未命中时，识别反驳句并沉淀（置信度 0.6 < 显式 1.0）
    const correction = parseCorrection(text, false)
    if (correction === undefined) return
    const merged = mergeCorrection(loadEntries(), correction, makeEntry)
    if (merged.changed) persist(merged.entries)
  })

  // Hook D · agent/pre-step（waterfall）：observe-and-enrich，永不 veto。
  // 用当前输入文本匹配已存记忆作为种子，P4 沿关键词共现图做多跳召回，把
  // 强关联但关键词不直接命中的条目也带出来，命中则插入 enter.messages。
  ctx.on('agent/pre-step', async ({ messages, signal }, next) => {
    const decision = await next()
    if (decision?.kind !== 'enter') return decision
    if (signal?.aborted) return decision
    // 已存记忆为空时不产生任何额外 I/O 负担之外的开销
    const entries = loadEntries()
    if (entries.length === 0) return decision
    const query = (messages ?? []).map(textOfMessage).join('\n')
    const matched = matchMemories(query, entries, { minScore: 2, limit: 3 })
    if (matched.length === 0) return decision
    // P4：从直接命中种子沿图多跳召回，去重限流；关联条目加前缀并标 related。
    // 边缓存按 id+keywords 签名复用，hits/confidence 变化不失效；nodes 用最新快照。
    const expanded = expandRecall(entries, matched, { maxRelated: 2, cache: graphCache })
    // 命中计数节流：先累积到内存 buffer，达阈值才落盘（仅直接命中，关联不虚增）。
    // 达阈值时基于最新 entries 合并落盘，避免覆盖期间发生的内容变更。
    hitBuffer = accumulateHitBuffer(hitBuffer, matched)
    if (shouldFlushHitBuffer(hitBuffer, { threshold: hitFlushThreshold })) {
      const latest = loadEntries()
      const merged = mergeHitBuffer(latest, hitBuffer)
      hitBuffer = merged.buffer
      saveEntries(merged.entries)
    }
    return injectMemoryIntoDecision(decision, messages, expanded)
  })
}
