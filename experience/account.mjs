const demoOrigin = 'https://demo.huinengkj.com'
const initial = { name:'演示服务器', origin:demoOrigin, revision:1 }
const key = 'mobile-access'

function valid(value) {
  return value && typeof value.name==='string' && value.name.length<=80 &&
    /^[\p{L}\p{N}][\p{L}\p{M}\p{N} ._()#·–—（）-]{0,79}$/u.test(value.name) &&
    (value.origin==='' || value.origin===demoOrigin) &&
    Number.isSafeInteger(value.revision) && value.revision>0 && value.revision<Number.MAX_SAFE_INTEGER &&
    Object.keys(value).length===3
}

// guard.js scopes this storage to one project and clears it at logout.
function current() {
  try {
    const value = JSON.parse(sessionStorage.getItem(key))
    if (valid(value)) return value
  } catch {}
  return initial
}

function mobile({name,origin,revision}) {
  const configured = Boolean(origin)
  return {name,origin,revision,configured,canManage:true,
    mobile:{apiVersion:1,configured,lastSeenAt:null,version:null},
    capabilities:{workorders:false,inspections:false,photos:false,notifications:true},
    qr:configured ? JSON.stringify({type:'huineng-station',version:1,origin,name}) : null}
}

function devices() {
  const serverTime = Date.now()
  const createdAt = globalThis.HNExperience.started
  // Display the project's 12-hour session window. Only the tab guard controls access.
  const lifetime = 12*3600000
  const expiresAt = createdAt + Math.max(1,Math.floor((serverTime-createdAt)/lifetime)+1)*lifetime
  return {serverTime,sessions:[{
    id:createdAt.toString(16).padStart(32,'0'), current:true, client:'web', version:null,
    createdAt,lastSeenAt:serverTime,expiresAt,
  }]}
}

function catalogue(frame) {
  const pointIds = frame.points.map(p=>p.id)
  const hours = {key:'hours',label:'时长（小时）',options:['1','6','24','168'],default:'24'}
  const items = []
  function read(group,path,name,fields,params=[],note='') {
    items.push({group,path:'/api/'+path,name,fields,params,note,method:'GET',access:'演示账号',callable:true})
  }
  read('采集数据','telemetry','站点遥测',['source','site','timestamp','delivery','points','energy'])
  read('采集数据','history','测点历史',['source','transport','gatewayId','point','unit','samples','stepMs','recent'],[
    {key:'point',label:'测点',options:pointIds,required:true,default:pointIds[0]}, hours,
    {key:'end',label:'截止时间（毫秒）'},
  ],'留空时截至当前回放帧。')
  read('采集数据','energy-history','光储历史',['samples'],[hours])
  read('采集数据','point-table','采集点表',['gatewayId','version','history','entries','models'])
  read('采集数据','point-window','测点窗口',['start','end','stepMs','points'])
  read('采集数据','fire-monitoring','消防监测',['mode','generatedAt','channels','sensors','events','trend'])
  for (const [path,name] of [['equipment-monitoring','设备监控'],['vision-monitoring','视频分析']]) {
    read('采集数据',path,name,['mode','generatedAt','channels','cameras','events','track','frame','frameTimes'])
  }
  read('平台业务','alarms','告警记录',['source','transport','events'])
  read('平台业务','devices','设备清单',['devices'])
  read('平台业务','workorders','工单列表',['devices','orders'])
  read('平台业务','inspections','巡检计划',['devices','plans'])
  read('平台业务','inspection-records','巡检记录',['devices','records'])
  if (frame.site.projectId==='enterprise-demo') {
    read('平台业务','project-directory','项目目录',['timestamp','sites'])
    read('平台业务','enterprise-operations','企业运营',['timestamp','sites'])
  }
  read('后端服务','live','已发布接线图',['version','doc'])
  read('后端服务','mobile-access','移动端接入',['name','origin','configured','revision','canManage','mobile','capabilities','qr'],
    [],'站点码只包含演示地址、显示名称、类型和版本。')
  return {scope:'project',name:'站点演示',version:'只读回放',items}
}

export async function account(path,req,query,frame,reply) {
  if (!['mobile-access','session/devices','api-catalog'].includes(path)) return
  const access = globalThis.HNExperience
  const expired = () => reply({error:'体验已结束'},401)
  if (!access?.loggedIn()) return expired()
  if (req.method==='GET') {
    if (path==='session/devices') return reply(devices())
    if (path==='api-catalog') return reply(catalogue(frame))
    return reply(mobile(current()))
  }
  if (path!=='mobile-access' || req.method!=='POST') return reply({error:'当前体验仅提供查询。'},405)
  const started = access.started
  const data = await req.json().catch(()=>null)
  if (!access.loggedIn() || access.started!==started) return expired()
  if (typeof data?.origin==='string' && /^https:\/\/demo\.huinengkj\.com(?::443)?\/?$/i.test(data.origin))
    data.origin = demoOrigin
  if (query.size || !valid(data)) return reply({error:'请填写有效的站点名称，演示仅支持 '+demoOrigin+'。'},400)
  if (data.revision!==current().revision) return reply({error:'接入设置已变更，请重新读取。'},409)
  const next = {name:data.name,origin:data.origin,revision:data.revision+1}
  try {
    sessionStorage.setItem(key,JSON.stringify(next))
  } catch {
    return reply({error:'无法在当前标签页暂存设置，请重试。'},503)
  }
  return reply(mobile(next))
}
