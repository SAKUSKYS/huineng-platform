import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'vite'
const vite = await createServer({configFile:false,appType:'custom',server:{middlewareMode:true,ws:false,watch:null},
  optimizeDeps:{noDiscovery:true,include:[]}})
const { newBill } = await vite.ssrLoadModule('/src/electricityBill.ts')
const { annualReview, annualCsv, decodeYear } = await vite.ssrLoadModule('/src/electricityYear.ts')
await vite.close()
function row(month,kwh,price,fields={}) {
  const value = Object.assign(newBill(),{mode:'capacity',capacity:'100',capacityPrice:'2',peak:'90',
    demandPrice:'3',contract:'80',allowance:'0',multiplier:'2'},fields)
  value.bands[5]={kwh,price}
  return {date:'2026-'+month,revision:1,value}
}
test('no extrapolation, opposite invoice discrepancies do not cancel and mean is weighted by usage',()=>{
  const rows = decodeYear([row('01','100','1',{invoice:'301'}),row('03','300','0.5',{invoice:'349'})],'2026')
  const s = annualReview(rows)
  assert.equal(s.total,65000n)
  assert.equal(s.mean,16250n)
  assert.equal(s.differences.length,2)
  assert.equal(s.absDelta,200n)
  assert.equal(annualReview([]).mean,null)
  assert.equal(annualReview(decodeYear([row('01','0','1')],'2026')).mean,null)
})
test('every basic fee uses exactly the same month set and rate snapshots',()=>{
  const rows = decodeYear([row('01','100','1'),row('02','0','1',{contract:''}),
    row('04','100','1',{mode:'none'}),row('05','1','1',{mode:'actual',demandPrice:'2'})],'2026')
  const s = annualReview(rows)
  assert.deepEqual(s.comparable.map(r=>r.date),['2026-01','2026-05'])
  assert.equal(s.applied,38000n)
  assert.deepEqual(s.choices.map(r=>r.cost),[40000n,45000n,50000n])
  assert.deepEqual(s.choices.map(r=>r.delta),[2000n,7000n,12000n])
  assert.equal(annualReview(rows.slice(1,3)).choices.length,0)
  assert.ok(annualCsv(rows,'进线','2026').flat().includes('2026-01 / 2026-05'))
})
test('reject malformed or repeated months, other years and invalid document versions',()=>{
  const a=row('01','100','1')
  for(const invalid of [[a,a],[a,{...a,date:'2027-02'}],[{...a,revision:0}],[row('13','100','1')],[{...a,value:{}}]])
    assert.throws(()=>decodeYear(invalid,'2026'))
})
