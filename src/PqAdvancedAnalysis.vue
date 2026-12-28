<script setup lang="ts">
import { vRowSelection } from './rowSelection'
import { sourceBadge } from './readingEvidence'
import './pq-reports.css'
import { computed, ref } from 'vue'
import { Download, Printer } from 'lucide-vue-next'
import CompareChart from './CompareChart.vue'
import { downloadReportCsv } from './energy'
import { powerQualityEvents, powerQualityPhases, type PqPhase, type PqSnapshot } from './powerQuality'
import { pqCoverage, pqHarmonicStatistics, pqReplayAssessment, pqReplayFrames, pqReplayTrend, pqReportNumber, pqReportPeriods,
  pqReportTime, pqReportWindow, pqSampleTimes, pqStationAssessment, pqStationTimes, pqStatistics, pqVoltageCurrentDeviation,
  type PqReportPeriod, type PqSiteReports } from './powerQualityReports'

const props = defineProps<{ kind: 'harmonics' | 'imbalance' | 'assessment'; replay: boolean; frameIndex: number; model: string
  source: string; snapshot: PqSnapshot; stationReads: PqSiteReports; pending: boolean; error: boolean; push?: boolean }>()
const timeZone = 'Asia/Shanghai'
const period = ref<PqReportPeriod>('day')
const quantity = ref<'voltage' | 'current'>('voltage')
const phase = ref<PqPhase>('A')
const maxOrder = ref(25)
const selectedOrder = ref(5)
const title = computed(() => ({ harmonics: '谐波报表', imbalance: '三相不平衡分析', assessment: '周期评估报告' })[props.kind])
const reportWindow = computed(() => pqReportWindow(props.replay, props.frameIndex, props.snapshot.time, period.value, props.push))
const chartHours = computed(() => (pqReportPeriods.find(item => item.id === period.value)?.minutes ?? 60) / 60)
const times = computed(() => {
  if (!reportWindow.value) return []
  return props.push ? pqStationTimes(reportWindow.value, props.stationReads, powerQualityPhases) : pqSampleTimes(reportWindow.value)
})
const haveSiteReadings = computed(() => Object.keys(props.stationReads).length > 0)
const unsupportedHarmonics = computed(() => props.kind === 'harmonics' && !props.replay && !props.push)
const showCharts = computed(() => props.replay || haveSiteReadings.value)
const timeSpan = computed(() => reportWindow.value && pqReportTime(reportWindow.value.start) + ' 至 ' + pqReportTime(reportWindow.value.end))
const phaseNow = computed(() => powerQualityPhases.map(id => ({ id,
  voltage: props.snapshot.phases[id].voltage, current: props.snapshot.phases[id].current })))
const shownOrders = computed(() => maxOrder.value === 50 ? 50 : 25)
const harmonics = computed(() => props.replay && props.kind === 'harmonics' && reportWindow.value
  ? pqHarmonicStatistics(pqReplayFrames(reportWindow.value), quantity.value, phase.value, shownOrders.value) : undefined)
const focusedHarmonic = computed(() => harmonics.value?.rows.find(row => row.order === selectedOrder.value))
const harmonicPeak = computed(() => harmonics.value?.rows.reduce<typeof focusedHarmonic.value>((best, row) =>
  row.max !== null && (!best || best.max === null || row.max > best.max) ? row : best, undefined))
const harmonicSeries = computed(() => focusedHarmonic.value ? [{
  id: 'harmonic-' + focusedHarmonic.value.order, name: `${phase.value} 相 ${focusedHarmonic.value.order} 次谐波`,
  color: 'var(--theme-chart-primary)', dash: '',
  samples: focusedHarmonic.value.series.map((value, i) => ({ time: times.value[i], value })),
}] : [])
const imbalanceSeries = computed(() => {
  const window = reportWindow.value
  if (!window || props.kind === 'assessment') return []
  if (!props.replay) {
    const measured = props.kind === 'harmonics' ? [
      {id:'voltageThd',name:'电压 THD'},{id:'currentThd',name:'电流 THD'},
    ] as const : [
      {id:'voltageUnbalance',name:'电压不平衡度'},{id:'currentUnbalance',name:'电流不平衡度'},
    ] as const
    const series = measured.filter(line => props.stationReads[line.id]).map((line,index) => ({
      ...line, color:index ? 'var(--theme-chart-2)' : 'var(--theme-chart-primary)',dash:index ? '6 4' : '',
      samples:pqStationTimes(window,props.stationReads,[line.id]).map(time => ({time,value:props.stationReads[line.id]?.get(time) ?? null})),
    }))
    if (props.kind === 'harmonics') return series
    return [...series, { id: 'currentDeviation', name: '相电流最大偏差率', color:series.length ? 'var(--theme-warning)' : 'var(--theme-chart-primary)', dash: '',
      samples: times.value.map(time => ({ time, value: pqVoltageCurrentDeviation(props.stationReads.A?.get(time) ?? null,
        props.stationReads.B?.get(time) ?? null, props.stationReads.C?.get(time) ?? null) })) }]
  }
  return [
    { id: 'voltageUnbalance' as const, name: '电压负序/正序', color: 'var(--theme-chart-primary)', dash: '' },
    { id: 'currentUnbalance' as const, name: '电流负序/正序', color: 'var(--theme-chart-2)', dash: '6 4' },
  ].map(line => ({ ...line, samples: pqReplayTrend(window, line.id).map(item => ({ time: item.time, value: item.values.total ?? null })) }))
})
const imbalanceStats = computed(() => imbalanceSeries.value.map(line => ({ id: line.id, name: line.name,
  ...pqStatistics(line.samples.map(sample => sample.value)) })))
const assessment = computed(() => {
  const window = reportWindow.value
  if (!window || props.kind !== 'assessment') return []
  const metrics = props.replay ? pqReplayAssessment(window) : pqStationAssessment(window, props.stationReads)
  return metrics.map(metric => ({ ...metric, ...pqStatistics(metric.values) }))
})
const assessmentEvents = computed(() => {
  const window = reportWindow.value
  return props.replay && window ? powerQualityEvents.filter(event => event.time < window.end + window.step && event.endTime > window.start) : []
})
const canExport = computed(() => props.kind === 'harmonics' && props.replay ? Boolean(harmonics.value?.rows.some(row => row.count > 0))
  : props.kind !== 'assessment' ? imbalanceStats.value.some(row => row.count > 0) : assessment.value.some(row => row.count > 0))

function download() {
  const window = reportWindow.value
  if (!canExport.value || !window) return
  const metadata = [props.source, props.model, pqReportTime(window.start), pqReportTime(window.end), '北京时间', window.step / 60_000]
  const header = ['数据来源', '设备型号', '开始样本', '结束样本', '时区', '样本间隔（分钟）']
  if (props.kind === 'harmonics' && harmonics.value) {
    downloadReportCsv([
      [...header, '指标', '相别', '谐波次数', '单位', '有效点数', '期望点数', '平均', 'P95', '最大'],
      ...harmonics.value.rows.map(row => [...metadata, quantity.value === 'voltage' ? '电压谐波' : '电流谐波',
        phase.value, row.order, '%基波', row.count, window.expected, row.mean, row.p95, row.max]),
      [...metadata, quantity.value === 'voltage' ? '电压 THD' : '电流 THD',
        phase.value, null, '%', harmonics.value.thd.count, window.expected, harmonics.value.thd.mean, harmonics.value.thd.p95, harmonics.value.thd.max],
    ], `电能质量-${props.source}-谐波报表.csv`)
    return
  }
  if (props.kind !== 'assessment') {
    const lines = imbalanceSeries.value.map(item => new Map(item.samples.map(s => [s.time,s.value])))
    const stamps = [...new Set(lines.flatMap(line => [...line.keys()]))].sort((a,b) => a-b)
    downloadReportCsv([
      [...header, '样本时间（北京时间）', '时间戳（毫秒）', ...imbalanceSeries.value.map(item => item.name + '（%）')],
      ...stamps.map(time => [...metadata, pqReportTime(time), time, ...lines.map(line => line.get(time) ?? null)]),
    ], `电能质量-${props.source}-${title.value}.csv`)
    return
  }
  downloadReportCsv([
    [...header, '评估指标', '单位', '采集状态', '有效点数', '期望点数', '最小', '平均', 'P95', '最大'],
    ...assessment.value.map(row => [...metadata, row.name, row.unit, row.available ? '有采样配置' : '未采集',
      row.available ? row.count : null, row.available ? window.expected : null, row.min, row.mean, row.p95, row.max]),
  ], `电能质量-${props.source}-周期评估.csv`)
}

function print() { window.print() }
</script>

<template>
  <section class="pq-advanced" :class="{ 'pq-print-report': kind === 'assessment' }" :aria-label="title">
    <header class="pq-advanced-head">
      <div><h2>{{ title }}</h2><p v-if="model || sourceBadge(source)">{{ [sourceBadge(source), model].filter(Boolean).join(' · ') }}</p></div>
      <div class="pq-advanced-actions">
        <div v-if="reportWindow && !unsupportedHarmonics" class="business-segments" role="group" aria-label="报告统计窗口">
          <button v-for="entry in pqReportPeriods" :key="entry.id" type="button" :aria-pressed="period === entry.id" @click="period = entry.id">
            {{ entry.id === 'day' ? (replay ? '全天回放' : '近 24 小时') : entry.label }}
          </button>
        </div>
        <button type="button" class="pq-control" :disabled="!canExport" @click="download"><Download :size="15" aria-hidden="true" />导出 CSV</button>
        <button v-if="kind === 'assessment'" type="button" class="pq-control" :disabled="!canExport" @click="print">
          <Printer :size="15" aria-hidden="true" />打印报告</button>
      </div>
    </header>
    <p v-if="error" class="pq-advanced-note" role="alert">部分采样通道暂未获取，保留可用数据与缺测标记。</p>
    <p v-if="unsupportedHarmonics" class="pq-advanced-empty" role="status">本站点尚未采集分次谐波和 THD。</p>
    <p v-else-if="!reportWindow || !showCharts" class="pq-advanced-empty" role="status">{{ pending ? '正在读取站点数据…' : '当前没有可用于评估的站点采样。' }}</p>
    <template v-else>
      <p class="pq-advanced-note">{{ timeSpan }} · 北京时间 · {{ reportWindow.step / 60000 }} 分钟{{ push ? '统计间隔' : '采样' }}
        <span v-if="kind === 'assessment'">P95 取有效样本的最近秩 · 仅作数据统计</span>
      </p>
      <template v-if="kind === 'harmonics' && harmonics">
        <div class="pq-advanced-tools">
          <div class="business-segments" role="group" aria-label="谐波报告指标">
            <button type="button" :aria-pressed="quantity === 'voltage'" @click="quantity = 'voltage'">电压谐波</button>
            <button type="button" :aria-pressed="quantity === 'current'" @click="quantity = 'current'">电流谐波</button>
          </div>
          <label class="pq-field"><span>相别</span><select v-model="phase" aria-label="谐波报告相别">
            <option v-for="item in powerQualityPhases" :key="item" :value="item">{{ item }} 相</option>
          </select></label>
          <label class="pq-field"><span>次数范围</span><select v-model.number="maxOrder" aria-label="谐波次数范围"
            @change="selectedOrder = Math.min(selectedOrder, Number(($event.target as HTMLSelectElement).value))">
            <option :value="25">2–25 次</option><option :value="50">2–50 次</option>
          </select></label>
        </div>
        <dl class="pq-advanced-stats">
          <div><dt>{{ phase }} 相 THD 均值</dt><dd>{{ pqReportNumber(harmonics.thd.mean) }}<small v-if="harmonics.thd.mean !== null">%</small></dd></div>
          <div><dt>THD P95</dt><dd>{{ pqReportNumber(harmonics.thd.p95) }}<small v-if="harmonics.thd.p95 !== null">%</small></dd></div>
          <div><dt>有效 THD 覆盖</dt><dd>{{ pqCoverage(harmonics.thd.count, reportWindow.expected) }}</dd></div>
          <div><dt>最大单次谐波</dt><dd>{{ harmonicPeak ? harmonicPeak.order + ' 次 · ' + pqReportNumber(harmonicPeak.max) + '%' : '—' }}</dd></div>
        </dl>
        <div class="pq-advanced-split">
          <div class="pq-advanced-table-scroll pq-advanced-tall" role="region" tabindex="0" aria-label="分次谐波统计">
            <table class="pq-advanced-table">
              <thead><tr><th scope="col">次数</th><th scope="col">均值（%）</th><th scope="col">P95（%）</th><th scope="col">最大（%）</th><th scope="col">有效点数</th></tr></thead>
              <tbody><tr v-row-selection v-for="row in harmonics.rows" :key="row.order" :data-order="row.order">
                <th scope="row"><button type="button" data-row-select class="pq-order-choice" :aria-pressed="selectedOrder === row.order" @click="selectedOrder = row.order">{{ row.order }} 次</button></th>
                <td>{{ pqReportNumber(row.mean) }}</td><td>{{ pqReportNumber(row.p95) }}</td><td>{{ pqReportNumber(row.max) }}</td>
                <td>{{ row.count }} / {{ reportWindow.expected }}</td>
              </tr></tbody>
            </table>
          </div>
          <div class="pq-advanced-graph">
            <h3>{{ phase }} 相 · {{ selectedOrder }} 次谐波趋势</h3>
            <CompareChart class="pq-advanced-plot" :series="harmonicSeries" :hours="chartHours" :window="reportWindow" :time-zone="timeZone"
              :sample-interval="reportWindow.step" label="分次谐波趋势" unit="%" empty="此次数无有效谐波样本" zero-floor />
            <p class="pq-advanced-note">单次谐波以基波为基准。均值及 P95 仅计有效样本，P95 按最近秩取值。</p>
          </div>
        </div>
      </template>

      <template v-else-if="kind === 'imbalance' || kind === 'harmonics'">
        <CompareChart class="pq-advanced-plot pq-advanced-imbalance" :series="imbalanceSeries" :hours="chartHours" :window="reportWindow" :time-zone="timeZone"
          :sample-interval="reportWindow.step" :label="kind === 'imbalance' ? '三相不平衡趋势' : '总谐波畸变率趋势'" unit="%" empty="时段内无有效读数" zero-floor />
        <div class="pq-advanced-legend"><span v-for="line in imbalanceSeries" :key="line.id"><i :style="{ background: line.color }" />{{ line.name }}</span></div>
        <p class="pq-advanced-note">{{ kind==='harmonics' ? '仅总畸变率，未接入分次频谱' :
          replay ? '不平衡度 = 负序幅值 / 正序幅值' : '最大偏差率 = 同刻相电流最大绝对偏差 / 三相均值' }}</p>
        <div class="pq-advanced-table-scroll" role="region" tabindex="0" :aria-label="kind==='harmonics' ? '总谐波畸变率汇总' : '不平衡指标汇总'">
          <table class="pq-advanced-table">
            <thead><tr><th scope="col">指标</th><th scope="col">均值（%）</th><th scope="col">P95（%）</th><th scope="col">峰值（%）</th><th scope="col">有效覆盖</th></tr></thead>
            <tbody><tr v-for="row in imbalanceStats" :key="row.name"><th scope="row">{{ row.name }}</th>
              <td>{{ pqReportNumber(row.mean) }}</td><td>{{ pqReportNumber(row.p95) }}</td><td>{{ pqReportNumber(row.max) }}</td>
              <td>{{ pqCoverage(row.count, reportWindow.expected) }}</td>
            </tr></tbody>
          </table>
        </div>
        <div v-if="kind==='imbalance'" class="pq-advanced-table-scroll pq-advanced-phase" role="region" tabindex="0" aria-label="相量参考读数">
          <table class="pq-advanced-table">
            <thead><tr><th scope="col">{{ push ? '相别' : '同一时刻相别' }}</th><th scope="col">相电压（kV）</th><th scope="col">相电流（A）</th></tr></thead>
            <tbody><tr v-for="item in phaseNow" :key="item.id"><th scope="row">{{ item.id }} 相</th>
              <td>{{ pqReportNumber(item.voltage) }}</td><td>{{ pqReportNumber(item.current) }}</td>
            </tr></tbody>
          </table>
        </div>
      </template>

      <template v-else-if="kind === 'assessment'">
        <dl class="pq-advanced-stats">
          <div><dt>期望样本</dt><dd>{{ reportWindow.expected }}<small>点/指标</small></dd></div>
          <div><dt>有效指标</dt><dd>{{ assessment.filter(item => item.count > 0).length }} / {{ assessment.length }}<small>项指标</small></dd></div>
          <div><dt>期间事件</dt><dd>{{ replay ? assessmentEvents.length : '—' }}<small v-if="replay">项</small></dd></div>
        </dl>
        <div class="pq-advanced-table-scroll" role="region" tabindex="0" aria-label="周期评估统计">
          <table class="pq-advanced-table">
            <thead><tr><th scope="col">指标 / 单位</th><th scope="col">有效覆盖</th><th scope="col">最小</th><th scope="col">均值</th><th scope="col">P95</th><th scope="col">最大</th></tr></thead>
            <tbody><tr v-for="row in assessment" :key="row.id">
              <th scope="row">{{ row.name }} <small>{{ row.unit }}</small></th>
              <td>{{ row.available ? pqCoverage(row.count, reportWindow.expected) : '未采集' }}</td>
              <td>{{ pqReportNumber(row.min) }}</td><td>{{ pqReportNumber(row.mean) }}</td>
              <td>{{ pqReportNumber(row.p95) }}</td><td>{{ pqReportNumber(row.max) }}</td>
            </tr></tbody>
          </table>
        </div>
        <div v-if="assessmentEvents.length" class="pq-advanced-events">
          <h3>期间回放事件</h3>
          <ul><li v-for="event in assessmentEvents" :key="event.id">
            <time :datetime="new Date(event.time).toISOString()">{{ pqReportTime(event.time) }}</time>{{ event.label }}
            <strong>{{ pqReportNumber(event.peak) }} {{ event.unit }}</strong>
          </li></ul>
        </div>
      </template>
    </template>
  </section>
</template>
