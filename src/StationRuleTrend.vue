<script setup lang="ts">
import { computed } from 'vue'
import { canReadHistory } from './permissions'
import { clockTime, useMonitoringFeed } from './useMonitoringFeed'
import { isAnalog } from './pointDisplay'
import type { Point } from './model'
import type { WindowStats } from './PointWindow.vue'
import type { StationRule } from './stationRules'

const props = defineProps<{ point?: Point; rule: StationRule; count: number }>()
type Recent = { start: number; end: number; stepMs: number; points: Record<string, WindowStats> }
const url = computed(() => props.point && canReadHistory() ? '/api/point-window' : '')
const { data, error } = useMonitoringFeed<Recent>(url, 10_000)

const trend = computed(() => {
  const { point, rule } = props
  const window = data.value
  if (!url.value || error.value || !point || !window) return
  const stats = window.points?.[point.id]
  if (!stats?.count || !stats.bins?.some(Number.isFinite) || !Number.isFinite(window.end)) return
  const analog = isAnalog(point)
  const low = Math.min(analog ? stats.min : 0, rule.threshold, rule.recovery)
  const high = Math.max(analog ? stats.max : 1, rule.threshold, rule.recovery)
  const y = (n: number) => high === low ? 50 : +(94 - 88 * (n - low) / (high - low)).toFixed(2)
  const start = window.start ?? window.end - 300_000
  const step = window.stepMs ?? 10_000
  const segments: string[] = []
  const markers: string[] = []
  let drawing = false
  // Each slot stores its last observation, not the raw sample count. Empty slots break the line.
  stats.bins.forEach((value, i) => {
    if (value === null || !Number.isFinite(value)) { drawing = false; return }
    const x = +((i + .5) * step / (window.end - start) * 600).toFixed(2)
    const marker = 'M' + x + ' ' + y(value) + 'h.1'
    markers.push(marker)
    if (!drawing) segments.push(marker)
    else segments[segments.length - 1] += analog ? 'L' + x + ' ' + y(value) : 'H' + x + 'V' + y(value)
    drawing = true
  })
  return { stats, segments, markers: markers.join(' '), analog, low, high, unit: point.unit, trigger: y(rule.threshold), recovery: y(rule.recovery),
    times: [start, (start + window.end) / 2, window.end].map(clockTime) }
})
</script>

<template>
  <section v-if="trend" class="business-surface rule-trend" :data-rules="count" aria-label="近 5 分钟测点走势">
    <div class="trend-summary">
      <strong>{{ rule.pointId }} · 近 5 分钟</strong>
      <span>{{ trend.stats.count }} 个样本</span>
      <span v-if="trend.analog">最小 {{ trend.stats.min }} · 最大 {{ trend.stats.max }} {{ trend.unit }}</span>
      <span v-else>变位 {{ trend.stats.changes }} 次</span>
    </div>
    <div class="trend-key">
      <span>10 秒末值 {{ trend.unit }}</span>
      <span>触发 {{ rule.operator === 'gt' ? '>' : '<' }} {{ rule.threshold }} {{ trend.unit }}</span>
      <span>恢复 {{ rule.operator === 'gt' ? '≤' : '≥' }} {{ rule.recovery }} {{ trend.unit }}</span>
    </div>
    <div class="trend-plot">
      <div class="trend-range"><span>{{ trend.high }}</span><span v-if="trend.high !== trend.low">{{ trend.low }}</span></div>
      <svg viewBox="0 0 600 100" preserveAspectRatio="none" aria-hidden="true">
        <path d="M0 6H600 M0 50H600 M0 94H600 M300 0V100" class="trend-grid" />
        <path :d="'M0 '+trend.trigger+'H600'" class="trend-trigger" />
        <path :d="'M0 '+trend.recovery+'H600'" class="trend-recovery" />
        <path v-for="(path,i) of trend.segments" :key="i" :d="path" class="trend-samples" />
        <path :d="trend.markers" class="trend-markers" />
      </svg>
      <div class="trend-times"><span v-for="time in trend.times" :key="time">{{ time }}</span></div>
    </div>
  </section>
</template>

<style scoped>
.rule-trend {
  display: grid;
  gap: 8px;
  align-self: stretch;
  padding: 12px 14px;
  grid-template-rows: auto auto minmax(0,1fr);
  min-height: 220px;
  font-size: 12px;
  color: var(--theme-text-muted);
  overflow-wrap: anywhere;
}
.rule-trend[data-rules="2"] { min-height: 174px; }
.rule-trend[data-rules="3"] { min-height: 152px; }
.trend-summary, .trend-key { display: flex; gap: 5px 16px; flex-wrap: wrap; align-items: center; }
.trend-summary strong { color: var(--theme-text); font-size: 13px; margin-right: auto; }
.trend-key span { display: inline-flex; gap: 6px; align-items: center; }
.trend-key span::before { content: ''; width: 15px; border-top: 2px solid var(--theme-link); }
.trend-key span:nth-child(2)::before { border-color: var(--theme-danger); border-top-style: dashed; }
.trend-key span:last-child::before { border-color: var(--theme-success); border-top-style: dotted; }
.trend-plot { display: grid; grid-template-columns: auto minmax(0,1fr); gap: 3px 10px; grid-template-rows: minmax(56px,1fr) auto; }
.trend-range { display: flex; flex-direction: column; justify-content: space-between; text-align: right; }
.trend-range span:only-child { margin-block: auto; }
.trend-times { display: flex; justify-content: space-between; grid-column: 2; }
svg { display: block; width: 100%; height: 100%; min-height: 0; contain: size; }
path { fill: none; vector-effect: non-scaling-stroke; }
.trend-grid { stroke: var(--theme-border); }
.trend-trigger { stroke: var(--theme-danger); stroke-width: 1.5; stroke-dasharray: 7 4; }
.trend-recovery { stroke: var(--theme-success); stroke-width: 1.5; stroke-dasharray: 2 4; }
.trend-samples, .trend-markers { stroke: var(--theme-link); stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
.trend-markers { stroke-width: 5; }
@container (max-width: 580px) {
  .rule-trend { padding: 10px 12px; }
  .trend-key, .trend-summary { gap: 5px 10px; }
  .trend-plot { grid-template-rows: 82px auto; }
  .trend-times span:nth-child(2) { display: none; }
}
</style>
