import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'vite'

const vite = await createServer({configFile:false,appType:'custom',optimizeDeps:{noDiscovery:true,include:[]},
  server:{middlewareMode:true,ws:false,watch:null}})
const { shiftWindows, shiftPlan, shiftError, shiftCsv, shiftSchedule } = await vite.ssrLoadModule('/src/tariffShift.ts')
const { fromStation } = await vite.ssrLoadModule('/src/tariffComparison.ts')
const { defaultPlan, siteDayStart } = await vite.ssrLoadModule('/src/energyCalendar.ts')
const { reportCsv } = await vite.ssrLoadModule('/src/energy.ts')
await vite.close()

const day = siteDayStart('2026-12-18')
const minute = 60000
const base = fromStation(defaultPlan,'日常')
const flat = fromStation(defaultPlan,'统一价',true)
const book = {current:[base],alternative:[flat]}
const terms = {ratio:20,power:null,limit:null,mode:'spread',unitCost:0}
const close = (actual, expected) => assert.ok(Math.abs(actual-expected)<1e-8, actual + ' != ' + expected)
const series = (load, start = day, count = 288) => Array.from({length:count+1},(_,i) => ({
  time:start+i*5*minute, value:load(i)
}))
const samples = series(i => i <= 7*12 || i > 21*12 ? 10 : 80)
const read = (input = samples, rules = book, side = 'current', hours = 24) =>
  shiftWindows(input,hours,{start:input[0].time,end:input.at(-1).time},rules,side)

test('same-day peak-to-valley pairing respects source minimum, both power bounds and cost', () => {
  const model = shiftPlan(read(), {...terms,mode:'peak-valley',power:5,limit:15,unitCost:.05})
  const d = model.days[0]
  assert.equal(d.total,96)
  assert.equal(d.pairs.length,24)
  close(d.moved,30)
  close(d.net,15)
  close(d.gross,16.5)
  close(d.cost,1.5)
  close(model.after,model.before-15)
  for (const p of d.pairs) {
    assert.equal(p.from.band,'峰')
    assert.equal(p.to.band,'谷')
    assert.equal(p.kw,5)
    close(p.kwh,1.25)
    assert.ok(p.from.min * .2 >= p.kw)
    assert.ok(p.to.max + p.kw <= 15)
  }
  const lower = shiftPlan(read(), {...terms,mode:'peak-valley',power:3})
  close(lower.moved,18)
  const percent = shiftPlan(read(), {...terms,mode:'peak-valley',ratio:5})
  close(percent.moved,24)
  const split = shiftPlan(read(), {...terms,mode:'peak-valley',power:8,limit:15})
  close(split.moved,48)
  assert.ok(split.days[0].slots.every(r => r.delta <= 5 && r.delta >= -8))
})

test('equal prices, insufficient headroom and break-even spreads produce no transfers', () => {
  assert.equal(shiftPlan(read(samples,book,'alternative'),terms).moved,0)
  assert.equal(shiftPlan(read(),{...terms,limit:10}).moved,0)
  assert.equal(shiftPlan(read(),{...terms,unitCost:.55}).moved,0)
  assert.equal(shiftPlan(read(series(()=>60)),terms).moved,0)
})

test('missing readings, gateway disconnects, oversized gaps and reverse flow excluded independently', () => {
  const input = structuredClone(samples)
  input[1].breakBefore = true
  input[4].value = null
  input[7].value = -2
  input.splice(10,1)
  const model = shiftPlan(read(input,book,'current',168),terms)
  assert.equal(model.missing,3)
  assert.equal(model.reverse,1)
  assert.equal(model.count,92)
  assert.ok(model.days[0].slots.every(r => r.start>=day+60*minute))
  const empty = shiftPlan(read(series(()=>null)),terms)
  assert.equal(empty.count,0)
  assert.equal(empty.before,null)
  assert.equal(empty.net,null)
  assert.equal(read([samples[0],samples[0],samples[5]]),null)
  assert.equal(read([samples[4],samples[1],samples[5]]),null)
})

test('partial quarters excluded and midnight never matches across local dates', () => {
  const rules = {current:[base,{...flat,name:'节日',scope:'date',from:'2026-12-19'}],alternative:[flat]}
  const input = series(i => i<49 ? 70 : 10,day+20*60*minute+minute,59)
  const model = shiftPlan(read(input,rules),{...terms,mode:'peak-valley'})
  assert.equal(model.days.length,2)
  assert.equal(model.days[0].total,15)
  assert.equal(model.days[1].total,3)
  assert.equal(model.days[1].slots[0].rule,'节日')
  assert.equal(model.moved,0)
})

test('a tariff change inside a ramp uses measured energy for baseline and elapsed time for shifted kW', () => {
  const split = {...base,bands:[{kind:'峰',start:'00:00',end:'00:07'},{kind:'谷',start:'00:07',end:'24:00'}]}
  const input = series(i => 10 + 5*i,day,3)
  const [r] = read(input,{current:[split],alternative:[flat]})[0].readings
  close(r.price,(.86*7+.31*8)/15)
  close(r.bill,(10+17)/2*.86*7/60+(17+25)/2*.31*8/60)
  assert.equal(r.peak,false)
  assert.equal(r.valley,false)
})

test('every slot balances over multiple days, never raises daily peak and CSV reconciles', () => {
  const weekly = series(i => 100 + 36*Math.cos(i/25) + 10*Math.sin(i/4),day,7*288)
  const t = {...terms,unitCost:.01,power:18,ratio:15}
  const plan = shiftPlan(read(weekly,book,'current',168),t)
  assert.equal(plan.count,672)
  let after = 0
  for (const d of plan.days) {
    assert.ok(d.moved>0)
    close(d.slots.reduce((n,r) => n+r.delta,0),0)
    assert.ok(d.afterPeak<=d.peak+1e-8)
    for (const r of d.slots) {
      assert.ok(Math.abs(r.delta)<=t.power+1e-8)
      if (r.delta<0) assert.ok(-r.delta<=r.min*t.ratio/100+1e-8)
      if (r.delta>0) assert.ok(r.max+r.delta<=d.limit+1e-8)
      after+=r.bill + r.price*r.delta/4 + Math.max(0,r.delta)*t.unitCost/4
    }
  }
  assert.ok(Math.abs(after-plan.after)<.015)
  close(plan.before-plan.after,plan.net)
  close(plan.gross-plan.cost,plan.net)
  for (const amount of [plan.before,plan.after,plan.gross,plan.cost,plan.net]) close(amount,Number(amount.toFixed(2)))
  const csv = reportCsv(shiftCsv(plan,t,'current',{start:day,end:weekly.at(-1).time},'in1.p','=unsafe'))
  assert.match(csv,/"'=unsafe"/)
  assert.match(csv,/净节省/)
  assert.match(csv,/调整后电量费/)
})

test('invalid or blank numeric constraints do not silently become zero', () => {
  for (const changes of [{ratio:0},{ratio:101},{ratio:NaN},{unitCost:-.1},{unitCost:NaN},{power:0},{limit:Infinity},{mode:'unknown'}]) {
    assert.ok(shiftError({...terms,...changes}))
    assert.equal(shiftPlan(read(),{...terms,...changes}),null)
  }
})

test('Friday-only schedule constrains transfer candidates, not daily totals, peak or baseline fees', () => {
  const week = series(i => i%288 <= 7*12 || i%288 > 21*12 ? 10 : i%288 === 14*12 ? 180 : 80,day,7*288)
  const windows = read(week,book,'current',168)
  const schedule = {weekdays:[false,false,false,false,true,false,false],out:[40,48],into:[92,4]}
  const t = {...terms,schedule,power:5}
  const plan = shiftPlan(windows,t)
  const base = shiftPlan(windows,terms)
  close(plan.before,base.before)
  assert.equal(plan.count,672)
  close(plan.moved,10)
  close(plan.breakEven,.55)
  assert.equal(plan.days[0].pairs.length,8)
  assert.ok(plan.days[0].peak>80)
  for (const p of plan.days[0].pairs) {
    assert.ok(p.from.start>=day+600*minute && p.from.end<=day+720*minute)
    assert.ok(p.to.start>=day && p.to.end<=day+1440*minute)
    assert.ok(p.to.start>=day+1380*minute || p.to.end<=day+60*minute)
  }
  assert.ok(plan.days.slice(1).every(d => !d.enabled && d.net===0 && d.before>0))
  const csv = reportCsv(shiftCsv(plan,t,'current',{start:day,end:week.at(-1).time},'in1.p','上报历史'))
  assert.match(csv,/周五.*10:00–12:00.*23:00–01:00.*盈亏平衡成本/)
})

test('invalid schedule cannot yield savings and empty profitable set has no break-even value', () => {
  for (const patch of [{weekdays:Array(7).fill(false)},{out:[0,0]},{into:[96,4]},{out:[-1,2]},{into:[0,97]},{out:[.5,2]}]) {
    assert.equal(shiftPlan(read(),{...terms,schedule:{...shiftSchedule(),...patch}}),null)
  }
  const plan = shiftPlan(read(),{...terms,schedule:{...shiftSchedule(),out:[0,4],into:[40,48]}})
  assert.equal(plan.breakEven,null)
  assert.equal(plan.net,0)
})
