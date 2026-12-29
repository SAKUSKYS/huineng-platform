import { readFile,writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const minute = 60_000, day=1440*minute
const crews = ['运行一班','运行二班','设备检修组','仪表班','能源管理组']
const pad = n => String(n).padStart(3,'0')
const date = time=>new Date(time+8*3600000).toISOString().slice(0,10).replaceAll('-','')
const cases = [
  ['采集响应超时','检查通信通道','核对接收记录，确认后续数据连续。'],
  ['数据质量标志异常','核对测点映射','已核对通道和点号，抽查历史数据完整。'],
  ['采集时标偏差','核对设备时钟','已复核网关采样时标，后续时序一致。'],
  ['分钟数据完整率低于设定值','检查历史记录','已核对补传批次和分钟统计。'],
  ['遥测刷新间隔偏长','核对采集周期','已比对采集周期与接收时间。'],
  ['短时通信中断','复核通信链路','已核对链路日志，连续两个采集周期接收正常。'],
]
const tasks = [
  ['表计核对','核对设备编号、显示状态和平台记录。','表计标识褪色','已更换标识，现场编号与台账相符。'],
  ['外观巡检','查看外壳、面板、指示灯及周边环境。','面板标签翘边','已重新固定标签并核对编号。'],
  ['运行记录复查','核对班次记录、工单进度和上次复查结果。','上次记录缺少复核意见','已补录复核结论并归档。'],
  ['通信巡检','核对采集频率、数据时标和通道记录。','通道标识与点表不一致','已复核台账，更新通道标识。'],
]

// Build linked, fictional business records. These are not measurements. Each
// instrument and point must exist in that public project's gateway export.
export function activity(site,frame) {
  const devices = [...new Set(frame.points.map(p=>p.device))]
  const meters = frame.points.filter(p=>p.id.endsWith('.p'))
  const seed = [...site].reduce((sum,s)=>sum+s.charCodeAt(0),0)
  const base = frame.timestamp
  const events=[], orders=[], plans=[], records=[], defects=[], handovers=[]
  const time = (time,index)=>date(time)+'-'+pad(index+1)
  function order(source,createdAt,task,completion,level) {
    const id='WO-'+time(createdAt,orders.length)
    const recent = base-createdAt < 2*day
    const assignee = crews[(orders.length+seed)%crews.length]
    const started=createdAt+(8+orders.length%13)*minute
    const finish=started+(31+orders.length%160)*minute
    const status = !recent ? 'completed' : createdAt > base-65*minute ? 'pending':'in_progress'
    const completedAt=status==='completed'?finish:null
    const records=[{kind:'create',time:createdAt,actor:'值班调度',message:task}]
    if (status!=='pending') records.push({kind:'status',time:started,actor:assignee,message:'已接单，开始核查。'})
    if (completedAt) records.push({kind:'status',time:finish,actor:assignee,message:completion})
    const alarm=source.id.startsWith('AL-')
    const result = {id,device:source.device,title:source.device+' · '+task,assignee,
      priority:level===3?'urgent':level===2?'high':'normal',status,
      description:source.message || source.note, alarmId:alarm?source.id:null,
      inspectionRecordId:alarm?null:source.id,alarmLevel:alarm?level:null,
      createdAt,updatedAt:records.at(-1).time,completedAt,completion:completedAt?completion:null,
      revision:records.length,records}
    source.workOrderId=id
    orders.push(result)
    return result
  }
  for (let i=0;i<245;i++) {
    const duration = (2+((seed+i*i*3)%53))*minute
    const start = base - (i<4 ? [12,46,195,553][i] : (i-3)*1071+((i*seed)%485))*minute
    const series=base-start>20*60*minute && meters.length ? meters : frame.points
    const point=series[(seed+i*17+Math.floor(i/3))%series.length]
    const [problem,task,completion]=cases[(seed+i+Math.floor(i/7))%cases.length]
    const level=i%23===9 ? 3 : i%4===1 ? 2 : 1
    const end=i===0 && site!=='power' ? null : Math.min(start+duration,base-2*minute)
    const acknowledgedAt = i===0 || i===3 ? null : start+(2+i%11)*minute
    const event={id:'AL-'+time(start,i),pointId:point.id,device:point.device,level,start,end,
      message:point.name+' · '+problem,acknowledgedAt,workOrderId:null,records:[]}
    if (acknowledgedAt) event.records.push({kind:'acknowledge',actor:crews[i%2],time:acknowledgedAt,message:'已核对告警时段，转当班人员复查。'})
    if (i===1 || i===2 || level>1 || i%7===4) {
      const wo=order(event,acknowledgedAt+minute,task,completion,level)
      event.records.push({kind:'note',actor:'值班调度',time:wo.createdAt,message:'已派单 '+wo.id})
    }
    events.push(event)
  }
  for (let j=0;j<Math.max(6,devices.length);j++) {
    const [name,checklist,issue,completion]=tasks[(seed+j)%tasks.length]
    const device=devices[j%devices.length]
    const intervalDays=[3,7,14,5][j%4]
    const lastRun=base-(j%intervalDays)*day-(71+j*11)*minute
    const plan={id:'PL-'+pad(j+1),name:device+' · '+name+(j>=4 && devices.length===1?'（专项）':''),
      checklist,device,intervalDays,lastRun,nextDue:lastRun+intervalDays*day,active:true,revision:1}
    plans.push(plan)
    for(let k=0;k*intervalDays<180;k++) {
      const executedAt=lastRun-k*intervalDays*day
      if(executedAt<base-180*day) break
      const abnormal=(k+3*j)%11===0
      const record={id:'IR-'+time(executedAt,j),planId:plan.id,device,checklist,planName:plan.name,
        dueAt:executedAt-((7*j+k)%24)*minute,executedAt,actor:crews[(k+j)%crews.length],
        result:abnormal?'abnormal':'normal',note:abnormal?issue:'已逐项核对，未发现异常。',workOrderId:null}
      records.push(record)
      if (abnormal) {
        const wo=order(record,executedAt+minute,issue,completion,1)
        const history=[{at:executedAt,actor:record.actor,status:'open',note:issue}]
        for (const item of wo.records.slice(1)) history.push({at:item.time,actor:item.actor,
          status:item.time===wo.completedAt?'closed':'processing',note:item.message})
        defects.push({id:'DF-'+time(executedAt,j),title:issue,description:checklist,device,level:'routine',
          discoveredAt:executedAt,workOrderId:wo.id,assignee:wo.assignee,status:history.at(-1).status,history,revision:history.length})
      }
    }
  }
  for (let i=0;i<180;i++) {
    const at=base-(180+480*i)*minute
    const items=orders.filter(o=>o.createdAt<=at && (!o.completedAt || o.completedAt>at)).map(o=>({
      type:'order',id:o.id,title:o.title,device:o.device,status:'待跟进',
    }))
    const from=crews[(i+1)%2], to=crews[i%2]
    handovers.push({id:'HB-'+time(at,i),shift:['day','night','evening'][i%3],from,to,handoverAt:at,
      note:items.length?'请跟进未结工单并记录复查结果。':['已核对本班运行记录。','已核对点表和交接清单。','巡检记录已归档。'][i%3],
      items,revision:i?2:1,confirmation:i?{by:to,at:at+4*minute,note:'已核对交接内容。'}:null})
  }
  orders.sort((a,b)=>b.updatedAt-a.updatedAt)
  records.sort((a,b)=>b.executedAt-a.executedAt)
  defects.sort((a,b)=>b.discoveredAt-a.discoveredAt)
  return {events,orders,plans,records,defects,handovers}
}

export async function exportActivity(dir,site) {
  const {telemetry}=JSON.parse(await readFile(join(dir,site+'.json'),'utf8'))
  const data=activity(site,telemetry)
  await writeFile(join(dir,site+'-activity.json'),JSON.stringify(data))
  return {open:data.events.filter(e=>e.end==null), counts:{alarms:data.events.length,workorders:data.orders.length,visits:data.records.length}}
}
