<script setup lang="ts">
import { onBeforeUnmount, ref, shallowRef } from 'vue'
import { Activity, RotateCw } from 'lucide-vue-next'
import { apiFetch } from './session'
import { siteDateTime } from './energyCalendar'

type Interval = { start:number; end:number }
type Evidence = {
  gatewayId:string; point:string; generatedAt:number; lastReceivedAt:number|null; stale:boolean
  frames:number; samples:number; truncated:boolean; missing:number; repeated:number; backwards:number; gaps:number; changeCount:number
  longestFlat: Interval & { value:number; ms:number } | null
  largestStep: Interval & { before:number; after:number; delta:number } | null
  maxLag: { sent:number; at:number; ms:number } | null
}
const props = defineProps<{point:string; unit:string}>()
const data = shallowRef<Evidence>()
const busy = ref(false)
const error = ref('')
const flat = ref(60), jump = ref<number | ''>(''), delay = ref(5)
const format = new Intl.NumberFormat('zh-CN',{ maximumSignificantDigits:8 })
const time = (t:number) => siteDateTime(t,true).slice(11)
const exceed = (n:number,limit:number|'') => limit !== '' && limit > 0 && Math.abs(n) >= limit
const req = new AbortController()
onBeforeUnmount(() => req.abort())
async function diagnose() {
  if (busy.value) return
  busy.value = true
  try {
    const result = await apiFetch('/api/point-signal?' + new URLSearchParams({point:props.point}),
      {signal:AbortSignal.any([req.signal,AbortSignal.timeout(12000)]),cache:'no-store'})
    if ([400,401,403,404,409].includes(result.status)) {
      data.value = undefined
      error.value = '当前测点不可用'
      return
    }
    if (!result.ok) throw Error()
    const row:Evidence = await result.json()
    if (row.point !== props.point || !Number.isFinite(row.generatedAt) || !Number.isInteger(row.samples)) throw Error()
    data.value = row
    error.value = ''
  } catch {
    error.value = data.value ? '更新失败 · 上次结果已失效' : '诊断失败，请重试'
  } finally { busy.value = false }
}
</script>

<template>
  <div class="signal">
    <div class="line">
      <button type="button" @click="diagnose" :disabled="busy">
        <component :is="data ? RotateCw : Activity" :size="15"/>{{ busy ? '读取中…' : '近 5 分钟信号诊断' }}
      </button>
      <span v-if="error" role="alert">{{ error }}</span>
      <template v-if="data">
        <span>{{ data.gatewayId }} · 截至 {{ time(data.generatedAt) }}</span>
        <span>最近接收 {{ data.lastReceivedAt ? siteDateTime(data.lastReceivedAt,true) : '—' }}</span>
        <strong v-if="data.stale || !data.frames" class="attention">{{ data.frames ? '末帧无有效值' : '未收到实时帧' }}</strong>
        <span v-if="data.truncated">仅最近 3,000 帧</span>
      </template>
    </div>
    <template v-if="data && data.frames">
      <div class="line counts">
        <span>实时帧 <b>{{ data.frames }}</b></span><span>有效采样 <b>{{ data.samples }}</b></span>
        <span>变值 {{ data.changeCount }}</span><span>缺失或过期 {{ data.missing }}</span>
        <span>重复时标 {{ data.repeated }}</span><span>时标回退 {{ data.backwards }}</span><span>中断 {{ data.gaps }}</span>
      </div>
      <div class="signals">
        <div>
          <label>最长同值 <input v-model.number="flat" aria-label="同值复核秒数" type="number" min="0" step="any" placeholder="阈值"> 秒</label>
          <template v-if="data.longestFlat">
            <b :class="{attention:exceed(data.longestFlat.ms/1000,flat)}">{{ data.longestFlat.ms/1000 }} 秒 · {{ format.format(data.longestFlat.value) }} {{ unit }}</b>
            <span>{{ time(data.longestFlat.start) }} – {{ time(data.longestFlat.end) }}</span>
          </template><span v-else>—</span>
        </div>
        <div>
          <label>最大跳变 <input v-model.number="jump" aria-label="跳变复核幅度" type="number" min="0" step="any" placeholder="阈值"> {{ unit }}</label>
          <template v-if="data.largestStep">
            <b :class="{attention:exceed(data.largestStep.delta,jump)}">{{ format.format(data.largestStep.delta) }} {{ unit }} · {{ time(data.largestStep.end) }}</b>
            <span>{{ format.format(data.largestStep.before) }} → {{ format.format(data.largestStep.after) }} {{ unit }}</span>
          </template><span v-else>—</span>
        </div>
        <div>
          <label>最大时差 <input v-model.number="delay" aria-label="时差复核秒数" type="number" min="0" step="any" placeholder="阈值"> 秒</label>
          <template v-if="data.maxLag">
            <b :class="{attention:exceed(data.maxLag.ms/1000,delay)}">{{ data.maxLag.ms/1000 }} 秒</b>
            <span>采样 {{ time(data.maxLag.at) }} · 发送 {{ time(data.maxLag.sent) }}</span>
          </template><span v-else>—</span>
        </div>
      </div>
      <small>达到复核阈值时标色 · 时差含采集延迟 · 不含补传</small>
    </template>
  </div>
</template>

<style scoped>
.signal { padding:8px 0; border-block:1px solid var(--line); display:grid; gap:8px; font-size:13px; }
.line, button, label { display:flex; align-items:center; flex-wrap:wrap; gap:4px 12px; }
button { background:transparent; border:0; padding:3px 0; font:inherit; color:var(--accent); cursor:pointer; gap:5px; }
button:disabled { cursor:progress; }
input { width:6em; color:var(--theme-text); font:inherit; padding:3px 5px; background:transparent; border:1px solid var(--line); }
.signals { display:grid; grid-template-columns:repeat(auto-fit,minmax(min(100%,220px),1fr)); gap:10px; }
.signals > div { display:grid; gap:5px; border-left:2px solid var(--line); padding-left:10px; align-content:start; }
label { gap:6px; }
b { color:var(--theme-text); }
.attention, [role=alert] { color:var(--theme-warning,#e9a741); }
</style>
