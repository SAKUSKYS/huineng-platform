<script setup lang="ts">
import { computed, defineAsyncComponent, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue'
import { Activity, ChevronDown, ChevronLeft, ChevronRight, Download, RotateCw } from 'lucide-vue-next'
import CompareChart from './CompareChart.vue'
import { downloadReportCsv, type Span } from './energy'
import { historyLabel } from './pointDisplay'
import { apiFetch } from './session'
import { trendTime } from './trendReview'

type Sample = { time: number; value: number; breakBefore: boolean }
type Capture = Span & {
  alarmId: string; point: string; unit: string; source: 'ingest' | 'simulation'; gatewayId: string
  triggerAt: number; pointTableVersion: number | null; lastReceivedAt: number | null; generatedAt: number
  state: 'recording' | 'closed' | 'unavailable'; stale: boolean; truncated: boolean; samples: Sample[]
}
const props = defineProps<{ alarmId: string; point: string; triggerAt: number; initialOpen?: boolean }>()
const expanded = ref(!!props.initialOpen)
const AlarmScene = defineAsyncComponent(() => import('./AlarmScene.vue'))
const showScene = ref(false)
const capture = shallowRef<Capture>()
const failure = ref('')
const loading = ref(false)
const zoom = ref<Span>()
const pinned = ref<number>()
let request: AbortController | undefined
let timer: number | undefined
const stamp = (ms: number) => trendTime(ms, true)
const clock = (ms: number) => stamp(ms).slice(11)
const validTime = (value: number) => Number.isSafeInteger(value) && value > 0 && value < 8.64e15 - 86_400_000

function valid(report: Capture) {
  return report?.alarmId === props.alarmId && report.point === props.point && report.triggerAt === props.triggerAt &&
    report.start === props.triggerAt - 120_000 && report.end === props.triggerAt + 300_000 &&
    (report.source === 'ingest' || report.source === 'simulation') && typeof report.unit === 'string' &&
    typeof report.gatewayId === 'string' && typeof report.stale === 'boolean' && typeof report.truncated === 'boolean' &&
    (report.pointTableVersion === null || Number.isSafeInteger(report.pointTableVersion)) &&
    validTime(report.generatedAt) && (report.lastReceivedAt === null || validTime(report.lastReceivedAt)) &&
    Array.isArray(report.samples) && report.samples.length <= 5000 &&
    (report.state === 'unavailable' ? !report.samples.length :
      (report.state === 'recording' || report.state === 'closed') && report.samples.some(row => row.time === props.triggerAt)) &&
    report.samples.every((item, i, rows) => validTime(item.time) &&
      item.time >= report.start && item.time <= report.end && (!i || item.time > rows[i - 1].time) &&
      Number.isFinite(item.value) && typeof item.breakBefore === 'boolean')
}

// The component is keyed by alarm. Never let a late response populate a different case.
function stop() {
  window.clearTimeout(timer)
  request?.abort()
  request = undefined
  loading.value = false
}
onMounted(() => { if (expanded.value) void load() })
onBeforeUnmount(stop)
function toggle() {
  expanded.value = !expanded.value
  if (expanded.value) void load()
  else stop()
}
function poll() {
  if (expanded.value && capture.value?.state === 'recording') {
    timer = window.setTimeout(() => document.hidden ? poll() : void load(), 10_000)
  }
}
async function load() {
  if (request) return
  window.clearTimeout(timer)
  const controller = new AbortController()
  request = controller
  loading.value = true
  try {
    const result = await apiFetch('/api/alarm-capture?id=' + encodeURIComponent(props.alarmId), {
      cache: 'no-store', signal: AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]),
    })
    if (controller.signal.aborted) return
    if ([401, 403, 404, 409].includes(result.status)) {
      capture.value = undefined
      failure.value = result.status === 401 || result.status === 403 ? '无现场留档访问权限' : '该告警暂无现场留档'
      return
    }
    if (!result.ok) throw new Error()
    const report = await result.json() as Capture
    if (controller.signal.aborted) return
    if (!valid(report)) throw new Error()
    // A bounded recording can drop earlier samples as the post-trigger window grows.
    if (pinned.value != null && !report.samples.some(row => row.time === pinned.value)) {
      zoom.value = undefined
      pinned.value = undefined
    }
    capture.value = report
    failure.value = ''
  } catch {
    if (!controller.signal.aborted) failure.value = capture.value ? '刷新失败 · 保留上次留档' : '现场留档读取失败'
  } finally {
    if (request === controller) {
      request = undefined
      loading.value = false
      poll()
    }
  }
}

const rows = computed(() => capture.value?.samples ?? [])
const gaps = computed(() => rows.value.filter(row => row.breakBefore))
const trigger = computed(() => rows.value.find(row => row.time === props.triggerAt))
const peak = computed(() => rows.value.reduce<Sample | undefined>((max, row) => !max || row.value > max.value ? row : max, undefined))
const low = computed(() => rows.value.reduce<Sample | undefined>((min, row) => !min || row.value < min.value ? row : min, undefined))
const marks = computed(() => [
  { label: '触发', time: props.triggerAt },
  ...(peak.value && peak.value.time !== props.triggerAt ? [{ label: '峰值', time: peak.value.time }] : []),
])
const positions = computed(() => [{ label: '触发值', row: trigger.value }, { label: '最大值', row: peak.value },
  { label: '最小值', row: low.value }])
const index = computed(() => {
  const i = rows.value.findIndex(row => row.time === (pinned.value ?? props.triggerAt))
  return i === -1 ? 0 : i
})
const current = computed(() => rows.value[index.value])
const previous = computed(() => rows.value[index.value - 1])
const next = computed(() => rows.value[index.value + 1])
const visible = computed(() => {
  const span = zoom.value
  return span ? rows.value.filter(row => span.start <= row.time && row.time <= span.end) : rows.value
})
const series = computed(() => [{ id: props.point, name: props.point, samples: visible.value,
  dash: '', color: 'var(--theme-chart-primary)' }])
function focus(time: number) {
  if (zoom.value && (time < zoom.value.start || time > zoom.value.end)) zoom.value = undefined
  pinned.value = time
}
function focusGap() {
  const row = gaps.value.find(row => row.time > current.value?.time) ?? gaps.value[0]
  if (row) focus(row.time)
}
function brush(span: Span) {
  const records = visible.value.filter(row => span.start <= row.time && row.time <= span.end)
  if (!records.length) return
  focus(records[0].time)
  if (records.length > 1 && span.end - span.start >= 1000) zoom.value = span
}
const read = (value: number) => props.point.endsWith('.s') && (value === 0 || value === 1)
  ? (value ? '合位' : '分位') : [value, capture.value?.unit].join(' ').trim()
const phase = computed(() => capture.value?.state === 'recording' ? '记录中' : '记录结束')
function download() {
  const data = capture.value
  if (!data || !data.samples.length) return
  downloadReportCsv([
    ['告警编号', '测点', '单位', '来源', '网关', '点表版本', '触发时间（北京）', '采样时间（北京）', '距触发（毫秒）',
      '原始读数', '前段间断', '留档状态', '截断', '查询时间（北京）', '最近接收（北京）', '采集状态'],
    ...data.samples.map(row => [data.alarmId, data.point, data.unit, historyLabel(data.source), data.gatewayId,
      data.pointTableVersion, stamp(data.triggerAt), stamp(row.time), row.time - data.triggerAt, row.value,
      row.breakBefore ? '是' : '否', phase.value, data.truncated ? '是' : '否', stamp(data.generatedAt),
      data.lastReceivedAt === null ? null : stamp(data.lastReceivedAt), failure.value ? '上次快照' : data.stale ? '已失效' : '正常']),
  ], [data.point, '现场留档', data.triggerAt].join('-') + '.csv')
}
</script>

<template>
  <section class="business-surface alarm-analysis-surface capture" aria-label="现场留档">
    <header>
      <button class="disclosure" type="button" aria-label="现场留档" :aria-expanded="expanded" @click="toggle">
        <Activity :size="17" aria-hidden="true" />现场留档
        <span>触发前 2 分钟 · 后 5 分钟</span><ChevronDown class="chevron" :size="16" aria-hidden="true" />
      </button>
      <div v-if="expanded" class="actions">
        <button v-if="rows.length" type="button" class="button outline" @click="showScene = true">同步回放</button>
        <button type="button" class="button outline" aria-label="刷新现场留档" :disabled="loading" @click="load">
          <RotateCw :size="13" aria-hidden="true" />刷新</button>
        <button v-if="rows.length" type="button" class="button outline" @click="download">
          <Download :size="14" aria-hidden="true" />导出 CSV</button>
      </div>
    </header>
    <template v-if="expanded">
      <AlarmScene v-if="showScene" :alarm-id="alarmId" :point="point" :trigger-at="triggerAt" @close="showScene = false" />
      <p v-if="failure" class="alarm-analysis-notice warning" role="status">{{ failure }}</p>
      <p v-else-if="!capture || capture.state === 'unavailable'" class="alarm-analysis-notice" role="status">
        {{ loading ? '正在读取现场留档' : '该告警暂无现场留档' }}</p>
      <template v-if="capture && capture.state !== 'unavailable'">
        <div class="context">
          <strong>{{ point }}</strong><span>{{ historyLabel(capture.source) }} · {{ capture.gatewayId }}</span>
          <span v-if="capture.pointTableVersion != null">{{ capture.pointTableVersion ? '点表 v' + capture.pointTableVersion : '默认点表' }}</span>
          <span :class="{ recording: capture.state === 'recording' && !failure && !capture.stale }">{{ phase }} · {{ rows.length }} 条</span>
          <span v-if="capture.truncated" class="warning">记录已截断</span>
          <span :class="{ warning: failure || capture.stale }">
            {{ capture.stale ? '采集已失效 · ' : '' }}最近接收 {{ capture.lastReceivedAt == null ? '—' : trendTime(capture.lastReceivedAt) }}
          </span>
        </div>
        <template v-if="current">
          <div class="locators">
            <button v-for="{ label, row } in positions" :key="label" type="button" :disabled="!row" @click="row && focus(row.time)">
              {{ label }} <strong>{{ row ? read(row.value) : '—' }}</strong>
            </button>
            <button v-if="gaps.length" class="warning" type="button" aria-label="定位下一处间断" @click="focusGap">
              间断 {{ gaps.length }} 处 <ChevronRight :size="14" aria-hidden="true" /></button>
            <button v-if="zoom" class="reset" type="button" @click="zoom = undefined">完整时段</button>
          </div>
          <CompareChart class="plot" :series="series" :unit="capture.unit" :hours="7 / 60" :precision="3" :zero-floor="low?.value === 0"
            :window="zoom ?? capture" :cursor="current.time" :markers="marks" :format-time="clock" time-zone="Asia/Shanghai"
            label="现场留档曲线" review empty="无原始读数" @select="focus" @brush="brush" />
          <div class="cursor">
            <div class="steps">
              <button type="button" class="button outline" aria-label="上一条原始读数" :disabled="!previous" @click="previous && focus(previous.time)">
                <ChevronLeft :size="15" aria-hidden="true" /></button>
              <span>{{ index + 1 }} / {{ rows.length }}</span>
              <button type="button" class="button outline" aria-label="下一条原始读数" :disabled="!next" @click="next && focus(next.time)">
                <ChevronRight :size="15" aria-hidden="true" /></button>
            </div>
            <div class="readout" aria-live="polite" aria-atomic="true">
              <span>北京时间 <time>{{ stamp(current.time) }}</time></span>
              <strong>{{ read(current.value) }}</strong>
              <span>{{ current.time === triggerAt ? '触发时刻' : (current.time < triggerAt ? '触发前 ' : '触发后 ') +
                Math.abs(current.time - triggerAt) / 1000 + ' 秒' }}</span>
              <span v-if="current.breakBefore" class="warning">前段间断{{ previous ? ' · 相隔 ' + (current.time - previous.time) / 1000 + ' 秒' : '' }}</span>
            </div>
          </div>
        </template>
        <p v-else class="alarm-analysis-notice">暂无原始读数</p>
      </template>
    </template>
  </section>
</template>

<style scoped>
.capture { font-size: 13px; font-variant-numeric: tabular-nums; container-type: inline-size; }
.capture header, .actions, .disclosure, .context, .locators, .locators button, .cursor, .steps, .readout {
  display: flex; align-items: center; flex-wrap: wrap; gap: 5px 12px;
}
.capture header { justify-content: space-between; gap: 0; }
.disclosure, .locators button {
  appearance: none; background: transparent; border: 0; color: var(--theme-text); font: inherit;
  min-height: 38px; padding: 5px 12px; gap: 7px; cursor: pointer;
}
.disclosure { font-size: 15px; font-weight: 650; min-height: 43px; flex: 1; }
.disclosure svg, .locators strong, .locators .reset { color: var(--theme-link); }
.disclosure span { color: var(--theme-text-muted); font-size: 12px; font-weight: 400; }
.disclosure[aria-expanded="true"] .chevron { transform: rotate(180deg); }
.actions { padding: 5px 12px; gap: 6px; }
.capture .button { min-height: 30px; padding: 4px 8px; }
.context, .cursor { border-top: 1px solid var(--business-rule); color: var(--theme-text-muted); font-size: 12px; padding: 7px 12px; overflow-wrap: anywhere; }
.context strong, .readout :is(time,strong) { color: var(--theme-text); }
.context .recording { color: var(--theme-success); }
.capture .warning { color: var(--theme-warning); }
.locators { gap: 0; }
.locators button { font-size: 13px; flex-wrap: nowrap; }
.locators button:disabled { cursor: default; }
.locators button:disabled strong { color: var(--theme-text-muted); }
.locators button:enabled:hover, .disclosure:hover { background: var(--theme-row); }
.capture button:focus-visible { outline: 2px solid var(--theme-focus); outline-offset: -2px; }
.locators strong, .readout strong { font-size: 15px; overflow-wrap: anywhere; }
.capture .plot { height: clamp(190px, 27vh, 280px); }
.steps { gap: 7px; }
.steps span { min-width: 6ch; text-align: center; }
@container (max-width: 510px) {
  .disclosure { flex: 1 0 100%; padding-inline: 9px; }
  .disclosure .chevron { margin-inline-start: auto; }
  .actions { padding-top: 0; }
  .capture .button { min-height: 36px; padding-inline: 10px; }
  .locators button { min-height: 36px; padding-inline: 9px; }
}
</style>
