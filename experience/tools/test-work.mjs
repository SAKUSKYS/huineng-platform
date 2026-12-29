import { test } from 'node:test'
import assert from 'node:assert/strict'
import { activity } from './activity.mjs'
import { workDesk } from '../work.mjs'

const frame={timestamp:Date.UTC(2026,5,16,3),source:'simulation',points:[{device:'进线',id:'in1.p',name:'有功功率'}]}
const archive=activity('enterprise',frame)

test('工单、巡检、告警、缺陷跨表可互查，事件按时间排序且不越过回放时刻',()=>{
  const {events,orders,plans,records,defects,handovers}=archive
  for (const list of Object.values(archive)) assert.equal(new Set(list.map(row=>row.id)).size,list.length)
  assert.ok(events.length>=240 && orders.length>90 && records.length>160 && handovers.length>=180)
  for(const row of [...events,...records]) {
    if (!row.workOrderId) continue
    const order=orders.find(o=>o.id===row.workOrderId)
    assert.equal(order.alarmId||order.inspectionRecordId,row.id)
    assert.ok(order.createdAt<=order.updatedAt && order.updatedAt<=frame.timestamp)
    assert.ok(order.records.every((s,i)=>!i || s.time>=order.records[i-1].time))
  }
  assert.ok(records.every(r=>plans.some(p=>p.id===r.planId && p.device===r.device)))
  assert.ok(defects.every(d=>orders.some(o=>o.id===d.workOrderId)))
  assert.ok(events.every((e,i)=>e.start<=frame.timestamp && (!i || e.start<=events[i-1].start)))
})

test('确认、建单、处理、完工和巡检只改变会话，重复建单及过期修订被拒绝',async t=>{
  const map=new Map()
  for(const [key,value] of Object.entries({location:{pathname:'/enterprise/'},sessionStorage:{getItem:k=>map.get(k),setItem:(k,v)=>map.set(k,v)}})) {
    const before=Object.getOwnPropertyDescriptor(globalThis,key)
    Object.defineProperty(globalThis,key,{value,configurable:true})
    t.after(()=>{ if(before) Object.defineProperty(globalThis,key,before); else delete globalThis[key] })
  }
  const open=()=>workDesk(archive,['进线'])
  let desk=open()
  const call=(path,data,id)=>desk(path,{method:data?'POST':'GET',json:()=>Promise.resolve(data)},
    new URLSearchParams(id?{id}:{}),frame,(body,status=200)=>({body,status}))
  const alarm=archive.events[0]
  assert.equal((await call('alarms/acknowledge',{id:alarm.id})).body.acknowledgedAt,frame.timestamp)
  const input={alarmId:alarm.id,title:'检查',assignee:'值班员'}
  const {body:order}=await call('workorders',input)
  assert.equal((await call('workorders',input)).status,409)
  const update={id:order.id,revision:1,status:'in_progress'}
  assert.equal((await call('workorders/status',update)).body.revision,2)
  assert.equal((await call('workorders/status',update)).status,409)
  assert.equal((await call('workorders/status',{...update,status:'completed',revision:2,completion:'已复核'})).body.status,'completed')
  const plan=archive.plans[0]
  const done=await call('inspections/execute',{id:plan.id,revision:1,result:'normal',note:'正常'})
  desk=open()
  assert.equal((await call('inspection-records',null,done.body.record.id)).body.planId,plan.id)
  assert.equal((await call('alarm',null,alarm.id)).body.workOrderId,order.id)
  assert.equal((await call('workorders',null,order.id)).body.status,'completed')
  assert.equal(alarm.workOrderId,null)
  assert.equal(alarm.acknowledgedAt,null)
  const other=await call('station-control',{id:'unavailable'})
  assert.equal(other,undefined)
})
