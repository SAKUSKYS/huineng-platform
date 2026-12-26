import assert from 'node:assert/strict'
import test from 'node:test'
import { createServer } from 'vite'

const vite = await createServer({configFile:false,appType:'custom',optimizeDeps:{noDiscovery:true,include:[]},
  server:{middlewareMode:true,ws:false,watch:null}})
const { alarmGroups, opsSearch, workQueues, workHours } = await vite.ssrLoadModule('/src/operationsQueue.ts')
await vite.close()

test('operations search requires all terms across fields, allowing full-width keyboard input', () => {
  const match = opsSearch('　１号柜  ＧＷ０１   未恢复 ')
  assert.ok(match('gw01.P', null, '1号柜', '未恢复'))
  assert.ok(!match('GW01.P', '1号柜', '已恢复'))
  assert.ok(!opsSearch('A12')('A', '12'))
  assert.ok(opsSearch('  ')(undefined))
})

test('alarm groups do not merge other messages, different points, or devices', () => {
  const event = {device:'A',pointId:'p',message:'越限',start:100,end:null}
  const events = [
    {...event,id:'1'}, {...event,id:'2',start:200,end:300,acknowledgedAt:220},
    {...event,id:'3',device:'B'}, {...event,id:'4',pointId:'q'}, {...event,id:'5',message:'开门'},
    {...event,id:'6',message:'关门'}, {...event,id:'7',message:'通信中断'},
  ]
  const groups = alarmGroups(events)
  assert.equal(groups.length,1)
  assert.equal(groups[0].active,1)
  assert.equal(groups[0].unconfirmed,1)
  assert.equal(groups[0].latest.id,'2')
  assert.equal(groups[0].first.id,'1')
  assert.equal(events[0].id,'1')
})
test('queues exclude completed work, use strict 24-hour boundary, exact owner and optional identity', () => {
  const createdAt = 1_600_000_000_000
  const now = createdAt + 86_400_000
  const order = {createdAt,status:'pending',priority:'urgent',assignee:'陈工'}
  const rows = [order,{...order,createdAt:createdAt-1,assignee:' 陈工1 '},{...order,assignee:''},{...order,status:'completed'}]
  const groups = workQueues(rows,now,['陈工'])
  const queue = key => groups.find(g=>g.key===key).rows
  assert.deepEqual(queue('aged'),[rows[1]])
  assert.deepEqual(queue('mine'),[order])
  assert.deepEqual(queue('unassigned'),[rows[2]])
  assert.deepEqual(queue('urgent'),rows.slice(0,3))
  assert.equal(workQueues(rows,now,[]).some(g=>g.key==='mine'),false)
  assert.equal(workHours(order,now),24)
  assert.equal(workHours(rows[3],now),null)
  assert.equal(workHours({...rows[3],completedAt:createdAt-1},now),null)
  assert.equal(workHours({...rows[3],completedAt:createdAt+3_600_000},now),1)
})
