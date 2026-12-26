import assert from 'node:assert/strict'
import test from 'node:test'
import { createServer } from 'vite'

const vite = await createServer({ configFile: false, appType: 'custom', optimizeDeps: { noDiscovery: true, include: [] },
  server: { middlewareMode: true, ws: false, watch: null } })
const { buildCustomRows, decodeReportTemplates, defaultCustomConfig, historicRequest, reportIntervals, restoreReportConfig } = await vite.ssrLoadModule('/src/customReport.ts')
await vite.close()

const minute = 60_000
const hour = 60 * minute
const start = Date.parse('2026-12-17T07:30:00+08:00')
const now = start + 10 * hour

test('absolute historical windows fit existing request sizes and align Beijing group boundaries', () => {
  const finish = start + hour
  assert.deepEqual(historicRequest({ start, end: finish }, now), { hours: 1, end: finish })
  assert.equal(historicRequest({ start: start - 8 * 24 * hour, end: finish }, now), undefined)
  const interval = { start, end: start + 9 * hour }
  assert.deepEqual(reportIntervals(interval, 'shift').map(row => (row.end - row.start) / hour), [.5, 8, .5])
  assert.equal(reportIntervals(interval, 'window').length, 1)
  assert.equal(reportIntervals(interval, 'hour').length, 10)
})

test('report computation preserves disconnected intervals, real zeros and min/peak times', () => {
  const circuit = { id: 'in1.p', name: '主进线' }
  const unavailable = { id: 'out3.p', name: '空调' }
  const feed = { hours: 6, step: minute, source: 'simulation', samples: [
    { time: start, value: 0 }, { time: start + minute, value: 12 }, { time: start + 10 * minute, value: 20 },
    { time: start + 11 * minute, value: 20 }, { time: start + 12 * minute, value: 99 },
  ] }
  const [row, missing] = buildCustomRows([circuit, unavailable], new Map([[circuit.id, feed]]), { start, end: start + 12 * minute }, 'window')
  assert.equal(row.state, '部分覆盖')
  assert.equal(row.cells.peak, 20)
  assert.equal(row.cells.minimum, 0)
  assert.match(row.cells.peakTime, /07:40:00/)
  assert.match(row.cells.minimumTime, /07:30:00/)
  assert.ok(Math.abs(row.cells.energy - (6 + 20 + 59.5) / 60) < 1e-9)
  assert.equal(missing.state, '读取失败')
  assert.equal(missing.cells.energy, null)
})

test('stored templates validate fields and restore expired periods to equal-length recent Beijing windows', () => {
  const initial = defaultCustomConfig('in1.p', now - 8 * 24 * hour)
  const record = { id: 'sample', name: ' 历史模板 ', enabled: true, config: { ...initial, circuits: ['in1.p', 'outside'], fields: ['energy', 'wrong', 'coverage'] } }
  const [decoded] = decodeReportTemplates([record, record, { id: 'fake', enabled: true }])
  assert.equal(decoded.name, '历史模板')
  assert.deepEqual(decoded.config.fields, ['energy', 'coverage'])
  const restored = restoreReportConfig(decoded, ['in1.p'], now)
  assert.equal(restored.moved, true)
  assert.deepEqual(restored.config.circuits, ['in1.p'])
  assert.equal(restored.config.to, defaultCustomConfig('', now).to)
  assert.equal(restored.config.from, defaultCustomConfig('', now).from)
})
