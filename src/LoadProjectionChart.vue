<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { numberText } from './energy'
import { slotLabel, type Power } from './loadPlanning'
import ChartTraceReveal from './ChartTraceReveal.vue'

const props = defineProps<{
  slots: { index: number; label: string; low: Power; high: Power; target: Power; forecast: Power; actual: Power; exceeded: boolean }[]
  index: number; selection: string; baseline?: Power[]; period?: { from: number; to: number }
}>()
const emit = defineEmits<{ select: [number] }>()
const width = ref(720)
const svg = ref<SVGSVGElement>()
const reveal = ref<InstanceType<typeof ChartTraceReveal>>()
let observer: ResizeObserver | undefined
onMounted(() => {
  observer = new ResizeObserver(([entry]) => { if (entry.contentRect.width) width.value = entry.contentRect.width })
  observer.observe(svg.value!)
})
onBeforeUnmount(() => observer?.disconnect())

const series = computed(() => [
  { key: 'reference', name: props.period ? '基线' : props.baseline ? '编制基准' : '同期均值', values: props.baseline ?? props.slots.map(s => s.forecast) },
  ...(props.baseline ? [{ key: 'plan', name: props.period ? '目标负荷' : '计划', values: props.slots.map(s => s.target) }] : []),
  { key: 'actual', name: '实绩', values: props.slots.map(s => s.actual) },
])
const range = computed(() => {
  const values = series.value.flatMap(s => s.values.flatMap(v => v ?? []))
  if (!props.baseline) for (const slot of props.slots) if (slot.low !== null) values.push(slot.low, slot.high!)
  const low = Math.min(0, ...values)
  const high = Math.max(0, ...values)
  const raw = (high - low || 1) / 4
  const unit = 10 ** Math.floor(Math.log10(raw))
  const step = [1, 2, 2.5, 5, 10].find(n => n * unit >= raw)! * unit
  const first = Math.floor(low / step)
  const last = Math.ceil((high === low ? 1 : high) / step)
  return { min: first * step, max: last * step, ticks: Array.from({ length: last - first + 1 }, (_, i) => (first + i) * step) }
})
const left = computed(() => Math.max(44, ...range.value.ticks.map(t => numberText(t).length * 7 + 13)))
const step = computed(() => (width.value - left.value - 14) / 48)
const x = (i: number) => left.value + i * step.value
const y = (v: number) => 175 - (v - range.value.min) / (range.value.max - range.value.min) * 156
function path(values: Power[]) {
  return values.map((v, i) => v === null ? '' :
    (values[i - 1] == null ? 'M' + x(i) + ' ' + y(v) : 'V' + y(v)) + 'H' + x(i + 1)).join(' ')
}
function pick(event: PointerEvent) {
  const i = Math.floor((event.clientX - svg.value!.getBoundingClientRect().left - left.value) / step.value)
  reveal.value?.finish()
  emit('select', Math.min(47, Math.max(0, i)))
}
</script>
<template>
  <header class="energy-panel-head">
    <h2>{{ period ? '响应曲线' : '日内负荷' }} <small>kW</small></h2>
    <div class="legend">
      <span v-if="!baseline"><i class="interval" />同期范围</span>
      <span v-for="item in series" :key="item.key"><i :class="item.key" />{{ item.name }}</span>
    </div>
  </header>
  <svg ref="svg" :viewBox="'0 0 ' + width + ' 204'" role="img" aria-label="半小时平均功率对比，点击选择时段"
    @pointerdown="pick" @pointermove="($event.buttons === 1 && $event.pointerType === 'mouse') && pick($event)">
    <g v-for="tick in range.ticks" :key="tick">
      <line :x1="left" :x2="x(48)" :y1="y(tick)" :y2="y(tick)" class="grid" />
      <text :x="left - 6" :y="y(tick) + 4" text-anchor="end">{{ numberText(tick) }}</text>
    </g>
    <text v-for="i in (width < 480 ? [0,12,24,36,48] : [0,6,12,18,24,30,36,42,48])" :key="i" :x="x(i)" y="197"
      :text-anchor="i === 0 ? 'start' : i === 48 ? 'end' : 'middle'">{{ slotLabel(i) }}</text>
    <rect v-if="period" :x="x(period.from)" :width="step * (period.to - period.from)" y="10" height="168" fill="var(--theme-chart-3)" opacity=".12" />
    <rect :x="x(index)" :width="step" y="10" height="168" fill="var(--energy-accent)" opacity=".12" />
    <ChartTraceReveal ref="reveal" :selection="selection" :ready="true" :left="left" :right="x(48)" :height="204">
      <g v-if="!baseline" class="interval">
        <template v-for="s in slots" :key="s.index">
          <rect v-if="s.low !== null && s.high !== null" :x="x(s.index)" :y="y(s.high)" :width="step + .2" :height="y(s.low) - y(s.high)" />
        </template>
      </g>
      <g v-for="item in series" :key="item.key" :class="item.key">
        <path :d="path(item.values)" :class="{ dashed: item.key === 'reference' && baseline }" />
        <circle v-if="item.values[index] !== null" :cx="x(index + .5)" :cy="y(item.values[index]!)" r="4" />
      </g>
      <g v-for="s in slots.filter(s => s.exceeded)" :key="s.index">
        <rect :x="x(s.index) + 1" y="178" :width="Math.max(1, step - 2)" height="3" fill="var(--energy-warning)" />
      </g>
    </ChartTraceReveal>
  </svg>
  <label class="slider">时段 <output>{{ slots[index].label }}</output>
    <input type="range" min="0" max="47" :value="index" aria-label="查看半小时段" @input="emit('select', Number(($event.target as HTMLInputElement).value))">
  </label>
</template>
<style scoped>
svg { width: 100%; height: 204px; display: block; cursor: crosshair; touch-action: pan-y; }
.grid { stroke: var(--theme-chart-grid); stroke-dasharray: 3 4; }
text { fill: var(--theme-chart-axis); font-size: 11px; }
.legend, .legend span, .slider { display: flex; gap: 9px; align-items: center; color: var(--energy-soft); font-size: 12px; }
.legend span { gap: 4px; }
.legend i { width: 12px; height: 3px; background: currentColor; }
.legend .interval { height: 8px; opacity: .3; }
.reference, .interval { color: var(--theme-chart-primary); }
.interval { fill: currentColor; opacity: .16; }
.plan { color: var(--theme-chart-3); }
.actual { color: var(--theme-chart-2); }
path { stroke: currentColor; stroke-width: 2; fill: none; }
path.dashed { stroke-dasharray: 4 3; }
circle { fill: currentColor; stroke: var(--theme-surface); stroke-width: 1.5; }
.slider { border-top: 1px solid var(--energy-rule); margin-top: 6px; padding: 10px 12px; }
output { color: var(--energy-text); }
input { flex: 1; min-width: 0; accent-color: var(--energy-accent); }
</style>
