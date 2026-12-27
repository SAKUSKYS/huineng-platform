<script setup lang="ts">
import { computed } from 'vue'
import { RadioTower } from 'lucide-vue-next'
import { siteDateTime } from './energyCalendar'
import type { Delivery, Point } from './model'
import { canOpen } from './permissions'
import { routeHref } from './navigation'

const props = defineProps<{
  delivery?: Delivery; points: Point[]; error: boolean; selected: string
}>()
defineEmits<{ select: [gateway: string] }>()

const channels = computed(() => (props.delivery?.channels ?? []).map(link => {
  const points = props.points.filter(p => p.gatewayId === link.gatewayId)
  const count = new Set(points.map(p => p.id.split('.')[0])).size
  const live = points.filter(p => p.quality !== 'stale' && p.value !== null).length
  const state = props.error ? '中断' : !link.sentAt ? '等待' : !link.connected ? '断联' :
    !live ? '无有效值' : live !== points.length ? '部分失效' : '在线'
  const title = [link.gatewayId, count + ' 台设备', live + '/' + points.length + ' 测点有效',
    link.lastReceivedAt && '最近接收 ' + siteDateTime(link.lastReceivedAt, true)].filter(Boolean).join(' · ')
  return { id: link.gatewayId, state, count, title }
}))
</script>

<template>
  <div v-if="channels.length > 1" class="gateway-scope">
    <div role="group" aria-label="采集网关筛选">
      <button type="button" aria-label="全部网关" :aria-pressed="!selected" @click="$emit('select', '')">
        <RadioTower :size="14" aria-hidden="true" />全部<span class="suffix">网关</span><b>{{ channels.length }}</b>
      </button>
      <button v-for="c in channels" :key="c.id" type="button" :title="c.title" :aria-pressed="selected === c.id"
              @click="$emit('select', c.id)">
        <span>{{ c.id }}</span>
        <small :class="{ online: c.state === '在线', down: c.state === '断联' || c.state === '中断' }">{{ c.state }}</small>
        <b>{{ c.count }} 台</b>
      </button>
    </div>
    <a v-if="canOpen('history')" :href="routeHref('history', { view: 'quality', gateway: selected || undefined })">采集质量</a>
  </div>
</template>

<style scoped>
.gateway-scope, .gateway-scope > div, button { display:flex; align-items:center; min-width:0 }
.gateway-scope { flex:none; gap:10px; justify-content:space-between; padding:4px 10px; border-bottom:1px solid var(--business-rule); font-size:13px }
.gateway-scope > div { gap:3px; overflow-x:auto; scrollbar-width:thin }
button, a { flex:none; white-space:nowrap; font:inherit; min-height:32px; cursor:pointer }
button { gap:7px; padding:4px 9px; border:0; border-bottom:2px solid transparent; color:var(--theme-text); background:none }
button:first-child { gap:0 }
button:first-child svg, button:first-child b { margin-inline:4px }
button:hover,button[aria-pressed=true] { color:var(--theme-link); background:color-mix(in srgb, var(--theme-link) 10%, transparent) }
button[aria-pressed=true] { border-bottom-color:currentColor; font-weight:650 }
button:focus-visible { outline:2px solid var(--theme-focus); outline-offset:-2px }
small,b { font-size:12px; font-weight:500; color:var(--theme-text-muted) }
small::before { content:""; display:inline-block; vertical-align:2px; width:6px; height:6px; border-radius:50%; margin-inline-end:4px; background:currentColor }
small { color:var(--theme-warning, #bd8110) }
.online { color:var(--theme-success, #159271) }
.down { color:var(--theme-danger, #db5259) }
a { display:inline-flex; align-items:center; color:var(--theme-link); text-decoration:none }
a:hover { text-decoration:underline }
@media (max-width:620px) {
  .gateway-scope { padding-inline:6px; gap:6px }
  button { padding-inline:6px; gap:4px }
  b, .suffix { display:none }
  button:first-child svg { margin-inline:0 4px }
  button span { overflow:hidden; max-width:24vw; text-overflow:ellipsis }
  a { padding-left:6px; border-left:1px solid var(--business-rule) }
}
</style>
