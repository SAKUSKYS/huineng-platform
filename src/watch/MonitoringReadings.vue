<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { ArrowUpRight, Box, Flame, Radio, Search } from 'lucide-vue-next'
import type { Delivery, Point } from '../model'
import { deviceCode } from '../deviceData'
import { routeHref } from '../navigation'
import { canOpen, canReadHistory } from '../permissions'
import { isSolarProject } from '../projectProfile'
import { lastReading, readingReason, reasonLabel } from '../readingEvidence'
import { selection, viewedDevice } from '../twin/catalog'
import { useMonitoringFeed } from '../useMonitoringFeed'
import { formatValue } from '../useWorkbench'
import PointWindow, { type WindowStats } from '../PointWindow.vue'
import SearchHit from '../SearchHit.vue'
import { clock, stamp, matches, states, valueText, type Camera, type Sensor } from './watch'

const props = defineProps<{
  camera?: Camera; device: string; points: Point[]; delivery?: Delivery; telemetryError: boolean
  sensors: Sensor[]; fireError: string; firePending: boolean; from: string
}>()
defineEmits<{ device: [id: string] }>()
const filter = ref('')
const list = ref<HTMLElement>()
const groups = computed(() => {
  const rows = new Map<string, Point[]>()
  for (const p of props.points) {
    const id = deviceCode(p)
    if (!rows.has(id)) rows.set(id, [])
    rows.get(id)!.push(p)
  }
  return rows
})
const codes = computed(() => props.camera?.devices.filter(id => groups.value.has(id)) ?? [])
const points = computed(() => groups.value.get(props.device) ?? [])
const name = computed(() => points.value[0]?.device ?? props.device)
const fire = computed(() => props.sensors.filter(s => s.camera === props.camera?.id))
const filtered = computed(() => points.value.filter(p => matches(filter.value, p.id, p.name, p.unit)))
const visible = computed(() => filtered.value.map(p => {
  const prior = lastReading(p)
  const reason = readingReason(p, props.delivery, props.telemetryError)
  return { p, reason, prior, text: reason ? prior ? formatValue({...p, value:prior.value, quality:'good'}) : '—' : formatValue(p) }
}))
const allowed = computed(() => canReadHistory() && !!props.delivery && !!points.value.length)
const { data: recent, error: historyError } = useMonitoringFeed<{end:number; points:Record<string,WindowStats>}>(
  computed(() => allowed.value ? '/api/point-window' : ''), 10_000)
const twin = computed(() => {
  const view = selection(null, props.device)
  if (!canOpen('twin') || !props.device || viewedDevice(view) !== props.device) return ''
  return routeHref('twin', isSolarProject ? {zone:'solar',device:props.device} : {zone:view.zone,device:view.device})
})
watch([() => props.device, () => props.camera?.id], () => {
  filter.value = ''
  if (list.value) list.value.scrollTop = 0
})
</script>

<template>
  <aside class="business-surface watch-panel camera-readings">
    <div class="watch-head">
      <h2><Radio :size="16"/>实时测点 <small>{{ points.length || fire.length }}</small></h2>
      <div class="watch-actions">
        <a v-if="twin" :href="twin" class="watch-link" title="三维看板"><Box :size="15"/>三维</a>
        <a v-if="name && canOpen('device')" :href="routeHref('device',{ device,from })" class="watch-link">设备详情<ArrowUpRight :size="14"/></a>
        <a v-else-if="!name && fire.length && canOpen('fire-monitoring')" :href="routeHref('fire-monitoring',{zone:fire[0].zone})" class="watch-link">消防监测<ArrowUpRight :size="14"/></a>
      </div>
    </div>
    <div v-if="points.length" class="reading-devices">
      <template v-if="codes.length > 1">
        <button v-for="code in codes" :key="code" :aria-pressed="code === device" @click="$emit('device',code)">{{ groups.get(code)?.[0]?.device }}</button>
      </template>
      <b v-else>{{ name }}</b>
    </div>
    <div v-if="points.length" class="watch-spread reading-filter">
      <label class="watch-search"><Search :size="14"/><input type="search" aria-label="搜索测点" placeholder="测点或编号" v-model="filter"/></label>
      <span class="watch-muted" v-if="allowed">{{ historyError ? '趋势中断' : '近 5 分钟' }}</span>
    </div>
    <div ref="list" class="watch-scroll">
      <component v-for="row in visible" :is="canOpen('history') ? 'a' : 'article'" :key="row.p.id"
        :href="canOpen('history') ? routeHref('history',{point: row.p.id,from}) : undefined"
        class="reading-line" :title="row.p.id + ' · ' + stamp(row.prior?.time) + ' · ' + (row.p.gatewayId || delivery?.gatewayId || '')">
        <div class="watch-spread">
          <span><i class="watch-dot" :class="row.reason ? 'offline' : row.p.quality==='alarm'?'alarm':'normal'"/><SearchHit :text="row.p.name" :query="filter" /></span>
          <b :class="row.reason ? 'offline' : row.p.quality==='alarm'?'alarm':''">{{ row.reason && row.prior ? '上次 ' : '' }}{{ row.text }}</b>
        </div>
        <div class="watch-spread watch-muted">
          <span><SearchHit :text="row.p.id" :query="filter"/></span>
          <PointWindow v-if="allowed && !row.reason && !historyError" :point="row.p" :stats="recent?.points[row.p.id]"/>
          <span v-else-if="row.reason">{{ reasonLabel(row.reason) }} · {{ clock(row.prior?.time) }}</span>
          <span v-else>{{ clock(row.prior?.time) }}</span>
        </div>
      </component>
      <div class="watch-empty" v-if="points.length && !visible.length">没有匹配的测点</div>
      <div v-if="fire.length && points.length && !filter" class="watch-head">
        <h2><Flame :size="15"/>消防测点</h2>
        <a v-if="canOpen('fire-monitoring')" :href="routeHref('fire-monitoring',{zone:fire[0].zone})" class="watch-link">查看区域<ArrowUpRight :size="14"/></a>
      </div>
      <div v-if="fireError" class="watch-error">{{ fireError }}</div>
      <template v-if="!filter">
        <a v-for="s in fire" :key="s.id" class="reading-line" :href="routeHref('fire-monitoring',{zone:s.zone,point:s.id})" :title="s.gatewayId">
          <div class="watch-spread"><span><i class="watch-dot" :class="s.state"/>{{ s.name }}</span>
            <b :class="s.state==='normal'?'':s.state">{{ s.lastValue != null ? '上次 ' + valueText(s,s.lastValue) : valueText(s) }}</b>
          </div>
          <div class="watch-spread watch-muted"><span>{{ s.id }}</span><span>{{ states[s.state] }} · {{ clock(s.time) }}</span></div>
        </a>
      </template>
      <div class="watch-empty" v-if="!points.length && !fire.length">{{ firePending ? '读取测点中…' : '没有关联测点' }}</div>
    </div>
  </aside>
</template>
