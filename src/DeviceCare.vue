<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue'
import { Download, Plus, RefreshCw } from 'lucide-vue-next'
import { apiFetch } from './session'
import OpsDialog from './OpsDialog.vue'

const props = defineProps<{device:string}>()
const path = '/api/device-care?device=' + encodeURIComponent(props.device)
const titles = {service:'保养计划',test:'定期试验',contract:'维保合同',document:'技术资料',reading:'登记表底',complete:'检修复核',retire:'归档'}
const categories = ['service','test','contract','document'] as const
type Kind = keyof typeof titles
type Entry = {
  id:number; kind:Kind; actor:string; at:string; note:string; bytes:number; current?:number
  result?:'pass'|'fail'; before?:number; after?:number; measure?:string; unit?:string
}
type Task = Entry & {
  title:string; closed:boolean; due?:string; dueNow?:boolean; daysLeft?:number; history:Entry[]
  basis?:string; limit?:number; vendor?:string; start?:string
}
type Ledger = {device:string;revision:number;canManage:boolean;today:string;items:Task[]}
const ledger = shallowRef<Ledger>(), active = ref(0), filter = ref('open')
const busy = ref(false), error = ref(''), editing = ref<Kind>(), formError = ref('')
const draft = ref<Record<string,string|number>>({})
const file = shallowRef<File>()
const controller = new AbortController()
const filters = [['open','执行中'],['due','已到期'],['closed','已归档'],['all','全部']]
const items = computed(() => ledger.value?.items ?? [])
const list = computed(() => items.value.filter(t=>filter.value==='all'||(filter.value==='due'?t.dueNow:t.closed===(filter.value==='closed'))))
const current = computed(() => list.value.find(t=>t.id===active.value) ?? list.value[0])
const remaining = (t:Task) => t.closed ? '已归档' : t.dueNow ? '已到期' : t.due ? '剩余 '+t.daysLeft+' 天' : '在册'
const unit = (t:Task) => t.basis==='hours'?'小时':'次'
const plan = computed(()=>editing.value==='service'||editing.value==='test')
const primary = computed(()=>categories.some(k=>k===editing.value))

async function request(url:string, body?:object) {
  const response = await apiFetch(url,{ method:body?'POST':'GET',cache:'no-store',redirect:'error',
    headers:body?{'Content-Type':'application/json','X-Role':'operator'}:{},
    body:body && JSON.stringify(body),signal:AbortSignal.any([controller.signal,AbortSignal.timeout(15000)]) })
  if ([401,403,404].includes(response.status)) { ledger.value=undefined;editing.value=undefined }
  const data = await response.json()
  if (!response.ok) throw new Error(data.error||'操作失败')
  return data
}
async function reload() {
  if (busy.value) return
  busy.value=true;error.value=''
  try { ledger.value=await request(path) }
  catch { error.value=ledger.value?'刷新失败，保留上次记录':'暂时无法读取维保档案' }
  finally {busy.value=false}
}
function edit(kind:Kind) {
  editing.value=kind
  draft.value={basis:'date',result:'pass',note:'',current:kind==='reading'?current.value?.current??'':''}
  file.value=undefined
  formError.value=''
}
function attach(e:Event) {
  const input=e.target as HTMLInputElement
  const first=input.files?.[0]
  if (first && first.size>1048576) { input.value='';formError.value='单份 PDF 不超过 1 MiB';file.value=undefined }
  else {file.value=first;formError.value=''}
}
async function save() {
  if(!ledger.value||busy.value||!editing.value)return
  const body:Record<string,unknown>={kind:editing.value,revision:ledger.value.revision}
  if(!primary.value)body.parent=current.value?.id
  for(const [key,v] of Object.entries(draft.value)) {
    if(v==='' && key!=='note')continue
    body[key]=['limit','current','before','after'].includes(key)?Number(v):v
  }
  busy.value=true;formError.value=''
  try {
    if(file.value) {
      const bytes = new Uint8Array(await file.value.arrayBuffer())
      let text=''
      for(let i=0;i<bytes.length;i+=8192)text+=String.fromCharCode(...bytes.subarray(i,i+8192))
      body.pdf=btoa(text)
    }
    const result:Ledger=await request(path,body)
    active.value=primary.value?result.revision:current.value!.id
    ledger.value=result
    filter.value=result.items.find(t=>t.id===active.value)?.closed?'closed':'open'
    editing.value=undefined;error.value=''
  }catch(e){
    const message=e instanceof Error?e.message:''
    const feedback=/[\u4e00-\u9fff]/.test(message)?message:'登记结果未确认，请刷新核对'
    if(editing.value)formError.value=feedback
    else error.value=feedback
  }finally{busy.value=false}
}
async function download(item:Entry) {
  if(busy.value)return
  busy.value=true
  try{
    const { pdf }=await request(path+'&file='+item.id)
    const url=URL.createObjectURL(new Blob([Uint8Array.from(atob(pdf),c=>c.charCodeAt(0))],{type:'application/octet-stream'}))
    const a=document.createElement('a')
    a.href=url;a.download=props.device+'-'+item.id+'.pdf';a.click()
    window.setTimeout(()=>URL.revokeObjectURL(url),20000)
  }catch{error.value='附件下载失败'}
  finally{busy.value=false}
}
onMounted(reload)
onBeforeUnmount(()=>controller.abort())
</script>

<template>
  <section class="care" aria-label="维保与试验">
    <header>
      <div class="business-segments">
        <button v-for="[id,label] in filters" :key="id" :aria-pressed="id===filter" @click="filter=id">{{label}}<b v-if="id==='due'"> {{items.filter(t=>t.dueNow).length}}</b></button>
      </div>
      <div class="actions">
        <template v-if="ledger?.canManage">
          <button v-for="kind in categories" :key="kind" class="ops-button" @click="edit(kind)" :disabled="busy"><Plus :size="14"/>{{titles[kind]}}</button>
        </template>
        <button class="ops-button" aria-label="刷新维保记录" @click="reload" :disabled="busy"><RefreshCw :size="15"/></button>
      </div>
    </header>
    <p role="status" v-if="error || !current">{{error || (busy?'正在读取':'暂无记录')}}</p>
    <div class="split" v-if="current">
      <nav aria-label="维保记录">
        <button v-for="t in list" :key="t.id" :aria-pressed="t.id===current.id" @click="active=t.id">
          <strong>{{t.title}}</strong>
          <small>{{titles[t.kind]}} <span :class="{warn:t.dueNow}">{{remaining(t)}}</span></small>
        </button>
      </nav>
      <article>
        <header>
          <h3>{{current.title}}</h3>
          <div v-if="ledger?.canManage&&!current.closed" class="actions">
            <button v-if="current.limit" class="ops-button" @click="edit('reading')">登记表底</button>
            <button v-if="['service','test'].includes(current.kind)" class="ops-button" @click="edit('complete')">检修复核</button>
            <button class="ops-button" @click="edit('retire')">归档</button>
          </div>
        </header>
        <div class="facts">
          <span v-if="current.vendor">{{current.vendor}} · {{current.start}} 起</span>
          <span v-if="current.due" :class="{warn:current.dueNow}">到期 {{current.due}}</span>
          <span v-if="current.limit">表底 {{current.current}} / {{current.limit}} {{unit(current)}}</span>
        </div>
        <div v-for="r in [...current.history,current]" :key="r.id" class="record">
          <header>
            <strong>{{titles[r.kind]}} {{r.result==='pass'?' · 合格':r.result==='fail'?' · 未通过':''}}</strong>
            <small>{{r.actor}}　{{r.at.slice(0,19).replace('T',' ')}}</small>
          </header>
          <p v-if="r.kind==='reading'">{{r.current}} {{unit(current)}}</p>
          <p v-if="r.before!=null && r.after!=null">{{r.measure}}　{{r.before}} → {{r.after}} {{r.unit}}　变化 {{Number((r.after-r.before).toPrecision(8))}} {{r.unit}}</p>
          <p v-if="r.note">{{r.note}}</p>
          <button class="ops-button" v-if="r.bytes" @click="download(r)"><Download :size="13"/>PDF · {{Math.ceil(r.bytes/1024)}} KB</button>
        </div>
      </article>
    </div>
    <OpsDialog v-if="editing" :title="titles[editing]" :busy="busy" v-slot="{ close: dismissDialog }" @close="editing=undefined">
      <form @submit.prevent="save">
        <label v-if="primary" class="whole">名称<input required maxlength="80" v-model.trim="draft.title"></label>
        <template v-if="editing==='contract'">
          <label class="whole">维保单位<input required maxlength="80" v-model.trim="draft.vendor"></label>
          <label>起始日期<input type="date" v-model="draft.start" required></label>
        </template>
        <label v-if="plan||editing==='contract'">到期日期<input type="date" v-model="draft.due" required></label>
        <label v-if="plan">提前触发条件<select v-model="draft.basis"><option value="date">无</option><option value="hours">累计运行小时</option><option value="starts">累计动作次数</option></select></label>
        <label v-if="editing==='reading'||plan&&draft.basis!=='date'">当前表底<input type="number" required min="0" v-model.number="draft.current"></label>
        <label v-if="plan&&draft.basis!=='date'">到期表底<input type="number" required min="1" v-model.number="draft.limit"></label>
        <template v-if="editing==='complete'">
          <label class="whole">复核结果<select v-model="draft.result"><option value="pass">合格</option><option value="fail">未通过</option></select></label>
          <label>对照参数<input v-model.trim="draft.measure" maxlength="40"></label>
          <label>单位<input v-model.trim="draft.unit" maxlength="16"></label>
          <label>检修前<input type="number" step="any" v-model="draft.before"></label>
          <label>检修后<input type="number" step="any" v-model="draft.after"></label>
        </template>
        <label class="whole">说明<textarea v-model.trim="draft.note" maxlength="600" :required="!primary" rows="3"/></label>
        <label class="whole">PDF 附件 · 1 MiB 以内<input type="file" accept=".pdf" @change="attach" :required="editing==='document'"/></label>
        <p v-if="formError" class="whole warn" role="alert">{{formError}}</p>
        <footer class="whole actions"><button type="button" class="ops-button" :disabled="busy" @click="dismissDialog">取消</button><button type="submit" class="ops-button" :disabled="busy">保存登记</button></footer>
      </form>
    </OpsDialog>
  </section>
</template>

<style scoped>
.care{color:var(--business-ink);background:var(--business-surface,var(--theme-surface));padding:14px;overflow:auto;min-width:0;font-size:14px}
header,.actions,.facts,nav small{display:flex;align-items:center;flex-wrap:wrap;gap:8px}
header,nav small{justify-content:space-between}
h3,p{margin:0}
p{padding:10px 0;white-space:pre-wrap}
.split,form{display:grid;gap:14px;grid-template-columns:minmax(190px,30%) minmax(0,1fr);margin-top:14px;overflow-wrap:anywhere}
nav{max-height:58vh;overflow:auto;border-right:1px solid var(--business-rule);padding-right:10px}
nav button{width:100%;padding:10px;border:0;text-align:left;background:none;color:inherit;font:inherit;cursor:pointer;border-bottom:1px solid var(--business-rule)}
[aria-pressed=true]{color:var(--theme-link);background:color-mix(in srgb,var(--theme-link) 12%,transparent)}
small,.facts,form label{color:var(--theme-text-muted);font-size:13px}
nav small{margin-top:6px}
.facts{gap:18px;padding:12px 0}
.warn{color:var(--theme-warning)}
.record{border-top:1px solid var(--business-rule);padding:12px 0}
form{grid-template-columns:repeat(2,minmax(0,1fr));margin:0}
form label{display:grid;min-width:0;gap:6px}
form :is(input,select,textarea){min-width:0;width:100%;padding:7px;color:var(--theme-text);background:var(--theme-surface);border:1px solid var(--theme-border);font:inherit}
.whole{grid-column:1/-1}
footer{justify-content:flex-end}
@media(max-width:690px){.split,form{grid-template-columns:minmax(0,1fr)}nav{max-height:25vh;border:0;padding:0}.care{padding:9px}.business-segments{max-width:100%;flex-wrap:wrap}}
</style>
