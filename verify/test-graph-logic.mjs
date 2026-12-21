/**
 * 第一步验证：P4 知识图谱纯逻辑单测
 * 覆盖：建图阈值、多跳召回、逐跳衰减、种子排除、限流、置信度门槛、
 *       扩展召回去重、关联前缀、related 标记、图统计。
 */
import assert from 'node:assert/strict'
import {
  buildGraph,
  multiHopRecall,
  expandRecall,
  graphStats,
  createGraphEdgeCache,
  graphSignature,
} from './graph.logic.mjs'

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

const e = (id, keywords, extra = {}) => ({ id, content: `内容-${id}`, keywords, source: 'inbox', confidence: 1, ...extra })

console.log('\n[纯逻辑] 建图')
check('共享关键词达阈值才连边', () => {
  const g = buildGraph([e('a', ['pnpm', 'lock', 'install']), e('b', ['pnpm', 'lock', 'ci']), e('c', ['pnpm', 'zzz'])], { minEdgeWeight: 2 })
  assert.deepEqual(g.edges.get('a').map(x => x.id), ['b'])
  assert.equal(g.edges.get('a')[0].weight, 2)
  assert.equal(g.edges.get('c'), undefined)
})
check('无自环、无重复边', () => {
  const g = buildGraph([e('a', ['x', 'y']), e('b', ['x', 'y'])], { minEdgeWeight: 2 })
  assert.equal(g.edges.get('a').length, 1)
  assert.equal(g.edges.get('a')[0].id, 'b')
})
check('阈值提高则边消失', () => {
  const g = buildGraph([e('a', ['x', 'y']), e('b', ['x', 'y'])], { minEdgeWeight: 3 })
  assert.equal(g.edges.get('a'), undefined)
})

console.log('\n[纯逻辑] 多跳召回')
const chain = [
  e('seed', ['a', 'b', 'c']),
  e('n1', ['a', 'b', 'd', 'e']),
  e('n2', ['d', 'e', 'f', 'g']),
  e('far', ['f', 'g', 'h', 'i']),
]
check('一跳召回直接邻居', () => {
  const r = multiHopRecall(chain, ['seed'], { minEdgeWeight: 2, maxHops: 1 })
  assert.ok(r.some(x => x.entry.id === 'n1'))
  assert.ok(!r.some(x => x.entry.id === 'n2'))
})
check('多跳沿链扩展', () => {
  const r = multiHopRecall(chain, ['seed'], { minEdgeWeight: 2, maxHops: 2 })
  assert.ok(r.some(x => x.entry.id === 'n1'))
  assert.ok(r.some(x => x.entry.id === 'n2'))
})
check('逐跳衰减：一跳分数高于二跳', () => {
  const r = multiHopRecall(chain, ['seed'], { minEdgeWeight: 2, maxHops: 2 })
  const n1 = r.find(x => x.entry.id === 'n1')
  const n2 = r.find(x => x.entry.id === 'n2')
  assert.ok(n1.score > n2.score, `${n1.score} > ${n2.score}`)
})
check('种子自身不进入召回', () => {
  const r = multiHopRecall(chain, ['seed'], { minEdgeWeight: 2, maxHops: 2 })
  assert.ok(!r.some(x => x.entry.id === 'seed'))
})
check('maxNodes 限流', () => {
  const many = [e('seed', ['a', 'b'])].concat(Array.from({ length: 8 }, (_, i) => e(`n${i}`, ['a', 'b', `z${i}`])))
  const r = multiHopRecall(many, ['seed'], { minEdgeWeight: 2, maxHops: 1, maxNodes: 3 })
  assert.equal(r.length, 3)
})
check('低置信度条目被排除', () => {
  const entries = [e('seed', ['a', 'b']), e('low', ['a', 'b', 'c'], { confidence: 0.3 })]
  const r = multiHopRecall(entries, ['seed'], { minEdgeWeight: 2, minConfidence: 0.5 })
  assert.ok(!r.some(x => x.entry.id === 'low'))
})

console.log('\n[纯逻辑] 扩展召回')
check('关联条目加前缀并标 related', () => {
  const entries = [e('seed', ['a', 'b']), e('rel', ['a', 'b', 'c'])]
  const direct = [{ entry: entries[0], score: 2, matched: ['a', 'b'] }]
  const out = expandRecall(entries, direct, { minEdgeWeight: 2, maxRelated: 2 })
  const rel = out.find(x => x.entry.id === 'rel')
  assert.ok(rel)
  assert.equal(rel.related, true)
  assert.ok(rel.entry.content.startsWith('[关联知识] '))
  assert.equal(rel.hop, 1)
  assert.equal(rel.via, 'seed')
})
check('高相似候选被去重（pattern 派生视图）', () => {
  const entries = [e('seed', ['a', 'b', 'c']), e('dup', ['a', 'b', 'c'])]
  const direct = [{ entry: entries[0], score: 3, matched: ['a', 'b', 'c'] }]
  const out = expandRecall(entries, direct, { minEdgeWeight: 2, maxRelated: 2, dedupeSim: 0.8 })
  assert.equal(out.length, 1)
})
check('maxRelated 限流', () => {
  const entries = [e('seed', ['a', 'b'])].concat(Array.from({ length: 5 }, (_, i) => e(`n${i}`, ['a', 'b', `q${i}`])))
  const direct = [{ entry: entries[0], score: 2, matched: ['a', 'b'] }]
  const out = expandRecall(entries, direct, { minEdgeWeight: 2, maxRelated: 2, dedupeSim: 0.99 })
  assert.equal(out.length, 3)
})
check('直接命中不被重复计入关联', () => {
  const entries = [e('seed', ['a', 'b']), e('direct2', ['a', 'b', 'c'])]
  const direct = [
    { entry: entries[0], score: 2, matched: ['a', 'b'] },
    { entry: entries[1], score: 3, matched: ['a', 'b', 'c'] },
  ]
  const out = expandRecall(entries, direct, { minEdgeWeight: 2, maxRelated: 2 })
  assert.equal(out.filter(x => x.related).length, 0)
})
check('直接命中内部去重：pattern 与源关键词相同只留一个', () => {
  const src = e('src', ['pnpm', 'npm', '不用'], { source: 'correction', confidence: 0.6 })
  const pat = e('pat', ['pnpm', 'npm', '不用'], { source: 'pattern', confidence: 0.85 })
  const direct = [
    { entry: src, score: 3, matched: ['pnpm', 'npm', '不用'] },
    { entry: pat, score: 3, matched: ['pnpm', 'npm', '不用'] },
  ]
  const out = expandRecall([src, pat], direct, { minEdgeWeight: 2, maxRelated: 2 })
  assert.equal(out.length, 1, '同一事实只注入一条')
  assert.equal(out[0].entry.id, 'pat', '保留置信度更高的 pattern')
})

console.log('\n[纯逻辑] 图统计')
check('graphStats 计数正确', () => {
  const g = graphStats([e('a', ['x', 'y']), e('b', ['x', 'y']), e('c', ['zzz'])], { minEdgeWeight: 2 })
  assert.equal(g.nodes, 3)
  assert.equal(g.edges, 1)
})

console.log('\n[纯逻辑] 边缓存')
check('不传 cache 时行为与纯函数一致', () => {
  const list = [e('a', ['x', 'y']), e('b', ['x', 'y'])]
  const g1 = buildGraph(list, { minEdgeWeight: 2 })
  const g2 = buildGraph(list, { minEdgeWeight: 2 })
  assert.equal(g1.edges.get('a')[0].id, 'b')
  assert.equal(g2.edges.get('a')[0].id, 'b')
  assert.notEqual(g1.edges, g2.edges, '无缓存时每次重建')
})
check('传 cache 命中时复用同一 edges 引用', () => {
  const list = [e('a', ['x', 'y']), e('b', ['x', 'y'])]
  const cache = createGraphEdgeCache()
  const g1 = buildGraph(list, { minEdgeWeight: 2, cache })
  const g2 = buildGraph(list, { minEdgeWeight: 2, cache })
  assert.equal(g1.edges, g2.edges, '签名相同复用 edges')
})
check('hits/confidence/content 变化不使缓存失效（签名只含 id+keywords）', () => {
  const cache = createGraphEdgeCache()
  buildGraph([e('a', ['x', 'y'], { hits: 0 }), e('b', ['x', 'y'])], { minEdgeWeight: 2, cache })
  const sigBefore = cache.signature
  const edgesBefore = cache.edges
  const g2 = buildGraph([e('a', ['x', 'y'], { hits: 99, confidence: 0.9, content: '变了' }), e('b', ['x', 'y'])], { minEdgeWeight: 2, cache })
  assert.equal(cache.signature, sigBefore, '统计值变化签名不变')
  assert.equal(g2.edges, edgesBefore, '复用边缓存')
  assert.equal(g2.nodes.get('a').hits, 99, 'nodes 用最新 hits')
})
check('keywords 变化 → 签名变 → 重建边', () => {
  const cache = createGraphEdgeCache()
  buildGraph([e('a', ['x', 'y']), e('b', ['x', 'y'])], { minEdgeWeight: 2, cache })
  const edgesBefore = cache.edges
  const g2 = buildGraph([e('a', ['x', 'z']), e('b', ['x', 'y'])], { minEdgeWeight: 2, cache })
  assert.notEqual(g2.edges, edgesBefore, '关键词变化重建')
  assert.equal(g2.edges.get('a'), undefined, '只剩 x 一个共享词，不满足阈值 2')
})
check('增删条目 → 签名变 → 重建边', () => {
  const cache = createGraphEdgeCache()
  buildGraph([e('a', ['x', 'y']), e('b', ['x', 'y'])], { minEdgeWeight: 2, cache })
  const g2 = buildGraph([e('a', ['x', 'y']), e('b', ['x', 'y']), e('c', ['x', 'y'])], { minEdgeWeight: 2, cache })
  assert.equal(g2.edges.get('a').length, 2, '新增 c 后 a 连两条边')
})
check('minEdgeWeight 变化 → 签名变 → 重建边', () => {
  const cache = createGraphEdgeCache()
  buildGraph([e('a', ['x', 'y']), e('b', ['x', 'y'])], { minEdgeWeight: 2, cache })
  const g2 = buildGraph([e('a', ['x', 'y']), e('b', ['x', 'y'])], { minEdgeWeight: 3, cache })
  assert.equal(g2.edges.get('a'), undefined, '阈值升到 3 无边')
})
check('关键词顺序无关（签名对关键词排序）', () => {
  const c1 = createGraphEdgeCache()
  buildGraph([e('a', ['x', 'y']), e('b', ['x', 'y'])], { minEdgeWeight: 2, cache: c1 })
  const sig1 = c1.signature
  const c2 = createGraphEdgeCache()
  buildGraph([e('a', ['y', 'x']), e('b', ['y', 'x'])], { minEdgeWeight: 2, cache: c2 })
  assert.equal(c2.signature, sig1, '关键词顺序不同但签名相同')
})
check('multiHopRecall 透传 cache，命中结果与无缓存一致', () => {
  const list = [e('a', ['x', 'y']), e('b', ['x', 'y']), e('c', ['x', 'y'])]
  const cache = createGraphEdgeCache()
  const r1 = multiHopRecall(list, ['a'], { minEdgeWeight: 2, cache })
  const r2 = multiHopRecall(list, ['a'], { minEdgeWeight: 2, cache })
  const rPlain = multiHopRecall(list, ['a'], { minEdgeWeight: 2 })
  assert.deepEqual(r1.map(x => x.entry.id), rPlain.map(x => x.entry.id))
  assert.deepEqual(r2.map(x => x.entry.id), rPlain.map(x => x.entry.id))
  assert.equal(r1.length, 2, 'b、c 都被召回')
})
check('graphSignature 是纯函数（同输入同输出，不改入参）', () => {
  const list = [e('a', ['y', 'x'])]
  const s = JSON.stringify(list)
  const sig1 = graphSignature(list, { minEdgeWeight: 2 })
  const sig2 = graphSignature(list, { minEdgeWeight: 2 })
  assert.equal(sig1, sig2)
  assert.equal(JSON.stringify(list), s, '不改入参')
})

console.log(`\n结果：${passed} 项通过${process.exitCode ? '（存在失败）' : '，全部通过'}\n`)
