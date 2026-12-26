<script setup lang="ts">
import { computed, ref } from 'vue'
import { ChevronDown } from 'lucide-vue-next'
import { fault, latency, stamp, statusLabels, type Check } from './projectRuntime'

const props = defineProps<{ item: Check; interval: number }>()
const rows = computed(() => props.item.observations ?? [])
const metric = computed(() => {
  if (rows.value.some(row => row.latencyMs != null)) return '耗时'
  if (rows.value.some(row => row.lastSeenAt != null && row.time > row.lastSeenAt)) return '距最近观测'
  return '状态'
})
const points = computed(() => rows.value.map(row => {
  const value = metric.value === '耗时' ? row.latencyMs :
    metric.value === '距最近观测' && row.lastSeenAt != null && row.time >= row.lastSeenAt ? row.time - row.lastSeenAt : null
  return { ...row, value }
}))
const max = computed(() => Math.max(0, ...points.value.map(p => p.value ?? 0)))
const hasCurve = computed(() => points.value.some((point,i) => i > 0 && point.value != null &&
  points.value[i-1].value != null && point.time - points.value[i-1].time <= props.interval * 1.5))
const first = computed(() => points.value[0]?.time)
const last = computed(() => points.value.at(-1)?.time)
const pos = (time: number) => !last.value || last.value === first.value ? 100 : (time - first.value) * 100 / (last.value - first.value)
const y = (value: number) => 94 - 88 * value / (max.value || 1)
const path = computed(() => {
  let d = ''
  let prior: number | undefined
  for (const p of points.value) {
    if (p.value == null) { prior = undefined; continue }
    d += (!prior || p.time - prior > props.interval * 1.5 ? 'M' : 'L') + pos(p.time) + ' ' + y(p.value)
    prior = p.time
  }
  return d
})
const picked = ref<number>()
const index = computed(() => {
  const i = points.value.findIndex(row => row.time === picked.value)
  return i < 0 ? points.value.length - 1 : i
})
const active = computed(() => points.value[index.value])
function inspect(event: PointerEvent) {
  const rect = (event.currentTarget as HTMLElement).getBoundingClientRect()
  const x = (event.clientX - rect.left) * 100 / rect.width
  picked.value = points.value.reduce((a,b) => Math.abs(pos(a.time) - x) < Math.abs(pos(b.time) - x) ? a : b).time
}
function display(value: number | null) {
  if (value == null || value < 1000) return latency(value)
  return (value / 1000).toLocaleString('zh-CN', { maximumFractionDigits: 3 }) + ' 秒'
}
const text = computed(() => active.value ? [stamp(active.value.time), statusLabels[active.value.status],
  ...(metric.value === '状态' ? [] : [metric.value + ' ' + display(active.value.value)]), active.value.summary].join(' · ') : '')
const faults = computed(() => points.value.filter(row => fault(row.status)).length)
const expanded = ref(false)
</script>

<template>
  <section class="observations" aria-label="近期巡检">
    <header>
      <h4>近期巡检</h4>
      <span v-if="points.length">{{ points.length }} 次</span>
      <span v-if="faults" data-state="warning">告警或异常 {{ faults }} 次</span>
      <span v-if="path">峰值 {{ display(max) }}</span>
      <button v-if="points.length" type="button" :aria-expanded="expanded" @click="expanded = !expanded">
        逐次记录<ChevronDown :size="15"/>
      </button>
    </header>
    <template v-if="active && last">
      <div class="trace" :class="{ categorical: !hasCurve }" role="slider" tabindex="0" :aria-label="item.name + '近期巡检'"
        aria-valuemin="1" :aria-valuemax="points.length" :aria-valuenow="index + 1" :aria-valuetext="text"
        @pointermove="inspect" @pointerdown="inspect" @pointerleave="picked = undefined"
        @keydown.left.down.prevent="picked = points[Math.max(0,index-1)].time" @keydown.right.up.prevent="picked = points[Math.min(index+1,points.length-1)].time"
        @keydown.home.prevent="picked = first" @keydown.end.prevent="picked = last" @blur="picked = undefined">
        <svg v-if="hasCurve" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
          <path :d="path" vector-effect="non-scaling-stroke" />
        </svg>
        <template v-for="point in points" :key="point.time">
          <i v-if="hasCurve && point.value != null" class="point" :style="{ left:pos(point.time)+'%',top:y(point.value)+'%' }" />
          <i class="tick" :data-state="point.status" :style="{ left:pos(point.time)+'%' }" />
        </template>
        <i class="cursor" :style="{ left:pos(active.time)+'%' }" />
      </div>
      <div class="axis"><time>{{ stamp(first).slice(11) }}</time><span>{{ hasCurve ? metric : '巡检状态' }}</span><time v-if="first !== last">{{ stamp(last).slice(11) }}</time></div>
      <div class="reading">
        <time>{{ stamp(active.time).slice(11) }}</time><b :data-state="active.status">{{ statusLabels[active.status] }}</b>
        <b v-if="path">{{ metric }} {{ display(active.value) }}</b><span>{{ active.summary }}</span>
      </div>
      <div v-if="expanded" class="scroll">
        <table aria-label="逐次巡检记录">
          <thead><tr><th>巡检时间</th><th>状态</th><th v-if="path">{{ metric }}</th><th>最近观测</th><th>诊断摘要</th></tr></thead>
          <tbody><tr v-for="p in [...points].reverse()" :key="p.time">
            <td data-label="巡检时间">{{ stamp(p.time) }}</td><td data-label="状态" :data-state="p.status">{{ statusLabels[p.status] }}</td>
            <td v-if="path" :data-label="metric">{{ display(p.value) }}</td><td data-label="最近观测">{{ stamp(p.lastSeenAt) }}</td><td data-label="诊断摘要">{{ p.summary }}</td>
          </tr></tbody>
        </table>
      </div>
    </template>
    <p v-else>暂无逐次巡检记录</p>
  </section>
</template>

<style scoped>
header,.axis,.reading { display:flex; flex-wrap:wrap; align-items:center; gap:4px 12px }
header,p,.reading span,.axis { color:var(--theme-text-muted) }
header,p,.reading { font-size:13px }
h4 { margin:0; color:var(--theme-text); font-size:14px }
header button { border:0; margin-left:auto; padding:0; color:var(--theme-link) }
[aria-expanded=true] svg { transform:rotate(180deg) }
.trace { position:relative; height:68px; margin:8px 4px 0; cursor:crosshair; border-bottom:1px solid var(--business-rule); touch-action:pan-y }
.trace:focus-visible { outline:2px solid var(--theme-focus); outline-offset:4px }
.trace.categorical { height:8px }
.trace svg { display:block; width:100%; height:100% }
.trace path { stroke:var(--theme-chart-primary); fill:none; stroke-width:1.75 }
.trace i { position:absolute; transform:translateX(-50%) }
.point { width:4px; height:4px; background:var(--theme-chart-primary); border-radius:50%; margin-top:-2px }
.tick { width:4px; height:5px; bottom:-6px; background:currentColor }
.categorical .tick { height:8px; bottom:0 }
.cursor { border-left:1px dashed var(--theme-text-subtle); inset-block:0 }
.axis { margin-top:8px; font-size:12px; justify-content:space-between }
.reading { padding-top:4px }
.scroll { overflow:auto; max-height:216px; margin-top:8px }
table { width:100%; border-spacing:0; white-space:nowrap; text-align:left; font-size:13px }
th,td { padding:8px; border-bottom:1px solid var(--business-rule) }
th { position:sticky; top:0; background:var(--theme-surface-muted); color:var(--theme-text-muted); font-weight:500 }
</style>
