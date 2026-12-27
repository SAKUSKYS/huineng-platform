import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import type { ProductModel } from './siteInventory'
import { maxThingBytes, parseThing, serializeThing, thingModel, type Service } from './thingModel'

export type ThingDraft = { raw: string|null; services:Service[]; revision:number; baseline:string }
const empty=():ThingDraft=>({raw:null,services:[],revision:0,baseline:'[]'})

// Retain unsaved edits while switching models inside the product page. Only
// explicitly saved, validated documents go to persistent browser storage.
export function useThingDraft(model:ProductModel, version:number, owner:string, buffers:Map<string,ThingDraft>) {
  const key='huineng.thing.draft.v1/'+JSON.stringify([owner,model.id])
  const state=ref(empty())
  const changed=computed(()=>JSON.stringify(state.value.services)!==state.value.baseline)
  const document=computed(()=>thingModel(model,version,state.value.services))
  const conflict=ref(false)
  const busy=ref(false)
  const warning=ref('')
  const invalid=ref(false)
  let active=true
  function session() {
    if (!owner) throw Error('当前账号不可用')
    return localStorage.getItem(key)
  }
  function read() {
    let raw:string|null=null
    try {
      raw=session()
      if (raw===null) state.value=empty()
      else {
        if (raw.length>maxThingBytes+128) throw Error()
        const entry=JSON.parse(raw)
        if (!entry || !Number.isSafeInteger(entry.revision) || entry.revision<1 ||
            entry.revision>=Number.MAX_SAFE_INTEGER || !entry.model) throw Error()
        const doc=parseThing(JSON.stringify(entry.model),model,version)
        state.value={raw,services:doc.services,revision:entry.revision,baseline:JSON.stringify(doc.services)}
      }
      invalid.value=false
      conflict.value=false
      warning.value=''
    } catch {
      state.value={...empty(),raw}
      invalid.value=true
      conflict.value=false
      warning.value='无法读取本机草稿，请核对目录版本与浏览器存储权限'
    }
  }
  function compare() {
    try { conflict.value=session()!==state.value.raw }
    catch { warning.value='无法访问本机存储' }
  }
  const buffer=buffers.get(key)
  if (buffer) { state.value=buffer; compare() }
  else read()

  async function save() {
    if (busy.value || conflict.value || !owner) return false
    busy.value=true
    warning.value=''
    function commit() {
      if (!active) return false
      if (session()!==state.value.raw) { conflict.value=true; return false }
      const doc=document.value
      serializeThing(doc)
      const revision=state.value.revision+1
      const raw=JSON.stringify({revision,model:doc})
      localStorage.setItem(key,raw)
      if (session()!==raw) { conflict.value=true; return false }
      state.value.raw=raw
      state.value.revision=revision
      state.value.baseline=JSON.stringify(state.value.services)
      invalid.value=false
      buffers.delete(key)
      return true
    }
    try { return navigator.locks ? await navigator.locks.request(key,commit) : commit() }
    catch { warning.value='本机保存失败，可先导出 JSON';return false }
    finally { busy.value=false }
  }
  function storage(event:StorageEvent) { if (!event.key || event.key===key) compare() }
  onMounted(()=>window.addEventListener('storage',storage))
  onBeforeUnmount(()=>{
    active=false
    window.removeEventListener('storage',storage)
    if (owner && changed.value && !invalid.value) buffers.set(key,state.value)
    else buffers.delete(key)
  })
  return { state,document,changed,conflict,invalid,busy,warning,read,save }
}
