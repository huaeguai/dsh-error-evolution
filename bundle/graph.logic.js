/**
 * dsh-error-evolution · P4 知识图谱纯逻辑核心（与 DSH 运行时解耦，可独立单测）
 *
 * 在 P1–P3 已有记忆条目之上，把「条目」当作节点、「关键词共现」当作边建图，
 * 直接命中的条目作为种子，沿边做多跳召回，把「关键词不直接命中但强关联」的
 * 条目也带出来，实现条目关联成网 + 多跳召回。
 *
 * 核心克制（避免重蹈 P2/P3 覆辙）：
 *  - 边必须达到 minEdgeWeight 个共享关键词，杜绝弱关联污染；
 *  - 多跳分数按 decay 逐跳衰减，远邻分数低；
 *  - 只召回 confidence 达标的条目，避免低置信纠正被放大；
 *  - 与已选条目关键词高度相似（Jaccard ≥ dedupeSim）的候选跳过，防止 pattern
 *    派生视图与源条目重复注入；
 *  - 额外召回避让直接命中，且 maxRelated 限流。
 * 本模块只做纯函数，fs 与事件注册放在 bundle/index.js。
 *
 * 性能优化（可选边缓存）：建边是 O(n²)，而记忆条目通常在多次 pre-step 之间不变。
 *  调用方可传入 options.cache = createGraphEdgeCache()，仅对 edges 按签名缓存；
 *  nodes 始终从最新 entries 重建，因此 hits/confidence/content 变化不影响缓存命中，
 *  排序与置信过滤仍用最新值。不传 cache 时行为与纯函数完全一致。
 */

function jaccard(a, b) {
  const sa = new Set(a ?? [])
  const sb = new Set(b ?? [])
  if (sa.size === 0 || sb.size === 0) return 0
  let inter = 0
  for (const k of sa) if (sb.has(k)) inter++
  return inter / (sa.size + sb.size - inter)
}

/** 创建一个可供 buildGraph 复用的边缓存对象（可变，由调用方持有） */
export function createGraphEdgeCache() {
  return { signature: null, edges: null }
}

/**
 * 边签名：只由决定「边」的因素构成——minEdgeWeight + 每个条目的 id 与排序后 keywords。
 * 不含 hits / confidence / content，故统计值变化不会使边缓存失效。
 */
export function graphSignature(entries, options = {}) {
  const { minEdgeWeight = 2 } = options
  const list = Array.isArray(entries) ? entries : []
  const parts = list
    .filter(e => e && typeof e.id === 'string')
    .map(e => `${e.id}\u0001${[...(e.keywords ?? [])].sort().join('\u0002')}`)
    .sort()
  return `${minEdgeWeight}\u0000${parts.join('\u0003')}`
}

/** 实际的 O(n²) 建边循环 */
function buildEdges(list, options = {}) {
  const { minEdgeWeight = 2 } = options
  const edges = new Map()
  const arr = list.filter(e => e && typeof e.id === 'string')
  for (let i = 0; i < arr.length; i++) {
    for (let j = i + 1; j < arr.length; j++) {
      const a = arr[i]
      const b = arr[j]
      const sa = new Set(a.keywords ?? [])
      const shared = new Set((b.keywords ?? []).filter(k => sa.has(k)))
      const weight = shared.size
      if (weight < minEdgeWeight) continue
      if (!edges.has(a.id)) edges.set(a.id, [])
      if (!edges.has(b.id)) edges.set(b.id, [])
      edges.get(a.id).push({ id: b.id, weight })
      edges.get(b.id).push({ id: a.id, weight })
    }
  }
  return edges
}

/**
 * 建图：节点=条目（按 id），边=两条目共享关键词数 ≥ minEdgeWeight。
 * 返回 { nodes: Map<id, entry>, edges: Map<id, Array<{id,weight}>> }。
 * nodes 始终从最新 entries 重建；仅 edges 在传入 cache 且签名命中时复用。
 */
export function buildGraph(entries, options = {}) {
  const { minEdgeWeight = 2, cache = null } = options
  const list = Array.isArray(entries) ? entries : []
  const nodes = new Map()
  for (const e of list) if (e && typeof e.id === 'string') nodes.set(e.id, e)

  let edges
  if (cache && typeof cache === 'object') {
    const sig = graphSignature(list, { minEdgeWeight })
    if (cache.signature === sig && cache.edges) {
      edges = cache.edges
    } else {
      edges = buildEdges(list, { minEdgeWeight })
      cache.signature = sig
      cache.edges = edges
    }
  } else {
    edges = buildEdges(list, { minEdgeWeight })
  }
  return { nodes, edges }
}

/**
 * 多跳召回：从 seedIds 出发沿边 BFS，逐跳分数衰减，返回按分数排序的
 * [{ entry, score, hop, via }]，不含种子自身。
 */
export function multiHopRecall(entries, seedIds, options = {}) {
  const {
    minEdgeWeight = 2,
    maxHops = 2,
    maxNodes = 6,
    decay = 0.5,
    minConfidence = 0.5,
    cache = null,
  } = options
  const { nodes, edges } = buildGraph(entries, { minEdgeWeight, cache })
  const visited = new Set(seedIds)
  const best = new Map()
  let frontier = [...seedIds].filter(id => nodes.has(id)).map(id => ({ id, score: 1, hop: 0 }))

  for (let hop = 1; hop <= maxHops && frontier.length > 0; hop++) {
    const next = new Map()
    for (const cur of frontier) {
      for (const edge of edges.get(cur.id) ?? []) {
        if (visited.has(edge.id)) continue
        const cand = nodes.get(edge.id)
        if (!cand || (cand.confidence ?? 0) < minConfidence) continue
        const score = edge.weight * Math.pow(decay, hop - 1)
        const prev = best.get(edge.id)
        if (!prev || score > prev.score) best.set(edge.id, { score, hop, via: cur.id })
        next.set(edge.id, { id: edge.id, score, hop })
      }
    }
    for (const id of next.keys()) visited.add(id)
    frontier = [...next.values()]
  }

  return [...best.entries()]
    .map(([id, meta]) => ({ entry: nodes.get(id), ...meta }))
    .sort((a, b) => b.score - a.score || (b.entry.hits ?? 0) - (a.entry.hits ?? 0))
    .slice(0, maxNodes)
}

/**
 * 扩展召回：直接命中 + 多跳关联，去重限流，返回可直供 injectMemoryIntoDecision 的数组。
 * 关联条目的 entry.content 加 "[关联知识] " 前缀（clone，不改 store 原对象），
 * 并带 related:true / hop / via 标记，供上层只对直接命中记 hits。
 */
export function expandRecall(entries, directMatched, options = {}) {
  const { maxRelated = 2, dedupeSim = 0.8 } = options
  const direct = Array.isArray(directMatched) ? directMatched : []

  // 先对直接命中本身去重：pattern 派生视图与源条目关键词完全相同，
  // 若同时命中会重复注入同一事实。保留置信度更高者（pattern 0.85 > 纠正 0.6）。
  // 按分数降序处理，分数相同则按 confidence 降序，保证稳定。
  const dedupedDirect = []
  const rankedDirect = [...direct].sort((a, b) =>
    (b.score ?? 0) - (a.score ?? 0) || ((b.entry?.confidence ?? 0) - (a.entry?.confidence ?? 0)))
  for (const m of rankedDirect) {
    if (dedupedDirect.some(x => jaccard(x.entry.keywords, m.entry.keywords) >= dedupeSim)) continue
    dedupedDirect.push(m)
  }

  const directIds = new Set(dedupedDirect.map(m => m.entry.id))
  const expanded = [...dedupedDirect]
  const chosen = dedupedDirect.map(m => m.entry)

  const related = multiHopRecall(entries, directIds, options)
    .filter(r => !directIds.has(r.entry.id))

  for (const r of related) {
    if (chosen.length >= dedupedDirect.length + maxRelated) break
    if (chosen.some(e => jaccard(e.keywords, r.entry.keywords) >= dedupeSim)) continue
    expanded.push({
      entry: { ...r.entry, content: `[关联知识] ${r.entry.content}` },
      score: r.score,
      related: true,
      hop: r.hop,
      via: r.via,
    })
    chosen.push(r.entry)
  }
  return expanded
}

/** 只读诊断：节点数 / 边数 */
export function graphStats(entries, options = {}) {
  const { minEdgeWeight = 2, cache = null } = options
  const { nodes, edges } = buildGraph(entries, { minEdgeWeight, cache })
  let directed = 0
  for (const list of edges.values()) directed += list.length
  return { nodes: nodes.size, edges: directed / 2 }
}
