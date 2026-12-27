<script setup lang="ts">
import { computed, inject, onBeforeUnmount, ref, shallowRef, watch, type Ref } from 'vue'
import CompareChart from './CompareChart.vue'
import { customerRequest } from './customerAccess'
import { coverageText, downloadReportCsv, HOUR } from './energy'
import { siteDateTime } from './energyCalendar'
import { facilities, facilityPeriod, initialFacility, kinds, matches, parseTemplate, performance, suggested,
  template, templateLimit, type Assignment, type Facility, type FacilityData } from './facilityAnalysis'
import type { Delivery, Point, Telemetry } from './model'
import { isLivePoint, pointDelivery, readingReason, reasonLabel, sourceLabel } from './readingEvidence'
import { session } from './session'
import type { HistoryFeed } from './useMonitoringFeed'

const props = defineProps<{device:string; points:Point[]; timestamp?:number; delivery?:Delivery; error:boolean; fixed?:Facility}>()
const telemetry = inject<Readonly<Ref<Telemetry | undefined>>>('receivedTelemetry')
const kind = ref<Facility>(initialFacility(props.device,props.points))
const ids = ref<Assignment>({})
const recentHours = 5/60
const hours = ref(recentHours)
const summary = computed(()=>facilities[kind.value])
const note = ref('')
const fileInput = ref<HTMLInputElement>()
const history = shallowRef<FacilityData>({})
const failed = ref('')
const pending = ref(false)
const revision = ref(0)
const screen = ref<number|''>('')
const onlyExceeded = ref(false)
const n = (value?:number|null) => value != null && Number.isFinite(value) ? value.toLocaleString('zh-CN',{maximumFractionDigits:3}) : '—'
const scope = computed(()=>{
  const user=session.value
  const id=user?.mode === 'demo' ? 'demo' : user?.user?.id
  if (!id) return ''
  const station=telemetry?.value?.site
  const link=props.delivery
  return 'huineng.facility.v1/'+JSON.stringify([station?.projectId,station?.instanceId,station?.id,id,
    link?.channels?.map(c=>c.gatewayId).sort() ?? link?.gatewayId,link?.mode,link?.pointTableVersion,props.device])
})
const settingsKey = computed(()=>scope.value && scope.value+'/'+kind.value)
watch(scope,key=>{
  let selected:Facility|null=null
  try { selected=key ? localStorage.getItem(key+'/last') as Facility|null : null } catch { /* Browser storage unavailable. */ }
  kind.value=props.fixed ?? (selected && kinds.includes(selected) ? selected : initialFacility(props.device,props.points))
},{immediate:true,flush:'sync'})
const available = computed(()=>summary.value.fields.map(field=>{
  const options=props.points.filter(p=>matches(field,p))
  const point=options.find(p=>p.id===ids.value[field.key])
  const reason=point && readingReason(point,props.delivery,props.error)
  const link=pointDelivery(point,props.delivery)
  return { field,options,point,link,reason }
}))
const assigned = computed(()=>available.value.filter(a=>a.point))
const missing = computed(()=>available.value.filter(a=>!a.point))
const problem = computed(()=>{
  if (missing.value.length) return missing.value.map(a=>a.field.name).join('、')+' 未接入'
  if (new Set(assigned.value.map(a=>a.point!.id)).size!==assigned.value.length) return '同一测点不能重复分配'
  return ''
})
const sameTime = computed(()=>new Set(assigned.value.map(a=>a.point!.time)).size===1)
const status = computed(()=>{
  if (problem.value) return problem.value
  if (props.error || assigned.value.some(a=>a.reason || !isLivePoint(a.point))) return '存在无效读数'
  if (!sameTime.value) return '采样时间不一致'
  if (!live.value) return '需核对方向及计量边界'
  return siteDateTime(assigned.value[0].point!.time,true)
})
const live = computed(()=>{
  if (problem.value || !sameTime.value || props.error || assigned.value.some(a=>a.reason || !isLivePoint(a.point))) return
  return performance(kind.value,Object.fromEntries(assigned.value.map(a=>[a.field.key,a.point!.value!])))
})
function reset() {
  ids.value=suggested(kind.value,props.device,props.points)
  note.value=''
}
let importSerial=0
onBeforeUnmount(()=>{ importSerial++ })
watch(settingsKey, key=>{
  importSerial++
  reset()
  screen.value=''
  onlyExceeded.value=false
  if (!key) return
  try {
    const raw=localStorage.getItem(key)
    if (!raw) return
    const saved=parseTemplate(raw,props.points)
    if (saved.kind!==kind.value) throw Error()
    ids.value=saved.ids
    note.value='已载入本机映射'
  } catch {
    ids.value={}
    note.value='本机映射不可用，请核对点表'
  }
},{immediate:true,flush:'sync'})
function store(clear=false) {
  if (!settingsKey.value) return
  try {
    if (clear) {
      localStorage.removeItem(settingsKey.value)
      if (localStorage.getItem(scope.value+'/last')===kind.value) localStorage.removeItem(scope.value+'/last')
      reset()
      note.value='已清除本机映射'
    } else {
      const raw=JSON.stringify(template(kind.value,ids.value))
      parseTemplate(raw,props.points)
      localStorage.setItem(settingsKey.value,raw)
      localStorage.setItem(scope.value+'/last',kind.value)
      note.value='已保存本机映射'
    }
  } catch { note.value='本机保存失败，请核对点表及浏览器存储权限' }
}
function downloadTemplate() {
  const blob = new Blob([JSON.stringify(template(kind.value,ids.value),null,2)],{type:'application/json'})
  const link=document.createElement('a')
  link.href=URL.createObjectURL(blob)
  link.download=summary.value.name+'接入模板.json'
  link.click()
  setTimeout(()=>URL.revokeObjectURL(link.href),1000)
}
async function importTemplate() {
  const file=fileInput.value?.files?.[0]
  if (!file || !fileInput.value) return
  fileInput.value.value=''
  const serial=++importSerial
  try {
    if (file.size>templateLimit) throw Error('模板超过 16 KB')
    const bytes=await file.arrayBuffer()
    if (serial!==importSerial) return
    const parsed=parseTemplate(new TextDecoder('utf-8',{fatal:true}).decode(bytes),props.points)
    if (props.fixed && parsed.kind !== props.fixed) throw Error('模板与本站专项不符')
    kind.value=parsed.kind
    ids.value=parsed.ids
    note.value='已导入，尚未保存'
  } catch (e) {
    if (serial===importSerial) note.value=e instanceof Error && !(e instanceof TypeError) ? e.message : '请选择 UTF-8 JSON 文件'
  }
}
const mapping = computed(()=>problem.value || !props.timestamp ? '' : JSON.stringify([settingsKey.value,kind.value,hours.value,
  ...assigned.value.map(a=>[a.point!.id,a.link?.gatewayId,a.link?.mode])]))
const period = computed(()=>({start:(props.timestamp??0)-hours.value*HOUR,end:props.timestamp??0}))
const recent = computed(()=>hours.value===recentHours)
watch([mapping,()=>Math.floor(period.value.end/(recent.value ? 15000 : 60000)),revision],async ([key],last,cleanup)=>{
  if (!key || key!==last[0]) history.value={}
  failed.value=''
  pending.value=Boolean(key)
  if (!key) return
  const controller=new AbortController()
  cleanup(()=>controller.abort())
  const rows:FacilityData={}
  const errors:string[]=[]
  const range=hours.value
  await Promise.all(assigned.value.map(async ({field,point,link})=>{
    try {
      const url='/api/history?'+(range===recentHours?'hours=1&recent=1':'resolution=5m&hours='+range)+'&point='+encodeURIComponent(point!.id)
      const result=await customerRequest<HistoryFeed>(url,{signal:controller.signal})
      if (result.point!==point!.id || result.unit!==field.unit || !Array.isArray(result.samples) ||
          (link && result.source && result.source!==link.mode) ||
          (link?.gatewayId && result.gatewayId && result.gatewayId!==link.gatewayId)) throw Error()
      rows[field.key]=range===recentHours && Array.isArray(result.recent) ? result.recent : result.samples
    } catch { errors.push(field.name) }
  }))
  if (controller.signal.aborted) return
  history.value=errors.length ? {} : rows
  failed.value=errors.join('、')
  pending.value=false
},{immediate:true})
const step = computed(()=>recent.value ? Math.max(1000,...assigned.value.map(a=>a.link?.intervalMs ?? 10000)) : 300000)
const totals = computed(()=>facilityPeriod(kind.value,history.value,period.value,step.value+8000))
const validLimit = computed(()=>screen.value!=='' && Number.isFinite(screen.value) && screen.value>=0)
const exceeds = (value:number|null)=>validLimit.value && value!=null &&
  (summary.value.lower ? value<Number(screen.value) : value>Number(screen.value))
const alerts = computed(()=>totals.value.rows.filter(r=>exceeds(r.ratio)))
const visibleRows = computed(()=>(onlyExceeded.value && validLimit.value ? alerts.value : totals.value.rows).slice().reverse())
const chart = computed(()=>[{id:kind.value,name:summary.value.indicator,color:'var(--theme-chart-primary)',dash:'',samples:totals.value.samples}])
const shown = ref(36)
watch([mapping,onlyExceeded,screen],()=>{shown.value=36})
function exportData() {
  const s=summary.value
  downloadReportCsv([['专项',s.name,'设备',props.device,'覆盖率',coverageText(totals.value.coverage)],
    ...assigned.value.map(a=>[a.field.name,a.field.unit,a.point!.id,sourceLabel(a.link),a.link?.gatewayId??'']),
    ['区间',siteDateTime(period.value.start,true),siteDateTime(period.value.end,true),'区间'+s.indicator,totals.value.ratio],
    ['累计输入 kWh',totals.value.input,'累计'+s.quantity+' '+s.quantityUnit,totals.value.output,'筛选界限',validLimit.value ? screen.value:null],
    ['北京时间','输入 kW',s.output+' '+s.outputUnit,s.indicator+' '+s.indicatorUnit,'含补传','超界'],
    ...visibleRows.value.map(r=>[siteDateTime(r.time,true),r.input,r.output,r.ratio,r.replay?'是':'否',validLimit.value && r.ratio!=null ? exceeds(r.ratio)?'是':'否':'—'])
  ],s.name+'专项分析.csv')
}
</script>

<template>
  <div class="facility">
    <div v-if="!fixed" class="business-segments kinds" role="group" aria-label="专项类型">
      <button v-for="k in kinds" :key="k" type="button" :aria-pressed="kind===k" @click="kind=k">{{ facilities[k].name }}</button>
    </div>
    <div class="facility-body">
      <section class="business-surface setup" aria-label="专项接入清单">
        <header><h2>接入清单</h2><b>{{ assigned.length }} / {{ available.length }}</b></header>
        <div class="tools">
          <button class="link" @click="downloadTemplate">下载模板</button>
          <button class="link" @click="fileInput?.click()">导入模板</button>
          <input ref="fileInput" type="file" hidden accept=".json,application/json" aria-label="导入专项 JSON 模板" @change="importTemplate" />
        </div>
        <div class="fields">
          <div v-for="a in available" :key="kind+a.field.key" class="field">
            <div><label :for="'facility-'+a.field.key">{{ a.field.name }} · {{ a.field.unit }}</label>
              <strong v-if="a.point && !a.reason">{{ n(a.point.value) }}</strong>
              <small v-else :class="{warn:a.point}">{{ a.reason ? reasonLabel(a.reason) : a.options.length ? '未选择' : '无匹配点' }}</small>
            </div>
            <select :id="'facility-'+a.field.key" v-model="ids[a.field.key]" :disabled="!a.options.length"
              @change="note='尚未保存'">
              <option value="">选择测点</option>
              <option v-for="p in a.options" :key="p.id" :value="p.id">{{ p.device }} · {{ p.name }} · {{ p.id }}</option>
            </select>
          </div>
        </div>
        <p>{{ summary.scope }}</p>
        <div class="tools">
          <button class="button primary" type="button" :disabled="!settingsKey || !!problem" @click="store()">保存本机映射</button>
          <button type="button" class="link" :disabled="!settingsKey" @click="store(true)">清除映射</button>
        </div>
        <p v-if="note" role="status">{{ note }}</p>
      </section>
      <div class="results">
        <section class="business-surface" aria-label="实时能效">
          <header><h2>{{ summary.name }} · 实时</h2><span :class="{warn:!live}">{{ status }}</span></header>
          <dl>
            <div><dt>{{ summary.fields[0].name }}</dt><dd>{{ n(live?.input) }} <small>kW</small></dd></div>
            <div><dt>{{ summary.output }}</dt><dd>{{ n(live?.output) }} <small>{{ summary.outputUnit }}</small></dd></div>
            <div><dt>{{ summary.indicator }}</dt><dd>{{ n(live?.ratio) }} <small>{{ summary.indicatorUnit }}</small></dd></div>
          </dl>
          <p>{{ summary.formula }}</p>
        </section>
        <section class="business-surface" aria-label="同期能效">
          <header><h2>同期分析</h2>
            <div class="business-segments" role="group" aria-label="专项统计周期">
              <button v-for="h in [recentHours,24,168]" :key="h" :aria-pressed="hours===h" @click="hours=h">{{ h===recentHours?'近 5 分钟':h===24?'近 24 小时':'近 7 天' }}</button>
            </div>
            <button type="button" class="link" :disabled="pending || !totals.duration || !visibleRows.length" @click="exportData">导出明细</button>
          </header>
          <p v-if="problem">{{ missing.length ? '待接入 · '+missing.map(a=>a.field.name+' ('+a.field.unit+')').join('、') : problem }}</p>
          <p v-else-if="!mapping">等待站点采样</p>
          <p v-else-if="failed" class="warn" role="alert">{{ failed }} 历史读取失败 <button class="link" @click="revision++">重试</button></p>
          <p v-else-if="pending && !totals.rows.length">读取历史…</p>
          <template v-else>
            <dl>
              <div><dt>输入电量</dt><dd>{{ n(totals.duration ? totals.input:null) }} <small>kWh</small></dd></div>
              <div><dt>{{ summary.quantity }}</dt><dd>{{ n(totals.duration ? totals.output:null) }} <small>{{ summary.quantityUnit }}</small></dd></div>
              <div><dt>区间{{ summary.indicator }}</dt><dd>{{ n(totals.ratio) }} <small>{{ summary.indicatorUnit }}</small></dd></div>
            </dl>
            <CompareChart v-if="totals.duration" class="facility-chart" :series="chart" :hours="hours" :window="period"
              time-zone="Asia/Shanghai" :sample-interval="step" :unit="summary.indicatorUnit" review :precision="3"
              :label="summary.name+summary.indicator+'曲线'" empty="缺少可计算的非零分母" />
            <p v-else>缺少连续同帧样本</p>
            <p>覆盖 {{ coverageText(totals.coverage) }} · 同帧 {{ totals.rows.length }} · 补传 {{ totals.replay }}
              · 未配对 {{ totals.unmatched }} · 方向或边界异常 {{ totals.conflict }}</p>
          </template>
        </section>
        <section v-if="totals.rows.length" class="business-surface" aria-label="专项样本">
          <header><h2>同帧明细</h2>
            <label>{{ summary.indicator }}{{ summary.lower?'下限':'上限' }}
              <input v-model.number="screen" type="number" min="0" step="any" placeholder="不筛选" />
            </label>
            <label><input v-model="onlyExceeded" type="checkbox" :disabled="!validLimit" /> 只看超界 {{ validLimit?alerts.length:'—' }}</label>
          </header>
          <p v-if="screen!=='' && !validLimit" class="warn">界限须为非负数</p>
          <div v-if="visibleRows.length" class="table-wrap" tabindex="0" role="region" aria-label="专项分析样本表">
            <table><thead><tr><th>北京时间</th><th>输入 kW</th><th>{{ summary.output }} {{ summary.outputUnit }}</th><th>{{ summary.indicator }} {{ summary.indicatorUnit }}</th></tr></thead>
              <tbody><tr v-for="r in visibleRows.slice(0,shown)" :key="r.time">
                <td>{{ siteDateTime(r.time,true).slice(5) }} <small v-if="r.replay" class="warn">补传</small></td>
                <td>{{ n(r.input) }}</td><td>{{ n(r.output) }}</td><td :class="{warn:exceeds(r.ratio)}">{{ n(r.ratio) }}</td>
              </tr></tbody>
            </table>
          </div>
          <p v-else>未发现超界样本</p>
          <div v-if="visibleRows.length>shown" class="tools"><button class="link" @click="shown+=60">显示更多 · {{ shown }} / {{ visibleRows.length }}</button></div>
        </section>
      </div>
    </div>
  </div>
</template>

<style scoped>
.facility { container:facility / inline-size; min-width:0; color:var(--theme-text); font-size:13px; font-variant-numeric:tabular-nums; }
.kinds { flex-wrap:wrap; max-width:100%; margin-bottom:10px; }
.facility-body,.results,.fields,.field { display:grid; gap:10px; min-width:0; align-content:start; }
.facility-body { grid-template-columns:minmax(252px,28%) minmax(0,1fr); align-items:start; }
.facility section { min-width:0; }
.facility :is(header,.tools,.field>div) { display:flex; gap:8px; align-items:center; flex-wrap:wrap; }
.facility header { padding:8px 12px; min-height:43px; border-bottom:1px solid var(--theme-border); }
.facility h2 { margin:0 auto 0 0; font-size:15px; font-weight:670; }
.facility .tools,.facility p { padding:8px 12px; }
.facility p,.facility dt, .facility small,.facility header span { margin:0; color:var(--theme-text-muted); font-size:12px; line-height:1.65; }
.facility p { overflow-wrap:anywhere; }
.facility .warn { color:var(--theme-warning); }
.facility .link { min-height:26px; padding:0; border:0; background:none; color:var(--theme-link); font-size:13px; }
.facility .link:disabled { opacity:.55; }
.facility .tools { gap:14px; }
.fields { padding:6px 12px; gap:16px; }
.field { gap:4px; }
.field > div { justify-content:space-between; }
.field > div label { font-size:12px; color:var(--theme-text-muted); }
.field select,.facility input[type=number] { width:100%; min-width:0; max-width:100%; min-height:32px; background:var(--theme-surface); color:var(--theme-text); border:1px solid var(--theme-input-border); border-radius:var(--business-control-radius); padding-inline:6px; }
.facility input[type=number] { width:86px; }
.facility dl { display:grid; grid-template-columns:repeat(3,minmax(0,1fr)); gap:8px; margin:0; padding:12px 12px 4px; }
.facility dd { margin:4px 0 0; font-size:19px; font-weight:650; overflow-wrap:anywhere; }
.facility dd small { white-space:nowrap; font-weight:400; }
.facility dl > div:last-child dd { color:var(--theme-link); }
.facility-chart { height:244px; }
.table-wrap { overflow:auto; max-height:330px; }
.facility table { width:100%; border-collapse:collapse; white-space:nowrap; }
.facility :is(th,td) { padding:7px 10px; text-align:right; border-bottom:1px solid var(--theme-border); }
.facility :is(th,td):first-child { text-align:left; }
.facility th { background:var(--theme-surface-muted); position:sticky; top:0; color:var(--theme-text-muted); font-size:12px; }
@container facility (max-width:760px) {
  .facility-body { grid-template-columns:minmax(0,1fr); }
  .fields { grid-template-columns:repeat(2,minmax(0,1fr)); }
}
@container facility (max-width:460px) {
  .kinds { display:grid; grid-template-columns:repeat(3,minmax(0,1fr)); width:100%; }
  .fields { grid-template-columns:minmax(0,1fr); gap:10px; }
  .facility dl { grid-template-columns:repeat(2,minmax(0,1fr)); }
  .facility dd { font-size:16px; }
  .facility :is(th,td) { padding:6px; font-size:12px; }
}
</style>
