<script setup lang="ts">
import { readPreferences } from './observingPreferences'
const preferredCircuit = readPreferences().circuit
import './business-page.css'
import { computed, nextTick, ref, watch } from 'vue'
import { BarChart3, Clock3, Download, RefreshCw } from 'lucide-vue-next'
import EnergyBranchMix from './EnergyBranchMix.vue'
import EnergyMethod from './EnergyMethod.vue'
import { canOpen } from './permissions'
import { branchMix, energySource, intervalTrend, metrics, readMetric, readingValue, roundReading } from './energyReview'
import EnergyBenchmarkPanel from './EnergyBenchmarkPanel.vue'
import EnergyShiftPanel from './EnergyShiftPanel.vue'
import EnergyTabs from './EnergyTabs.vue'
import { defineAsyncPage } from './asyncPage'
import { energyView } from './energyShifts'
import type { Point } from './model'
import { updateRouteQuery } from './navigation'
import { useMonitorQuery } from './useMonitoringFeed'
import {
  INCOMER, bucketLabel, calculateEnergy, circuitList, downloadReportCsv, coverageText, energyBuckets, filterHref,
  numberText, powerIntervals, readHours, timeText, type EnergyBucket, type EnergyHours,
} from './energy'
import { useEnergyHistory } from './useEnergyHistory'
import { raiseBars, useChartEntrance } from './useChartEntrance'

const props = defineProps<{ points: Point[]; timestamp?: number; telemetryError: boolean; screen?: boolean }>()
const EnergyFlowPanel = defineAsyncPage(() => import('./EnergyFlowPanel.vue'))
const EnergyEfficiencyPanel = defineAsyncPage(() => import('./EnergyEfficiencyPanel.vue'))
const params = useMonitorQuery()
const view = computed(() => energyView(params.value))
const hours = computed(() => readHours(params.value))
const circuits = computed(() => circuitList(props.points))
const requested = computed(() => view.value === 'circuits' && (props.timestamp || props.telemetryError || props.points.length) ? circuits.value : [])
const selected = computed(() => circuits.value.find(circuit => circuit.id === (params.value.get('point') || preferredCircuit)) ?? circuits.value[0]!)
const branches = computed(() => requested.value.filter(circuit => circuit.id !== INCOMER))
const { snapshot, pending, failures, stale, refresh } = useEnergyHistory(requested, hours)
const period = computed(() => {
  const window = snapshot.value?.window
  return window ? timeText(window.start) + ' 至 ' + timeText(window.end) : ''
})
const samples = computed(() => snapshot.value?.reads.get(selected.value.id)?.samples)
const summary = computed(() => samples.value && snapshot.value
  ? calculateEnergy(powerIntervals(samples.value, hours.value), snapshot.value.window, samples.value)
  : undefined)
const buckets = computed(() => samples.value?.length && snapshot.value ? energyBuckets(samples.value, hours.value, snapshot.value.window) : [])
const hasConsumption = computed(() => buckets.value.some(bucket => bucket.energy !== null))
const barGrid = ref<HTMLElement>()
const finishBars = useChartEntrance(
  () => hours.value, () => hasConsumption.value,
  () => barGrid.value ? raiseBars(barGrid.value.querySelectorAll<HTMLElement>('.energy-bar:not(.missing)')) : [],
)
const recentBuckets = computed(() => [...buckets.value].reverse())
const detailScroll = ref<HTMLElement>()
const selectedTime = computed(() => Number(params.value.get('at')))
const metric = computed(() => readMetric(params.value.get('metric')))
const unit = computed(() => metrics[metric.value].unit)
const measure = (bucket: EnergyBucket) => readingValue(bucket, metric.value)
const axis = (n: number) => metric.value === 'coverage' ? coverageText(n / 100) : numberText(n)
const best = computed(() => buckets.value.filter(bucket => measure(bucket) != null).sort((a,b) => measure(b)! - measure(a)!)[0])
const partial = computed(() => buckets.value.filter(b => b.coverage < .999))
const gaps = computed(() => partial.value.find(b => b.start > (inspected.value?.start ?? 0)) ?? partial.value[0])
const source = computed(() => energySource(snapshot.value, stale.value))
const single = ref(false)
const inspected = computed(() => {
  const time = selectedTime.value
  const matching = time === undefined ? undefined : buckets.value.find(bucket => bucket.start <= time && time < bucket.end)
  return matching
  ?? buckets.value.filter(bucket => bucket.energy !== null).at(-1) ?? buckets.value.at(-1)
})
const scale = computed(() => {
  const values = buckets.value.map(bucket => measure(bucket) ?? 0)
  const min = Math.min(0, ...values)
  const max = Math.max(0, ...values)
  const rough = Math.max((max - min) / 4, 0.25)
  const factor = 10 ** Math.floor(Math.log10(rough))
  const step = ([1, 2, 2.5, 5, 10].find(multiplier => multiplier * factor >= rough) ?? 10) * factor
  const base = Math.floor(min / step) * step
  const top = Math.max(Math.ceil(max / step) * step, base + step)
  const ticks = Array.from({ length: Math.round((top - base) / step) + 1 }, (_, index) => base + index * step)
  return { base, top, ticks }
})
const ranking = computed(() => branchMix(snapshot.value, requested.value, hours.value, single.value ? inspected.value : snapshot.value?.window))
const loadLabel = computed(() => (hours.value === 24 ? '逐时' : '逐日') + metrics[metric.value].label)
const busy = computed(() => pending.value || (!requested.value.length && !props.telemetryError))
const selectedFailed = computed(() => failures.value.includes(selected.value.id))
const status = computed(() => {
  if (pending.value) return '正在读取历史数据'
  if (!requested.value.length) return '正在读取测点目录'
  if (stale.value) return '刷新失败，保留上次快照'
  if (failures.value.length) return snapshot.value ? '部分回路历史读取失败' : '历史接口暂不可用'
  if (props.telemetryError && !props.points.length) return '支路目录暂不可用'
  return snapshot.value ? '更新于 ' + timeText(snapshot.value.updatedAt) : '等待历史数据'
})

watch(hours, () => { single.value = false })
watch(() => selected.value.id, finishBars)

function changePeriod(period: EnergyHours) {
  updateRouteQuery({ hours: period, at: null })
}

function chooseCircuit(event: Event) {
  updateRouteQuery({ point: (event.target as HTMLSelectElement).value })
}

function position(value: number) {
  return 100 * (value - scale.value.base) / (scale.value.top - scale.value.base)
}

function barStyle(bucket: EnergyBucket) {
  const value = measure(bucket)
  if (value === null) return undefined
  const difference = 100 * value / (scale.value.top - scale.value.base)
  return { '--energy-bar-value': difference + '%' }
}

function detailTime(time: number) {
  const date = bucketLabel(time, 168)
  return hours.value === 168 ? date : `${date} ${bucketLabel(time, 24)}`
}

async function selectBucket(bucket: EnergyBucket, reveal = false) {
  finishBars()
  updateRouteQuery({ at: Math.round((bucket.start + bucket.end) / 2) })
  single.value = true
  if (!reveal) return
  await nextTick()
  const list = detailScroll.value
  const row = list?.querySelector('.energy-detail-selected')
  const header = list?.querySelector('thead')
  if (!list?.clientHeight || !row || !header) return
  const bounds = list.getBoundingClientRect()
  const rowBounds = row.getBoundingClientRect()
  const top = rowBounds.top - bounds.top - header.offsetHeight
  const bottom = rowBounds.bottom - bounds.bottom
  if (top < 0) list.scrollTop += top
  else if (bottom > 0) list.scrollTop += bottom
}

function describeBucket(bucket: EnergyBucket) {
  const value = measure(bucket) == null ? '缺测' : numberText(measure(bucket)) + ' ' + unit.value + '，覆盖 ' + coverageText(bucket.coverage)
  return timeText(bucket.start) + ' 至 ' + timeText(bucket.end) + '，' + value
}
function download() {
  const span = single.value ? inspected.value : snapshot.value?.window
  if (!span || !buckets.value.length) return
  const start = timeText(span.start)
  const end = timeText(span.end)
  const mix = ranking.value
  downloadReportCsv([
    ['来源', '统计范围', '回路', '测点', '开始（本地）', '结束（本地）', '估算用电量（kWh）', '平均负荷（kW）', '峰值（kW）', '峰值时刻（本地）', '覆盖率（%）', '支路占比（%）'],
    ...buckets.value.map(b => [energySource(snapshot.value, stale.value, selected.value.id), hours.value === 24 ? '逐时' : '逐日',
      selected.value.name, selected.value.id, timeText(b.start), timeText(b.end), roundReading(b.energy), roundReading(b.average),
      roundReading(b.peak?.value), b.peak ? timeText(b.peak.time) : null, roundReading(b.coverage * 100), null]),
    ...mix.rows.map(b => [energySource(snapshot.value, stale.value, b.id), '支路共同有效时段', b.name, b.id, start, end, roundReading(b.energy),
      null, null, null, mix.coverage == null ? null : roundReading(mix.coverage * 100), b.share == null ? null : roundReading(b.share * 100)]),
  ], '用能分析-' + selected.value.id + '-' + hours.value + '小时.csv')
}
</script>

<template>
  <EnergyBenchmarkPanel v-if="view === 'benchmark'" :points="points" />
  <EnergyEfficiencyPanel v-else-if="view === 'efficiency'" :points="points" :telemetry-error="telemetryError" />
  <EnergyFlowPanel v-else-if="view === 'flow' || view === 'night'" :view="view" :points="points" :telemetry-error="telemetryError" />
  <EnergyShiftPanel v-else-if="view !== 'circuits'" :view="view" :points="points" :timestamp="timestamp" :telemetry-error="telemetryError" />
  <main v-else class="business-page energy-view energy-analysis" :class="{ 'fills-chart': hasConsumption || busy }" aria-labelledby="energy-title">
    <header class="energy-header">
      <div class="energy-heading"><h1 id="energy-title">用能分析</h1><span v-if="source" class="energy-source">{{ source }}</span></div>
      <div class="energy-actions">
        <span class="energy-status" :class="{ warn: failures.length || telemetryError }" aria-live="polite"><i />{{ status }}</span>
        <button class="energy-button" type="button" :disabled="busy" @click="refresh"><RefreshCw :size="15" />刷新</button>
        <button class="energy-button" type="button" :disabled="busy || !buckets.length" @click="download"><Download :size="15" />导出 CSV</button>
      </div>
    </header>

    <EnergyTabs />

    <div class="energy-toolbar">
      <div class="energy-filters">
        <div class="business-segments energy-ranges" role="group" aria-label="用能分析周期">
          <button type="button" :aria-pressed="hours === 24" @click="changePeriod(24)">近 24 小时</button>
          <button type="button" :aria-pressed="hours === 168" @click="changePeriod(168)">近 7 天</button>
        </div>
        <label class="energy-field">回路<select :value="selected.id" aria-label="分析回路" @change="chooseCircuit"><option v-for="circuit in circuits" :key="circuit.id" :value="circuit.id">{{ circuit.name }}</option></select></label>
      </div>
      <time v-if="period" class="energy-period"><Clock3 :size="13" />{{ period }} · 本地</time>
      <EnergyMethod>按相邻有效有功功率积分，平均负荷按有效时长加权。占比仅计各支路共同有效时段，总进线单列。缺测不补值。</EnergyMethod>
    </div>

    <section class="business-surface energy-summary" aria-label="回路用能指标">
      <article class="energy-metric"><div><span>估算用电量</span><strong>{{ numberText(summary?.energy) }} <small v-if="summary?.energy != null">kWh</small></strong></div></article>
      <article class="energy-metric"><div><span>采样峰值</span><strong>{{ numberText(summary?.peak?.value) }} <small v-if="summary?.peak">kW</small></strong></div></article>
      <article class="energy-metric"><div><span>有效时段平均负荷</span><strong>{{ numberText(summary?.average) }} <small v-if="summary?.average != null">kW</small></strong></div></article>
      <article class="energy-metric"><div><span>有效数据覆盖</span><strong>{{ summary ? coverageText(summary.coverage) : '—' }}</strong></div></article>
    </section>

    <div class="energy-grid">
      <section class="business-surface energy-card energy-chart-card" data-route-motion="off" aria-labelledby="energy-chart-title" :aria-busy="busy && !buckets.length">
        <header class="energy-panel-head">
          <h2 id="energy-chart-title">{{ loadLabel }} <small>{{ selected.name }}</small></h2>
          <div class="business-segments">
            <button v-for="(item,id) in metrics" :key="id" type="button" :aria-pressed="metric === id" @click="updateRouteQuery({ metric: id })">{{ item.label }}</button>
          </div>
        </header>
        <div v-if="buckets.length" class="energy-chart" :class="{ daily: hours === 168 }">
          <div class="chart-meta"><span class="chart-unit">{{ unit }}</span>
            <button v-if="best" class="energy-link jump" type="button" @click="selectBucket(best,true)">最高 {{ axis(measure(best)!) }} · {{ detailTime(best.start) }}</button>
            <button v-if="gaps" class="energy-link jump gap" type="button" title="定位下一个覆盖不足的时段" @click="selectBucket(gaps,true)">覆盖不足 {{ partial.length }} 段 ›</button><div v-if="partial.length" class="chart-legend"><span><i class="legend-partial" />部分缺测</span><span><i class="legend-missing" />缺测</span></div></div>
          <div class="energy-plot" :style="{ '--energy-zero-line': position(0) + '%' }">
            <div v-for="tick in scale.ticks" :key="tick" class="plot-tick" :class="{ baseline: !tick }" :style="tick ? { bottom: position(tick) + '%' } : undefined" aria-hidden="true"><span>{{ axis(tick) }}</span></div>
            <div ref="barGrid" class="energy-bar-grid" :style="{ '--buckets': buckets.length }">
              <button v-for="(bucket, index) in buckets" :key="hours + ':' + bucket.start" class="energy-bar-button" :class="{ selected: inspected?.start === bucket.start }" type="button"
                :aria-label="describeBucket(bucket)" :aria-pressed="inspected?.start === bucket.start" :title="describeBucket(bucket)" @click="selectBucket(bucket, true)">
                <span v-if="measure(bucket) == null" key="missing" class="energy-bar missing" />
                <span v-else key="reading" class="energy-bar" :class="{ partial: bucket.coverage < 0.999, 'is-negative': measure(bucket)! < 0, 'is-zero': measure(bucket) === 0 }" :style="barStyle(bucket)" />
                <span v-if="hours === 168 || index % 4 === 0" class="bucket-label" aria-hidden="true">{{ bucketLabel(bucket.start, hours) }}</span>
              </button>
            </div>
          </div>
        </div>
        <p v-else-if="busy" class="energy-empty">{{ requested.length ? '正在读取历史数据…' : '正在读取测点目录' }}</p>
        <p v-else-if="selectedFailed" class="energy-empty">该回路历史读取失败，请刷新重试</p>
        <div v-else class="energy-empty"><BarChart3 :size="24" aria-hidden="true" />该回路暂无可用历史</div>
        <footer v-if="inspected" class="energy-chart-footer" aria-live="polite">
          <div><span>{{ timeText(inspected.start) }} 至 {{ timeText(inspected.end) }}</span><strong>{{ inspected.energy === null ? '缺测' : numberText(inspected.energy) + ' kWh' }}</strong></div>
          <span>覆盖 {{ coverageText(inspected.coverage) }}</span>
          <span>平均负荷 {{ numberText(inspected.average) }} kW</span>
          <span v-if="inspected.peak">峰值 {{ numberText(inspected.peak.value) }} kW · {{ timeText(inspected.peak.time) }}</span>
          <a v-if="canOpen('history')" class="energy-link" :href="intervalTrend(selected.id, hours, inspected, inspected.peak?.time)">查看此时段</a>
          <a v-if="canOpen('reports')" class="energy-link" :href="filterHref('reports',hours,selected.id, Math.round((inspected.start + inspected.end) / 2))">运行报表</a>
        </footer>
      </section>

      <div class="energy-sidebar">
        <EnergyBranchMix v-if="branches.length" :mix="ranking" :active="selected.id" period="全时段" :interval="inspected && detailTime(inspected.start)" :single="single && !!inspected"
          @scope="single = $event" @select="updateRouteQuery({ point: $event })" />
        <section v-if="buckets.length" class="business-surface energy-card energy-detail-card" aria-labelledby="energy-details-title">
          <header class="energy-panel-head"><h2 id="energy-details-title">时段明细</h2><span>{{ hours === 24 ? '按小时' : '按日' }}</span></header>
          <div ref="detailScroll" class="energy-detail-scroll">
            <table class="energy-detail-table">
              <thead><tr><th scope="col">时段起点</th><th scope="col">{{ metrics[metric].label }} {{ unit }}</th><th scope="col">{{ metric === 'coverage' ? '电量 kWh' : '覆盖率' }}</th></tr></thead>
              <tbody>
                <tr v-for="bucket in recentBuckets" :key="bucket.start" :class="{ 'energy-detail-selected': inspected?.start === bucket.start }" @click="selectBucket(bucket)">
                  <th scope="row"><button class="energy-detail-button" type="button" :aria-pressed="inspected?.start === bucket.start"><time :datetime="new Date(bucket.start).toISOString()">{{ detailTime(bucket.start) }}</time></button></th>
                  <td>{{ measure(bucket) == null ? '缺测' : metric === 'coverage' ? coverageText(bucket.coverage) : numberText(measure(bucket)) }}</td>
                  <td>{{ metric === 'coverage' ? numberText(bucket.energy) : coverageText(bucket.coverage) }}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </section>
      </div>
    </div>

  </main>
</template>

<style scoped src="./energy.css"></style>

<style scoped>
@property --energy-zero-line {
  syntax: '<percentage>';
  inherits: true;
  initial-value: 0%;
}
@property --energy-bar-value {
  syntax: '<percentage>';
  inherits: false;
  initial-value: 0%;
}
.energy-plot { --energy-transition: 410ms var(--data-change-easing, cubic-bezier(.22, .68, .25, 1)); }
.plot-tick.baseline, .energy-bar.missing { bottom: var(--energy-zero-line); }
.energy-bar:not(.missing) {
  bottom: calc(var(--energy-zero-line) + min(0%, var(--energy-bar-value)));
  height: max(var(--energy-bar-value), calc(0% - var(--energy-bar-value)));
  min-height: 0;
  transform-origin: center bottom;
}
.energy-bar:not(.missing).is-negative { transform-origin: center top; }
.energy-bar:not(.missing).is-zero { min-height: 2px; }
@media screen and (prefers-reduced-motion: no-preference) {
  .energy-plot { transition: --energy-zero-line var(--energy-transition); }
  .plot-tick:not(.baseline) { transition: bottom var(--energy-transition); }
  .energy-bar:not(.missing) { transition: --energy-bar-value var(--energy-transition); }

}
.energy-sidebar { display: flex; flex-direction: column; gap: var(--business-section-gap); min-width: 0; }
.chart-meta { flex-wrap: wrap; justify-content: flex-start; gap: 4px 12px; }
.chart-legend { margin-left: auto; }
.jump { border: 0; background: transparent; min-height: 24px; padding: 0; }
.jump.gap { color: var(--energy-warning); }
.energy-grid .energy-sidebar .energy-detail-card { min-height: 164px; }
.energy-chart-footer .energy-link + .energy-link { margin-left: 8px; }
@media screen {
  .energy-sidebar { align-self: stretch; min-height: 0; }
  .energy-detail-card { display: flex; flex-direction: column; flex: 1; min-height: 0; }
  .energy-detail-scroll { flex: 1; min-height: 0; overflow: auto; contain: size; }
  .energy-detail-table { width: 100%; border-spacing: 0; text-align: right; font-variant-numeric: tabular-nums; }
  .energy-detail-table :is(th, td) { padding: 6px 12px; border-bottom: 1px solid var(--energy-rule); white-space: nowrap; }
  .energy-detail-table th:first-child { text-align: left; }
  .energy-detail-table thead th { position: sticky; top: 0; z-index: 1; color: var(--energy-soft); background: var(--energy-row); font-size: 12px; font-weight: 600; }
  .energy-detail-table tbody tr { cursor: pointer; }
  .energy-detail-table tbody td:last-child { color: var(--energy-soft); }
  .energy-detail-selected { background: var(--energy-hover); }
  .energy-detail-table tbody tr:not(.energy-detail-selected):hover { background: var(--theme-surface-muted); }
  .energy-detail-button { display: block; width: 100%; padding: 1px 0; border: 0; background: transparent; color: var(--energy-accent); text-align: left; }
}
</style>

