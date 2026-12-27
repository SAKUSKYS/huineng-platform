import assert from 'node:assert/strict'
import test from 'node:test'
import { createServer } from 'vite'

const server = await createServer({configFile:false,appType:'custom',optimizeDeps:{noDiscovery:true,include:[]},
  server:{middlewareMode:true,ws:false,watch:null}})
const { apportion, newAllocation, reconcileMeter, summarizeAllocations } = await server.ssrLoadModule('/src/meterAllocation.ts')
const { seedMeterBook, metersFor, monthStart } = await server.ssrLoadModule('/src/metering.ts')
await server.close()

const now = Date.parse('2026-12-21T12:00:00+08:00')
const period = '2026-10'
const media = ['electricity','water','gas']
const meters = media.flatMap(metersFor)
function evaluate(book, medium = media[0], configure, month=period) {
  const draft = newAllocation(meters.filter(m => m.medium===medium))
  configure?.(draft)
  return reconcileMeter(book, meters, medium, month, draft, now)
}
function balanced(review) {
  assert.equal(review.valid, true)
  const sums = key => review.recipients.reduce((s,r) => s+r[key],0n)
  assert.equal(sums('usage')+review.retained,review.target)
  assert.equal(sums('amount')+review.retainedCents,review.total)
  assert.equal(sums('share'),review.pool)
}
test('micro-units and cents apportion exactly including ties and oversized integers', () => {
  assert.deepEqual(apportion(4n,[1n,1n,1n]),[2n,1n,1n])
  assert.deepEqual(apportion(0n,[0n,0n]),[0n,0n])
  assert.equal(apportion(1n,[0n,0n]),undefined)
  assert.equal(apportion(7n,[-1n,3n]),undefined)
  for (let n=1n;n<100n;n++) {
    const total = 10n**24n+n
    assert.equal(apportion(total,[n+1n,n,0n]).reduce((a,b)=>a+b,0n),total)
  }
})
test('archived electricity, gas and water reconcile by household without changing source bills', () => {
  const book = seedMeterBook('station',now)
  const original = structuredClone(book)
  const reviews = media.map(medium => evaluate(book, medium, d => {
    Object.values(d.members)[0].name='A'
    Object.values(d.members)[1].name='B'
    d.price = '987'
  }))
  reviews.forEach(balanced)
  for (const r of reviews) {
    assert.equal(r.rate,r.invoice.rate)
    assert.equal(r.retained,r.difference)
  }
  const summary = summarizeAllocations(reviews)
  assert.equal(summary.complete,true)
  assert.equal(summary.lines.length,2)
  assert.equal(summary.lines.reduce((n,h) => n+h.amount,0n)+summary.retained,summary.total)
  assert.deepEqual(book,original)
})
test('shared meters, replacement, grouping, residual differences and custom weights', () => {
  const book = seedMeterBook('station',now)
  const withCommon = evaluate(book,'electricity',d => {
    d.members['E-3'].shared=true
    d.includeDifference=true
    d.price='0.5'
  },'2026-11')
  balanced(withCommon)
  assert.equal(withCommon.branches[1].changes,1)
  assert.equal(withCommon.recipients.length,1)
  assert.equal(withCommon.recipients[0].usage,withCommon.target)
  const weighted = evaluate(book,'electricity',d => {
    d.method='weight'
    d.includeDifference=true
    Object.values(d.members).forEach((member,i) => d.weights.set(member.name,i?'1':'3'))
  })
  balanced(weighted)
  assert.ok(weighted.recipients[0].share > weighted.recipients[1].share)
  const merged = evaluate(book,'electricity',d => Object.values(d.members).forEach((m,i) => {m.name=i?' A':'Ａ'}))
  balanced(merged)
  assert.equal(merged.recipients.length,1)
})
test('missing or inconsistent data suppresses allocation and cross-energy totals', () => {
  const book = seedMeterBook('station',now)
  const noPrice = evaluate(book,'gas',undefined,'2026-11')
  assert.equal(noPrice.total,null)
  assert.equal(summarizeAllocations([evaluate(book),noPrice]).total,null)
  assert.equal(evaluate(book,'electricity',d => {d.method='weight'}).valid,false)
  assert.equal(evaluate(book,'gas',d => Object.values(d.members).forEach(m => {m.shared=true})).valid,false)
  const mismatch = structuredClone(book)
  mismatch.bills[0].amount='1'
  assert.match(evaluate(mismatch).issue,/归档/)
  assert.equal(evaluate(mismatch).total,null)
  const over = structuredClone(book)
  over.readings.find(r=>r.meterId==='E-2' && r.at===monthStart('2026-11')).bottom += 1e9
  assert.match(evaluate(over).issue,/超过总表/)
  const incomplete = structuredClone(book)
  incomplete.readings=incomplete.readings.filter(r => r.meterId!=='E-2')
  assert.match(evaluate(incomplete).issue,/边界/)
  assert.equal(evaluate(incomplete).recipients[0].share,null)
})
