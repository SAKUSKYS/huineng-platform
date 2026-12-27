<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { ChartNoAxesCombined } from 'lucide-vue-next'
import { clock, rounded, stamp, states, valueText, type Sensor, type Trend } from './watch'

const props = defineProps<{ sensor?: Sensor; end:number; trend?: Trend | null; minutes: number; loading: boolean }>()
defineEmits<{ range: [value: number] }>()
const cursor = ref<number>()
const series = computed(() => props.trend && props.trend.id === props.sensor?.id && props.trend.minutes === props.minutes
  ? props.trend.samples : [])
const readings = computed(() => series.value.flatMap(([,v]) => v === null ? [] : [v]))
const digital = computed(() => !!props.sensor?.labels.length)
const low = computed(() => digital.value ? 0 : Math.min(...readings.value))
const high = computed(() => digital.value ? props.sensor!.labels.length - 1 : Math.max(...readings.value))
const start = computed(() => props.end - props.minutes * 60000)
function x(t: number) { return 100 * (t - start.value) / (props.minutes * 60000) }
function y(v: number) {
  return high.value > low.value ? 92 - (v - low.value) * 84 / (high.value - low.value) : 50
}
const graph = computed(() => {
  let d = '', prev = 0
  for (const [t,v] of series.value) {
    if (v === null) { prev = 0; continue }
    const px = x(t).toFixed(3), py = y(v).toFixed(2)
    const gap = !prev || t - prev > Math.max(120000, props.minutes * 600)
    d += gap ? 'M'+px+' '+py+'h.35' : digital.value ? 'H'+px+'V'+py : 'L'+px+' '+py
    prev = t
  }
  return d
})
const hovered = computed(() => cursor.value != null && series.value.length
  ? series.value.reduce((best,row) => Math.abs(row[0]-cursor.value!) < Math.abs(best[0]-cursor.value!) ? row : best) : null)
function inspect(e: PointerEvent) {
  const rect = (e.currentTarget as HTMLElement).getBoundingClientRect()
  cursor.value = start.value + Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width)) * props.minutes * 60000
}
function move(by: number) {
  const i = hovered.value ? series.value.indexOf(hovered.value) : series.value.length - 1
  cursor.value = series.value[Math.max(0, Math.min(i + by, series.value.length - 1))]?.[0]
}
const changes = computed(() => series.value.filter(([,v],i) => i && v != null &&
  series.value[i-1]![1] != null && v !== series.value[i-1]![1]).length)
watch(() => [props.sensor?.id, props.minutes], ([s,m], prev) => {
  if (s !== prev?.[0] || m !== prev?.[1]) cursor.value = undefined
})
</script>
<template>
  <section class="business-surface watch-panel fire-trend">
    <div class="watch-head">
      <h2><ChartNoAxesCombined :size="16"/>测点趋势</h2>
      <div class="watch-segments">
        <button v-for="n in [30,360,1440]" :key="n" :aria-pressed="minutes === n" @click="$emit('range',n)">{{ n === 30 ? '30 分' : (n / 60) + ' 时' }}</button>
      </div>
    </div>
    <div v-if="sensor" class="fire-trend-main">
      <div class="watch-spread"><b>{{ sensor.zone }} · {{ sensor.name }}</b><strong :class="sensor.state">{{ sensor.state==='offline' ? '离线' : sensor.value == null ? states[sensor.state] : valueText(sensor) }}</strong></div>
      <template v-if="readings.length">
        <div class="trend-plot" tabindex="0" role="group" aria-label="趋势采样，左右键查看"
          @pointermove="inspect" @pointerdown="inspect" @pointerleave="cursor = undefined" @blur="cursor = undefined"
          @keydown.left.prevent="move(-1)" @keydown.right.prevent="move(1)" @keydown.esc="cursor = undefined">
          <span class="plot-label top">{{ digital ? sensor.labels[high] : rounded(high) }}</span>
          <span class="plot-label bottom">{{ digital ? sensor.labels[low] : rounded(low) }}</span>
          <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
            <path v-for="v in [8,50,92]" :key="v" :d="'M0 '+v+'H100'" stroke-dasharray="3 4" stroke="var(--theme-border)" vector-effect="non-scaling-stroke"/>
            <path :d="graph" stroke="var(--theme-link)" fill="none" stroke-linejoin="round" stroke-linecap="round" stroke-width="1.7" vector-effect="non-scaling-stroke"/>
          </svg>
          <div v-if="hovered" class="plot-probe" :style="{left:x(hovered[0])+'%'}">
            <i v-if="hovered[1] != null" :style="{top:y(hovered[1])+'%'}" />
            <span :class="{reverse:x(hovered[0])>50}">{{ stamp(hovered[0]) }}<b>{{ valueText(sensor,hovered[1]) }} · {{ states[hovered[2]] }}</b></span>
          </div>
        </div>
        <div class="watch-spread watch-muted plot-time"><span v-for="i in [0,1,2]" :key="i">{{ clock(start+minutes*30000*i).slice(0,5) }}</span></div>
        <div class="watch-spread watch-muted">
          <span v-if="digital">变位 {{ changes }} 次</span><span v-else>范围 {{ rounded(low) }} – {{ rounded(high) }} {{ sensor.unit }}</span>
          <span>{{ sensor.gatewayId }} · {{ clock(sensor.time) }}</span>
        </div>
      </template>
      <p v-else class="watch-empty">{{ loading ? '读取趋势中…' : '该时段无有效读数' }}</p>
    </div>
    <p v-else class="watch-empty">暂无测点</p>
  </section>
</template>
