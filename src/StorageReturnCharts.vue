<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import { coverageText } from './energy'
import { siteDateTime } from './energyCalendar'
import { number } from './storageOperations'
import { colors, returnMetrics, returnSeries, series, tariffFigures, type ReturnMetric, type ReturnRow, type ReturnSeries } from './storageReturns'

const props = defineProps<{ rows: ReturnRow[]; hourly: boolean }>()
const hidden = reactive<Record<ReturnMetric, Set<ReturnSeries>>>({ charge: new Set(), discharge: new Set(), expense: new Set(), income: new Set() })
const charts = computed(() => returnMetrics.map(metric => ({
  ...metric, ...returnSeries(props.rows, metric.id, hidden[metric.id], props.hourly),
})))
const pinned = ref<number>()
const hovered = ref<number>()
const active = computed(() => {
  const time = hovered.value ?? pinned.value
  const row = time == null ? undefined : props.rows.find(r => r.start <= time && time < r.end)
  return row ?? [...props.rows].reverse().find(r => r.duration && (r.charge || r.discharge)) ??
    [...props.rows].reverse().find(r => r.duration) ?? props.rows.at(-1)
})
const figures = computed(() => active.value ? tariffFigures(active.value) : [])
function reading(metric: ReturnMetric, kind: ReturnSeries) {
  const item = kind === '总' ? active.value : figures.value.find(row => row.kind === kind)
  return item?.duration ? number(item[metric], 2) : '—'
}
function toggle(metric: ReturnMetric, kind: ReturnSeries) {
  const values = hidden[metric]
  if (values.has(kind)) values.delete(kind)
  else values.add(kind)
}
function restore() {
  Object.values(hidden).forEach(values => values.clear())
  pinned.value = hovered.value = undefined
}
function move(event: KeyboardEvent, delta: number) {
  const target = event.currentTarget as HTMLElement
  const next = delta > 0 ? target.nextElementSibling : target.previousElementSibling
  if (next instanceof HTMLButtonElement) next.focus()
}
watch(() => props.hourly, restore)
</script>

<template>
  <div class="return-charts" v-if="active">
    <div class="chart-context">
      <span>{{ siteDateTime(active.start, true) }} 至 {{ siteDateTime(active.end, true) }}</span>
      <span>覆盖 {{ coverageText(active.coverage) }} · {{ active.duration ? '价差收益 ' + number(active.net, 2) + ' 元' : '无连续记录' }}</span>
      <button type="button" class="microgrid-link" @click="restore">恢复图表</button>
    </div>
    <div class="return-grid">
      <section v-for="chart in charts" :key="chart.id" :aria-label="chart.label + '图'" :data-metric="chart.id" class="return-chart">
        <div class="chart-header">
          <h3>{{ chart.label }} <small>{{ chart.unit }}</small></h3>
          <div class="chart-legend" role="group" :aria-label="chart.label + '图例'">
            <button v-for="kind in series" :key="kind" type="button" :aria-label="kind"
              :aria-pressed="!hidden[chart.id].has(kind)" @click="toggle(chart.id,kind)">
              <i :style="{background:colors[kind]}" :class="{ line: kind === '总' }" />{{ kind }}
              <b>{{ reading(chart.id,kind) }}</b>
            </button>
          </div>
        </div>
        <div class="chart-axis">
          <span v-for="n in [1,.5,0]" :key="n">{{ Number((chart.ceiling * n).toPrecision(4)) }}</span>
        </div>
        <div class="chart-plot" @mouseleave="hovered = undefined">
          <div class="chart-bars">
            <div v-for="(pt, i) in chart.points" :key="i" class="chart-slot" :class="{ gap: !pt.row.duration, active: active === pt.row }">
              <i v-for="bar in pt.columns" :key="bar.name" :data-band="bar.name" :style="{ background: colors[bar.name], height: bar.size + '%' }" />
              <span v-if="i % Math.ceil(chart.points.length / 5) === 0">{{ pt.tick }}</span>
            </div>
          </div>
          <svg v-if="chart.path" aria-hidden="true" viewBox="0 0 100 100" preserveAspectRatio="none">
            <path :d="chart.path" :stroke="colors['总']" fill="none" stroke-width="1.6" stroke-linejoin="round" vector-effect="non-scaling-stroke" />
          </svg>
          <div v-if="chart.path" class="chart-marks" aria-hidden="true">
            <template v-for="(pt,i) in chart.points" :key="i">
              <i v-if="pt.row.duration" :class="{ picked: active === pt.row }" :style="{left:pt.x+'%',top:pt.y+'%'}" />
            </template>
          </div>
          <div class="chart-readers">
            <button v-for="(pt,i) in chart.points" :key="i" type="button" :tabindex="active === pt.row ? 0 : -1"
              :aria-label="pt.row.label + ' ' + (pt.row.duration ? number(pt.row[chart.id],2) + ' ' + chart.unit : '无记录')"
              :aria-pressed="pinned === pt.row.start"
              @mouseenter="hovered = pt.row.start" @focus="hovered = pt.row.start" @blur="hovered = undefined"
              @keydown.left.prevent="move($event,-1)" @keydown.right.prevent="move($event,1)"
              @click="pinned = pt.row.start" />
          </div>
          <span v-if="hidden[chart.id].size === series.length" class="chart-hidden">图例已全部隐藏</span>
        </div>
      </section>
    </div>
    <p class="microgrid-chart-meta">斜纹为缺测时段</p>
  </div>
</template>

<style scoped>
.return-charts { font-size: 12px; font-variant-numeric: tabular-nums; color: var(--theme-text-muted); }
.chart-context,.chart-header,.chart-legend,.chart-legend button { display: flex; align-items: center; }
.chart-context,.chart-header,.chart-legend { flex-wrap: wrap; }
.chart-context { gap: 4px 16px; padding: 4px 16px; background: var(--theme-surface-muted); }
.chart-context button { margin-left: auto; }
.return-grid { display: grid; grid-template-columns: repeat(2,minmax(0,1fr)); gap: 1px; background: var(--business-rule); }
.return-chart { display: grid; grid-template-columns: max-content minmax(0,1fr); gap: 8px; padding: 8px 24px 32px 16px; background: var(--theme-surface); }
.chart-header { grid-column: 1 / -1; justify-content: space-between; gap: 4px 8px; }
.chart-header h3 { margin: 0; font-size: 14px; font-weight: 620; color: var(--theme-text); }
.chart-header small { font-size: 12px; color: var(--theme-text-muted); font-weight: 400; }
.chart-legend { gap: 0 8px; }
.chart-legend button { min-height: 32px; padding: 0; gap: 4px; font: inherit; border: none; background: none; color: inherit; }
.chart-legend button[aria-pressed=false] { opacity: .6; text-decoration: line-through; }
.chart-legend button:hover { color: var(--theme-link); }
.chart-legend b { color: var(--theme-text); font-weight: 550; min-width: 3.5ch; text-align: right; }
.chart-legend i { width: 8px; height: 8px; }
.chart-legend .line { width: 12px; height: 2px; }
.chart-axis { display: flex; flex-direction: column; justify-content: space-between; margin-block: -7px; text-align: end; line-height: 14px; font-size: 11px; }
.chart-plot { height: clamp(106px,15vh,176px); position: relative; border-block: 1px solid var(--theme-chart-grid); }
.chart-plot::before { position: absolute; content: ''; top: 50%; width: 100%; border-top: 1px dashed var(--theme-chart-grid); }
.chart-plot > :is(svg,div) { display: flex; position: absolute; inset: 0; width: 100%; height: 100%; overflow: visible; }
.chart-slot,.chart-readers button { flex: 1; min-width: 0; }
.chart-slot { display: flex; flex-direction: column-reverse; align-items: center; position: relative; }
.chart-slot i { width: min(60%,32px); opacity: .88; }
.chart-slot.gap { background: repeating-linear-gradient(135deg, transparent, transparent 4px, var(--theme-chart-grid) 4px, var(--theme-chart-grid) 5px); }
.chart-slot.active { box-shadow: inset 0 0 0 1px var(--theme-link); background-color: var(--theme-accent-soft); }
.chart-slot span { position: absolute; top: calc(100% + 8px); white-space: nowrap; font-size: 11px; }
.chart-marks i { position: absolute; width: 4px; height: 4px; border-radius: 50%; background: var(--theme-danger); transform: translate(-50%,-50%); }
.chart-marks i.picked { width: 7px; height: 7px; box-shadow: 0 0 0 1px var(--theme-surface); }
.chart-readers button { padding: 0; border: 0; background: transparent; }
.chart-hidden { position: absolute; inset: 40% 0 auto; text-align: center; pointer-events: none; }
@container storage (max-width: 850px) {
  .return-grid { grid-template-columns: minmax(0,1fr); }
  .return-chart { padding-inline: 16px; }
}
</style>
