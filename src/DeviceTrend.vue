<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { replayRequestEnd, replayWindow, readingsAround } from './alarmAnalysis'
import { historyLimit, normalizeQuerySamples, parseQueryTime, queryLocalTime, queryStatistics, historyContinuityStep, switchChanges, type QueryHours } from './dataQuery'
import { siteDate, siteDateTime } from './energyCalendar'
import type { Point } from './model'
import { updateRouteQuery, useMonitorQuery } from './navigation'
import { canReadHistory } from './permissions'
import { historyLabel, isAnalog, pointNumber, pointPrecision } from './pointDisplay'
import { useMonitoringFeed, type HistoryFeed } from './useMonitoringFeed'
import OverviewLoadChart from './OverviewLoadChart.vue'

const props = defineProps<{ points: Point[] }>()
const emit = defineEmits<{ back: [] }>()
const query = useMonitorQuery()
const point = computed(() => props.points.find(item => item.id === query.value.get('point')) ?? props.points.find(item => item.id.endsWith('.p')) ?? props.points[0])
const at = computed(() => Number(query.value.get('at')) || 0)
const validTime = computed(() => Number.isSafeInteger(at.value) && at.value > 0 && at.value < 8.64e15)
const input = ref('')
watch(at, () => { input.value = validTime.value ? queryLocalTime(at.value) : '' }, { immediate: true })
const ranges = [1, 6, 24, 168] as const
const hours = computed<QueryHours>(() => {
  const value = ranges.find(size => size === Number(query.value.get('hours')))
  return at.value ? value === 6 ? 6 : 1 : value ?? 24
})
const width = computed(() => hours.value === 6 ? 6 : 1)
const replaySpan = computed(() => at.value ? replayWindow(at.value, width.value) : undefined)
const requestEnd = computed(() => {
  const now = Date.now()
  return replaySpan.value && validTime.value && at.value <= now && at.value >= now - historyLimit + 60_000
    ? replayRequestEnd(replaySpan.value, width.value, now - 1000) : undefined
})
const outside = computed(() => Boolean(at.value && !requestEnd.value))
const url = computed(() => {
  if (!canReadHistory() || !point.value || outside.value) return ''
  const params = new URLSearchParams({ point: point.value.id, hours: String(hours.value) })
  if (requestEnd.value) params.set('end', String(requestEnd.value))
  if (!at.value && (hours.value===6 || hours.value===24) && /^(pv\d+|ess1)\./.test(point.value.id)) params.set('resolution','5m')
  return '/api/history?' + params
})
const { data, error, pending } = useMonitoringFeed<HistoryFeed>(url)
const feed = computed(() => data.value?.point === point.value?.id && data.value?.unit === point.value?.unit ? data.value : undefined)
const samples = computed(() => normalizeQuerySamples(feed.value?.samples)
  .filter(sample => !replaySpan.value || (sample.time >= replaySpan.value.start && sample.time <= replaySpan.value.end))
  .map(sample => point.value && !isAnalog(point.value) && sample.value !== 0 && sample.value !== 1 ? { ...sample, value: null } : sample))
const step = computed(() => historyContinuityStep(hours.value, feed.value))
const span = computed(() => {
  const end = samples.value.at(-1)?.time ?? Date.now()
  return replaySpan.value ?? { start: end - hours.value * 3600000, end }
})
const inclusive = computed(() => ({ ...span.value, end: span.value.end + 1 }))
const stats = computed(() => queryStatistics(samples.value, inclusive.value, step.value))
const changes = computed(() => switchChanges(samples.value, inclusive.value, step.value).reverse())
const periods = computed(() => {
  const key = (time: number) => hours.value === 168 ? siteDate(time).slice(5) : siteDateTime(time).slice(5, 13) + '时'
  const groups = new Map<string, { pairs: number; open: number; close: number }>()
  samples.value.forEach((row, i) => {
    const label = key(row.time)
    const group = groups.get(label) ?? { pairs: 0, open: 0, close: 0 }
    groups.set(label, group)
    const previous = samples.value[i - 1]
    if (previous?.value != null && row.value != null && row.time - previous.time <= step.value) group.pairs++
  })
  for (const change of changes.value) {
    const group = groups.get(key(change.time))!
    if (change.after === 0) group.open++
    else group.close++
  }
  return [...groups.entries()]
})
const hasPairs = computed(() => periods.value.some(([, entry]) => entry.pairs))
const period = ref('')
watch(url, () => { period.value = '' })
const visibleChanges = computed(() => changes.value.filter(entry => !period.value || siteDateTime(entry.time).slice(5).startsWith(period.value.replace('时', ''))))
const around = computed(() => readingsAround(samples.value, at.value, width.value))
const display = computed(() => samples.value.flatMap((sample, i) => {
  const previous = samples.value[i - 1]
  return previous && sample.time - previous.time > step.value ? [{ time: previous.time + step.value, value: null }, sample] : [sample]
}))
const show = (value?: number | null) => value == null || !point.value ? '—' : isAnalog(point.value)
  ? (pointNumber(point.value.id, value) + ' ' + point.value.unit).trim() : value === 1 ? '合位' : '分位'
const format = (time: number) => siteDateTime(time, true)
function position(time: number | null) {
  updateRouteQuery({ at: time || null, hours: time ? 1 : 24 })
}
</script>

<template>
  <section v-if="point" class="business-surface trend" aria-label="测点历史分析">
    <header>
      <select :value="point.id" aria-label="趋势测点" @change="updateRouteQuery({ point: ($event.target as HTMLSelectElement).value })">
        <option v-for="item in points" :key="item.id" :value="item.id">{{ item.name }} · {{ item.id }}</option>
      </select>
      <div class="business-segments" role="group" aria-label="趋势时长">
        <button v-for="size in ranges.filter(size => !at || size <= 6)" :key="size" type="button" :aria-pressed="size === hours" @click="updateRouteQuery({ hours: size })">{{ size === 168 ? '7 天' : size + ' 小时' }}</button>
      </div>
      <form @submit.prevent="position(parseQueryTime(input))">
        <label>北京时间 <input v-model="input" type="datetime-local" required aria-label="回看时间" /></label>
        <button type="submit" :disabled="!parseQueryTime(input)">定位</button>
      </form>
      <button v-if="at" type="button" @click="position(null)">回到最新</button>
      <button v-if="query.get('origin')" type="button" @click="emit('back')">返回原记录</button>
    </header>
    <p v-if="outside" role="status">回看时间超出最近 7 天的历史保留范围。</p>
    <p v-else-if="pending && !feed" role="status">正在读取测点历史…</p>
    <p v-else-if="!feed" role="status">测点历史暂不可用。</p>
    <template v-else>
      <p v-if="error" role="status">刷新失败，显示上次读取结果。</p>
      <div v-if="at" class="trend-info">
        <b>定位 {{ format(at) }}</b>
        <span v-for="(sample, i) in around" :key="i">{{ i ? '当时或之后' : '之前' }}　{{ sample ? format(sample.time) : '无相邻采样' }}　{{ show(sample?.value) }}</span>
      </div>
      <div class="trend-info">
        <span>{{ historyLabel(feed.source) }}</span><span>有效 / 返回采样　{{ stats.valid }} / {{ samples.length }}</span>
        <template v-if="isAnalog(point)">
          <span>平均　{{ show(stats.average) }}</span>
          <button v-if="stats.min" type="button" @click="position(stats.min.time)">最低　{{ show(stats.min.value) }} · {{ format(stats.min.time) }}</button>
          <button v-if="stats.max" type="button" @click="position(stats.max.time)">最高　{{ show(stats.max.value) }} · {{ format(stats.max.time) }}</button>
        </template>
      </div>
      <div v-if="isAnalog(point)" class="trend-plot">
        <OverviewLoadChart :key="point.id" :samples="display" :hours="hours" :unit="point.unit" tone="theme" :range="span" :marker-time="at || undefined"
          :label="point.name + '历史趋势'" :precision="pointPrecision(point.id)" empty="此时段暂无有效样本" />
      </div>
      <template v-else>
        <div class="trend-info">
          <b>采样变位 {{ hasPairs ? changes.length : '—' }} 次</b>
          <span v-if="hasPairs">转分位 {{ changes.filter(item => item.after === 0).length }} 次 · 转合位 {{ changes.filter(item => item.after === 1).length }} 次</span>
          <span>仅比较相邻有效采样 · 无机械寿命数据</span>
        </div>
        <div v-if="periods.length > 1" class="switch-periods" role="group" aria-label="分时变位次数">
          <button v-for="[label, group] of periods" :key="label" type="button" :aria-pressed="period === label" @click="period = period === label ? '' : label">
            <span>{{ label }}</span><b>{{ group.pairs ? group.open + group.close + ' 次' : '—' }}</b>
          </button>
        </div>
        <p v-if="!visibleChanges.length">{{ hasPairs ? '所选时段未观察到连续采样变位' : '此时段无连续有效开关采样' }}</p>
        <div v-for="entry in visibleChanges" :key="entry.time" class="trend-info">
          <time>{{ format(entry.time) }}</time><strong>{{ show(entry.before) }} → {{ show(entry.after) }}</strong>
          <button type="button" @click="position(entry.time)">定位变位时刻</button>
        </div>
      </template>
    </template>
  </section>
</template>

<style scoped>
.trend { min-width: 0; font-size: 13px; }
.trend header, .trend-info, .trend form { display: flex; align-items: center; flex-wrap: wrap; gap: 8px 12px; }
.trend header, .trend-info, .trend p { padding: var(--business-header-space); }
.trend header, .trend-info { border-bottom: 1px solid var(--business-rule); }
.trend header > button, .trend form button, .trend :is(input,select) { font: inherit; padding-inline: 8px; background: var(--theme-row); color: inherit; min-height: 34px; max-width: 100%; border: 1px solid var(--theme-border); border-radius: var(--business-control-radius); }
.trend-info button { background: transparent; padding: 4px 0; border: 0; color: var(--business-blue); }
.trend-info button:hover { text-decoration: underline; }
.switch-periods { display: flex; gap: 4px; overflow: auto; padding: 8px 12px; }
.switch-periods button { display: grid; gap: 5px; flex: 1; border: 0; color: var(--business-muted); font: inherit; white-space: nowrap; padding: 8px; background: var(--theme-surface-muted); }
.switch-periods button[aria-pressed=true] { background: var(--theme-accent-soft); color: var(--business-blue); }
.trend-plot { height: clamp(255px, 48dvh, 540px); padding: 8px 12px; }
</style>
