<script setup lang="ts">
import { ChartSpline, Download, TableProperties } from 'lucide-vue-next'
import { downloadReportCsv } from './energy'
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { clock, fmt, linePath, meta, step, type StationSeries, signedValue, siteHistory, siteUrl, mainPoint, type Site } from './enterpriseOperations'
import { sceneNames } from './projectScenes'

const props = defineProps<{ sites: Site[]; timestamp: number; series: StationSeries[]; focus: Site; canViewHistory: boolean }>()
const emit = defineEmits<{ select:[site:Site]; interact:[] }>()
const box = ref<HTMLDivElement>()
const size = ref({ width: 780, height: 268 })
const hours = defineModel<number>('hours', { required:true })
const table = ref(false)
const grid = ref<HTMLDivElement>()
const muted = ref<string[]>([])
const cursor = ref<number | null>(null)
const count = computed(() => hours.value * 4)
const end = computed(() => Math.floor(props.timestamp / step) * step)
const start = computed(() => end.value - (count.value - 1) * step)
const compare = ref(false)
const pinned = ref<number>()
const lines = computed(() => {
  const visible = props.series.filter(s => !muted.value.includes(s.id))
  return visible.length ? visible : props.series
})
const active = computed(() => lines.value.find(s => s.id === props.focus.id) ?? lines.value[0])
const target = computed(() => active.value.site)
const overlay = computed(() => compare.value && hours.value < 168 && active.value.pairs > 0)
const traces = computed(() => {
  const list = lines.value.map(l => ({ id:l.id, label:l.label, color:l.color, data:l.data, dashed:false }))
  if (overlay.value) list.push({ id:'previous', label:active.value.label + '昨日', color:active.value.color, data:active.value.previous, dashed:true })
  return list
})
const values = computed(() => traces.value.flatMap(l => l.data.flatMap(x => x.powerKw == null ? [] : [x.powerKw])))
const rows = computed(() => Array.from({ length: count.value }, (_, i) => ({
  time: end.value - step * i, readings: lines.value.map(l => l.data[count.value - i - 1].powerKw),
})))
const solarFleet = computed(() => target.value.profile === 'solar' && (target.value.totalDevices ?? 0) > 1)
const history = computed(() => {
  if (!props.canViewHistory || target.value.status !== 'online') return ''
  if (solarFleet.value) return siteUrl(target.value, '#/solar-analysis?pvDays=' + (hours.value > 24 ? 7 : 'rolling'))
  return siteHistory(target.value, mainPoint[target.value.profile], hours.value, pinned.value)
})
watch(() => props.focus.id, id => {
  if (muted.value.includes(id)) muted.value = muted.value.filter(item => item !== id)
})
function pin(time: number) {
  emit('interact')
  pinned.value = pinned.value === time ? undefined : time
  cursor.value = null
}
function exportSeries() {
  downloadReportCsv([
    ['北京时间 · 15 分钟区间起点', ...lines.value.map(l => l.label + '功率 (kW)'), '区间状态'],
    ...rows.value.map(r => [new Date(r.time + 28800000).toISOString().slice(0,19).replace('T', ' '), ...r.readings, r.time === end.value ? '统计中' : '已结束']),
  ], '汇能智能-分站功率-' + hours.value + '小时.csv')
}
async function locate(time: number, difference = false) {
  if (difference) compare.value = true
  emit('interact')
  table.value = false
  await nextTick()
  box.value?.focus({ preventScroll:true })
  box.value?.scrollIntoView({ block:'nearest' })
  pinned.value = time
  cursor.value = null
}
defineExpose({ locate })
const scale = computed(() => {
  const max = Math.max(0, ...values.value), min = Math.min(0, ...values.value)
  const unit = (max - min || 5) / (size.value.height >= 260 ? 7 : 5), order = Math.pow(10, Math.floor(Math.log10(unit)))
  const tick = ([1, 2, 2.5, 4, 5, 10].find(v => v * order >= unit) ?? 10) * order
  const lo = Math.floor(min / tick), hi = max || min ? Math.ceil(max / tick) : 5
  return { lo: lo * tick, hi: hi * tick, ticks: Array.from({ length: hi - lo + 1 }, (_, i) => Number(((i + lo) * tick).toPrecision(5))) }
})
const left = computed(() => Math.max(40, ...scale.value.ticks.map(v => String(v).length * 8 + 12)))
const width = computed(() => Math.max(1, size.value.width - left.value - 24))
const height = computed(() => Math.max(1, size.value.height - 48))
function x(time: number) { return left.value + (time - start.value) * width.value / (end.value - start.value) }
function y(n: number) { return 14 + (scale.value.hi - n) / (scale.value.hi - scale.value.lo) * height.value }
const plots = computed(() => traces.value.map(l => ({ ...l, path: linePath(l.data, x, y) })))
const underlay = computed(() => {
  const line = active.value
  // Close each continuous section separately. Never shade across missing samples.
  const polygons:string[] = []
  let segment:string[] = []
  for (const [i, { time, powerKw }] of line.data.entries()) {
    if (powerKw == null) { segment = []; continue }
    const px = x(time).toFixed(2)
    if (!segment.length) segment.push(px + ',' + y(0))
    segment.push(px + ',' + y(powerKw).toFixed(2))
    if (line.data[i + 1]?.powerKw == null) {
      polygons.push(segment.join(' ') + ' ' + px + ',' + y(0))
    }
  }
  return polygons
})
const extremes = computed(() => {
  const { peak, valley } = active.value
  if (!peak || !valley || peak.value === valley.value || width.value < 400) return []
  const close = Math.abs(x(peak.time) - x(valley.time)) < 148 && Math.abs(y(peak.value) - y(valley.value)) < 56
  const points = close ? [peak] : [peak, valley]
  return points.map(({ time, value }, i) => {
    const px = x(time), py = y(value)
    const above = i === 0 ? py > 30 : py > height.value - 12
    return { time, px, py, tx: Math.min(Math.max(px, left.value + 48), left.value + width.value - 48),
      ty: py + (above ? -11 : 21), label: (i === 0 ? '峰 ' : '谷 ') + fmt(value) }
  })
})
const times = computed(() => {
  const spacing = (hours.value === 168 ? 24 : hours.value === 24 ? 4 : 1) * (width.value < 500 ? 2 : 1) * 3600000
  const list = []
  for (let t = Math.ceil((start.value + 28800000) / spacing) * spacing - 28800000; t <= end.value; t += spacing) {
    list.push({ x: x(t), midnight: clock(t).startsWith('00:'), label: hours.value === 168 ? clock(t, true).slice(0, 5) : clock(t).slice(0, 5) })
  }
  return list
})
const marker = computed(() => {
  const t = cursor.value == null ? pinned.value : start.value + cursor.value * step
  if (t == null || !values.value.length) return
  const index = (t - start.value) / step
  return { time:t, label:clock(t, true).slice(0, 11), x:x(t), items:traces.value.map(l => ({ ...l, kw:l.data[index]?.powerKw })) }
})
function clear() { pinned.value = undefined; cursor.value = null }
watch(start, value => {
  if (pinned.value && pinned.value < value) clear()
})
function toggle(id: string) {
  if (muted.value.includes(id)) muted.value = muted.value.filter(item => item !== id)
  else if (lines.value.length > 1) {
    muted.value.push(id)
    if (props.focus.id === id) emit('select', target.value)
  }
  emit('interact')
}
function move(event: PointerEvent) {
  if (!box.value) return
  const px = event.clientX - box.value.getBoundingClientRect().left - left.value
  cursor.value = Math.max(0, Math.min(count.value - 1, Math.round(px / width.value * (count.value - 1))))
}
function nudge(by: number) {
  const index = pinned.value ? (pinned.value - start.value) / step : count.value - 1
  cursor.value = Math.max(0, Math.min(count.value - 1, (cursor.value ?? index) + by))
}
watch([hours, table], () => { clear(); if (grid.value) grid.value.scrollTop = 0 })
let resize: ResizeObserver | undefined
onMounted(() => {
  resize = new ResizeObserver(entries => {
    const rect = entries[0]?.contentRect
    if (rect?.width && rect.height) size.value = { width: rect.width, height: rect.height }
  })
  if (box.value) resize.observe(box.value)
})
onUnmounted(() => resize?.disconnect())
</script>
<template>
  <section class="power-curves">
    <header class="group-row">
      <h2>功率{{ table ? '明细' : '趋势' }} <small>kW · 15 分钟均值</small></h2>
      <div class="trend-tools">
      <button type="button" class="trend-switch" :title="table ? '查看曲线' : '查看明细表'" :aria-label="table ? '查看曲线' : '查看明细表'" @click="table = !table">
        <component :is="table ? ChartSpline : TableProperties" :size="16"/>
      </button>
      <div class="business-segments">
        <button v-for="h in [6,24,168]" :key="h" type="button" :aria-pressed="hours === h" @click="hours = h">{{ h === 168 ? '7 天' : h + ' 小时' }}</button>
      </div></div>
    </header>
    <div class="curve-labels">
      <button v-for="s in sites" :key="s.id" :disabled="lines.length === 1 && !muted.includes(s.id)" :aria-pressed="!muted.includes(s.id)" @click="toggle(s.id)"><i :style="{ background: meta[s.profile].tone }" />{{ sceneNames[s.profile] }}</button>
      <button v-if="!table && hours < 168" class="compare-day" :disabled="!active.pairs" :aria-pressed="overlay" :title="'对比' + active.label + '昨日同一时段'" @click="compare = !compare; emit('interact')"><i :style="{ color:overlay ? active.color : undefined }"/>{{ active.label }}昨日</button>
      <span v-if="!table" class="interval-count" :class="{ incomplete:active.valid < count - 1 }" :title="'已结束且有值的区间数，当前区间不计入统计'">{{ active.label }}有效 {{ active.valid }} / {{ count - 1 }}</span>
      <button v-if="table" class="trend-download" :disabled="!values.length" @click="exportSeries"><Download :size="14"/>导出明细</button>
    </div>
    <div v-if="table" class="stat-view">
      <div class="stat-scroll" ref="grid">
        <table>
          <thead><tr><th>区间起点</th><th v-for="item in lines" :key="item.id">{{ item.label }} (kW)</th></tr></thead>
          <tbody>
            <tr v-for="r in rows" :key="r.time">
              <td><button :title="'在曲线上查看 ' + clock(r.time, true)" @click="locate(r.time)">{{ clock(r.time, true).slice(0,11) }}</button><span v-if="r.time === end"> 统计中</span></td>
              <td v-for="(v,i) in r.readings" :key="i" :class="{ missing:v == null }">{{ v == null ? '缺测' : fmt(v) }}</td>
            </tr>
          </tbody>
          <tfoot>
            <tr><th>最大 / 最小</th><td v-for="(s,i) in lines" :key="i">{{ fmt(s.peak?.value) }} / {{ fmt(s.valley?.value) }}</td></tr>
            <tr><th>区间均值</th><td v-for="(s,i) in lines" :key="i">{{ fmt(s.mean) }}</td></tr>
            <tr><th>已结束有值</th><td v-for="(s,i) in lines" :key="i">{{ s.valid }} / {{ count - 1 }}</td></tr>
          </tfoot>
        </table>
      </div>
    </div>
    <div v-show="!table" ref="box" class="curves" tabindex="0" role="group" aria-label="项目功率曲线，左右方向键查看采样值"
      @pointermove="move" @pointerleave="cursor = null" @focus="nudge(0)" @blur="cursor = null"
      @keydown.left.prevent="nudge(-1)" @keydown.right.prevent="nudge(1)" @click="marker && pin(marker.time)" @keydown.enter.prevent="marker && pin(marker.time)" @keydown.esc="clear">
      <svg width="100%" height="100%" aria-hidden="true">
        <defs><linearGradient id="station-wash" x1="0" x2="0" y1="0" y2="1">
          <stop :stop-color="active.color" stop-opacity=".18"/><stop offset="1" :stop-color="active.color" stop-opacity=".025"/>
        </linearGradient></defs>
        <g v-for="v in scale.ticks" :key="v">
          <line :x1="left" :x2="left + width" :y1="y(v)" :y2="y(v)" :stroke="v === 0 ? 'var(--theme-chart-axis)' : 'var(--theme-chart-grid)'" :stroke-dasharray="v === 0 ? 'none' : '3 3'" />
          <text :x="left - 10" :y="y(v) + 4" text-anchor="end">{{ v }}</text>
        </g>
        <g v-for="t in times" :key="t.x">
          <line v-if="t.midnight" :x1="t.x" :x2="t.x" y1="14" :y2="14 + height" stroke="var(--theme-chart-grid)" stroke-dasharray="3 3"/>
          <text :x="t.x" :y="size.height - 12" text-anchor="middle">{{ t.label }}</text>
        </g>
        <g fill="url(#station-wash)"><polygon v-for="(points,i) in underlay" :key="i" :points="points"/></g>
        <path v-for="line in plots" :stroke-dasharray="line.dashed ? '5 5' : undefined" :opacity="line.dashed ? .72 : 1" :key="line.id" :stroke="line.color" :d="line.path" stroke-linecap="round" stroke-linejoin="round" :stroke-width="line.id === active.id ? 2.5 : 1.8" fill="none"/>
        <g v-if="!marker" :fill="active.color">
          <g v-for="p in extremes" :key="p.time">
            <circle :cx="p.px" :cy="p.py" r="4" stroke="var(--theme-surface)" stroke-width="1.5"/>
            <text :x="p.tx" :y="p.ty" text-anchor="middle" stroke="var(--theme-surface)" stroke-width="4" paint-order="stroke" font-weight="600">{{ p.label }}</text>
          </g>
        </g>
        <g v-if="marker">
          <line :x1="marker.x" :x2="marker.x" y1="14" :y2="14 + height" stroke="var(--theme-chart-axis)" stroke-dasharray="4 4"/>
          <template v-for="item in marker.items" :key="item.id"><circle v-if="item.kw != null" :cx="marker.x" :cy="y(item.kw)" r="4" :fill="item.color" /></template>
        </g>
      </svg>
      <div v-if="!values.length" class="empty-plot">所选时段无有效采样</div>
      <div v-if="marker" class="power-tip" role="status" :style="{ left: Math.max(0, Math.min(size.width - 192, marker.x > size.width / 2 ? marker.x - 204 : marker.x + 12)) + 'px' }">
        {{ marker.label }} {{ marker.time === end ? '统计中' : pinned === marker.time ? '已定位' : '' }}
        <div v-for="item in marker.items" :key="item.id"><span :style="{ color:item.color }">{{ item.label }}</span><b>{{ item.kw == null ? '缺测' : fmt(item.kw) + ' kW' }}</b></div>
      </div>
    </div>
    <div v-if="!table" class="trace-summary" :style="{ '--tone': active.color }">
      <b>{{ active.label }}</b>
      <button v-for="item in [{name:'峰值', data:active.peak}, {name:'谷值', data:active.valley}]" :key="item.name"
        :disabled="!item.data" :aria-pressed="!!item.data && pinned === item.data.time" :title="item.data ? clock(item.data.time, true) : '无已结束区间'"
        @click="item.data && pin(item.data.time)">{{ item.name }} <strong>{{ fmt(item.data?.value) }}</strong><time v-if="item.data">{{ clock(item.data.time).slice(0,5) }}</time></button>
      <button v-if="hours < 168" :disabled="!active.deviation" :aria-pressed="!!active.deviation && pinned === active.deviation.time && overlay"
        :title="'与昨日同一时段相差最大的功率，保留正负号 · 可比区间 ' + active.pairs" @click="emit('interact'); compare = true; pinned = active.deviation?.time">
        较昨日最大偏差 <strong>{{ signedValue(active.deviation?.value) }}</strong></button>
      <span v-else>均值 <strong>{{ fmt(active.mean) }}</strong></span>
      <a v-if="history" :href="history" target="_blank" rel="noopener noreferrer">{{ solarFleet ? '全站发电分析' : pinned ? '时点追溯' : '测点趋势' }}</a>
    </div>
  </section>
</template>
<style scoped>
.trend-tools, .trend-switch { display:flex;align-items:center;gap:8px }
.trend-switch { padding:6px;border:0;background:none;color:var(--theme-text-muted) }
.trend-switch:hover { color:var(--theme-link);background:var(--theme-accent-soft) }
.stat-view { position:relative;flex:1;min-height:172px }
.stat-scroll { position:absolute;inset:4px 0 0;overflow:auto;scroll-padding-block:36px 88px }
.stat-scroll table { width:100%;border-collapse:separate;border-spacing:0;text-align:right;white-space:nowrap;font-size:14px }
.stat-scroll :is(td,th) { border-top:1px solid var(--business-rule);padding:6px 12px }
.stat-scroll tr>:first-child { text-align:left }
.stat-scroll th { font-size:14px;font-weight:550;color:var(--theme-text-muted) }
.stat-scroll thead { position:sticky;top:0;background:var(--theme-bg);z-index:1 }
.stat-scroll tfoot { position:sticky;bottom:0;background:var(--theme-bg);font-weight:620;box-shadow:0 3px var(--theme-bg) }
.stat-scroll tfoot :is(td,th) { padding-block:4px }
.stat-scroll button { background:none;border:none;color:var(--theme-link);font:inherit;font-weight:600;padding:0 }
.stat-scroll .missing { color:var(--theme-text-muted) }
.stat-scroll tr:hover td { background:var(--theme-accent-soft) }
.power-curves { display:flex;flex-direction:column;min-width:0 }
.curve-labels, .curve-labels button { display:flex;align-items:center;gap:8px }
.curve-labels { gap:16px;padding:0 16px 4px;color:var(--theme-text-muted);font-size:14px;flex-wrap:wrap }
.curve-labels button { font-size:14px;color:var(--theme-text);padding:3px 0;border:none;background:none }
.curve-labels button.trend-download { color:var(--theme-link);gap:4px }
.curve-labels button[aria-pressed=false] { opacity:.55;text-decoration:line-through }
.curve-labels i { width:17px;height:3px }
.curve-labels span { margin-left:auto }
.curves { position:relative;flex:1;min-height:148px;margin:0 10px;cursor:crosshair }
.curves svg { position:absolute;inset:0;overflow:visible;fill:var(--theme-chart-axis);font-size:14px }
.empty-plot { position:absolute;inset:0;display:grid;place-content:center;color:var(--theme-text-muted) }
.power-tip { position:absolute;top:4px;padding:10px 12px;background:var(--theme-bg);border:1px solid var(--theme-border);pointer-events:none;width:192px;font-size:14px }
.power-tip div { display:flex;justify-content:space-between;margin-top:6px }
.curve-labels button:disabled { cursor:default }
.curve-labels .compare-day i { border-top:2px dashed currentColor;height:0 }
.curve-labels .compare-day[aria-pressed=false] { opacity:1;color:var(--theme-text-muted);text-decoration:none }
.curve-labels .incomplete { color:var(--theme-warning) }
.curve-labels .compare-day[aria-pressed=true] { color:var(--theme-link) }
.power-curves { container:trace / inline-size }
.trace-summary { border-top:1px solid var(--business-rule);display:flex;align-items:center;gap:16px;padding:8px 16px;color:var(--theme-text-muted);font-size:14px;flex-wrap:wrap }
.trace-summary b { color:var(--tone) }
.trace-summary button { padding:0;background:none;border:none;font:inherit;color:inherit;min-height:28px }
.trace-summary strong { color:var(--theme-text);font-weight:600;font-size:16px }
.trace-summary time { margin-left:8px }
.trace-summary button:hover strong, .trace-summary button[aria-pressed=true] strong { color:var(--theme-link);text-decoration:underline;text-underline-offset:4px }
.trace-summary a, .trend-download { margin-left:auto }
.trace-summary a { color:var(--theme-link);font-weight:600;text-decoration:none }
.trace-summary a:hover { text-decoration:underline }
@container trace (max-width:700px) { .trace-summary time { display:none }.trace-summary,.curve-labels { gap:8px;padding-inline:8px } }
@container trace (max-width:520px) { .curves { min-height:235px }.trace-summary,.curve-labels { font-size:13px }.trace-summary strong { font-size:14px }.curve-labels span { display:none } }
@media(max-width:500px) { .stat-scroll :is(td,th) { padding-inline:5px;font-size:14px }.trend-tools { gap:0 }.trend-tools .business-segments button { padding-inline:5px }.power-curves .group-row h2 { font-size:14px } .curve-labels { gap:8px }.curve-labels button{gap:4px}.curves{margin:0 5px} }
</style>
