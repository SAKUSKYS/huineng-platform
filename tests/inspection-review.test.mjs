import assert from 'node:assert/strict'
import test from 'node:test'
import { createServer } from 'vite'
const server = await createServer({configFile:false,appType:'custom',optimizeDeps:{noDiscovery:true,include:[]},
  server:{middlewareMode:true,ws:false,watch:null}})
const { inPeriod, inspectionReview, lateVisit, missedDay } = await server.ssrLoadModule('/src/inspectionReview.ts')
await server.close()

test('date cutoffs are inclusive and paused or same-day inspections are never counted as missed',()=>{
  const now = new Date(2026,11,19,10).getTime()
  const due = new Date(2026,11,19,0).getTime()
  assert.equal(missedDay({active:true,nextDue:due},now),false)
  assert.equal(missedDay({active:true,nextDue:due-1},now),true)
  assert.equal(missedDay({active:false,nextDue:due-1},now),false)
  assert.equal(lateVisit({executedAt:now,dueAt:due}),false)
  assert.equal(lateVisit({executedAt:now,dueAt:due-1}),true)
  assert.ok(inPeriod('2026-12-19','2026-12-19','2026-12-19'))
  assert.ok(!inPeriod('2026-12-20','','2026-12-19'))
})
test('repeat count and follow-up evidence never cross devices, plans or tied timestamps',()=>{
  const a={id:'A',planId:'P',device:'柜',executedAt:1,result:'abnormal'}
  const b={...a,id:'B'}
  const visit={...a,id:'C',executedAt:3,result:'normal'}
  const grouped=inspectionReview([visit,a,b,{...a,id:'D',device:'柜2',executedAt:2},{...a,id:'E',planId:'Q',executedAt:2}])
  assert.equal(grouped.get('A').next,visit)
  assert.equal(grouped.get('B').previous,undefined)
  assert.equal(grouped.get('C').abnormal,2)
  assert.equal(grouped.get('D').abnormal,1)
  assert.equal(grouped.get('E').next,undefined)
})
