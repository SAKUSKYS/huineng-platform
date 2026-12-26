import assert from 'node:assert/strict'
import test from 'node:test'
import { createServer } from 'vite'

const vite = await createServer({ configFile: false, appType: 'custom',
  optimizeDeps: { noDiscovery: true, include: [] }, server: { middlewareMode: true, ws: false, watch: null } })
const { spread, midnight, summarize, segments, trial, reference } = await vite.ssrLoadModule('/src/storageOperations.ts')
const { defaultPlan } = await vite.ssrLoadModule('/src/energyCalendar.ts')
const { tariffFigures, returnSeries } = await vite.ssrLoadModule('/src/storageReturns.ts')
await vite.close()
const start = midnight(Date.now())
const hour = 3600000

test('only synchronized extrema yield cell spread', () => {
  const points = new Map([['vmin', { value: 3.2, time: 1 }], ['vmax', { value: 3.218, time: 1 }]])
  assert.equal(Math.round(spread(points, 'v').value), 18)
  points.get('vmax').time++
  assert.equal(spread(points,'v').value, undefined)
  assert.equal(spread(points,'t').value, undefined)
})

test('intervals split at Beijing tariff boundaries and exclude missing samples', () => {
  const rows = segments([-10,-10,null,5,5].map((value,index) => ({ time: start + (6.5 + index) * hour, value })), hour)
  const result = summarize(rows, {start, end:start + 12 * hour}, defaultPlan)
  assert.equal(result.duration, hour * 2)
  assert.equal(result.charge,10)
  assert.equal(result.discharge,5)
  assert.equal(result.expense,5 * .31 + 5 * .58)
  assert.equal(result.income,2.5 * .58 + 2.5 * .86)
  assert.equal(segments([{time:0,value:1},{time:hour+1,value:1}],hour).length,0)
})

test('return charts split costs, preserve gaps and hide series without changing totals', () => {
  const samples = segments([-10,-10,null,5,5].map((value,i) => ({ time:start+(6.5+i)*hour, value })),hour)
  const rows = [0,1,2].map(index => {
    const span = {start:start+(5.5+2*index)*hour, end:start+(7.5+2*index)*hour}
    return { ...span, label:String(index), ...summarize(samples,span,defaultPlan) }
  })
  const totals = summarize(samples,{start,end:start+12*hour},defaultPlan)
  for (const id of ['charge','expense','discharge','income']) {
    assert.equal(tariffFigures(totals).reduce((sum,item)=>sum+item[id],0),totals[id])
  }
  const series = returnSeries(rows,'expense',new Set(),true)
  assert.equal(series.path.match(/M/g).length,2)
  assert.deepEqual(series.points[0].columns.map(col=>col.name),['谷','平'])
  assert.equal(series.points[1].columns.length,0)
  assert.equal(returnSeries(rows,'expense',new Set(['总']),true).path,'')
  const filtered = returnSeries(rows,'expense',new Set(['谷']),true)
  assert.equal(filtered.path,series.path)
  assert.deepEqual(filtered.points[0].columns.map(col=>col.name),['平'])
  assert.equal(filtered.points[0].row.expense,totals.expense)
})

test('trial conserves energy, limits SOC, rejects invalid inputs and handles custom prices', () => {
  const input = { ...reference, low:28, high:100 }
  const base = trial(input, defaultPlan)
  assert.ok(Math.abs(base.endSoc - 28) < 1e-8)
  assert.equal(base.cost.charge,310)
  const limited = trial({ ...input, high: 35 }, defaultPlan)
  assert.equal(limited.peakSoc,35)
  assert.equal(limited.endSoc,28)
  assert.ok(limited.shortCharge > 0 && limited.shortDischarge > 0)
  assert.ok(trial({ ...input, efficiency: '' }, defaultPlan).error)
  assert.ok(trial({ ...input, chargeEnd: 1200 }, defaultPlan).error)
  assert.ok(trial({ ...input, low: 35 }, defaultPlan).error)
  const zero = trial(input, { ...defaultPlan, rates:{ 峰:0,谷:0,平:0 } })
  assert.equal(zero.cost.net,0)
})
