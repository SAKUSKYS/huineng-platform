<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { ChevronLeft, ChevronRight, Download, Maximize, Minus, Plus, ScanSearch } from 'lucide-vue-next'
import CompareChart from './CompareChart.vue'
import { downloadReportCsv, HOUR, type Span } from './energy'
import { routeHref, updateRouteQuery, useMonitorQuery } from './navigation'
import { historyLabel, pointPrecision } from './pointDisplay'
import { canOpen } from './permissions'
import { trendRanges, nearestIndex, trendTime, trendStats, trendBuckets, type TrendSeries } from './trendReview'

const props = defineProps<{
  series: TrendSeries[]; hidden?: string[]; unit: string; hours: number
  loadingMessage?: string; empty: string; error?: boolean; compare?: boolean
  linkCompare?: boolean; focusTime?: number
}>()
const emit = defineEmits<{ toggle: [id: string] }>()
const query = useMonitorQuery()
const bounds = computed(() => {
  const samples = props.series.flatMap(s => s.samples.map(x => x.time))
  if (!samples.length) return undefined
  const end = Math.max(...samples)
  const start = Math.min(...samples)
  return { start: start === end ? end - props.hours * HOUR : start, end }
})
const range = computed(() => {
  const all = bounds.value
  if (!all) return undefined
  const from = Number(query.value.get('from'))
  const to = Number(query.value.get('to'))
  if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to) || from <= 0 || from >= to) return all
  const start = Math.max(all.start, from)
  const end = Math.min(all.end, to)
  return start < end ? { start, end } : all
})
const duration = computed(() => range.value ? range.value.end - range.value.start : 0)
const travel = computed(() => bounds.value ? bounds.value.end - bounds.value.start - duration.value : 0)
const pan = computed({
  get: () => range.value && travel.value ? Math.round((range.value.start - bounds.value!.start) / travel.value * 1000) : 0,
  set: (fraction: number) => {
    const start = bounds.value!.start + Math.round(travel.value * fraction / 1000)
    setRange({ start, end: start + duration.value })
  },
})
const visible = computed(() => props.series.filter(s => !props.hidden?.includes(s.id)).map(s => {
  const window = range.value
  const samples = window ? s.samples.filter(x => x.time >= window.start && x.time <= window.end) : []
  const backfillRanges = window ? s.backfillRanges?.filter(r => r.end >= window.start && r.start <= window.end) : []
  const receipts = new Map(samples.filter(x => x.backfilled).map(x => [x.time, x.receivedAt]))
  return { ...s, samples, backfillRanges, receipts, byTime: new Map(samples.map(x => [x.time, x.value])) }
}))
const recovered = computed(() => visible.value.filter(s => s.receipts.size))
const batches = computed(() => visible.value.flatMap(s => (s.backfillRanges ?? []).map(r => ({ ...r, id: s.id })))
  .sort((a,b) => b.start - a.start))
const sources = computed(() => [...new Set(visible.value.filter(s => s.source).map(s => historyLabel(s.source)))].join(' / '))
const times = computed(() => [...new Set(visible.value.flatMap(s => s.samples.map(x => x.time)))].sort((a, b) => a - b))
const within = (time?: number) => time != null && range.value && time >= range.value.start && time <= range.value.end
const focus = computed(() => within(props.focusTime) ? props.focusTime : undefined)
const picked = ref<number>()
const cursor = computed(() => {
  if (!times.value.length) return undefined
  const time = picked.value ?? Number(query.value.get('cursor'))
  if (within(time)) return times.value[nearestIndex(times.value, time)]
  if (focus.value) return times.value[nearestIndex(times.value, focus.value)]
  // A response may end with an empty boundary or different endpoints per curve.
  // Start on the latest timestamp shared by all visible signals if possible.
  const reversed = [...times.value].reverse()
  return reversed.find(t => visible.value.every(s => s.byTime.get(t) != null)) ??
    reversed.find(t => visible.value.some(s => s.byTime.get(t) != null)) ?? reversed[0]
})
const referenceId = ref('')
const reference = computed(() => visible.value.find(s => s.id === referenceId.value) ??
  visible.value.find(s => s.samples.some(x => x.value != null)) ?? visible.value[0])
const comparison = computed(() => visible.value.length > 1)
const statistics = computed(() => visible.value.map(series => ({
  ...series, ...trendStats(series.samples, series.id === reference.value?.id ? undefined : reference.value?.byTime),
})))
const precision = computed(() => {
  let digits = Math.max(2, ...visible.value.map(s => pointPrecision(s.id)))
  for (const s of visible.value) {
    for (const x of s.samples) {
      if (x.value != null) digits = Math.max(digits, x.value.toString().split('.')[1]?.length ?? 0)
      if (digits >= 5) return 5
    }
  }
  return digits
})
const format = computed(() => new Intl.NumberFormat('zh-CN', { maximumFractionDigits: precision.value }))
const number = (n?: number | null) => n == null ? '—' : format.value.format(n)
const valueAt = (id: string, t?: number) => t == null ? undefined : visible.value.find(s => s.id === id)?.byTime.get(t)
function difference(id: string, t?: number) {
  const base = t != null ? reference.value?.byTime.get(t) : undefined
  const value = valueAt(id, t)
  return base == null || value == null ? null : Number((value - base).toFixed(precision.value))
}
const elapsed = computed(() => duration.value > 48 * HOUR ? 24 * HOUR : duration.value > 6 * HOUR ? HOUR :
  duration.value > HOUR ? 15 * 60_000 : duration.value > 10 * 60_000 ? 5 * 60_000 : 60_000)
const segmentLabel = computed(() => elapsed.value === 24 * HOUR ? '每日' : elapsed.value === HOUR ? '每小时' : `每 ${elapsed.value / 60_000} 分钟`)
const sections = computed(() => range.value && reference.value ? trendBuckets(range.value, elapsed.value, reference.value.samples) : [])
const mode = ref<'sections' | 'samples' | 'batches'>('sections')
const modeName = computed(() => ({ sections: '分段', samples: '采样点', batches: '离线补传' })[mode.value])
const page = ref(0)
const pageSize = 20
const pageCount = computed(() => Math.ceil((mode.value === 'samples' ? times.value.length :
  mode.value === 'batches' ? batches.value.length : sections.value.length) / pageSize))
const offset = computed(() => page.value * pageSize)
const details = ref<HTMLElement>()
function locate(t: number) {
  picked.value = t
  mode.value = 'samples'
  page.value = Math.floor(nearestIndex(times.value, t) / pageSize)
  nextTick(() => {
    const table = details.value
    const current = table?.querySelector('tr.current')
    if (table && current) {
      const delta = current.getBoundingClientRect().top - table.getBoundingClientRect().top
      table.scrollTop += delta - table.clientHeight / 2
    }
  })
}
function setRange(next?: Span) {
  if (next && next.end <= next.start) return locate(next.start)
  if (next && !times.value.some(t => t >= next.start && t <= next.end) && duration.value > next.end - next.start) {
    if (times.value.length) locate(times.value[nearestIndex(times.value, (next.start + next.end) / 2)])
    return
  }
  updateRouteQuery({ from: next?.start, to: next?.end, cursor: null })
}
function zoom(factor: number) {
  if (!bounds.value || !range.value) return
  const width = Math.round(duration.value * factor)
  if (width >= bounds.value.end - bounds.value.start) return setRange()
  const center = cursor.value ?? range.value.start + duration.value / 2
  const start = Math.max(bounds.value.start, Math.min(bounds.value.end - width, Math.round(center - width / 2)))
  setRange({ start, end: start + width })
}
function setHours(hours: number) {
  updateRouteQuery({ hours, from: null, to: null, end: null, cursor: null })
}
function detail() {
  if (!cursor.value || !bounds.value) return
  // The service retains seven days and accepts an explicit end for a complete hour.
  const end = Math.min(bounds.value.end, Math.max(cursor.value + HOUR / 2, bounds.value.end - 167 * HOUR + 60_000))
  updateRouteQuery({ hours: 1, from: null, to: null, end, cursor: cursor.value })
}
function link(point: string) {
  return routeHref(props.compare ? 'history' : 'compare', { point, hours: props.hours,
    from: travel.value ? range.value?.start : null, to: travel.value ? range.value?.end : null,
    at: props.focusTime, resolution: query.value.get('resolution'), end: query.value.get('end'), cursor: picked.value ?? query.value.get('cursor') })
}
function exportRange() {
  if (!range.value || !times.value.length) return
  const selected = reference.value
  const header = ['来源', '选区起点（北京）', '选区终点（北京）']
  const meta = [sources.value, trendTime(range.value.start, true), trendTime(range.value.end, true)]
  const title = (s: TrendSeries) => `${s.name} ${s.id}（${props.unit || '无量纲'}）`
  const other = visible.value.filter(s => s.id !== selected.id)
  const dump = (time?: number) => time == null ? null : trendTime(time, true)
  const round = (n?: number | null) => n == null ? null : Number(n.toFixed(precision.value))
  const rows = mode.value === 'batches' ? [
    ['测点', '传输方式', '采集开始（北京）', '采集结束（北京）', '接收时间（北京）', '补传帧数'],
    ...batches.value.map(r => [r.id, '离线补传', dump(r.start), dump(r.end), dump(r.receivedAt), r.count]),
  ] : mode.value === 'sections' ? [
    [...header, '测点', '分段开始', '分段结束', '有效样本', '总样本', '最高', '最高时刻', '最低', '最低时刻', '采样均值', '首末变化'],
    ...sections.value.map(row => [...meta, title(selected), dump(row.start), dump(row.end), row.count, row.total, row.peak?.value ?? null,
      dump(row.peak?.time), row.low?.value ?? null, dump(row.low?.time), round(row.mean), round(row.change)]),
  ] : [
    [...header, '采样时间（北京）', ...visible.value.map(title), ...other.map(s => `同刻差 ${s.id} − ${selected.id}（${props.unit || '无量纲'}）`),
      ...recovered.value.flatMap(s => [s.id + ' 补传标记', s.id + ' 补传接收时间（北京）'])],
    ...times.value.map(t => [...meta, dump(t), ...visible.value.map(s => s.byTime.has(t) ? s.byTime.get(t) ?? '缺测' : null),
      ...other.map(s => difference(s.id, t)),
      ...recovered.value.flatMap(s => [s.receipts.has(t) ? '离线补传' : null, dump(s.receipts.get(t))])]),
  ]
  downloadReportCsv(rows, `${props.compare ? '曲线对比' : '历史趋势'}-${selected.id}-${mode.value === 'sections' ? '分段统计' : modeName.value}-${range.value.start}.csv`)
}

watch([() => props.hours, () => props.series.map(s => s.id).join(','), () => props.focusTime], () => {
  picked.value = undefined
  mode.value = 'sections'
  page.value = 0
})
watch([() => query.value.get('from'), () => props.hidden?.join(','), () => query.value.get('to'), () => reference.value?.id, mode], () => {
  page.value = mode.value === 'samples' && cursor.value != null ? Math.floor(nearestIndex(times.value, cursor.value) / pageSize) : 0
})
watch(() => query.value.get('end'), () => { picked.value = undefined })
watch(pageCount, n => { page.value = Math.max(0, Math.min(n - 1, page.value)) })
watch(batches, rows => { if (!rows.length && mode.value === 'batches') mode.value = 'sections' })
</script>

<template>
  <section class="business-surface trend-review" data-route-motion="off" :aria-label="compare ? '历史曲线' : '趋势分析'" :aria-busy="Boolean(loadingMessage)">
    <header class="review-head" :class="compare ? 'series-title' : 'trend-chart-heading'">
      <slot />
      <div class="business-segments" role="group" :aria-label="compare ? '对比时间范围' : '历史时间范围'">
        <button v-for="r in trendRanges" :key="r.hours" type="button" :aria-pressed="hours === r.hours" @click="setHours(r.hours)">{{ r.label }}</button>
      </div>
    </header>
    <slot name="warning" />
    <div class="review-tools">
      <span v-if="range" class="review-window">{{ trendTime(range.start) }} 至 {{ trendTime(range.end) }} · 北京时间</span>
      <span v-if="focusTime" class="mark">标记 {{ trendTime(focusTime) }}{{ focus ? '' : '（区间外）' }}</span>
      <div class="trend-zoom" aria-label="图表缩放">
        <input v-if="travel" v-model.number="pan" type="range" min="0" max="1000" aria-label="移动可视时间窗">
        <button type="button" aria-label="缩小" title="缩小" :disabled="!travel" @click="zoom(2)"><Minus :size="15" /></button>
        <button type="button" aria-label="放大" title="围绕采样点放大" :disabled="times.length < 2 || duration < 2000" @click="zoom(.5)"><Plus :size="15" /></button>
        <button type="button" aria-label="显示完整范围" title="显示完整范围" :disabled="!travel" @click="setRange()"><Maximize :size="14" /></button>
        <button v-if="hours > 1" type="button" title="按当前选点重新查询附近 1 小时的历史样本" :disabled="!cursor" @click="detail"><ScanSearch :size="15" />精查 1 小时</button>
        <button v-else-if="query.get('end')" type="button" @click="setHours(1)">回到最近</button>
      </div>
    </div>
    <CompareChart review class="trend-plot" :label="(compare ? '多测点趋势图' : series[0]?.name) + '，拖选放大，单击选取采样点'" :series="visible" :window="range" :hours="hours" :unit="unit" :precision="precision" :empty="empty"
      :loading-message="loadingMessage" :error="error" :cursor="cursor" time-zone="Asia/Shanghai" :format-time="trendTime"
      :markers="focus ? [{ time: focus, label: '标记' }] : []" @brush="setRange" @select="locate" />
    <div class="review-legend">
      <div v-if="compare" class="compare-legend" aria-label="曲线图例">
        <button v-for="s in series" :key="s.id" type="button" :aria-pressed="!hidden?.includes(s.id)" :aria-label="'显示' + s.name" @click="emit('toggle', s.id)">
          <svg width="20" height="8" aria-hidden="true"><line x1="0" x2="20" y1="4" y2="4" :stroke="s.color" stroke-width="2" :stroke-dasharray="s.dash" /></svg>{{ s.name }}
        </button>
      </div>
      <span>{{ sources }}</span>
      <button v-if="batches.length" type="button" class="backfill-key" :aria-pressed="mode === 'batches'" @click="mode = 'batches'">离线补传 · 查看记录</button>
      <span v-else-if="recovered.length" class="backfill-key">离线补传</span>
      <span v-if="statistics.some(s => s.count < s.total)" class="mark">含空值</span>
      <a v-if="linkCompare && series[0] && canOpen('compare')" :href="link(series[0].id)">加入曲线对比</a>
    </div>
    <section v-if="times.length" class="review-stats" aria-label="区间统计">
      <div class="review-row">
        <h3>区间统计 <small>{{ unit || '无量纲' }}</small></h3>
        <div class="cursor-steps">
          <button type="button" aria-label="上一采样点" :disabled="cursor === times[0]" @click="locate(times[times.indexOf(cursor!) - 1])"><ChevronLeft :size="15" /></button>
          <button type="button" title="定位到采样表" @click="locate(cursor!)">选点 {{ trendTime(cursor!, true).slice(5) }}</button>
          <button type="button" aria-label="下一采样点" :disabled="cursor === times.at(-1)" @click="locate(times[times.indexOf(cursor!) + 1])"><ChevronRight :size="15" /></button>
        </div>
        <span v-if="comparison">同刻差 = 测点 − 基准</span>
      </div>
      <div class="review-scroll">
        <div class="review-summary" :class="{ multiple: comparison }">
          <div class="summary-head">
            <span>测点{{ comparison ? ' / 基准' : '' }}</span><span>选点值</span>
            <span v-if="comparison">同刻差</span><span>最高值</span><span>最低值</span><span>采样均值</span>
            <span title="最后与最早有效样本之差">首末变化</span><span>{{ comparison ? '最大绝对差' : '峰谷差' }}</span>
            <span title="有效样本占返回样本的比例，包含空值边界，不代表时长覆盖">有效 / 总样本</span>
          </div>
          <ul class="compare-stat-list">
            <li v-for="s in statistics" :key="s.id" :data-id="s.id">
              <div class="series-name">
                <button v-if="comparison" type="button" title="设为基准" :aria-label="'设为基准 ' + s.id" :aria-pressed="s.id === reference.id" @click="referenceId = s.id">
                  <i :style="{ background: s.color }" />{{ s.id }}{{ s.id === reference.id ? ' · 基准' : '' }}
                </button>
                <span v-else>{{ s.id }}</span>
                <a v-if="compare && canOpen('history')" :href="link(s.id)" :title="'查看 ' + s.name + ' 历史趋势'">趋势</a>
              </div>
              <strong data-caption="选点值" :title="String(valueAt(s.id, cursor) ?? '')">{{ s.byTime.has(cursor!) ? valueAt(s.id, cursor) == null ? '缺测' : number(valueAt(s.id, cursor)) : '—' }}<small v-if="s.receipts.has(cursor!)" class="mark">离线补传</small></strong>
              <span v-if="comparison" data-caption="同刻差">{{ reference.id === s.id ? '—' : number(difference(s.id, cursor)) }}</span>
              <template v-for="(v,i) in [s.peak, s.low]" :key="i">
                <button v-if="v" type="button" class="extreme" :data-caption="i ? '最低值' : '最高值'" :aria-label="'定位' + (i ? '最低值 ' : '最高值 ') + s.id" :title="trendTime(v.time, true)" @click="locate(v.time)">
                  {{ number(v.value) }}<small>{{ trendTime(v.time) }}</small>
                </button><span v-else :data-caption="i ? '最低值' : '最高值'">—</span>
              </template>
              <span data-caption="采样均值">{{ number(s.mean) }}</span><span data-caption="首末变化">{{ number(s.change) }}</span>
              <button v-if="comparison && s.largestGap" type="button" class="extreme" data-caption="最大绝对差" :aria-label="'定位最大绝对差 ' + s.id" :title="trendTime(s.largestGap.time, true)" @click="locate(s.largestGap.time)">
                {{ number(s.largestGap.value) }}<small>{{ s.paired }} 对同刻值</small>
              </button>
              <span v-else :data-caption="comparison ? '最大绝对差' : '峰谷差'">{{ !comparison ? number(s.spread) : reference.id === s.id ? '—' : '无同刻值' }}</span>
              <span data-caption="有效 / 总样本">{{ s.count }} / {{ s.total }}<small v-if="s.total">{{ (100 * s.count / s.total).toFixed(1) }}%</small></span>
            </li>
          </ul>
        </div>
      </div>
    </section>
    <section v-if="times.length" class="review-data" aria-label="区间明细">
      <div class="review-row">
        <div class="business-segments">
          <button type="button" :aria-pressed="mode === 'sections'" @click="mode = 'sections'">分段统计</button>
          <button type="button" :aria-pressed="mode === 'samples'" @click="locate(cursor!)">采样点表 · {{ times.length }}</button>
          <button v-if="batches.length" type="button" :aria-pressed="mode === 'batches'" @click="mode = 'batches'">补传记录</button>
        </div>
        <span v-if="mode === 'sections'">{{ comparison ? reference.id + ' · ' : '' }}{{ segmentLabel }}</span>
        <span v-else-if="mode === 'batches'">与选区重叠的补传批次 · 按测点列出</span>
        <span v-else-if="comparison">— 无同刻值</span>
        <div v-if="pageCount > 1" class="page-step">
          <button type="button" aria-label="上一页" :disabled="page === 0" @click="page--"><ChevronLeft :size="14" /></button>
          {{ page + 1 }} / {{ pageCount }}
          <button type="button" aria-label="下一页" :disabled="page + 1 >= pageCount" @click="page++"><ChevronRight :size="14" /></button>
        </div>
        <button type="button" class="download" @click="exportRange"><Download :size="15" />导出{{ modeName }} CSV</button>
      </div>
      <div :key="mode + page" ref="details" class="review-scroll details">
        <table v-if="mode === 'batches'" aria-label="离线补传记录">
          <thead><tr><th>测点</th><th>采集开始 · 北京时间</th><th>采集结束</th><th>接收时间</th><th>补传帧数</th></tr></thead>
          <tbody><tr v-for="r in batches.slice(offset, offset + pageSize)" :key="r.id + '-' + r.start">
            <td>{{ r.id }}</td><td>{{ trendTime(r.start, true) }}</td><td>{{ trendTime(r.end, true) }}</td><td>{{ trendTime(r.receivedAt, true) }}</td><td>{{ r.count }}</td>
          </tr></tbody>
        </table>
        <table v-else-if="mode === 'sections'">
          <thead><tr><th>时段 · 北京时间</th><th>最高值</th><th>最低值</th><th>采样均值</th><th>首末变化</th><th>有效 / 总样本</th></tr></thead>
          <tbody><tr v-for="row in sections.slice(offset, offset + pageSize)" :key="row.start">
            <td><button type="button" title="放大此段" :disabled="!row.total" @click="setRange({ start: row.start, end: row.end === range!.end ? row.end : row.end - 1 })">{{ trendTime(row.start) }} – {{ trendTime(row.end).slice(elapsed === 24 * HOUR ? 0 : 6) }}</button></td>
            <td v-for="(x,i) in [row.peak, row.low]" :key="i"><button v-if="x" type="button" :title="trendTime(x.time, true)" @click="locate(x.time)">{{ number(x.value) }} <small>{{ trendTime(x.time).slice(6) }}</small></button><span v-else>—</span></td>
            <td>{{ number(row.mean) }}</td><td>{{ number(row.change) }}</td><td>{{ row.count }} / {{ row.total }}</td>
          </tr></tbody>
        </table>
        <table v-else>
          <thead><tr><th>采样时间 · 北京时间</th><th v-for="s in visible" :key="s.id">{{ s.id }} {{ unit }}</th>
            <th v-for="s in visible.filter(s => s.id !== reference.id)" :key="s.id + '-diff'">{{ s.id }} − {{ reference.id }}</th>
          </tr></thead>
          <tbody><tr v-for="t in times.slice(offset, offset + pageSize)" :key="t" :class="{ current: t === cursor }" @click="locate(t)">
            <td><button type="button" :aria-pressed="cursor === t">{{ trendTime(t, true) }}</button></td>
            <td v-for="s in visible" :key="s.id">{{ s.byTime.has(t) ? s.byTime.get(t) ?? '缺测' : '—' }}
              <small v-if="s.receipts.has(t)" class="mark">离线补传<template v-if="s.receipts.get(t)"> · {{ trendTime(s.receipts.get(t)!) }} 收到</template></small>
            </td>
            <td v-for="s in visible.filter(s => s.id !== reference.id)" :key="s.id + '-diff'">{{ number(difference(s.id, t)) }}</td>
          </tr></tbody>
        </table>
      </div>
    </section>
  </section>
</template>

<style scoped src="./trend-review.css"></style>
