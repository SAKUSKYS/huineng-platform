import type { ProductModel } from './siteInventory'

export const maxThingBytes = 128 * 1024
export const maxServices = 24
export const maxParameters = 16
export const types = { number:'数值', integer:'整数', boolean:'布尔', string:'文本', enum:'枚举' }
export type Kind = keyof typeof types
export type Parameter = {
  identifier: string; name: string; type: Kind; required: boolean; unit: string
  min: number | null; max: number | null; values: string[]
}
export type Service = {
  identifier: string; name: string; description: string; inputs: Parameter[]; outputs: Parameter[]
}
export const newService = ():Service=>({identifier:'',name:'',description:'',inputs:[],outputs:[]})
export const newParameter = ():Parameter=>({identifier:'',name:'',type:'number',required:true,unit:'',min:null,max:null,values:[]})
export const numeric = (type:Kind)=>type==='number'||type==='integer'

export function thingModel(model:ProductModel, catalogVersion:number, services:Service[]) {
  return {
    schema:'huineng.thing-model/v1',catalogVersion,modelId:model.id,
    properties:model.points.map(point=>({
      identifier:point.key,name:point.name,type:point.kind,unit:point.unit,access:'read',source:point.source,
    })),
    // Identifiers describe the catalog entries, not device-side event codes.
    events:model.events.map((name,index)=>({identifier:'event_'+String(index+1).padStart(3,'0'),name})),
    services,
  }
}
export type ThingModel = ReturnType<typeof thingModel>
const plain = (value:unknown, max:number, optional=false)=>typeof value==='string' && value.length<=max &&
  (optional || !!value.trim()) && !/[\p{Cc}\p{Cf}\p{Cs}]/u.test(value)
function exact(value:unknown,keys:string[]) {
  return value!=null && typeof value==='object' && !Array.isArray(value) &&
    Object.keys(value).length===keys.length && keys.every(k=>Object.hasOwn(value,k))
}
function identifierIssue(key:unknown,used:Set<string>) {
  if (typeof key!=='string' || !/^[A-Za-z][A-Za-z0-9_]{0,47}$/u.test(key) ||
      ['constructor','prototype'].includes(key.toLowerCase())) return '标识须以字母开头，限 48 位字母、数字或下划线'
  if (used.has(key.toLowerCase())) return '标识重复'
  used.add(key.toLowerCase())
  return ''
}
export function serviceIssue(doc:ThingModel) {
  if (!Array.isArray(doc.services) || doc.services.length>maxServices) return '服务清单无效或超过 24 项'
  const used = new Set([...doc.properties,...doc.events].map(item=>item.identifier.toLowerCase()))
  for (const [index,item] of doc.services.entries()) {
    const at='服务 '+(index+1)+' · '
    if (!exact(item,Object.keys(newService()))) return at+'字段无效'
    const problem=identifierIssue(item.identifier,used)
    if (problem) return at+problem
    if (!plain(item.name,48) || !plain(item.description,180,true)) return at+'名称须为 1–48 字，用途不超过 180 字'
    for (const key of ['inputs','outputs'] as const) {
      const params=item[key], direction=key==='inputs'?'入参':'出参'
      if (!Array.isArray(params) || params.length>maxParameters) return at+direction+'清单无效或超过 16 项'
      const names=new Set<string>()
      for (const [i,p] of params.entries()) {
        const here=at+direction+' '+(i+1)+' · '
        if (!exact(p,Object.keys(newParameter())) || typeof p.type!=='string' || !Object.hasOwn(types,p.type) ||
            typeof p.required!=='boolean' || !Array.isArray(p.values)) return here+'参数字段或类型无效'
        const duplicate=identifierIssue(p.identifier,names)
        if (duplicate) return here+duplicate
        if (!plain(p.name,48) || !plain(p.unit,16,true)) return here+'名称须为 1–48 字，单位不超过 16 字'
        if (numeric(p.type)) {
          const valid=p.type==='integer' ? Number.isSafeInteger : Number.isFinite
          if (p.min!==null && !valid(p.min) || p.max!==null && !valid(p.max) ||
              p.min!==null && p.max!==null && p.min>p.max) return here+'取值范围与数据类型不符'
        } else if (p.min!==null || p.max!==null || p.unit!=='') return here+'非数值参数不能设置单位或范围'
        if (p.type==='enum') {
          if (p.values.length<2 || p.values.length>32 || p.values.some(v=>!plain(v,32)||v.trim()!==v||/[,，]/.test(v)) ||
              new Set(p.values).size!==p.values.length) return here+'枚举须有 2–32 个唯一选项，每项不超过 32 字'
        } else if (p.values.length) return here+'仅枚举参数可设置选项'
      }
    }
  }
  return ''
}
const byteLength=(text:string)=>new TextEncoder().encode(text).length
export function serializeThing(model:ThingModel) {
  const issue=serviceIssue(model)
  if (issue) throw Error(issue)
  const text=JSON.stringify(model,null,2)
  if (byteLength(text)>maxThingBytes) throw Error('物模型超过 128 KB')
  return text
}
function catalogMatches(value:unknown,expected:Record<string,string>[]) {
  return Array.isArray(value) && value.length===expected.length && expected.every((row,i)=>
    exact(value[i],Object.keys(row)) && Object.entries(row).every(([key,v])=>value[i][key]===v))
}
export function parseThing(text:string,model:ProductModel,version:number):ThingModel {
  if (byteLength(text)>maxThingBytes) throw Error('文件超过 128 KB')
  let raw:ThingModel
  try { raw=JSON.parse(text) } catch { throw Error('JSON 文件格式无效') }
  const base=thingModel(model,version,[])
  if (!exact(raw,Object.keys(base)) || raw.schema!==base.schema) throw Error('物模型结构或版本不匹配')
  if (raw.modelId!==model.id || raw.catalogVersion!==version) throw Error('产品型号或目录版本不匹配')
  if (!catalogMatches(raw.properties,base.properties) || !catalogMatches(raw.events,base.events)) throw Error('属性或事件与产品目录不一致')
  base.services=raw.services
  serializeThing(base)
  return base
}
