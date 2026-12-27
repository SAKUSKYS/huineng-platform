<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { Download, Plus, Save, Trash2, Upload } from 'lucide-vue-next'
import type { ProductModel } from './siteInventory'
import { maxThingBytes, maxServices, maxParameters, newParameter, newService, numeric, parseThing, serializeThing,
  serviceIssue, types, type Parameter, type ThingModel } from './thingModel'
import { useThingDraft, type ThingDraft } from './useThingDraft'

const props=defineProps<{model:ProductModel;version:number;owner:string;buffers:Map<string,ThingDraft>}>()
const { state,document:doc,changed,conflict,invalid,busy,warning,read,save }=
  useThingDraft(props.model,props.version,props.owner,props.buffers)
const section=ref<'properties'|'events'|'services'>(state.value.services.length?'services':'properties')
const sections={ properties:'属性', events:'事件', services:'服务' }
const directions={ inputs:'输入',outputs:'输出' }
const selected=ref(0)
const current=computed(()=>state.value.services[selected.value])
const issue=computed(()=>serviceIssue(doc.value))
const picker=ref<HTMLInputElement>()
const identifier=ref<HTMLInputElement>()
const status=ref('')
const failure=ref('')
const incoming=ref<ThingModel>()
const confirm=ref<'delete'|'reload'|'overwrite'>()
let serial=0
onBeforeUnmount(()=>serial++)
watch(()=>state.value.services,()=>{serial++;failure.value='';status.value='';incoming.value=undefined;confirm.value=undefined},{deep:true,flush:'sync'})
watch([selected,section],()=>{confirm.value=undefined})
function append() {
  if (state.value.services.length>=maxServices) return
  state.value.services.push(newService())
  selected.value=state.value.services.length-1
  section.value='services'
  nextTick(()=>identifier.value?.focus())
}
function remove() {
  if (!current.value) return
  state.value.services.splice(selected.value,1)
  selected.value=Math.max(0,Math.min(selected.value,state.value.services.length-1))
}
function changeType(p:Parameter) {
  p.min=p.max=null
  p.values=[]
  if (!numeric(p.type)) p.unit=''
}
function range(event:Event,p:Parameter,which:'min'|'max') {
  const input=event.target as HTMLInputElement
  p[which]=input.value==='' && !input.validity.badInput ? null : input.valueAsNumber
}
async function persist() {
  if (issue.value || conflict.value || busy.value) return
  if (invalid.value && confirm.value!=='overwrite') {confirm.value='overwrite';return}
  confirm.value=undefined
  if (await save()) status.value='本机草稿已保存'
}
function reload() {
  if (changed.value && confirm.value!=='reload') {confirm.value='reload';return}
  read()
  selected.value=0
  confirm.value=undefined
}
function download() {
  try {
    const text=serializeThing(doc.value)
    const url=URL.createObjectURL(new Blob([text],{type:'application/json'}))
    const a=document.createElement('a')
    a.href=url
    a.download=props.model.id+'-thing-model.json'
    a.click()
    setTimeout(()=>URL.revokeObjectURL(url),1000)
    failure.value=''
  } catch (cause) { failure.value=cause instanceof Error ? cause.message : '导出失败' }
}
async function importDocument() {
  const file=picker.value?.files?.[0]
  if (!file || !picker.value) return
  picker.value.value=''
  const token=++serial
  incoming.value=undefined
  failure.value=''
  status.value=''
  confirm.value=undefined
  try {
    if (file.size>maxThingBytes) throw Error('文件超过 128 KB')
    const bytes=await file.arrayBuffer()
    if (token!==serial) return
    incoming.value=parseThing(new TextDecoder('utf-8',{fatal:true}).decode(bytes),props.model,props.version)
  } catch (cause) {
    if (token===serial) failure.value=cause instanceof Error && !(cause instanceof TypeError) ? cause.message : '请选择 UTF-8 JSON 文件'
  }
}
function apply() {
  if (!incoming.value) return
  state.value.services=incoming.value.services
  selected.value=0
  section.value='services'
  status.value='已导入当前编辑区'
}
</script>

<template>
  <section class="thing" aria-label="物模型定义">
    <header class="bar">
      <div class="thing-meta"><strong>{{ model.id }}</strong><span>目录 v{{ version }}</span>
        <span>{{ changed ? '未保存' : state.revision ? '本机草稿 r'+state.revision : '目录原版' }}</span>
      </div>
      <div class="tools">
        <input ref="picker" type="file" hidden accept=".json,application/json" aria-label="选择物模型文件" @change="importDocument">
        <button class="link" type="button" :disabled="busy" @click="picker?.click()"><Upload />导入 JSON</button>
        <button class="link" type="button" :disabled="!!issue" @click="download"><Download />导出 JSON</button>
        <button class="button primary" type="button" :disabled="!owner || !changed || !!issue || conflict || busy" @click="persist"><Save />保存草稿</button>
      </div>
    </header>
    <div v-if="conflict" role="alert" class="notice warn">
      <span>其他标签页已更新草稿，当前编辑已保留。</span>
      <button class="link" type="button" @click="reload">读取新版</button>
    </div>
    <div v-if="warning || failure || issue" role="alert" class="notice warn">{{ failure || warning || issue }}</div>
    <div v-if="status" class="notice" role="status">{{ status }}</div>
    <div v-if="incoming" class="notice">
      <span>导入 {{ incoming.services.length }} 项服务，替换编辑区内 {{ state.services.length }} 项服务。</span>
      <button type="button" class="link" @click="apply">应用导入</button>
      <button type="button" class="link" @click="incoming=undefined">取消</button>
    </div>
    <div v-if="confirm" class="notice warn" role="alert">
      <span>{{ confirm==='delete' ? '删除所选服务及全部参数？' : confirm==='reload' ? '放弃未保存的修改，载入最新草稿？' : '保存后将替换无法读取的旧草稿。' }}</span>
      <button type="button" class="link" @click="confirm==='delete' ? remove() : confirm==='reload' ? reload() : persist()">确认</button>
      <button type="button" class="link" @click="confirm=undefined">取消</button>
    </div>
    <div class="bar">
      <div class="business-segments" role="group" aria-label="物模型能力">
        <button v-for="(name,key) in sections" :key="key" type="button" :aria-pressed="section===key" @click="section=key">{{ name }} {{ doc[key].length }}</button>
      </div>
      <button type="button" class="link" :disabled="state.services.length>=maxServices || busy" @click="append"><Plus />新增服务</button>
    </div>

    <template v-if="section==='properties'">
      <table v-if="doc.properties.length" aria-label="物模型属性">
        <thead><tr><th>属性</th><th>标识</th><th>数据类型</th><th>单位</th><th>访问</th></tr></thead>
        <tbody><tr v-for="p in doc.properties" :key="p.identifier">
          <th scope="row" :title="p.source">{{ p.name }}</th><td><code>{{ p.identifier }}</code></td>
          <td>{{ p.type==='number' ? '数值':'状态' }}</td><td>{{ p.unit || '—' }}</td><td>只读</td>
        </tr></tbody>
      </table>
      <p v-else>目录未收录属性</p>
    </template>
    <template v-else-if="section==='events'">
      <p>标识用于目录引用，设备事件码待现场核对。</p>
      <table v-if="doc.events.length" aria-label="物模型事件">
        <thead><tr><th>事件</th><th>定义标识</th></tr></thead>
        <tbody><tr v-for="e in doc.events" :key="e.identifier"><th scope="row">{{ e.name }}</th><td><code>{{ e.identifier }}</code></td></tr></tbody>
      </table>
      <p v-else>目录未收录事件</p>
    </template>
    <template v-else>
      <div class="bar hint">
        <span>仅定义接口，不下发指令</span>
        <button v-if="changed && !conflict" class="link" type="button" @click="reload">撤销未保存修改</button>
      </div>
      <p v-if="!current">暂无服务定义</p>
      <template v-else>
        <div class="bar">
          <select aria-label="当前服务" class="service-picker" v-model.number="selected">
            <option v-for="(service,i) in state.services" :key="i" :value="i">{{ i+1 }} · {{ service.name || service.identifier || '未命名服务' }}</option>
          </select>
          <button type="button" class="link warn" @click="confirm='delete'"><Trash2 />删除服务</button>
        </div>
        <div :key="selected" class="editor">
          <label>服务标识<input ref="identifier" v-model="current.identifier" type="text" maxlength="48" placeholder="字母开头，最多 48 位"></label>
          <label>服务名称<input v-model="current.name" type="text" maxlength="48"></label>
          <label>用途说明<input v-model="current.description" type="text" maxlength="180"></label>
        </div>
        <section v-for="(label,key) in directions" :key="key+selected" class="parameters" :aria-label="label+'参数'">
          <div class="bar">
            <h3>{{ label }}参数 <small>{{ current[key].length }} / {{ maxParameters }}</small></h3>
            <button class="link" type="button" :disabled="current[key].length>=maxParameters" @click="current[key].push(newParameter())"><Plus />添加{{ label }}参数</button>
          </div>
          <div v-for="(p,i) in current[key]" :key="i" class="parameter">
            <label>标识<input v-model="p.identifier" type="text" maxlength="48"></label>
            <label>名称<input v-model="p.name" type="text" maxlength="48"></label>
            <label>类型<select v-model="p.type" @change="changeType(p)"><option v-for="(name,id) in types" :key="id" :value="id">{{ name }}</option></select></label>
            <template v-if="numeric(p.type)">
              <label>单位<input v-model="p.unit" type="text" maxlength="16"></label>
              <label v-for="field in (['min','max'] as const)" :key="field">{{ field==='min'?'最小值':'最大值' }}
                <input :value="p[field]??''" type="number" :step="p.type==='integer'?1:'any'" placeholder="不限" @input="range($event,p,field)">
              </label>
            </template>
            <label v-if="p.type==='enum'" class="choices">枚举值（逗号分隔）
              <input :value="p.values.join(',')" type="text" maxlength="1055" @input="p.values=($event.target as HTMLInputElement).value.split(/[,，]/).map(v=>v.trim())">
            </label>
            <div class="actions">
              <label><input v-model="p.required" type="checkbox">必填</label>
              <button class="link warn" type="button" :aria-label="'移除'+label+'参数 '+(i+1)" @click="current[key].splice(i,1)"><Trash2 /></button>
            </div>
          </div>
        </section>
      </template>
    </template>
  </section>
</template>
<style scoped>
.thing { min-width:0; font-size:13px; color:var(--theme-text); }
.bar,.thing-meta,.tools,.actions,.notice { display:flex; align-items:center; flex-wrap:wrap; gap:8px 14px; min-width:0; }
.bar,.notice,.thing p { margin:0; padding:8px 16px; }
.bar { justify-content:space-between; }
.thing-meta span,.hint,.thing p,.thing small { color:var(--theme-text-muted); font-size:12px; }
.thing .business-segments { flex-wrap:wrap; }
.thing .link { display:inline-flex; align-items:center; gap:5px; background:none; border:0; color:var(--theme-link); font-size:13px; padding:0; min-height:30px; }
.thing .link:disabled { opacity:.55; }
.thing .warn { color:var(--theme-warning); }
.thing .notice { background:var(--theme-surface-muted); overflow-wrap:anywhere; }
.thing :deep(svg) { width:15px; height:15px; }
.thing :is(table,select,input:not([type=checkbox])) { width:100%; min-width:0; max-width:100%; }
.thing table { border-collapse:collapse; }
.thing :is(td,th) { text-align:left; padding:8px 16px; border-block-start:1px solid var(--business-rule); overflow-wrap:anywhere; }
.thing thead th { background:var(--theme-surface-muted); font-size:12px; }
.thing h3 { font-size:14px; margin:0; font-weight:650; }
.thing h3 small { margin-left:6px; font-weight:400; }
.thing .bar:has(.service-picker) { display:grid; grid-template-columns:minmax(0,1fr) auto; }
.thing .editor,.parameter { display:grid; gap:8px; padding:8px 16px 12px; align-items:end; }
.thing .editor { grid-template-columns:1fr 1fr 2fr; }
.parameter { grid-template-columns:1.6fr 1.6fr 1.15fr .9fr 1fr 1fr 88px; border-top:1px solid var(--business-rule); }
.parameters .bar { background:var(--theme-surface-muted); }
.thing label { display:grid; min-width:0; gap:4px; font-size:12px; color:var(--theme-text-muted); }
.thing .actions { grid-column:-2; justify-content:space-between; }
.thing .actions label { display:flex; align-items:center; height:34px; }
.thing :is(input:not([type=checkbox]),select) { border-radius:var(--business-control-radius); border:1px solid var(--theme-input-border); background:var(--theme-surface); color:var(--theme-text); min-height:34px; padding:0 7px; font-size:13px; }
.choices { grid-column:span 3; }
@container inventory-model (max-width:880px) {
  .parameter { grid-template-columns:repeat(4,minmax(0,1fr)); }
  .choices { grid-column:span 3; }
}
@container inventory-model (max-width:650px) {
  .bar,.notice,.thing p,.thing .editor,.parameter { padding-inline:10px; }
  .thing .editor,.parameter { grid-template-columns:repeat(2,minmax(0,1fr)); }
  .thing .editor label:last-child,.choices { grid-column:1/-1; }
  .thing table,.thing tbody { display:block; }
  .thing thead { position:absolute; inline-size:1px; block-size:1px; clip-path:inset(50%); overflow:hidden; }
  .thing tr { display:flex; flex-wrap:wrap; gap:4px 12px; padding:8px 10px; border-top:1px solid var(--business-rule); }
  .thing :is(th,td) { border:0; display:block; padding:0; font-size:12px; color:var(--theme-text-muted); }
  .thing th { width:100%; color:var(--theme-text); font-size:13px; }
  .thing td:has(code) { width:100%; }
}
</style>
