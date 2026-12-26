<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { ChartNoAxesCombined, X } from 'lucide-vue-next'
import OverviewLoadChart from './OverviewLoadChart.vue'
import { normalizeQuerySamples, queryStatistics, historyContinuityStep, switchChanges, type QueryHours } from './dataQuery'
import { HOUR } from './energy'
import { siteDateTime } from './energyCalendar'
import { menuVisible } from './menuPreferences'
import type { Point } from './model'
import { routeHref, type PageRoute } from './navigation'
import { canOpen, canReadHistory } from './permissions'
import { platformRouteRestriction } from './platformAuthorization'
import { highlightName, isAnalog, isValidPoint, pointNumber, pointPrecision } from './pointDisplay'
import { likeReadings, phaseReadings, quantityKey, readingGroups } from './readingInspection'
import { formatValue, qualityText } from './useWorkbench'
import { reasonLabel } from './readingEvidence'
import ReadingSample from './ReadingSample.vue'
import { deviceCode } from './deviceData'
import { useMonitoringFeed, type HistoryFeed } from './useMonitoringFeed'

const props = defineProps<{ point: Point; points: Point[]; telemetryError: boolean; source: 'devices' | 'points' }>()
const emit = defineEmits<{ choose: [point: Point]; close: [] }>()
const hours = ref<QueryHours>(props.point.id.startsWith('pv1.') ? 24 : 6)
const choices = [1,6,24] as const
const marker = ref<'min'|'max'>()
const analog = computed(() => isAnalog(props.point))
const online = computed(() => !props.telemetryError && isValidPoint(props.point))
const siblings = computed(() => props.points.filter(p => deviceCode(p) === deviceCode(props.point)))
const groups = computed(() => readingGroups(siblings.value))
const phases = computed(() => phaseReadings(siblings.value))
const peers = computed(() => likeReadings(props.point, props.points))
const top = computed(() => Math.max(0, ...peers.value.map(p => Math.abs(p.value!))))
const canVisit = (route: PageRoute) => canOpen(route) && menuVisible(route) && !platformRouteRestriction(route)
const view = ref<'other'|'local'>('other')
const singleLedger = computed(() => props.source==='devices' && siblings.value.length===props.points.length)
const periods = computed(() => {
  if (!singleLedger.value || !series.value.length) return []
  const width = hours.value * HOUR / 6
  return Array.from({length:6}, (_, index) => {
    const end = range.value.end - index * width
    const start = end - width
    return {start, end, ...queryStatistics(series.value,{start,end},step.value)}
  })
})
const showPeers = computed(() => analog.value && peers.value.length > 1)
const currentView = computed(() => showPeers.value ? view.value : 'local')
const canCompare = computed(() => canVisit('compare'))
function compareWith(peer: Point) {
  return routeHref('compare', {points:[props.point.id, peer.id].join(','), hours:hours.value})
}
const historyUrl = computed(() => canReadHistory() ? '/api/history?point=' + encodeURIComponent(props.point.id) + '&hours=' + hours.value + (hours.value === 1 ? '' : '&resolution=5m') : '')
const { data, error, pending } = useMonitoringFeed<HistoryFeed>(historyUrl, 30_000)
watch(historyUrl, () => { marker.value = undefined })
const series = computed(() => {
  if (data.value?.point !== props.point.id || data.value.unit !== props.point.unit || error.value) return []
  const rows = normalizeQuerySamples(data.value.samples)
  return analog.value ? rows : rows.map(row => row.value === 0 || row.value === 1 ? row : {time: row.time, value:null})
})
const step = computed(() => historyContinuityStep(hours.value, data.value))
const range = computed(() => {
  const end = series.value.at(-1)?.time ?? Date.now()
  return { start: end - HOUR * hours.value, end: end + 1 }
})
const graph = computed(() => series.value.flatMap((row, index) => {
  const prev = series.value[index-1]
  if (!prev) return [row]
  if (row.time - prev.time > step.value) return [{time: prev.time + step.value, value: null}, row]
  if (!analog.value && row.value !== null && prev.value !== null && row.value !== prev.value)
    return [{time: row.time - 1, value: prev.value}, row]
  return [row]
}))
const stats = computed(() => queryStatistics(series.value, range.value, step.value))
const switches = computed(() => switchChanges(series.value, range.value, step.value))
const at = computed(() => marker.value ? stats.value[marker.value]?.time : undefined)
const format = (n: number | null | undefined) => n == null ? '—' : pointNumber(props.point.id, n)
const readingTime = (n?: number) => n ? siteDateTime(n).slice(5) : '—'
const formatTime = (n?: number) => n ? siteDateTime(n,true).slice(11) : '—'
const permitted = computed(() => canReadHistory() && canVisit('history'))
const stationLink = computed(() => {
  const [device] = props.point.id.split('.')
  const key = quantityKey(props.point)
  const metric = ['ib','ic'].includes(key) ? 'ia' : ['ub','uc'].includes(key) ? 'ua' :
    ['vbc','vca'].includes(key) ? 'vab' : ['ubc','uca'].includes(key) ? 'uab' : key
  if (!analog.value || !['ia','ua','vab','uab','p','q','kva','pf','f','temp','thdu','thdi','unbu','unbi','u','i'].includes(metric)) return
  if (!device || !/^(in1|out[1-4]|hv-in|hv-pt|hv-t1|hv-spare)$/.test(device) || !canVisit('station-monitoring')) return
  return routeHref('station-monitoring', { tab:'electrical', device, metric, hours:hours.value })
})
</script>

<template>
  <section class="business-surface probe" aria-label="测点速览">
    <header class="probe-title">
      <strong>{{ point.device }}</strong>
      <span>{{ point.id }}</span>
      <button type="button" class="probe-close" aria-label="收起测点速览" @click="emit('close')"><X :size="17" /></button>
    </header>
    <div class="probe-body">
      <div class="probe-reading">
        <div>
          <select aria-label="速览测点" :value="point.id" @change="emit('choose', siblings.find(p => p.id === ($event.target as HTMLSelectElement).value)!)">
            <optgroup v-for="group in groups" :key="group.name" :label="group.name">
              <option v-for="row in group.rows" :key="row.id" :value="row.id">{{ highlightName(row) }}</option>
            </optgroup>
          </select>
          <strong>{{ online ? analog ? format(point.value) : formatValue(point) : '—' }} <small>{{ analog ? point.unit : '' }}</small></strong>
        </div>
        <div class="probe-state">
          <span :class="online ? point.quality : 'stale'">{{ online ? qualityText(point) : reasonLabel(telemetryError ? 'requestFailed' : point.staleReason ?? 'unknown') }}</span>
          <time v-if="online">{{ formatTime(point.time) }}</time>
          <ReadingSample v-else :point="point" />
        </div>
      </div>
      <template v-if="historyUrl">
        <div class="probe-toolbar">
          <div class="business-segments"><button v-for="n in choices" :key="n" type="button" :aria-pressed="hours===n" @click="hours=n">{{ n }} 小时</button></div>
          <a v-if="permitted" :href="routeHref('history',{point:point.id, hours, at})">{{ at ? '定位时刻' : '历史趋势' }}</a>
        </div>
        <div class="probe-plot">
          <OverviewLoadChart tone="theme" :samples="graph" :hours="hours" :range="range" :marker-time="at"
            :precision="analog ? pointPrecision(point.id) : 0" :selection="historyUrl"
            :unit="analog ? point.unit : '1 合 / 0 分'" :label="point.device + ' ' + point.name"
            :empty="error ? '历史读取失败' : pending ? '正在读取…' : '无有效采样'" :error="error" />
        </div>
        <div v-if="stats.valid && analog" class="probe-stats">
          <button type="button" :aria-pressed="marker==='max'" @click="marker = marker === 'max' ? undefined : 'max'">最高<strong>{{ format(stats.max?.value) }}</strong><time>{{ readingTime(stats.max?.time) }}</time></button>
          <div>平均<strong>{{ format(stats.average) }}</strong><span>{{ stats.valid }} 次有效</span></div>
          <button type="button" :aria-pressed="marker==='min'" @click="marker = marker === 'min' ? undefined : 'min'">最低<strong>{{ format(stats.min?.value) }}</strong><time>{{ readingTime(stats.min?.time) }}</time></button>
        </div>
        <div v-else-if="stats.coverage>0" class="probe-stats">
          <div>合闸次数<strong>{{ switches.filter(s=>s.after===1).length }}</strong></div>
          <div>分闸次数<strong>{{ switches.filter(s=>s.after===0).length }}</strong></div>
          <div>最近变位<strong>{{ formatTime(switches.at(-1)?.time) }}</strong></div>
        </div>
        <p v-else-if="stats.valid && !analog">无连续采样，无法统计变位</p>
        <div v-if="stats.valid" class="coverage"><span>时长覆盖</span><div><i :style="{width:(stats.coverage*100)+'%'}" /></div>{{ (stats.coverage*100).toFixed(1) }}%</div>
      </template>
      <section v-if="phases.phases.some(Boolean) && !telemetryError" class="phase-strip">
        <div class="probe-toolbar"><b>三相电流</b><span>最大相差 {{ phases.spread === null ? '—' : pointNumber(point.id, phases.spread) + ' A' }}</span></div>
        <div class="phase-grid">
          <button v-for="(p,i) in phases.phases" :key="i" type="button" :disabled="!p" :aria-pressed="p?.id===point.id" @click="p && emit('choose',p)">
            <span>{{ 'ABC'[i] }} 相</span> <b>{{ p && isValidPoint(p) ? formatValue(p) : '—' }}</b>
            <i><em :style="{width:p && isValidPoint(p) && phases.max ? p.value!*100/phases.max+'%' : '0%'}" /></i>
          </button>
        </div>
      </section>
      <div v-if="singleLedger && analog && stats.valid" class="probe-extra">
        <div class="probe-toolbar"><b>分段统计</b><span>{{ point.unit }}</span></div>
        <table class="periods">
          <thead><tr><th>起始时刻</th><th>最低</th><th>平均</th><th>最高</th></tr></thead>
          <tbody><tr v-for="row in periods" :key="row.start">
            <td>{{ formatTime(row.start-1).slice(0,5) }}</td><td>{{ format(row.min?.value) }}</td><td>{{ format(row.average) }}</td><td>{{ format(row.max?.value) }}</td>
          </tr></tbody>
        </table>
      </div>
      <div v-else-if="!telemetryError && !singleLedger" class="probe-extra">
        <div class="probe-toolbar">
          <div v-if="showPeers" class="business-segments">
            <button type="button" :aria-pressed="currentView==='other'" @click="view='other'">同项对照</button>
            <button type="button" :aria-pressed="currentView==='local'" @click="view='local'">本机测点</button>
          </div>
          <b v-else>本机测点 · {{ siblings.length }}</b>
          <a v-if="stationLink && source==='devices'" :href="stationLink">站房监测</a>
          <span v-else-if="currentView==='other' && canCompare">对比曲线</span>
        </div>
        <div v-if="currentView==='other'" class="peer-rank">
          <div v-for="row in peers" :key="row.id" class="peer-row">
            <button type="button" :aria-pressed="row.id===point.id" @click="emit('choose',row)">
              <span>{{ row.device }}</span><i><em :style="{width: top ? Math.abs(row.value!)*100/top+'%' : '0%'}" /></i>
              <b>{{ formatValue(row) }}</b>
            </button>
            <span v-if="canCompare" class="peer-compare">
              <a v-if="row.id!==point.id" :href="compareWith(row)" :title="'对比 ' + point.device + ' 与 ' + row.device" :aria-label="'对比 ' + point.device + ' 与 ' + row.device"><ChartNoAxesCombined :size="16" /></a>
            </span>
          </div>
        </div>
        <div v-else class="probe-catalog">
          <section v-for="group in groups" :key="group.name">
            <h3>{{ group.name }}</h3>
            <button v-for="row in group.rows" :key="row.id" type="button" :aria-pressed="row.id===point.id" @click="emit('choose',row)">
              <span>{{ highlightName(row) }}</span><b :class="row.quality==='alarm' ? 'alarm' : ''">{{ formatValue(row) }}</b>
            </button>
          </section>
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.probe{display:flex;flex-direction:column;min-width:0;min-height:0;color:var(--business-ink);font-size:13px;overflow:hidden}
.probe button{cursor:pointer;font:inherit}
.probe button:focus-visible,.probe a:focus-visible{outline:2px solid var(--theme-focus);outline-offset:-2px}
.probe a{color:var(--business-blue);font-weight:600}
.probe a:hover{text-decoration:underline}
.probe-title,.probe-toolbar,.probe-reading,.coverage{display:flex;align-items:center;justify-content:space-between;gap:8px}
.probe-title{padding:6px 10px 6px 14px;background:var(--theme-surface-muted);border-bottom:1px solid var(--business-rule)}
.probe-title strong{font-size:16px;flex:1}
.probe-title span,.probe-toolbar>span,.probe-state,.probe-reading small,.probe-stats,.coverage,.probe-catalog h3{color:var(--business-muted);font-size:12px}
.probe-close,.probe-stats button,.phase-grid button,.peer-rank button,.probe-catalog button{background:none;border:0;color:inherit;padding:0}
.probe-close{display:grid;width:30px;height:30px;place-items:center}
.probe-body{min-height:0;overflow:auto;padding:0 13px 12px;scrollbar-gutter:stable}
.probe-reading{padding:12px 0 9px}
.probe-reading>div:first-child{min-width:0;display:grid;justify-items:start;gap:5px}
.probe-reading select{max-width:100%;border:1px solid var(--theme-border);border-radius:var(--business-control-radius);background:var(--theme-row);color:inherit;padding:5px 8px}
.probe-reading strong{font-size:30px;line-height:1.18;font-weight:650;overflow-wrap:anywhere}
.probe-reading small{font-size:14px;font-weight:500}
.probe-state{display:grid;gap:5px;text-align:right;white-space:nowrap}
.probe-state .stale{color:var(--theme-warning)}
.good{color:var(--business-good)}.alarm{color:var(--business-error)}
.probe-plot{height:clamp(150px,20dvh,222px)}
.probe-stats,.phase-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:3px}
.probe-stats>*{display:grid;justify-items:center;align-content:start;gap:3px;min-width:0;padding:6px 1px;background:var(--theme-row)}
.probe-stats strong{color:var(--business-ink);font-size:16px;overflow-wrap:anywhere}
.probe-stats button[aria-pressed=true],.probe-stats button:hover,.probe-close:hover,.probe-catalog button:hover,.phase-grid button:hover,.peer-rank button:hover{background:var(--business-hover);color:var(--business-blue)}
.coverage{margin-block:9px}
.coverage div,.phase-grid i,.peer-rank i{display:block;flex:1;height:5px;background:var(--theme-surface-muted);overflow:hidden}
.coverage i,.phase-grid em,.peer-rank em{display:block;height:100%;background:var(--theme-chart-primary);transition:width .35s ease}
.coverage i{background:var(--business-good)}
.phase-strip,.probe-extra{padding-top:10px;margin-top:10px;border-top:1px solid var(--business-rule)}
.phase-grid{margin-top:4px}
.phase-grid button{padding:6px 2px;line-height:1.7;font-size:12px}
.phase-grid span{color:var(--business-muted)}
.phase-grid i{margin-top:3px}
.phase-grid button:first-child em{background:var(--theme-warning)}.phase-grid button:nth-child(2) em{background:var(--business-good)}.phase-grid button:last-child em{background:var(--business-error)}
.peer-rank,.probe-catalog{margin-top:6px}
.peer-rank button,.probe-catalog button{display:flex;align-items:center;justify-content:space-between;gap:7px;width:100%;padding:6px 3px;text-align:left;font-size:13px}
.peer-row{display:flex;align-items:center}
.peer-row button{min-width:0;flex:1}
.peer-compare,.peer-compare a{display:grid;place-items:center;width:30px;height:30px}
.peer-compare a{color:var(--business-muted)}
.peer-compare a:hover{background:var(--theme-accent-soft);color:var(--business-blue)}
.peer-rank button>span{width:34%}
.peer-rank b{min-width:26%;text-align:right}
.peer-rank button[aria-pressed=true],.phase-grid button[aria-pressed=true],.probe-catalog button[aria-pressed=true]{color:var(--business-blue);background:var(--theme-accent-soft)}
.peer-rank button:not([aria-pressed=true]) em{opacity:.65}
.periods{width:100%;font-size:12px;text-align:right;border-collapse:collapse}
.periods :is(th,td){padding:6px 2px;border-bottom:1px solid var(--business-rule)}
.periods :is(th,td):first-child{text-align:left}
.periods th{color:var(--business-muted);font-weight:500}
.probe-catalog h3{margin:6px 0 0;padding:4px 3px;background:var(--theme-row)}
@media (prefers-reduced-motion:reduce){.coverage i,.phase-grid em,.peer-rank em{transition:none}}
</style>
