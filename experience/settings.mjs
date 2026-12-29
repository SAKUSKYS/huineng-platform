const methods=['email','sms','wecom','dingtalk']
const labels=['power','solar','storage']
const policy = {channels:{email:true,sms:true,wecom:true,dingtalk:false},levels:[1,2,3],includeRecovery:true}
const templates = {
  controlSms:{signature:'汇能智能',templateId:'OP-01',body:'您正在核对 {设备名称} 的操作，验证码 {验证码}，请勿转发。'},
  alarmSms:{signature:'汇能智能',templateId:'EV-01',body:'{站点} {设备} 于 {时间} 发生{级别}告警。{告警内容}'},
  recoverySms:{signature:'汇能智能',templateId:'EV-02',body:'{站点} {设备} 已于 {恢复时间} 恢复。'},
  alarmEmail:{subject:'{站点} · {级别}告警',body:'{设备} 发生告警。{告警内容}。请核对发生时间 {时间} 及测点记录。'},
  recoveryEmail:{subject:'{站点} · 告警恢复',body:'{设备} 的告警已于 {恢复时间} 恢复，持续 {持续时长}。'},
}
const levels = data=>policy.levels.filter(n=>data?.levels?.includes(n))
const channelFlags = fn=>Object.fromEntries(methods.map(k=>[k,fn(k)]))
const read = k=>JSON.parse(sessionStorage.getItem(k)||'null')
const save = (k,data)=>sessionStorage.setItem(k,JSON.stringify(data))
const paths=['operation-security','station-notifications','enterprise-notifications','notifications/preferences','edge-collection']

export async function settings(path,req,frame,site,access,readAsset,reply) {
  if (!paths.includes(path)) return
  const get=req.method==='GET'
  if (path==='operation-security') {
    const profile={passwordSet:!!read('verification'),phone:'',smsReady:false,method:'password',canManage:false,
      canConfigure:true,loginRequired:false,templateRevision:1,templateSource:false,templates}
    if (get) return reply(profile)
    if (req.method!=='POST' || (await req.json()).action!=='password')
      return reply({error:'体验环境不发送验证码或变更真实账号'},405)
    // Discard both password fields. This flag changes the demonstration UI only.
    save('verification',true)
    return reply({...profile,passwordSet:true})
  }
  if (path==='edge-collection' && get) {
    const overview = data=>({...data,canSimulate:false,serverTime:frame.timestamp,outbox:null,
      backfill:{frames:0,ranges:[]}})
    const detail=overview(frame.delivery)
    if (detail.channels) detail.channels=detail.channels.map(overview)
    return reply(detail)
  }
  if (!get && req.method!=='PUT') return
  const body=get?null:await req.json()
  if (path==='notifications/preferences') {
    if (!get) {
      // Only store delivery switches. No visitor's email address or phone number is retained.
      save('subscription',{channels:channelFlags(k=>body.channels[k]?.enabled===true),
        levels:levels(body),includeRecovery:body.includeRecovery===true})
    }
    const options=read('subscription')||{...policy,levels:[2,3]}
    const stationSettings=access.policy(site)?.settings||policy
    return reply({...options,channels:channelFlags(k=>({enabled:options.channels[k],available:true,
      ...(k==='email'?{address:'duty@example.org'}:k==='sms'?{address:''}:{})})),
      stationSettings,effective:{channels:channelFlags(k=>options.channels[k]&&stationSettings.channels[k]),
        levels:options.levels.filter(n=>stationSettings.levels.includes(n)),includeRecovery:options.includeRecovery&&stationSettings.includeRecovery}})
  }
  const enterprise=path==='enterprise-notifications'
  if (enterprise !== (site==='enterprise')) return
  const projects=await readAsset('sites')
  const sites=(enterprise?labels:[site]).map(id=>{
    const current=access.policy(id) || {revision:1,updatedAt:null,updatedBy:null,settings:policy}
    const row={id,name:projects[id].name,profile:projects[id].profile,status:'online',...current}
    if (get) return row
    const target=enterprise?body.targets.find(t=>t.id===id):body
    if (!target) return row
    if (target.revision!==row.revision) return {...row,status:'conflict'}
    const data={revision:row.revision+1,updatedAt:frame.timestamp,updatedBy:enterprise?'enterprise':'station',
      settings:{channels:channelFlags(k=>body.settings.channels[k]===true),
        levels:levels(body.settings),includeRecovery:body.settings.includeRecovery===true}}
    access.policy(id,data)
    return {...row,...data,status:'saved'}
  })
  return reply({sites})
}
