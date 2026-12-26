import assert from 'node:assert/strict'
import test from 'node:test'
import { createSSRApp } from 'vue'
import { renderToString } from 'vue/server-renderer'
import vue from '@vitejs/plugin-vue'
import { createServer } from 'vite'

const vite = await createServer({ configFile:false, appType:'custom', plugins:[vue()],
  optimizeDeps:{ noDiscovery:true, include:[] }, server:{ middlewareMode:true, ws:false, watch:null } })
const { validReview, validCounts } = await vite.ssrLoadModule('/src/edgePointReview.ts')
const { default: Review } = await vite.ssrLoadModule('/src/EdgePointReview.vue')
await vite.close()
const render = props => renderToString(createSSRApp(Review, props))
const receivedAt = Date.parse('2026-01-01T00:00:02Z')
const empty = {receivedAt, total:0, written:0, duplicate:0, skipped:0, expired:0, truncated:false, details:[]}
const sample = {pointId:'in1.p', reason:'expired', time:receivedAt - 8 * 86400000, sentAt:receivedAt - 2000}
const gap = {...empty, total:1, expired:1, details:[sample]}

test('batch summaries require complete non-negative counts and a matching total', () => {
  const counts = {total:2352, written:2290, duplicate:11, expired:1, skipped:50}
  assert.equal(validCounts(counts), true)
  for (const row of [undefined, null, {}, {...counts, written:2291}, {...counts, duplicate:-1},
    {...counts, skipped:undefined}, {...counts, duplicate:10.5, written:2290.5}]) {
    assert.equal(validCounts(row), false)
  }
})

test('unknown review, empty frames and out-of-scope readings are distinct', async () => {
  const old = await render({})
  assert.match(old, /未提供最近批次/)
  assert.doesNotMatch(old, /实写|过期缺口/)
  assert.match(await render({latest:empty}), /本批帧内无测点读数/)
  const outside = await render({latest:{...empty, total:5, skipped:5}})
  assert.match(outside, /本批无站内测点读数/)
  assert.doesNotMatch(outside, /<table|过期缺口/)
})

test('a later empty batch preserves a previous gap and its original reading and frame times', async () => {
  const html = await render({latest:{...empty,receivedAt:receivedAt + 5000}, gap})
  assert.match(html, /最近签收批次.*最近过期缺口.*过期缺口 1 条/s)
  assert.match(html, /2025-12-24 08:00:02.*2026-01-01 08:00:00/s)
  assert.equal((html.match(/<article/g) ?? []).length, 2)
  const same = await render({latest:gap, gap})
  assert.equal((same.match(/<article/g) ?? []).length, 1)
  assert.doesNotMatch(same, /href=/)
})

test('limited detail never replaces the full batch counts', async () => {
  const details = Array.from({length:20}, (_, i) => ({...sample, pointId:'m' + i + '.p'}))
  const batch = {...gap, total:25, expired:23, written:1, duplicate:1, details, truncated:true}
  const html = await render({latest:batch})
  assert.match(html, /过期缺口 23 条/)
  assert.match(html, /20 条.*仅列部分/s)
  assert.equal((html.match(/<tr/g) ?? []).length, 21)
  assert.equal(validReview({...batch, details:[...details,sample]}), false)
})

test('invalid totals or unrecognized results do not disclose details or look like success', async () => {
  for (const patch of [{total:0}, {total:2, skipped:-1}, {truncated:true}, {details:null},
    {details:[{...sample, reason:'skipped'}]}, {details:[{...sample, time:NaN}]},
    {details:[{...sample, reason:'written'}]}]) {
    const latest = {...gap, ...patch}
    assert.equal(validReview(latest), false)
    const html = await render({latest})
    assert.match(html, /核对数据不完整/)
    assert.doesNotMatch(html, /in1.p|实写/)
  }
})
