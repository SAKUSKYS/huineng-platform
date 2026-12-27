<script setup lang="ts">
import { computed, defineAsyncComponent, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue'
import { ChevronLeft, ChevronRight, Crosshair, Pause, Play, RefreshCw } from 'lucide-vue-next'
import OpsDialog from './OpsDialog.vue'
import DistributionDiagram from './DistributionDiagram.vue'
import { apiFetch } from './session'
import { provideSimulationSwitch } from './simulationSwitch'
import { trendTime } from './trendReview'
import { canOpen } from './permissions'
import { isDistributionProject } from './projectProfile'
import { transformerKva } from './distributionRoom'
import type { Point } from './model'

type Frame = { time: number; readings: ([number, number] | null)[]; breakBefore: boolean }
type Scene = {
  alarmId: string; point: string; triggerFrame: number | null; triggerAt: number; generatedAt: number
  gatewayId: string; source: string; state: string; truncated: boolean; template: boolean
  points: Pick<Point, 'id'|'name'|'device'|'unit'>[]; frames: Frame[]
  events: { point: string; start: number; end: number | null; level: number }[]
}
const props = defineProps<{ alarmId: string; point: string; triggerAt: number }>()
defineEmits<{ close: [] }>()
// Descendants, including an instrument panel, must never inherit live switch actions.
provideSimulationSwitch()
const SceneModel = defineAsyncComponent(() => import('./AlarmSceneModel.vue'))
const data = shallowRef<Scene>()
const loading = ref(false), error = ref(''), index = ref(0), speed = ref(5)
const selected = ref(props.point)
const mode = ref<'line'|'model'|'table'>('table')
const playing = ref(false)
let request: AbortController | undefined
let timer = 0
const frames = computed(() => data.value?.frames ?? [])
const frame = computed(() => frames.value[index.value])
const trigger = computed(() => Math.max(0, frames.value.findIndex(f => f.time === data.value?.triggerFrame)))
const end = computed(() => frames.value.length - 1)
const device = computed(() => selected.value.split('.')[0])
const active = (key: string, at: number) => data.value?.events.some(e => e.point === key && e.start <= at && (e.end == null || e.end > at))
const points = computed<Point[]>(() => !frame.value ? [] : (data.value?.points ?? []).map((p, i) => {
  const pair = frame.value.readings[i]
  return { ...p, value: pair?.[1] ?? null, time: pair?.[0] ?? frame.value.time,
    quality: !pair ? 'stale' : active(p.id, frame.value.time) ? 'alarm' : 'good' }
}))
const directory = computed(() => new Map(points.value.map(p => [p.id, p])))
const devices = computed(() => [...new Map(points.value.map(p => [p.id.split('.')[0], p.device])).entries()])
const choices = computed(() => points.value.filter(p => p.id.startsWith(device.value + '.')))
const row = computed(() => directory.value.get(selected.value))
const hasDiagram = computed(() => data.value?.template && directory.value.has('in1.s') && canOpen('live'))
const hasModel = computed(() => canOpen('twin') && /^(in1|out[1-4]|hv-(pt|in|spare|t1)|pv1|ess1)$/.test(device.value))
const load = computed(() => {
  const power = directory.value.get('hv-t1.kva')?.value
  return isDistributionProject && power != null ? (power / transformerKva * 100).toFixed(1) + '%' : '—'
})
const timeText = (at: number) => trendTime(at, true).slice(11)
const display = (p: Point) => p.value == null ? '—' : p.id.endsWith('.s') ? (p.value ? '合闸' : '分闸') : p.value + ' ' + p.unit
function selectDevice(id: string) {
  const first = points.value.find(p => p.id === id + '.p') ?? points.value.find(p => p.id.startsWith(id + '.'))
  if (first) selected.value = first.id
  if (mode.value === 'model' && !hasModel.value) mode.value = 'table'
}
const series = computed(() => {
  const column = data.value?.points.findIndex(p => p.id === selected.value) ?? -1
  const numbers = frames.value.map(f => f.readings[column]?.[1] ?? null)
  const valid = numbers.filter((x): x is number => x != null)
  const high = Math.max(...valid), low = Math.min(...valid)
  let path = ''
  for (const [i, v] of numbers.entries()) {
    if (v == null) continue
    const y = high === low ? 36 : 66 - 60 * (v-low) / (high-low)
    path += (numbers[i-1] == null || frames.value[i].breakBefore ? 'M' : 'L') + x(i) + ' ' + y
  }
  return { path, high, low, valid: valid.length }
})
function x(i: number) {
  if (end.value < 1) return 500
  return (frames.value[i].time-frames.value[0].time)*1000 / (frames.value[end.value].time-frames.value[0].time)
}
function scrub(at: number) {
  const next = frames.value.findIndex(f => f.time >= at)
  if (next < 0) return seek(end.value)
  seek(next && frames.value[next].time - at > at - frames.value[next - 1].time ? next - 1 : next)
}
function pause() { playing.value = false; window.clearTimeout(timer) }
function seek(i: number) { pause(); index.value = Math.max(0, Math.min(end.value, i)) }
function schedule() {
  if (index.value >= end.value || document.hidden) return pause()
  const next = frames.value[index.value+1]
  const ms = next.breakBefore ? 500 : (next.time-frame.value.time)/speed.value
  timer = window.setTimeout(() => {
    index.value++
    if (next.breakBefore) pause()
    else schedule()
  }, Math.max(25, ms))
}
function togglePlay() {
  if (playing.value) return pause()
  if (index.value >= end.value) index.value = 0
  playing.value = true
  schedule()
}
async function loadScene() {
  if (loading.value) return
  pause()
  loading.value = true
  error.value = ''
  const controller = request = new AbortController()
  try {
    const res = await apiFetch('/api/alarm-scene?id=' + encodeURIComponent(props.alarmId),
      { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(12000)]), cache: 'no-store' })
    if (!res.ok) {
      if ([401,403,404,409].includes(res.status)) data.value = undefined
      throw new Error()
    }
    const next: Scene = await res.json()
    if (controller.signal.aborted) return
    if (next.alarmId !== props.alarmId || next.point !== props.point || next.triggerAt !== props.triggerAt ||
        !Array.isArray(next.frames) || !Array.isArray(next.points) || !Array.isArray(next.events) ||
        !next.frames.every((f,i,a) => Number.isSafeInteger(f.time) && (!i || f.time > a[i-1].time)
          && f.readings.length === next.points.length)) throw new Error()
    const first = !data.value
    const before = frame.value?.time
    data.value = next
    if (!next.frames.length) { error.value = '该告警没有同步回放记录'; return }
    const found = frames.value.findIndex(f => f.time === before)
    index.value = found >= 0 ? found : trigger.value
    if (first) mode.value = hasDiagram.value ? 'line' : 'table'
  } catch {
    if (!controller.signal.aborted) error.value = data.value ? '刷新失败 · 保留上次回放' : '当前无法读取同步回放'
  } finally { loading.value = false }
}
onMounted(() => { void loadScene(); document.addEventListener('visibilitychange', pause) })
onBeforeUnmount(() => { pause(); request?.abort(); document.removeEventListener('visibilitychange', pause) })
</script>

<template>
  <OpsDialog title="事故同步回放" class="scene-dialog" :subtitle="trendTime(triggerAt, true) + ' · ' + point" @close="$emit('close')">
    <div class="scene-view">
      <div class="scene-actions">
        <div class="business-segments" aria-label="回放视图">
          <button v-if="hasDiagram" :aria-pressed="mode==='line'" @click="mode='line'">一次图</button>
          <button v-if="hasModel" :aria-pressed="mode==='model'" @click="mode='model'">三维设备</button>
          <button :aria-pressed="mode==='table'" @click="mode='table'">同步读数</button>
        </div>
        <span v-if="data">{{ data.gatewayId }} · {{ data.state==='recording' ? '采集中' : '历史快照' }}</span>
        <span v-if="data?.truncated" class="notice">部分帧</span>
        <button class="ops-button" :disabled="loading" @click="loadScene"><RefreshCw :size="13"/>刷新</button>
      </div>
      <p v-if="error || !data" role="status">{{ error || '正在读取回放' }}</p>
      <template v-if="data && frame">
        <nav aria-label="回放设备">
          <button v-for="[id,label] of devices" :key="id" :aria-pressed="id===device" @click="selectDevice(id)">{{ label }}</button>
        </nav>
        <div class="scene-grid">
          <section class="scene-visual">
            <DistributionDiagram v-if="mode==='line'" replay :points="directory" :offline="false" :load="load"/>
            <SceneModel v-else-if="mode==='model'" :points="points" :device="device" :time="frame.time" :source="data.source" />
            <div v-else class="scene-table">
              <button v-for="p in points" :key="p.id" :aria-pressed="p.id===selected" :class="p.quality" @click="selected=p.id">
                <small>{{ p.device }} · {{ p.name }}</small><strong>{{ display(p) }}</strong>
              </button>
            </div>
          </section>
          <aside>
            <div class="scene-time"><strong>{{ timeText(frame.time) }}</strong><span>{{ index+1 }} / {{ frames.length }}</span></div>
            <div v-if="frame.breakBefore" class="notice">前段采样间断</div>
            <button v-for="p of choices" :key="p.id" :class="p.quality" :aria-pressed="selected===p.id" @click="selected=p.id">
              <span>{{ p.name }}</span><strong>{{ display(p) }}</strong>
            </button>
            <section v-if="data.events.length" class="scene-events">
              <button v-for="(e, i) of data.events" :key="i" :class="{alarm:active(e.point,frame.time)}"
                @click="selected=e.point;seek(Math.max(0,frames.findIndex(f=>f.time>=e.start)));if(!hasModel && mode==='model')mode='table'">
                <span>{{ timeText(e.start) }}</span><strong>{{ e.point }}</strong>
              </button>
            </section>
          </aside>
        </div>
        <div v-if="row" class="scene-time">
          <span>{{ row.device }} · {{ row.name }}　<strong>{{ display(row) }}</strong></span>
          <span>{{ row.value == null ? '缺测' : '采样 ' + timeText(row.time) }}</span>
        </div>
        <div class="scene-plot">
          <svg viewBox="0 0 1000 72" preserveAspectRatio="none" aria-label="回放趋势">
            <path :d="series.path" stroke="currentColor" stroke-width="1.6" fill="none" vector-effect="non-scaling-stroke"/>
            <path :d="'M'+x(trigger)+' 0v72'" stroke="var(--theme-warning)" stroke-dasharray="4 3" vector-effect="non-scaling-stroke"/>
            <path :d="'M'+x(index)+' 0v72'" stroke="var(--theme-text)" vector-effect="non-scaling-stroke"/>
          </svg>
          <span v-if="!series.valid">该时段无有效采样</span>
          <input type="range" aria-label="回放进度" :aria-valuetext="timeText(frame.time)" :value="frame.time"
            :min="frames[0].time" :max="frames[end].time" :disabled="!end"
            @keydown.left.prevent="seek(index-1)" @keydown.right.prevent="seek(index+1)"
            @input="scrub(Number(($event.target as HTMLInputElement).value))" />
        </div>
        <div class="scene-controls">
          <small>{{ timeText(frames[0].time) }}</small>
          <button class="ops-button" aria-label="上一帧" :disabled="index<=0" @click="seek(index-1)"><ChevronLeft :size="15"/></button>
          <button class="ops-button" :disabled="!end" @click="togglePlay"><Pause v-if="playing" :size="15"/><Play v-else :size="15"/>{{ playing ? '暂停' : '播放' }}</button>
          <button class="ops-button" aria-label="下一帧" :disabled="index>=end" @click="seek(index+1)"><ChevronRight :size="15"/></button>
          <select v-model.number="speed" aria-label="播放速度" @change="pause"><option v-for="rate of [1,2,5,10]" :key="rate" :value="rate">{{rate}}×</option></select>
          <button class="ops-button" @click="seek(trigger)"><Crosshair :size="14"/>触发帧</button>
          <small>{{ timeText(frames[end].time) }}</small>
        </div>
      </template>
    </div>
  </OpsDialog>
</template>

<style scoped>
dialog.scene-dialog { width:min(1250px,97vw); max-width:97vw; }
.scene-view { display:grid; gap:9px; min-width:0; grid-template-columns:minmax(0,1fr); color:var(--theme-text); font-size:13px }
.scene-grid { display:grid; grid-template-columns:minmax(0,1fr) 240px; gap:8px; min-width:0 }
.scene-visual, aside { min-width:0; background:var(--theme-surface); border:1px solid var(--business-rule); height:clamp(290px,42vh,495px); overflow:auto; }
.scene-visual { position:relative; display:grid; grid-template-columns:minmax(0,1fr) }
.scene-table { padding:8px; display:grid; gap:4px; grid-template-columns:repeat(auto-fit,minmax(min(160px,100%),1fr)); align-content:start }
.scene-table button, nav button, aside button { border:none; background:none; text-align:left; color:inherit; min-height:32px; padding:6px 9px; font:inherit; cursor:pointer }
.scene-table button { display:grid; gap:4px; background:var(--theme-surface-raised) }
.scene-table small { overflow-wrap:anywhere; color:var(--theme-muted); font-size:12px }
.scene-view strong { font-variant-numeric:tabular-nums; font-size:14px }
.scene-view [aria-pressed=true], .scene-table button:hover, nav button:hover, aside button:hover { background:color-mix(in srgb,var(--theme-link) 14%,transparent); color:var(--theme-link) }
.scene-view .alarm { color:var(--theme-danger) }
.scene-view .stale, .scene-view small { color:var(--theme-muted) }
.scene-view .notice { color:var(--theme-warning) }
.scene-time, .scene-actions, .scene-controls, nav, aside button { display:flex; align-items:center; gap:6px; flex-wrap:wrap }
nav { flex-wrap:nowrap; overflow:auto; white-space:nowrap; border-bottom:1px solid var(--business-rule) }
nav button[aria-pressed=true] { box-shadow:inset 0 -2px var(--theme-link) }
.scene-time, aside button { justify-content:space-between }
aside .scene-time, aside .notice { padding:7px 9px }
aside button { width:100% }
.scene-events { border-top:1px solid var(--business-rule); margin-top:7px }
.scene-actions > div, .scene-controls small:first-child { margin-right:auto }
.scene-controls small:last-child { margin-left:auto }
.scene-controls select { min-width:76px }
.scene-plot { display:grid; align-items:center; position:relative; color:var(--theme-link); background:linear-gradient(transparent 96%,var(--business-rule) 96%) 0 0/100% 24px }
.scene-plot svg { width:100%; height:72px }
.scene-plot span { position:absolute; inset:30% 0 auto; text-align:center; color:var(--theme-muted) }
.scene-plot input { width:100%; margin:0; accent-color:var(--theme-link) }
@media(max-width:850px){.scene-grid{grid-template-columns:minmax(0,1fr)}aside{height:auto;max-height:144px}.scene-controls small{display:none}.scene-controls{gap:3px;justify-content:center}.scene-controls .ops-button{padding:4px}.scene-visual{height:275px}.scene-view{gap:6px}}
</style>
