const collections = {alarm:'events',alarms:'events',workorders:'orders',inspections:'plans','inspection-records':'records'}
const day=86400000
const actor='站点管理员'
const key='work-changes'
const string=(s,len=240)=>typeof s==='string'?s.trim().slice(0,len):''
const record=(kind,time,message)=>({kind,time,actor,message})
const compact = ({records,...row})=>row
const newId = name=>name+'-'+crypto.randomUUID().slice(0,8).toUpperCase()
const missing = {error:'记录不存在，请重新选择。'}
const conflict = {error:'记录已更新，请刷新后再操作。'}

// Persist only the small set of rows touched by this visitor. Reads come from
// the immutable archive plus this station's edits in the current tab.
export function workDesk(source, devices) {
  const directory='huineng.ops-handover.demo.v1.'+(location.pathname==='/enterprise/'?'LOCAL-PARK-01':'@current-station')
  if (!sessionStorage.getItem(directory)) {
    sessionStorage.setItem(directory,JSON.stringify({defects:source.defects,handovers:source.handovers}))
  }
  const changes = JSON.parse(sessionStorage.getItem(key)||'{}')
  const lists={}
  for (const name of Object.values(collections)) {
    const rows=new Map(source[name].map(r=>[r.id,r]))
    for (const row of Object.values(changes[name]||{})) rows.set(row.id,row)
    lists[name]=rows
  }
  function save(...rows) {
    const next={...changes}
    for (const [name,row] of rows) next[name]={...next[name],[row.id]:row}
    sessionStorage.setItem(key,JSON.stringify(next))
    Object.assign(changes,next)
    for(const [name,row] of rows) lists[name].set(row.id,row)
  }

  return async function request(path,req,query,frame,reply) {
    const [base,action='']=path.split('/')
    if (!Object.hasOwn(collections,base) || path.split('/').length>2) return
    const name=collections[base]
    const rows=lists[name]
    const id=query.get('id')
    if (req.method==='GET') {
      if (action==='costs' && base==='workorders' && rows.has(id)) {
        const order=rows.get(id)
        const minutes=order.completedAt?Math.max(1,Math.round((order.completedAt-order.createdAt)/60000)):0
        const laborFen=minutes*120
        const entries=minutes?[{entryId:'C-'+id,kind:'labor',actor:order.assignee,time:order.completedAt,
          note:'工单处理时长',amountFen:laborFen,minutes,hourlyFen:7200}]:[]
        return reply({revision:order.revision,canPost:false,canMove:false,entries,parts:[],
          totals:{minutes,laborFen,materialsFen:0,otherFen:0,totalFen:laborFen}})
      }
      if (action) return reply(missing,404)
      if (id) return rows.has(id)?reply(rows.get(id)):reply(missing,404)
      const all=[...rows.values()]
      if (name==='events') return reply({source:frame.source,transport:'push',events:all.map(compact)})
      if (name==='orders') return reply({devices,orders:all.sort((a,b)=>b.updatedAt-a.updatedAt).map(compact)})
      if (name==='records') all.sort((a,b)=>b.executedAt-a.executedAt)
      return reply({devices,[name]:all})
    }
    if (req.method!=='POST') return
    const data=await req.json().catch(()=>null)
    if (!data || typeof data!=='object') return reply({error:'缺少操作参数'},400)
    const item=rows.get(data.id)
    const now=Math.max(frame.timestamp,item?.updatedAt||0,item?.records?.at(-1)?.time||0)
    const message=string(data.message,1000)
    const priority=['low','normal','high','urgent'].includes(data.priority)?data.priority:'normal'
    const assignee=string(data.assignee,60)
    if (base==='alarms' && item && ['acknowledge','notes'].includes(action)) {
      const ack=action==='acknowledge'
      if (ack && item.acknowledgedAt) return reply(conflict,409)
      const updated={...item,acknowledgedAt:ack?now:item.acknowledgedAt,
        records:[...item.records,record(ack?'acknowledge':'note',now,message||(ack?'确认告警':'备注'))]}
      save([name,updated])
      return reply(updated)
    }
    if (base==='workorders' && !action) {
      const alarm=lists.events.get(data.alarmId), visit=lists.records.get(data.inspectionRecordId)
      const related=alarm||visit
      const title=string(data.title,100)
      const device=related?.device||data.device
      if (related?.workOrderId) return reply(conflict,409)
      if (!devices.includes(device) || !title || (data.alarmId && !alarm) || (data.inspectionRecordId && !visit) || (alarm&&visit))
        return reply({error:'请核对设备和关联记录'},400)
      const order={id:newId('WO'),alarmId:alarm?.id??null,inspectionRecordId:visit?.id??null,device,title,assignee,
        description:string(data.description,1000),alarmLevel:alarm?.level??null,priority,status:'pending',createdAt:now,
        updatedAt:now,completedAt:null,completion:null,revision:1,records:[record('create',now,title)]}
      const link=related?[[alarm?'events':'records',{...related,workOrderId:order.id}]]:[]
      save(['orders',order],...link)
      return reply(order)
    }
    if (item && item.revision!==data.revision) return reply(conflict,409)
    if (base==='workorders' && item && ['assignment','status','notes'].includes(action)) {
      const updated={...item,updatedAt:now,revision:item.revision+1}
      let entry
      if (action==='notes') entry=record('note',now,message)
      else if (item.status==='completed') return reply(conflict,409)
      else if (action==='assignment') {
        Object.assign(updated,{assignee,priority})
        entry=record('assignment',now,assignee?'已指派给'+assignee:'撤销指派')
      } else if(item.status==='pending' && item.assignee && data.status==='in_progress') {
        updated.status='in_progress'
        entry=record('status',now,'开始处理')
      } else if(item.status==='in_progress' && data.status==='completed' && string(data.completion)) {
        Object.assign(updated,{status:'completed',completedAt:now,completion:string(data.completion,1000)})
        entry=record('status',now,updated.completion)
      } else return reply(conflict,409)
      updated.records=[...item.records,entry]
      save([name,updated])
      return reply(updated)
    }
    if (base==='inspections') {
      const plan={...item,revision:(item?.revision||0)+1}
      if (action==='execute' && item?.active && ['normal','abnormal'].includes(data.result)) {
        const result={id:newId('IR'),planId:item.id,planName:item.name,device:item.device,checklist:item.checklist,
          dueAt:item.nextDue,executedAt:now,result:data.result,note:string(data.note,1000),actor,workOrderId:null}
        Object.assign(plan,{lastRun:now,nextDue:now+day*item.intervalDays})
        save([name,plan],['records',result])
        return reply({plan,record:result})
      }
      if (action==='status' && item) plan.active=data.active===true
      else if (!action && (!data.id || item) && devices.includes(data.device) && string(data.name) &&
        Number(data.intervalDays)>0 && Number.isFinite(data.nextDue)) {
        Object.assign(plan,{id:item?.id||newId('PL'),name:string(data.name),device:data.device,
          checklist:string(data.checklist,1000),intervalDays:Number(data.intervalDays),nextDue:data.nextDue,
          active:item?.active??true,lastRun:item?.lastRun??null})
      } else return reply({error:'请核对巡检计划'},400)
      save([name,plan])
      return reply(plan)
    }
  }
}
