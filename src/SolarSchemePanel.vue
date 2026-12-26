<script setup lang="ts">
import './solar-analysis-extra.css'
import { computed, ref } from 'vue'
import { Download } from 'lucide-vue-next'
import CompareChart from './CompareChart.vue'
import type { DemoLocation } from './demoWeather'
import { downloadReportCsv, HOUR, type Span } from './energy'
import { DAY, siteDateTime } from './energyCalendar'
import { solarTimezone, solarValue, type SolarPeriod } from './solarEnergy'
import { baselineSolarScheme, percent, relativeSolarChange, solarSchemeBuckets, solarSchemeLimits,
  validateSolarScheme, type SolarScheme } from './solarPerformance'

const props = defineProps<{ period: SolarPeriod; window: Span; location: DemoLocation; siteName: string; initial?: SolarScheme }>()
const fields = [
  { id: 'installedKwp', label: '直流装机', unit: 'kWp', step: '.1' }, { id: 'ratedKw', label: '交流额定', unit: 'kW', step: '.1' },
  { id: 'lossPercent', label: '系统损耗', unit: '%', step: '.1' }, { id: 'tilt', label: '倾角', unit: '°', step: '.1' },
  { id: 'azimuth', label: '方位角', unit: '°', step: '.1' },
] as const
const draft = ref<Record<keyof SolarScheme, string | number>>({ ...(props.initial ?? baselineSolarScheme) })
const applied = ref({ ...(props.initial ?? baselineSolarScheme) })
const error = ref('')
const normalized = computed(() => validateSolarScheme(draft.value))
const dirty = computed(() => !normalized.value || fields.some(({ id }) => normalized.value?.[id] !== applied.value[id]))
const rows = computed(() => solarSchemeBuckets(props.period, props.window, props.location, applied.value))
const interval = computed(() => props.period === 'day' ? HOUR : props.period === 'month' ? DAY : 31 * DAY)
const hours = computed(() => Math.max(1, (props.window.end - props.window.start) / HOUR))
const totals = computed(() => rows.value.reduce((sum, row) => ({ baseline: sum.baseline + row.baseline,
  estimate: sum.estimate + row.estimate, poa: sum.poa + row.poa, clipping: sum.clipping + row.clipping, peak: Math.max(sum.peak, row.peak) }),
{ baseline: 0, estimate: 0, poa: 0, clipping: 0, peak: 0 }))
const change = computed(() => relativeSolarChange(totals.value.estimate, totals.value.baseline))
const uncapped = computed(() => totals.value.estimate + totals.value.clipping)
const headline = computed(() => [
  ['基准方案发电量', totals.value.baseline, 'kWh'], ['方案估算发电量', totals.value.estimate, 'kWh'],
  ['估算发电量差', totals.value.estimate - totals.value.baseline, 'kWh'], ['估算变化率', change.value, '%'],
] as const)
const readings = computed(() => [
  ['方案峰值功率', totals.value.peak, 'kW'], ['阵面累计辐照量', totals.value.poa, 'kWh/m²'],
  ['限幅损失', totals.value.clipping, 'kWh'], ['限幅损失占比', percent(totals.value.clipping, uncapped.value), '%'],
  ['估算单位装机发电', totals.value.estimate / applied.value.installedKwp, 'kWh/kWp'],
  ['直流／交流容量比', applied.value.installedKwp / applied.value.ratedKw, ''],
] as const)
const series = computed(() => [{ id: 'baseline', name: '基准方案', color: 'var(--theme-chart-3)', dash: '5 4',
  samples: rows.value.map(row => ({ time: row.start, value: row.baseline })) },
{ id: 'estimate', name: '方案估算', color: 'var(--theme-chart-primary)', dash: '',
  samples: rows.value.map(row => ({ time: row.start, value: row.estimate })) }])

function apply() {
  if (!normalized.value) { error.value = '请填写有效的容量、损耗和角度。'; return }
  error.value = ''
  applied.value = normalized.value
}

function reset() {
  draft.value = { ...baselineSolarScheme }
  apply()
}

function exportScheme() {
  if (!rows.value.length || dirty.value) return
  const value = (input: number) => Number(input.toFixed(3))
  downloadReportCsv([['站点', '估算口径', '起始时间（北京时间）', '截止时间（北京时间）', '直流装机(kWp)', '交流额定(kW)', '系统损耗(%)',
    '倾角(°)', '方位角(°，北起顺时针)', '基准方案发电量(kWh)', '方案发电量(kWh)', '估算发电量差(kWh)', '方案阵面辐照量(kWh/m²)', '峰值功率(kW)', '限幅损失(kWh)'],
  ...rows.value.map(row => [props.siteName, '历史辐照估算 · 方案估算', siteDateTime(row.start), siteDateTime(row.end),
    applied.value.installedKwp, applied.value.ratedKw, applied.value.lossPercent, applied.value.tilt, applied.value.azimuth,
    ...[row.baseline, row.estimate, row.estimate - row.baseline, row.poa, row.peak, row.clipping].map(value)]),
  ], `光伏方案测算-${siteDateTime(props.window.start).slice(0, 10)}.csv`)
}
</script>

<template>
  <div class="solar-analysis-extra solar-scheme-layout">
    <section class="solar-surface solar-extra-section" aria-labelledby="solar-scheme-title">
      <header class="solar-card-head"><div class="solar-extra-meta"><h2 id="solar-scheme-title">方案测算</h2>
        <span>全站 · 历史辐照估算 · {{ siteDateTime(window.start) }} – {{ siteDateTime(window.end) }}（北京时间）</span></div>
        <button type="button" class="button outline" :disabled="!rows.length || dirty" @click="exportScheme"><Download :size="15" aria-hidden="true" />导出测算 CSV</button>
      </header>
      <form class="solar-scheme-form" @submit.prevent="apply" @input="error = ''">
        <div class="solar-scheme-fields">
          <label v-for="field in fields" :key="field.id"><span>{{ field.label }} ({{ field.unit }})</span>
            <input v-model="draft[field.id]" :aria-label="`${field.label}（${field.unit}）`" type="number" required :min="solarSchemeLimits[field.id].min"
              :max="solarSchemeLimits[field.id].max" :step="field.step" />
          </label>
        </div>
        <div class="solar-scheme-actions"><button type="button" class="button outline" @click="reset">恢复原方案</button>
          <button type="submit" class="button primary" :disabled="!dirty">计算方案</button></div>
        <p v-if="error" class="solar-stat-error" role="alert">{{ error }}</p>
        <p v-else class="solar-source">方位以正北为 0°，顺时针。系统损耗后按交流额定功率限幅。<span v-if="dirty" role="status"> 参数已修改，计算后可导出。</span></p>
      </form>
      <dl class="solar-metrics" aria-label="方案估算指标">
        <div v-for="[label, value, unit] in headline" :key="label"><dt>{{ label }}</dt><dd><strong>{{ solarValue(value) }}</strong><small>{{ unit }}</small></dd></div>
      </dl>
      <dl class="solar-field-table solar-scheme-readings">
        <div v-for="[label, value, unit] in readings" :key="label"><dt>{{ label }}</dt><dd>{{ solarValue(value, unit) }}</dd></div>
      </dl>
      <p v-if="change === null" class="solar-extra-note">基准方案发电量为零，增幅留空。</p>
    </section>

    <section class="solar-surface solar-extra-section solar-plot" aria-labelledby="solar-scheme-chart-title">
      <header class="solar-card-head"><div class="solar-extra-meta"><h2 id="solar-scheme-chart-title">发电量对比</h2><span>基准方案与方案估算</span></div></header>
      <div class="solar-chart-legend solar-extra-legend" aria-hidden="true">
        <span style="--solar-series-color: var(--theme-chart-3)"><i class="dashed"></i>基准方案</span>
        <span style="--solar-series-color: var(--theme-chart-primary)"><i></i>方案估算</span>
      </div>
      <CompareChart :series="series" :hours="hours" :window="window" :sample-interval="interval" :time-zone="solarTimezone"
        label="基准方案与测算方案发电量" unit="kWh" empty="当前时段没有方案样本" zero-floor />
    </section>

    <section class="solar-surface solar-extra-section solar-extra-full" aria-labelledby="solar-scheme-data">
      <header class="solar-card-head"><h2 id="solar-scheme-data">测算明细</h2></header>
      <div class="solar-table-scroll solar-extra-table" role="region" aria-label="方案测算明细" tabindex="0">
        <table class="solar-table"><thead><tr><th scope="col">时段（北京时间）</th><th scope="col">基准方案 (kWh)</th><th scope="col">估算 (kWh)</th>
          <th scope="col">阵面辐照量 (kWh/m²)</th><th scope="col">峰值 (kW)</th><th scope="col">限幅损失 (kWh)</th></tr></thead>
          <tbody><tr v-for="row in rows" :key="row.start"><th scope="row">{{ row.label }}</th><td>{{ solarValue(row.baseline) }}</td>
            <td>{{ solarValue(row.estimate) }}</td><td>{{ solarValue(row.poa) }}</td><td>{{ solarValue(row.peak) }}</td><td>{{ solarValue(row.clipping) }}</td></tr></tbody>
        </table>
      </div>
    </section>
  </div>
</template>
