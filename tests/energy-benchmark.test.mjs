import assert from 'node:assert/strict'
import test from 'node:test'
import { createServer } from 'vite'

const vite = await createServer({ configFile: false, appType: 'custom', optimizeDeps: { noDiscovery: true, include: [] },
  server: { middlewareMode: true, ws: false, watch: null } })
const { benchmarkDays, benchmarkIntensity, decodeBenchmarkBook, processError, productError, productionCents, productionError, seedBenchmarkBook } =
  await vite.ssrLoadModule('/src/energyBenchmark.ts')
await vite.close()

const now = Date.parse('2026-12-17T12:00:00+08:00')
const book = seedBenchmarkBook('LOCAL-PARK-01', now)
const product = { ...book.products[0], unitTarget: 2000, valueTarget: 450000 }
const record = { productId: product.id, day: '2026-12-16', quantity: 100000, cents: 500000, source: 'manual' }
const covered = { cells: { energy: 250 }, state: '可用' }

test('computes product and value energy metrics only with suitable measured energy and nonzero denominators', () => {
  assert.deepEqual(benchmarkIntensity(product, record, covered), { energy: 250, byUnit: 2.5, byValue: 500, unitGap: .5, valueGap: 50, status: '正常' })
  const low = benchmarkIntensity(product, record, { ...covered, state: '部分覆盖' })
  assert.equal(low.byUnit, null)
  assert.equal(low.byValue, null)
  assert.equal(low.energy, 250)
  assert.equal(low.status, '电耗覆盖不足')
  assert.equal(benchmarkIntensity(product, record, { ...covered, cells: { energy: -1 } }).status, '电量口径待核')
  const zero = benchmarkIntensity(product, { ...record, quantity: 0 }, covered)
  assert.equal(zero.byUnit, null)
  assert.equal(zero.byValue, 500)
  assert.equal(zero.status, '零产量')
  assert.equal(benchmarkIntensity(product, undefined, covered).status, '缺产量产值')
  assert.equal(benchmarkIntensity(product, record).status, '电耗缺测')
})

test('validates production units, exact cents, bound circuits and station seeds', () => {
  assert.equal(productionCents('255.01'), 25501)
  assert.equal(productionCents('255.001'), null)
  assert.equal(productionError(book, { ...record, day: '2026-12-18' }, now), '请选择产品与有效日期，并填写非负产量和产值。')
  assert.equal(productionError(book, record, now), '')
  assert.match(processError(book, { ...book.processes[0], point: 'in1.p' }, ['in1.p', 'out1.p']), /保留原计量回路/)
  assert.match(productError(book, { ...book.products[0], unit: 'kg' }), /保留单位和工序/)
  assert.equal(decodeBenchmarkBook({ ...book, processes: [...book.processes, { ...book.processes[0], id: 'duplicated' }] }), undefined)
  assert.deepEqual(decodeBenchmarkBook(JSON.parse(JSON.stringify(book))), book)
  assert.equal(seedBenchmarkBook('LOCAL-PARK-02', now).production.length, 0)
  assert.equal(benchmarkDays('2026-12-16', 3)[0].start, Date.parse('2026-12-13T16:00:00Z'))
})
