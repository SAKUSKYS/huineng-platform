import { prepareBills } from './bills.mjs'

const scopes = {
  'solar-options':['source'], 'storage-options':['source'], tariffs:[], benchmark:[],
  efficiency:['point'], dashboards:[], 'report-templates':[], responses:['point'],
  plan:['point','date'], 'electricity-bill':['point','date'], 'electricity-year':['point','year'],
}
const siteId = '@current-station'
const key = (kind, args) => 'analysis.' + JSON.stringify([kind,...scopes[kind].map(k=>args[k])])
const read = (kind, args) => JSON.parse(sessionStorage.getItem(key(kind,args)) || 'null')

// Session-only copy of the project's optimistic revision contract. No generic write proxy.
export async function analysis(kind, request, query, reply, history) {
  if (!Object.hasOwn(scopes,kind)) return reply({error:'未知分析类型'},404)
  const write = request.method === 'POST'
  if ((write && kind === 'electricity-year') || (!write && request.method !== 'GET')) {
    return reply({error:'不支持此操作'},405)
  }
  const args = write ? await request.json().catch(()=>null) : Object.fromEntries(query)
  if (!args || (write && (args.siteId !== siteId || !Object.hasOwn(args,'value'))) ||
      scopes[kind].some(k=>typeof args[k]!=='string' || !args[k] || args[k].length>160)) {
    return reply({error:'请核对分析参数'},400)
  }
  const bills = kind.startsWith('electricity-')
    ? prepareBills(args.point,globalThis.hnReplayNow(),await history())
    : []
  const monthRecord = date => {
    const saved = read('electricity-bill',{point:args.point,date})
    if (saved) return saved
    const entry = bills.find(row=>row.date===date)
    if (entry) return {siteId,revision:entry.revision,value:entry.value}
  }
  if (kind === 'electricity-year') {
    const value=[]
    for (let month=1; month<=12; month++) {
      const date = args.year+'-'+String(month).padStart(2,'0')
      const bill = monthRecord(date)
      if (bill?.value) value.push({date,revision:bill.revision,value:bill.value})
    }
    return reply({siteId, revision:0, value})
  }
  const record = (kind==='electricity-bill' ? monthRecord(args.date) : read(kind,args)) ||
    {siteId, revision:0, value:['responses','report-templates'].includes(kind)?[]:null}
  if (!write) return reply(record)
  if (args.revision !== record.revision) return reply({error:'记录已变更，请重新读取'},409)
  const value = kind==='responses' ? [args.value,...record.value] : args.value
  const next = {siteId, revision:record.revision+1, value}
  try {
    sessionStorage.setItem(key(kind,args),JSON.stringify(next))
  } catch {
    return reply({error:'本次体验存储空间不足，请返回体验中心重置。'},507)
  }
  return reply(next)
}
