<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { bucket, clock, latency, stamp, statusLabels, type Check, type Sample } from './projectRuntime'

const props = defineProps<{ item: Check; start: number; count: number; samples: Map<number, Sample> }>()
// A slot denotes the worst observed state in that interval. A gap is never interpolated.
const segments = computed(() => {
  const paths = new Map<string, string>()
  for (let n = 0; n < props.count; n++) {
    const state = props.samples.get(props.start + n * bucket)?.states[props.item.id]
    if (state) paths.set(state, (paths.get(state) ?? '') + `M${n} 0h1v1h-1Z`)
  }
  return [...paths]
})
const hover = ref(false)
const cursor = ref(props.count - 1)
watch(() => props.count, n => { cursor.value = n - 1 })
function inspect(event: PointerEvent) {
  const box = (event.currentTarget as HTMLElement).getBoundingClientRect()
  cursor.value = Math.max(0, Math.min(props.count - 1, Math.floor((event.clientX - box.left) * props.count / box.width)))
  hover.value = true
}
const top = computed(() => {
  const time = props.start + cursor.value * bucket
  const sample = props.samples.get(time)
  const status = sample?.states[props.item.id]
  const ms = props.item.id === 'api' ? sample?.apiMs : props.item.group === 'database' ? sample?.dbMs : null
  return `${stamp(time).slice(5, 16)}–${clock(time + bucket)}  ${status ? statusLabels[status] : '无采样'}` +
    (ms == null ? '' : ` · 峰值 ${latency(ms)}`)
})
</script>

<template>
  <div class="strip" :class="{ hover }" @pointermove="inspect" @pointerleave="hover = false">
    <svg :viewBox="`0 0 ${count} 1`" preserveAspectRatio="none" aria-hidden="true">
      <path v-for="[state, d] in segments" :key="state" :d="d" :data-state="state" fill="currentColor"/>
    </svg>
    <input type="range" min="0" :max="count - 1" step="1" v-model.number="cursor"
      :aria-label="item.name + '状态时间轴'" :aria-valuetext="top" @keydown="hover = false" />
    <i :style="{ left: ((cursor + .5) * 100 / count) + '%' }"></i>
    <span aria-hidden="true">{{ top }}</span>
  </div>
</template>

<style scoped>
.strip { position:relative; display:grid; align-items:center; height:36px; min-width:0 }
.strip svg { width:100%; height:14px; background:color-mix(in srgb, var(--theme-text-muted) 10%, transparent); border-radius:min(3px, var(--business-control-radius)) }
.strip path[data-state=ok] { opacity:.8 }
.strip path[data-state=disabled] { opacity:.4 }
.strip input { position:absolute; width:100%; inset:0; height:100%; margin:0; cursor:crosshair; opacity:0 }
.strip i,.strip span { position:absolute; pointer-events:none; display:none }
.strip i { width:2px; height:22px; background:var(--theme-text); transform:translateX(-50%) }
.strip span { z-index:1; bottom:calc(100% - 4px); right:0; width:max-content; max-width:100%; padding:8px; line-height:1.45; background:var(--theme-surface-raised); border:1px solid var(--theme-input-border); color:var(--theme-text); border-radius:var(--business-control-radius); box-shadow:0 4px 16px #0002 }
.strip:is(.hover,:focus-within) :is(i,span) { display:block }
.strip:has(input:focus-visible) { outline:2px solid var(--theme-focus); outline-offset:2px }
</style>
