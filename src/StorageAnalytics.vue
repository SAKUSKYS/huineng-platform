<script setup lang="ts">
import { computed, ref } from 'vue'
import ReportPdfButton from './ReportPdfButton.vue'
import StorageReturnCharts from './StorageReturnCharts.vue'
import StoragePayback from './StoragePayback.vue'
import { returnMetrics, tariffFigures } from './storageReturns'
import { coverageText, HOUR, type Span } from './energy'
import { DAY, siteDate, siteDateTime } from './energyCalendar'
import { updateRouteQuery } from './navigation'
import type { StorageOptions } from './storagePreferences'
import { midnight, number, reference, summarize, type segments, type stationTariff } from './storageOperations'

const props = defineProps<{ options?: StorageOptions; cycles: boolean; tariff: ReturnType<typeof stationTariff>; period: Span; hours: number;
  intervals: ReturnType<typeof segments>; pending: boolean; simulation: boolean }>()
const totals = computed(() => summarize(props.intervals, props.period, props.tariff.plan))
const byTariff = computed(() => tariffFigures(totals.value))
const showTable = ref(false)
const summaryRows = [returnMetrics[0], returnMetrics[2], returnMetrics[1], returnMetrics[3],
  { id: 'net', label: '价差收益', unit: '元' }] as const
const capacity = ref<number | undefined>(props.options?.capacity ?? (props.simulation ? reference.capacity : undefined))
const efficiency = ref<number | undefined>(props.options?.efficiency ?? (props.simulation ? reference.efficiency : undefined))
const equivalent = (discharge: number) => capacity.value && efficiency.value && capacity.value > 0 && efficiency.value > 0 && efficiency.value <= 100
  ? number(discharge / capacity.value * 100 / efficiency.value, 3) : '—'
const rows = computed(() => {
  const out = []
  const step = props.hours === 24 ? HOUR : DAY
  const beginning = props.hours === 24 ? Math.floor(props.period.start / HOUR) * HOUR : midnight(props.period.start)
  for (let at = beginning; at < props.period.end; at += step) {
    const start = Math.max(props.period.start, at)
    const end = Math.min(props.period.end, at + step)
    const label = props.hours === 24 ? siteDateTime(start).slice(5) : siteDate(start)
    out.push({ label, start, end, ...summarize(props.intervals, { start, end }, props.tariff.plan) })
  }
  return out
})
const peak = computed(() => Math.max(.001, ...rows.value.flatMap(row => [row.charge, row.discharge])))
const selected = ref<number>()
const current = computed(() => rows.value.find(row => row.start === selected.value) ?? rows.value.at(-1))
const report = computed(() => {
  const header = ['开始时间（北京）','结束时间（北京）','覆盖率','充入 kWh','放出 kWh', ...(props.cycles ? ['等效循环'] : ['充电成本（元）','放电价值（元）','价差收益（元）'])]
  const detail = rows.value.map(row => [siteDateTime(row.start,true),siteDateTime(row.end,true),coverageText(row.coverage),
    ...(row.duration ? [row.charge.toFixed(3), row.discharge.toFixed(3), ...(props.cycles ? [equivalent(row.discharge)] :
      [row.expense.toFixed(2),row.income.toFixed(2),row.net.toFixed(2)])] : [])])
  return {
    title: props.cycles ? '储能等效循环分析' : '储能峰谷收益估算',
    subtitle: [props.simulation ? '网关生成' : '设备上报', siteDateTime(props.period.start, true) + ' 至 ' +
      siteDateTime(props.period.end, true), '北京时间', props.cycles ? '额定容量 ' + number(capacity.value) + ' kWh，放电效率 ' +
      number(efficiency.value) + '%' : props.tariff.label].join('   /   '),
    filename: '储能' + (props.simulation ? '网关生成' : '上报') + (props.cycles ? '循环估算' : '收益估算') + '-' + siteDate(props.period.end),
    metrics: [
      { label: '充入 (kWh)', value: number(totals.value.charge, 2) },
      { label: '放出 (kWh)', value: number(totals.value.discharge, 2) },
      { label: '时长覆盖率', value: coverageText(totals.value.coverage) },
      props.cycles ? { label: '等效循环 (次)', value: equivalent(totals.value.discharge) } : { label: '价差收益 (元)', value: number(totals.value.net, 2) },
    ],
    columns: header, rows: detail,
    note: '按有效采样间隔内的起始功率积分，断档不计。' + (props.cycles ? '等效循环按放电量除以放电效率与额定容量估算。'
      : '按充电购电、放电抵扣购电估算，不含期末存电价值、需量及设备成本。'),
  }
})
function download() {
  const { columns: header, rows: detail } = report.value
  const url = URL.createObjectURL(new Blob(['\uFEFF', [header, ...detail].map(row => row.join(',')).join('\r\n')], { type: 'text/csv;charset=utf-8' }))
  const anchor = document.createElement('a')
  anchor.download = report.value.filename + '.csv'
  anchor.href = url
  anchor.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
</script>

<template>
  <section class="business-surface microgrid-panel">
    <header class="microgrid-panel-header">
      <h2>{{ cycles ? '等效循环' : '峰谷收益估算' }}</h2>
      <div class="business-segments" role="group" aria-label="分析周期">
        <button v-for="h in [24,168]" :key="h" type="button" :aria-pressed="hours === h" @click="updateRouteQuery({hours:h})">{{ h === 24 ? '近 24 小时' : '近 7 天' }}</button>
      </div>
    </header>
    <p v-if="!totals.duration" class="microgrid-empty">{{ pending ? '读取储能历史…' : '暂无可计算的连续充放电记录。' }}</p>
    <template v-else-if="cycles">
      <div class="microgrid-dispatch-form">
        <label>额定容量 (kWh)<input type="number" v-model.number="capacity" min="0" step="any" /></label>
        <label>放电效率 (%)<input type="number" v-model.number="efficiency" min="0" max="100" step="any" /></label>
        <span class="microgrid-source">{{ options ? '本机储能设置' : simulation ? '网关模型参数' : '需要现场参数' }}</span>
      </div>
      <dl class="microgrid-stat-line ess-outcome">
        <div><dt>等效循环 (次)</dt><dd>{{ equivalent(totals.discharge) }}</dd></div>
        <div><dt>充入 / 放出 (kWh)</dt><dd>{{ number(totals.charge) }} / {{ number(totals.discharge) }}</dd></div>
        <div><dt>时长覆盖率</dt><dd>{{ coverageText(totals.coverage) }}</dd></div>
      </dl>
      <div class="ess-caption"><b>充放电量 · kWh</b><span class="ess-input">充入</span><span class="ess-output">放出</span>
        <span v-if="current">{{ current.label }}　{{ current.duration ? number(current.charge,2) + ' / ' + number(current.discharge,2) : '无记录' }}</span>
      </div>
      <div class="ess-bars" aria-label="分时充放电量">
        <button type="button" v-for="row in rows" :key="row.start" :aria-pressed="row === current" :aria-label="row.label"
          @click="selected = row.start" @mouseenter="selected = row.start" @focus="selected = row.start">
          <i :style="{ height: row.charge / peak * 100 + '%' }"></i>
          <i :style="{ height: row.discharge / peak * 100 + '%' }"></i>
        </button>
      </div>
      <div class="ess-ticks"><span>{{ siteDateTime(period.start) }}</span><span>{{ siteDateTime(period.end) }}</span></div>
      <p class="microgrid-chart-meta">等效循环 = 放电量 ÷ 放电效率 ÷ 额定容量</p>
    </template>
    <template v-else>
      <div class="microgrid-table-scroll">
        <table class="microgrid-table return-summary" aria-label="分时电价拆分">
          <thead><tr><th>分时汇总</th><th>总</th><th v-for="item in byTariff" :key="item.kind">{{ item.kind }} <small>{{ item.rate }} 元/kWh</small></th></tr></thead>
          <tbody><tr v-for="metric in summaryRows" :key="metric.id">
            <th scope="row">{{ metric.label }} <small>{{ metric.unit }}</small></th>
            <td>{{ number(totals[metric.id],2) }}</td>
            <td v-for="item in byTariff" :key="item.kind">{{ item.duration ? number(item[metric.id],2) : '—' }}</td>
          </tr></tbody>
        </table>
      </div>
      <div class="ess-billing">
        <span>北京时间 {{ siteDateTime(period.start).slice(5) }} 至 {{ siteDateTime(period.end).slice(5) }} · 覆盖 {{ coverageText(totals.coverage) }}</span>
        <details>
          <summary>分时时段与计算口径</summary>
          <div class="ess-price-bands"><span v-for="band in tariff.plan.bands" :key="band.start">{{ band.kind }} {{ band.start }}–{{ band.end }}</span></div>
          <p>按区间起始功率积分，断档不计。充电按购电计费，放电按抵扣购电估算。</p>
          <p>不含上网差异、期末存电价值、需量及设备成本。</p>
        </details>
      </div>
    </template>
  </section>
  <section v-if="totals.duration" class="business-surface microgrid-panel">
    <header class="microgrid-panel-header"><h2>时段明细</h2><div class="microgrid-tools">
      <div v-if="!cycles" class="business-segments" role="group" aria-label="明细视图">
        <button type="button" :aria-pressed="!showTable" @click="showTable = false">图表</button>
        <button type="button" :aria-pressed="showTable" @click="showTable = true">表格</button>
      </div>
      <ReportPdfButton class="microgrid-link" :report="report" :disabled="pending" />
      <button class="microgrid-link" type="button" @click="download">导出 CSV</button>
    </div></header>
    <div v-if="!cycles" v-show="!showTable" role="region" aria-label="收益分析明细">
      <StorageReturnCharts :rows="rows" :hourly="hours === 24" />
    </div>
    <div v-if="cycles || showTable" class="microgrid-table-scroll microgrid-history-table" tabindex="0" role="region" :aria-label="cycles ? '循环分析明细' : '收益分析明细'">
      <table class="microgrid-table"><thead><tr><th>时段起点</th><th>覆盖率</th><th>充入 (kWh)</th><th>放出 (kWh)</th>
        <template v-if="!cycles"><th>充电成本 (元)</th><th>放电价值 (元)</th></template><th>{{ cycles ? '等效循环 (次)' : '价差收益 (元)' }}</th></tr></thead>
        <tbody><tr v-for="row in [...rows].reverse()" :key="row.start">
          <th>{{ row.label }}</th><td>{{ coverageText(row.coverage) }}</td><td>{{ row.duration ? number(row.charge,2) : '—' }}</td>
          <td>{{ row.duration ? number(row.discharge,2) : '—' }}</td>
          <template v-if="!cycles"><td>{{ row.duration ? number(row.expense,2) : '—' }}</td><td>{{ row.duration ? number(row.income,2) : '—' }}</td></template>
          <td>{{ row.duration ? (cycles ? equivalent(row.discharge) : number(row.net,2)) : '—' }}</td>
        </tr></tbody>
      </table>
    </div>
  </section>
  <StoragePayback v-if="!cycles" :totals="totals" :rows="rows" :hours="hours" :period="period" :tariff="tariff.label" :pending="pending" />
</template>

<style scoped>
.ess-billing { display: flex; align-items: start; flex-wrap: wrap; justify-content: space-between; gap: 8px; padding: 12px 16px; font-size: 13px; color: var(--theme-text-muted); }
.ess-billing summary { color: var(--theme-link); cursor: pointer; }
.ess-price-bands { display: flex; flex-wrap: wrap; gap: 8px 16px; margin-top: 12px; color: var(--theme-text); }
.ess-billing p { margin: 8px 0 0; }
.microgrid-table.return-summary { min-width: 0; font-variant-numeric: tabular-nums; }
.microgrid-table.return-summary :is(th,td) { padding: 5px 16px; text-align: right; }
.microgrid-table.return-summary th:first-child { text-align: left; }
.return-summary small { color: var(--theme-text-muted); font-weight: 400; font-size: 11px; }
.microgrid-table.return-summary tbody th small { display: inline; margin-left: 4px; }
.return-summary td:nth-child(2) { color: var(--theme-text); font-weight: 620; }
.return-summary tbody tr:last-child > * { font-weight: 650; background: var(--theme-surface-muted); }
.return-summary tbody tr:last-child td:nth-child(2) { color: var(--theme-link); font-size: 17px; }
@container storage (max-width: 600px) {
  .microgrid-table.return-summary :is(th,td) { font-size: 12px; padding: 5px 4px; }
  .return-summary thead small { display: block; font-size: 10px; }
  .microgrid-table.return-summary tbody th small { display: block; margin-left: 0; }
}
</style>
