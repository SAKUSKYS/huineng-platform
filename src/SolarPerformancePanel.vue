<script setup lang="ts">
import './solar-analysis-extra.css'
import { computed } from 'vue'
import { Download } from 'lucide-vue-next'
import CompareChart from './CompareChart.vue'
import type { DemoLocation } from './demoWeather'
import { downloadReportCsv, HOUR, type Span } from './energy'
import { DAY, siteDateTime } from './energyCalendar'
import { demoSolarBuckets, solarTime, solarTimezone, solarValue, type SolarPeriod } from './solarEnergy'
import { inverterSolarComparison, matchedSolarWindows, relativeSolarChange, summarizeSolarPerformance } from './solarPerformance'

const props = defineProps<{ period: SolarPeriod; window: Span; location: DemoLocation; siteName: string; inverterId?: string; inverterName?: string }>()
const performance = computed(() => summarizeSolarPerformance(props.window, props.location, props.inverterId))
const match = computed(() => matchedSolarWindows(props.period, props.window))
const current = computed(() => demoSolarBuckets(props.period, match.value.current, props.inverterId, props.location))
const prior = computed(() => demoSolarBuckets(props.period, match.value.previous, props.inverterId, props.location))
const compareHours = computed(() => Math.max(1, (match.value.current.end - match.value.current.start) / HOUR))
const interval = computed(() => props.period === 'day' ? HOUR : props.period === 'month' ? DAY : 31 * DAY)
const selectedScope = computed(() => props.inverterName ?? '全站')
const currentTotal = computed(() => current.value.reduce((sum, row) => sum + row.generated, 0))
const priorTotal = computed(() => prior.value.reduce((sum, row) => sum + row.generated, 0))
const change = computed(() => relativeSolarChange(currentTotal.value, priorTotal.value))
const comparable = computed(() => current.value.length > 0 && prior.value.length > 0)
const inverterRows = computed(() => props.inverterId ? [] : inverterSolarComparison(props.window, props.location))
const series = computed(() => ({ current: current.value.map(row => ({ time: row.start, value: row.generated })),
  previous: prior.value.map(row => ({ time: row.start - match.value.previous.start + match.value.current.start, value: row.generated })) }))
const chart = computed(() => [{ id: 'current', name: '本期', color: 'var(--theme-chart-primary)', dash: '', samples: series.value.current },
  { id: 'previous', name: '上期等时段', color: 'var(--theme-chart-3)', dash: '5 4', samples: series.value.previous }])
const values = computed(() => {
  const data = performance.value
  if (!data) return []
  return [
    { label: '直流装机', value: data.installedKwp, unit: 'kWp' }, { label: '交流额定', value: data.ratedKw, unit: 'kW' },
    { label: '单位装机发电', value: data.yield, unit: 'kWh/kWp' }, { label: '等效满发时长', value: data.ratedHours, unit: 'h' },
    { label: '容量因子', value: data.capacityFactor, unit: '%' }, { label: '光伏就地利用率', value: data.selfUse, unit: '%' },
    { label: '上网比例', value: data.exportShare, unit: '%' },
    ...(!props.inverterId ? [{ label: '直接供负荷占比', value: data.directCoverage, unit: '%' }] : []),
    { label: '水平累计辐照量', value: data.horizontalIrradiation, unit: 'kWh/m²' }, { label: '阵面累计辐照量', value: data.irradiation, unit: 'kWh/m²' },
    { label: '估算性能比', value: data.performanceRatio, unit: '%' }, { label: '出力时长', value: data.productionHours, unit: 'h' },
  ]
})
const signedPercent = (value: number | null) => value === null ? '—' : `${value > 0 ? '+' : ''}${solarValue(value, '%')}`
const range = (window: Span) => `${siteDateTime(window.start)} – ${siteDateTime(window.end)}`

function exportPerformance() {
  if (!performance.value) return
  const row = (section: string, window: Span, metric: string, value: number | string | null, unit = '', scope = selectedScope.value) =>
    [section, props.siteName, scope, '历史测算', siteDateTime(window.start), siteDateTime(window.end), metric,
      typeof value === 'number' ? Number(value.toFixed(3)) : value ?? '', unit]
  downloadReportCsv([
    ['类别', '站点', '设备范围', '数据来源', '起始时间（北京时间）', '截止时间（北京时间）', '指标', '数值', '单位'],
    ...values.value.map(value => row('绩效汇总', props.window, value.label, value.value, value.unit)),
    row('绩效汇总', props.window, '峰值功率', performance.value.peak, 'kW'),
    row('绩效汇总', props.window, '峰值时刻', performance.value.peakAt === null ? '' : siteDateTime(performance.value.peakAt)),
    ...current.value.map(bucket => row('本期等时段', bucket, '发电量', bucket.generated, 'kWh')),
    ...prior.value.map(bucket => row('上期等时段', bucket, '发电量', bucket.generated, 'kWh')),
    row('等时段比较', match.value.current, '较上期变化', change.value, '%'),
    ...inverterRows.value.flatMap(inverter => [row('逆变器对比', props.window, '发电量', inverter.generated, 'kWh', inverter.name),
      row('逆变器对比', props.window, '单位装机发电', inverter.yield, 'kWh/kWp', inverter.name),
      row('逆变器对比', props.window, '峰值利用率', inverter.utilization, '%', inverter.name)]),
  ], `光伏发电绩效-${siteDateTime(props.window.start).slice(0, 10)}.csv`)
}
</script>

<template>
  <div v-if="performance" class="solar-analysis-extra solar-performance-layout">
    <section class="solar-surface solar-extra-section" aria-labelledby="solar-performance-title">
      <header class="solar-card-head"><div class="solar-extra-meta"><h2 id="solar-performance-title">发电绩效</h2>
        <span>{{ selectedScope }} · 历史测算 · {{ range(window) }}（北京时间）</span></div>
        <button type="button" class="button outline" @click="exportPerformance"><Download :size="15" aria-hidden="true" />导出绩效 CSV</button>
      </header>
      <dl class="solar-field-table solar-performance-values">
        <div v-for="item in values" :key="item.label"><dt>{{ item.label }}</dt><dd>{{ solarValue(item.value, item.unit) }}</dd></div>
        <div><dt>峰值功率与时刻</dt><dd>{{ solarValue(performance.peak, 'kW') }}<span v-if="performance.peakAt !== null"> · {{ solarTime(performance.peakAt) }}</span></dd></div>
      </dl>
      <p class="solar-extra-note">就地利用含光伏充电。容量因子按交流额定及实际时长。出力时长按 15 分钟采样估算。</p>
    </section>

    <section v-if="comparable" class="solar-surface solar-extra-section solar-plot" aria-labelledby="solar-period-comparison">
      <header class="solar-card-head"><div class="solar-extra-meta"><h2 id="solar-period-comparison">上期等时段对比</h2><span>按已过时长对齐 · {{ selectedScope }}</span></div></header>
      <div class="solar-extra-compare" data-solar-comparison>
        <dl><div><dt>本期</dt><dd>{{ solarValue(currentTotal, 'kWh') }}</dd></div><div><dt>上期</dt><dd>{{ solarValue(priorTotal, 'kWh') }}</dd></div>
          <div><dt>较上期</dt><dd>{{ signedPercent(change) }}</dd></div></dl>
        <span v-if="change === null" class="solar-source">上期发电量为零</span>
      </div>
      <p class="solar-extra-note">本期 {{ range(match.current) }} · 上期 {{ range(match.previous) }} · 北京时间</p>
      <div class="solar-chart-legend solar-extra-legend" aria-hidden="true">
        <span style="--solar-series-color: var(--theme-chart-primary)"><i></i>本期</span>
        <span style="--solar-series-color: var(--theme-chart-3)"><i class="dashed"></i>上期等时段</span>
      </div>
      <CompareChart :series="chart" :hours="compareHours" :window="match.current" :sample-interval="interval" :time-zone="solarTimezone"
        label="历史测算发电量对比" unit="kWh" empty="当前窗口没有可比较的发电量" zero-floor />
    </section>

    <section v-if="inverterRows.length" class="solar-surface solar-extra-section solar-extra-full" aria-labelledby="solar-inverter-comparison">
      <header class="solar-card-head"><div class="solar-extra-meta"><h2 id="solar-inverter-comparison">逆变器发电对比</h2><span>历史测算 · 交流功率按额定容量分配</span></div></header>
      <div class="solar-table-scroll solar-extra-table" role="region" aria-label="逆变器发电对比表" tabindex="0">
        <table class="solar-table"><thead><tr><th scope="col">逆变器</th><th scope="col">直流装机 (kWp)</th><th scope="col">发电量 (kWh)</th>
          <th scope="col">单位装机 (kWh/kWp)</th><th scope="col">峰值功率 (kW)</th><th scope="col">峰值利用率</th></tr></thead>
          <tbody><tr v-for="item in inverterRows" :key="item.id"><th scope="row">{{ item.name }}</th><td>{{ solarValue(item.dcKwp) }}</td>
            <td>{{ solarValue(item.generated) }}</td><td>{{ solarValue(item.yield) }}</td><td>{{ solarValue(item.peak) }}</td><td>{{ solarValue(item.utilization, '%') }}</td></tr></tbody>
        </table>
      </div>
    </section>
  </div>
</template>
