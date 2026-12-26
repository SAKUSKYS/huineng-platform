import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'vite'

const vite = await createServer({ configFile:false, appType:'custom', optimizeDeps:{noDiscovery:true,include:[]},
  server:{middlewareMode:true,ws:false,watch:null} })
const { chooseRule, bookError, fromStation, compareTariffs, summarize, timeGroups, comparisonCsv } = await vite.ssrLoadModule('/src/tariffComparison.ts')
const { defaultPlan, siteDayStart, tariffSlices, sumTariffSlices } = await vite.ssrLoadModule('/src/energyCalendar.ts')
const { reportCsv } = await vite.ssrLoadModule('/src/energy.ts')
await vite.close()

const day = siteDayStart('2026-12-18')
const minute = 60000
const base = fromStation(defaultPlan,'base')
const flat = fromStation(defaultPlan,'flat',true)
const rule = (name,from,to) => ({ ...structuredClone(flat), name, scope: to === undefined ? 'date' : 'range', from, to: to ?? '' })
const compare = (samples,current = [base],alternative = [flat],hours = 24) =>
  compareTariffs(samples,hours,{start:samples[0].time,end:samples.at(-1).time},{current,alternative})
const close = (a,b) => assert.ok(Math.abs(a-b)<1e-9, a + ' != ' + b)

test('exact dates override inclusive ranges, closest bounded range wins, ties use display order',()=>{
  const open = rule('open','','2026-12-31')
  const short = rule('short','2026-12-17','2026-12-19')
  const tie = rule('tie','2026-12-18','2026-12-20')
  const exact = rule('exact','2026-12-18')
  const list = [base,open,short,tie]
  assert.equal(chooseRule(list,exact.from),short)
  assert.equal(chooseRule([...list,exact],exact.from),exact)
  assert.equal(chooseRule(list,short.from),short)
  assert.equal(chooseRule(list,tie.to),tie)
  assert.equal(chooseRule(list,open.to),open)
  assert.equal(chooseRule(list,'2027-01-01'),base)
  assert.match(bookError({current:[exact,{...exact,name:'again'}],alternative:[flat]}),/相同日期/)
  assert.match(bookError({current:[rule('x','2026-02-30')],alternative:[flat]}),/日期无效/)
  assert.match(bookError({current:[],alternative:[{...base,bands:base.bands.slice(1)}]}),/空档/)
})

test('both prices split one ramp at minute boundaries including deep valley, peak, and midnight',()=>{
  const special = rule('special','2026-12-18')
  special.flat = false
  special.bands = [{kind:'深谷',start:'00:00',end:'00:01'},{kind:'尖峰',start:'00:01',end:'24:00'}]
  special.rates.深谷 = 0
  special.rates.尖峰 = 1.4
  const rows = compare([{time:day-2*minute,value:0},{time:day+2*minute,value:24}], [base],[flat,special])
  assert.deepEqual(rows.map(s=>s.alternative.kind),['单一','深谷','尖峰'])
  assert.deepEqual(rows.map(s=>s.energy),[.2,.25,.35])
  close(summarize(rows).other,.2*.58 + .35*1.4)
  close(summarize(rows).cost,.8*.31)
  assert.equal(timeGroups(rows,24).length,2)
  assert.equal(timeGroups(rows,168).length,2)
})

test('current costs match v1, signed power, missing intervals, raw samples and CSV injection guards survive export',()=>{
  const samples = Array.from({length:361},(_,i)=>({time:day+i*4*minute,value:i===10 ? null : i<=15 ? -12 : i<190 ? 0 : 20}))
  const rows = compare(samples)
  const original = sumTariffSlices(tariffSlices(samples,24,{start:day,end:samples.at(-1).time},defaultPlan))
  const total = summarize(rows)
  close(total.cost,original.cost)
  close(total.energy,original.energy)
  close(total.coverage,original.coverage)
  assert.equal(rows.length,24)
  assert.equal(rows[0].valid.length,2)
  assert.ok(rows[0].energy<0)
  assert.equal(rows[2].cost,0)
  const csv = reportCsv(comparisonCsv(rows,{current:[base],alternative:[flat]},samples,'=external',24))
  assert.match(csv,/"'=external"/)
  assert.match(csv,/历史样本/)
  assert.match(csv,/2026-12-18 00:36:00/)
})

test('missing and oversized gaps neither bill nor count as zero',()=>{
  const rows = compare([{time:day,value:2},{time:day+5*minute,value:4},{time:day+6*minute,value:null}])
  assert.equal(summarize(rows).cost,null)
  assert.equal(summarize(rows).other,null)
  assert.equal(summarize(rows).delta,null)
  assert.equal(summarize(rows).coverage,0)
})
