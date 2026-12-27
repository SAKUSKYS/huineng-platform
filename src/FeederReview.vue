<script setup lang="ts">
import { computed, ref, shallowRef, watch } from 'vue'
import { ArrowRight, ChevronDown, ChevronLeft, ChevronRight, Download, GitBranch, History, RefreshCw } from 'lucide-vue-next'
import { apiFetch } from './session'
import { alarmDuration } from './alarmAnalysis'
import { downloadReportCsv } from './energy'
import { siteDateTime } from './energyCalendar'
import { canOpen } from './permissions'
import { routeHref, updateRouteQuery, useMonitorQuery } from './navigation'
import CircuitDiagnostics from './CircuitDiagnostics.vue'

type Feeder = {
  id:string; name:string; gatewayId:string; source:'ingest'|'simulation'; stale:boolean; parent:string|null
  lastReceivedAt:number|null; voltagePoint:string|null; unit:string; voltage:number|null; voltageTime:number|null
  switchPoint:string|null; switchState:number|null; switchTime:number|null; opens:number; closes:number
  outages:number; outageMs:number; observedMs:number; coverage:number|null; reliability:number|null; backfillCount:number
}
type Entry = {
  device:string; kind:'outage'|'uncertain'|'open'|'close'; point:string; start:number; end:number|null
  durationMs:number; reason:'voltage'|'gap'|'boundary'|'switch'; backfill:boolean; value:number
}
type Report = {
  days:number; start:number; end:number; generatedAt:number; template:boolean; truncated:boolean; partial?:boolean
  devices:Feeder[]; events:Entry[]
}

const props = defineProps<{ telemetryError:boolean }>()
const params = useMonitorQuery('alarms')
const days = computed(() => params.value.get('supplyDays') === '7' ? 7 : 1)
const refresh = ref(0)
const data = shallowRef<Report>()
const pending = ref(false)
const error = ref('')
const expanded = ref(false)
const all = ref(false)
const filter = ref('all')
const page = ref(1)
const pageSize = 10
const filters = [{ id:'all', label:'全部' },{ id:'outage', label:'失压与恢复' },{ id:'switch', label:'开关变位' },{ id:'uncertain', label:'待核实' }]
const labels = { outage:'失压后恢复', uncertain:'待核实', open:'分闸', close:'合闸' }
const reasons = { voltage:'连续零压', gap:'采样间断', boundary:'证据不足', switch:'开关变位' }
const date = (ms:number|null) => ms ? siteDateTime(ms, true) : '—'
const time = (ms:number|null) => ms ? date(ms).slice(5) : '—'
const pct = (n:number|null) => n === null ? '—' : n > 0 && n < .01 ? '<0.01%' :
  n > 99.99 && n < 100 ? '>99.99%' : +n.toFixed(2) + '%'
const voltage = (f:Feeder) => f.voltage === null ? '—' : f.voltage + ' ' + f.unit
const observed = (f:Feeder) => !!f.voltagePoint && f.reliability !== null
const duration = (ms:number) => ms > 0 && ms < 1000 ? '<1 秒' : alarmDuration(ms)
const state = (f:Feeder) => f.switchState === 0 ? '分闸' : f.switchState === 1 ? '合闸' : '未知'
const unavailable = (f:Feeder) => props.telemetryError || !!error.value || f.stale
const feeders = computed(() => data.value?.devices ?? [])
const byId = computed(() => new Map(feeders.value.map(f => [f.id,f])))
const selected = computed(() => byId.value.get(params.value.get('feeder') || 'in1') ?? feeders.value[0])
const path = computed(() => {
  const result:Feeder[] = []
  if (!data.value?.template) return result
  let next:Feeder|undefined = selected.value
  while (next && !result.includes(next)) {
    result.unshift(next)
    next = next.parent ? byId.value.get(next.parent) : undefined
  }
  return result
})
const children = computed(() => data.value?.template ? feeders.value.filter(f => f.parent === selected.value?.id) : [])
const events = computed(() => (data.value?.events ?? []).filter(e => all.value || e.device === selected.value?.id))
const matching = computed(() => events.value.filter(e => filter.value === 'all' || filter.value === e.kind ||
  (filter.value === 'switch' && (e.kind === 'open' || e.kind === 'close'))))
const pages = computed(() => Math.max(1,Math.ceil(matching.value.length/pageSize)))
const rows = computed(() => matching.value.slice((page.value-1)*pageSize, page.value*pageSize))
watch([days, all, filter, () => selected.value?.id], () => { page.value = 1 })
watch(pages, n => { page.value = Math.min(page.value,n) })

function select(id:string) {
  updateRouteQuery({feeder:id})
  expanded.value = false
  all.value = false
  filter.value = 'all'
}
function history(point:string, at?:number) {
  return routeHref('history',{point,hours:days.value*24,at})
}
function valid(report:Report, period:number) {
  const ms = (t:number) => Number.isSafeInteger(t) && t > 0 && t < 8.64e15
  const ratio = (value:number|null) => value === null || (Number.isFinite(value) && value >= 0 && value <= 100)
  return report?.days === period && ms(report.start) && ms(report.end) && ms(report.generatedAt) &&
    typeof report.template === 'boolean' && typeof report.truncated === 'boolean' &&
    Array.isArray(report.devices) && report.devices.every(d => typeof d.id === 'string' && typeof d.name === 'string' &&
      typeof d.gatewayId === 'string' && (d.lastReceivedAt === null || ms(d.lastReceivedAt)) &&
      (d.voltage === null || Number.isFinite(d.voltage)) && (d.switchState === null || [0,1].includes(d.switchState)) &&
      ratio(d.reliability) && ratio(d.coverage) && typeof d.stale === 'boolean' &&
      [d.opens,d.closes,d.outageMs,d.observedMs,d.outages,d.backfillCount].every(n => Number.isFinite(n) && n >= 0)) &&
    Array.isArray(report.events) && report.events.every(e => ms(e.start) && (e.end === null || ms(e.end)) &&
      Number.isFinite(e.durationMs) && e.durationMs >= 0 && typeof e.device === 'string' && typeof e.point === 'string' &&
      Object.hasOwn(labels,e.kind) && Object.hasOwn(reasons,e.reason))
}

watch([days,refresh], async ([period], old, cleanup) => {
  const controller = new AbortController()
  cleanup(() => controller.abort())
  if (old?.[0] !== period) {
    data.value = undefined
    error.value = ''
  }
  pending.value = true
  try {
    const response = await apiFetch('/api/feeder-review?days='+period, {
      cache:'no-store',signal:AbortSignal.any([controller.signal,AbortSignal.timeout(20_000)]),
    })
    if (controller.signal.aborted) return
    if ([401,403,404,409].includes(response.status)) {
      data.value = undefined
      error.value = [401,403].includes(response.status) ? '无供电分析查看权限' : '本站暂未开放供电分析'
      return
    }
    if (!response.ok) throw new Error()
    const reply = await response.json() as Report
    if (controller.signal.aborted) return
    if (!valid(reply,period)) throw new Error()
    data.value = reply
    error.value = ''
  } catch {
    if (!controller.signal.aborted) error.value = data.value ? '刷新失败 · 保留上次分析' : '供电分析读取失败'
  } finally {
    if (!controller.signal.aborted) pending.value = false
  }
},{immediate:true})

function download() {
  const report = data.value
  if (!report || error.value) return
  downloadReportCsv([
    ['供电分析','开始（北京）','结束（北京）','生成（北京）','事件明细'],
    ['电压观测',date(report.start),date(report.end),date(report.generatedAt),report.partial?'部分回路仅统计最近记录':report.truncated?'已截断':'完整'],
    ['回路编号','设备','网关','上级回路（推定）','电压测点','电压覆盖率 (%)','观测有电率 (%)','有效观测 (ms)','完整失压次数','失压累计 (ms)','开关测点','分闸','合闸','补传数','最近接收（北京）','来源','快照状态'],
    ...report.devices.map(d => [d.id,d.name,d.gatewayId,report.template ? d.parent : null,d.voltagePoint,d.coverage,d.reliability,d.voltagePoint ? d.observedMs : null,
      observed(d) ? d.outages : null,observed(d) ? d.outageMs : null,d.switchPoint,d.switchPoint?d.opens:null,
      d.switchPoint?d.closes:null,d.backfillCount,date(d.lastReceivedAt),d.source,unavailable(d)?'失效':'有采样']),
    ['回路编号','设备','事件','测点','开始（北京）','结束（北京）','持续 (ms)','依据','含补传'],
    ...report.events.map(e => [e.device,byId.value.get(e.device)?.name ?? '',labels[e.kind],e.point,date(e.start),
      e.end ? date(e.end) : null,e.kind==='outage'?e.durationMs:null,reasons[e.reason],e.backfill?'是':'否']),
  ], '供电分析-'+date(report.generatedAt).slice(0,10)+'-'+report.days+'天.csv')
}
</script>

<template>
  <section class="feeder" aria-label="供电分析">
    <header class="business-surface tools">
      <div class="business-segments" role="group" aria-label="供电分析时段">
        <button v-for="period in [1,7]" :key="period" type="button" :aria-pressed="days===period"
          @click="updateRouteQuery({supplyDays:period})">{{ period === 1 ? '近 24 小时' : '近 7 天' }}</button>
      </div>
      <span v-if="error" role="alert" class="warn">{{ error }}</span>
      <time v-if="data">截至 {{ date(data.end) }}</time>
      <button class="ops-button" type="button" aria-label="刷新供电分析" :disabled="pending" @click="refresh++"><RefreshCw :size="14" />刷新</button>
      <button class="ops-button" type="button" aria-label="导出供电分析 CSV" :disabled="pending || !!error || !selected" @click="download"><Download :size="14" />导出 CSV</button>
    </header>
    <div v-if="data && selected" class="grid">
      <aside class="business-surface directory" aria-label="配电回路">
        <header class="alarm-analysis-head">
          <h2><GitBranch :size="15" />配电回路 <small>{{ feeders.length }}</small></h2>
          <button class="expand" type="button" :aria-expanded="expanded" @click="expanded=!expanded">{{ selected.name }}<ChevronDown :size="15" /></button>
        </header>
        <div class="circuits" :class="{expanded}">
          <button type="button" v-for="f in feeders" :key="f.id" :data-feeder="f.id" :aria-pressed="f.id===selected.id" @click="select(f.id)">
            <strong>{{ f.name }}</strong><b v-if="unavailable(f)" class="warn">失效</b>
            <b v-else-if="f.switchPoint">{{ state(f) }}</b>
            <small>{{ f.id }}</small><span>{{ unavailable(f) || !f.voltagePoint ? '—' : voltage(f) }}</span>
          </button>
        </div>
      </aside>
      <div class="right">
        <article class="business-surface">
          <header class="alarm-analysis-head">
            <h2>{{ selected.name }} <small>{{ selected.id }}</small></h2>
            <span :class="{warn:unavailable(selected)}">{{ unavailable(selected) ? '失效 · ' : '' }}{{ selected.gatewayId }} · 最近接收 {{ time(selected.lastReceivedAt) }}</span>
          </header>
          <div v-if="path.length" class="path" aria-label="供电路径">
            <span>推定路径</span>
            <template v-for="(f,i) in path" :key="f.id">
              <ArrowRight v-if="i" :size="15" />
              <button type="button" :aria-pressed="selected.id===f.id" @click="select(f.id)">{{ f.name }}</button>
            </template>
          </div>
          <div v-if="children.length" class="path" aria-label="下级回路">
            <span>下级回路</span>
            <button type="button" v-for="f in children" :key="f.id" @click="select(f.id)">{{ f.name }}</button>
          </div>
          <div v-if="!path.length" class="path"><span>供电路径未配置</span></div>
          <dl class="metrics">
            <div><dt>电压覆盖率</dt><dd>{{ pct(selected.coverage) }}</dd></div>
            <div><dt>观测有电率</dt><dd>{{ pct(selected.reliability) }}</dd></div>
            <div><dt>有效观测</dt><dd>{{ selected.voltagePoint ? duration(selected.observedMs) : '—' }}</dd></div>
            <div><dt>失压后恢复</dt><dd>{{ observed(selected) ? selected.outages + ' 次' : '—' }}</dd></div>
            <div><dt>累计失压</dt><dd>{{ observed(selected) ? duration(selected.outageMs) : '—' }}</dd></div>
            <div><dt>分闸 / 合闸</dt><dd>{{ selected.switchPoint ? selected.opens+' / '+selected.closes : '—' }}</dd></div>
          </dl>
          <div class="evidence">
            <a v-if="selected.voltagePoint" :href="history(selected.voltagePoint)">
              <History :size="14" />{{ selected.voltagePoint }} · {{ unavailable(selected) ? '失效' : voltage(selected) }}
            </a>
            <a v-if="selected.switchPoint" :href="history(selected.switchPoint)">
              <History :size="14" />{{ selected.switchPoint }} · {{ unavailable(selected) ? '失效' : state(selected) }}
            </a>
            <span v-if="selected.backfillCount">补传 {{ selected.backfillCount }} 条</span>
            <a v-if="canOpen('device')" :href="routeHref('device',{device:selected.id})">设备详情<ChevronRight :size="14" /></a>
          </div>
          <p class="hint">{{ selected.voltagePoint ? '按单路电压统计，缺测与待核实时段不计入有电率。' : '该回路无电压测点，分闸不计作停电。' }}</p>
        </article>
        <CircuitDiagnostics :device="selected.id" :days="days" :refresh="refresh" :offline="unavailable(selected)" />
        <section class="business-surface" aria-label="供电事件">
          <header class="alarm-analysis-head">
            <h2>事件记录 <small>{{ matching.length }}</small></h2>
            <div class="business-segments" role="group" aria-label="事件范围">
              <button type="button" :aria-pressed="!all" @click="all=false">本回路</button>
              <button type="button" :aria-pressed="all" @click="all=true">全部回路</button>
            </div>
            <div class="business-segments filters" role="group" aria-label="供电事件分类">
              <button v-for="t in filters" :key="t.id" type="button" :aria-pressed="filter===t.id" @click="filter=t.id">{{ t.label }}</button>
            </div>
          </header>
          <p v-if="data.partial" class="warn hint">采样密集，部分回路仅统计最近记录</p>
          <p v-else-if="data.truncated" class="warn hint">仅显示最近 {{ data.events.length }} 条，回路汇总按所选时段内的有效观测统计</p>
          <div class="rows" v-if="rows.length">
            <div class="row columns"><span>事件 / 依据</span><span>回路 / 测点</span><span>开始 / 结束</span><span>失压时长</span><span>趋势</span></div>
            <div v-for="(e,i) in rows" :key="i" class="row" :data-kind="e.kind">
              <div><strong>{{ labels[e.kind] }}</strong><small>{{ reasons[e.reason] }}{{ e.backfill ? ' · 含补传' : '' }}</small></div>
              <div><button type="button" class="locate" @click="select(e.device)">{{ byId.get(e.device)?.name ?? e.device }}</button><small>{{ e.point }}</small></div>
              <div><time>{{ time(e.start) }}</time><small v-if="e.end && e.end !== e.start">{{ time(e.end) }}</small></div>
              <span>{{ e.kind === 'outage' ? duration(e.durationMs) : '—' }}</span>
              <a :href="history(e.point,e.start)">查看<ChevronRight :size="14" /></a>
            </div>
          </div>
          <p v-else class="alarm-analysis-empty" role="status">所选范围暂无匹配记录</p>
          <footer v-if="pages>1">
            <button class="ops-button" type="button" :disabled="page<=1" @click="page--"><ChevronLeft :size="14" />上一页</button>
            {{ page }} / {{ pages }}
            <button class="ops-button" type="button" :disabled="page>=pages" @click="page++">下一页<ChevronRight :size="14" /></button>
          </footer>
        </section>
      </div>
    </div>
    <div v-else-if="!error" class="business-surface alarm-analysis-empty" role="status">{{ pending ? '正在核对回路采样…' : '本站暂无供电回路' }}</div>
  </section>
</template>

<style scoped>
.feeder { container-type:inline-size; display:grid; grid-template-columns:minmax(0,1fr); gap:var(--business-section-gap); margin-top:var(--business-section-gap); font-variant-numeric:tabular-nums; }
.tools,.path,.evidence,.feeder a,footer,.expand { display:flex; align-items:center; gap:8px; flex-wrap:wrap; }
.tools,.path,.evidence,footer { padding:9px 12px; }
.feeder time,.feeder small,.hint,.path>span,.evidence span { font-size:12px; color:var(--ops-muted); font-weight:400; }
.tools time { margin-left:auto; }
.feeder .warn,.row[data-kind=uncertain] strong { color:var(--theme-warning); }
.grid { display:grid; grid-template-columns:clamp(226px,23%,345px) minmax(0,1fr); gap:var(--business-section-gap); align-items:start; }
.right { display:grid; grid-template-columns:minmax(0,1fr); gap:var(--business-section-gap); }
.expand,.locate { color:var(--ops-blue); padding:0; border:0; text-align:left; font:inherit; background:none; }
.expand { display:none; }
.circuits button { display:grid; grid-template-columns:minmax(0,1fr) auto; gap:4px 8px; align-items:center; padding:10px 12px; width:100%; text-align:left; color:inherit; background:none; font:inherit; border:0; }
.circuits button + button,.hint,footer { border-top:1px solid var(--ops-rule); }
.circuits button :is(b,span) { grid-column:2; justify-self:end; }
.circuits button small { grid-column:1; }
.circuits b,.circuits span { font-size:12px; }
.circuits button[aria-pressed=true],.circuits button:hover { background:var(--ops-hover); }
.circuits button[aria-pressed=true] { box-shadow:inset 3px 0 var(--ops-blue); }
.circuits button[aria-pressed=true] strong,.feeder a { color:var(--ops-blue); }
.feeder a { display:inline-flex; flex-wrap:nowrap; gap:4px; }
.locate:hover,.feeder a:hover { text-decoration:underline; }
.directory,.right,.feeder h2,.feeder button,.feeder span { overflow-wrap:anywhere; min-width:0; }
.path { color:var(--ops-muted); gap:6px; border-bottom:1px solid var(--ops-rule); }
.path>span { margin-right:6px; }
.path button { min-height:32px; color:var(--ops-ink); padding:4px 9px; border-radius:var(--business-control-radius); background:var(--theme-row); border:1px solid var(--ops-line); }
.path button:hover,.path button[aria-pressed=true] { color:var(--ops-blue); border-color:currentColor; background:var(--ops-hover); }
.metrics { display:grid; grid-template-columns:repeat(6,minmax(0,1fr)); gap:12px 6px; margin:0; padding:14px 12px; border-bottom:1px solid var(--ops-rule); }
.metrics dt { color:var(--ops-muted); font-size:12px; margin-bottom:5px; }
.metrics dd { margin:0; font-size:clamp(16px,1.75cqw,22px); font-weight:650; overflow-wrap:anywhere; }
.metrics div:nth-child(2) dd { color:var(--ops-blue); }
.evidence { gap:8px 18px; }
.evidence a:last-child:not(:first-child) { margin-left:auto; }
.hint { margin:0; padding:9px 12px; }
.row { display:grid; grid-template-columns:1fr minmax(125px,1.3fr) 138px minmax(74px,1fr) 50px; align-items:center; padding:9px 12px; gap:8px; overflow-wrap:anywhere; }
.row + .row { border-top:1px solid var(--ops-rule); }
.row small { display:block; margin-top:3px; }
.row time { color:inherit; }
.row.columns { color:var(--ops-muted); background:var(--ops-row); font-size:12px; padding-block:6px; }
.row[data-kind=outage] strong { color:var(--theme-danger); }
footer { justify-content:flex-end; }
@container (max-width: 1170px) {
  .metrics { grid-template-columns:repeat(3,minmax(0,1fr)); }
}
@container (max-width: 980px) {
  .grid { grid-template-columns:minmax(0,1fr); }
  .expand { display:flex; min-height:32px; }
  .circuits:not(.expanded) { display:none; }
  .circuits.expanded { max-height:44dvh; overflow:auto; }
  .filters { margin-left:auto; }
}
@container (max-width: 620px) {
  .tools time { order:3; margin-left:0; }
  .tools .ops-button:last-child { margin-left:auto; }
  .filters { margin-left:0; }
  .filters button { padding:2px 5px; }
  .row.columns { display:none; }
  .row { grid-template-columns:minmax(0,1fr) minmax(115px,auto); gap:8px; }
  .row>div:nth-child(2) { grid-column:1; grid-row:2; }
  .row>div:nth-child(3),.row>span,.row>a { grid-column:2; justify-self:end; text-align:right; }
  .row>div:nth-child(3) { grid-row:1; }
  .row>span { grid-row:2; align-self:start; }
  .row>a { grid-row:2; align-self:end; }
  .row:not([data-kind=outage])>span { display:none; }
  .row:not([data-kind=outage])>a { align-self:center; }
}
@container (max-width: 460px) {
  .metrics { grid-template-columns:repeat(2,minmax(0,1fr)); }
}
</style>
