<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { Box, Calculator, ChevronLeft, ChevronRight, Maximize, Minimize, PanelBottomClose, PanelBottomOpen, ToggleRight } from 'lucide-vue-next'
import CalculatedCards from './CalculatedCards.vue'
import { useCalculatedAccess } from './useCalculatedReadings'
import { useSimulationSwitch } from './simulationSwitch'
import type { Point, Telemetry } from './model'
import { useAlarmFeed, useMonitorQuery } from './useMonitoringFeed'
import { healthLabel } from './readingEvidence'
import { routeHref, updateRouteQuery } from './navigation'
import { menuVisible } from './menuPreferences'
import { platformRouteRestriction } from './platformAuthorization'
import { livePins, sampleClock, selection, viewedDevice, zones } from './twin/catalog'
import { instrumentPins } from './twin/instruments'
import { allows, canOpen } from './permissions'
import { isSolarProject, stationName } from './projectProfile'
import { previewId } from './distributionRoom'
import TwinViewport from './twin/TwinViewport.vue'
import TwinReadings from './twin/TwinReadings.vue'
import './twin/page.css'

const props = defineProps<{ points: Point[]; telemetry?: Telemetry; telemetryError: boolean; fullscreen: boolean }>()
const control = useSimulationSwitch()
defineEmits<{ 'toggle-fullscreen': [] }>()
const query = useMonitorQuery('twin')
const access = useCalculatedAccess()
const calculated = computed(() => query.value.get('view') === 'calculated' && access.value)
const scene = ref<HTMLElement>()
function revealPane(selector: string) {
  void nextTick(() => {
    const root = scene.value
    if (root && root.clientWidth < 805) root.querySelector(selector)?.scrollIntoView({block:'start',behavior:motion()})
  })
}
function toggleCalculated() {
  const opening = !calculated.value
  updateRouteQuery({ view:opening ? 'calculated' : null })
  if (opening) revealPane('.cr-twin')
}
function locateSource(id: string) {
  pick(id)
  revealPane('.tv-stage')
}
const view = computed(() => {
  if (!isSolarProject) return selection(query.value.get('zone'), query.value.get('device'))
  const requested = query.value.get('device') ?? query.value.get('point')?.split('.')[0]
  const list = readings.value.devices
  return selection('solar', list.find(d => d.id === requested)?.id ?? list[0]?.id)
})
const library = computed(() => canOpen('model-library') && menuVisible('model-library') && !platformRouteRestriction('model-library')
  ? routeHref('model-library', { model: view.value.device || view.value.zone }) : undefined)
const readings = computed(() => livePins(props.points, props.telemetry, props.telemetryError))
const device = computed(() => viewedDevice(view.value))
const alarms = useAlarmFeed()
const unresolved = computed(() => alarms.error.value ? undefined : alarms.data.value?.events.filter(a => a.end === null).length)
const selectedPoint = computed(() => {
  const requested = query.value.get('point')
  if (!device.value) return undefined
  if (requested?.startsWith(device.value + '.') && props.points.some(p => p.id === requested)) return requested
  const asset = readings.value.devices.find(d => d.id === device.value)
  return asset ? asset.id + '.' + asset.key : undefined
})
const pins = computed(() => {
  if (device.value) return instrumentPins(device.value, props.points, readings.value.values, selectedPoint.value)
  if (view.value.zone === 'campus') return readings.value.campus
  return readings.value.devices.filter(item => item.zone === view.value.zone)
})
const connected = computed(() => !!props.telemetry && !props.telemetryError && (props.telemetry.delivery?.connected ?? true))
const signal = computed(() => {
  if (props.telemetryError) return '平台连接中断'
  if (!props.telemetry || props.telemetry.delivery?.sentAt === null) return '等待上报'
  if (!connected.value) return '网关断联'
  if (props.telemetry.scenario === 'offline') return '测点离线'
  const received = props.telemetry.delivery?.lastReceivedAt
  if (received) return '接收于 ' + sampleClock(received)
  if (props.telemetry.delivery?.sentAt) return '发送于 ' + sampleClock(props.telemetry.delivery.sentAt)
  return props.telemetry.timestamp ? '采集于 ' + sampleClock(props.telemetry.timestamp) : '等待采集'
})
const onlineCount = computed(() => readings.value.devices.filter(d => d.health === 'online').length)
const partialCount = computed(() => readings.value.devices.filter(d => d.health === 'partial').length)
const strip = ref<HTMLElement>()
const expanded = ref(true)
const slots = ref(7)
const canPrev = ref(false)
const canNext = ref(false)
let observer: ResizeObserver | undefined
function measure() {
  const row = strip.value
  if (row && row.clientWidth > 0) {
    const count = Math.max(1, Math.min(readings.value.devices.length, Math.floor(row.clientWidth / 168)))
    if (count !== slots.value) {
      slots.value = count
      void nextTick(() => { measure(); revealDevice() })
      return
    }
  }
  canPrev.value = !!row && row.scrollLeft > 1
  canNext.value = !!row && row.scrollWidth - row.clientWidth - row.scrollLeft > 1
}
function scroll(direction: number) {
  const row = strip.value
  if (!row) return
  row.scrollBy({ left: direction * row.clientWidth, behavior: motion() })
}
function motion() { return matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }
function revealDevice() {
  const row = strip.value
  const card = row?.querySelector<HTMLElement>('[aria-pressed=true]')
  if (!row || !card) return
  const target = card.getBoundingClientRect()
  const viewport = row.getBoundingClientRect()
  if (target.left < viewport.left || target.right > viewport.right) {
    row.scrollBy({ left: (target.left + target.right - viewport.left - viewport.right) / 2, behavior: motion() })
  }
}
function choose(id: string) {
  const next = Object.hasOwn(zones, id) ? selection(id) : selection(null, id)
  if (view.value.zone === next.zone && viewedDevice(view.value) === viewedDevice(next)) return
  updateRouteQuery({ zone: next.zone !== 'campus' ? next.zone : null, device: next.instance ?? next.device ?? null, point: null }, { replace: false })
}
function pick(id: string) {
  if (!props.points.some(p => p.id === id)) return
  const next = selection(null, id.split('.')[0])
  const target = viewedDevice(next)
  if (!target) return
  updateRouteQuery({ zone: next.zone, device: next.instance ?? next.device ?? null, point: id }, { replace: device.value === target })
}
watch([device, expanded, () => readings.value.devices.length], () => nextTick(() => { measure(); revealDevice() }))
onMounted(() => {
  observer = new ResizeObserver(measure)
  if (strip.value) observer.observe(strip.value)
  revealDevice()
})
onBeforeUnmount(() => observer?.disconnect())
</script>

<template>
  <main ref="scene" class="twin-page" data-route-motion="off" :class="{ 'twin-collapsed': !expanded }">
    <div class="twin-layout">
      <header class="twin-header">
        <h1>三维看板</h1>
        <span class="twin-subhead">{{ stationName }}</span>
        <div class="twin-health">
          <span v-if="telemetry" class="twin-count">有效测点 <b>{{ readings.values.size }}</b> / {{ points.length }}</span>
          <a v-if="allows('alarms.view') && canOpen('alarms')" href="#/alarms" :class="{ 'has-alarm': unresolved }">未恢复告警 <b>{{ unresolved ?? '—' }}</b></a>
        </div>
        <span class="twin-time" :title="readings.source" :class="{ lost: !connected || telemetry?.scenario === 'offline' }">{{ signal }}</span>
        <button v-if="access" type="button" class="twin-action twin-calc" title="虚拟测点"
          aria-label="虚拟测点" :aria-pressed="calculated" @click="toggleCalculated"><Calculator :size="15" /><span>虚拟测点</span></button>
        <button v-if="control?.available.value.size" type="button" class="twin-action twin-switch-list" title="开关列表"
          aria-label="开关列表" aria-haspopup="dialog" @click="control.list()"><ToggleRight :size="16" /><span>开关列表</span></button>
        <a v-if="library" class="twin-action" :href="library" aria-label="三维模型库" title="三维模型库"><Box :size="15"/><span>模型库</span></a>
        <button type="button" class="twin-action" :aria-label="fullscreen ? '退出全屏' : '全屏显示'" @click="$emit('toggle-fullscreen')">
          <Minimize v-if="fullscreen" :size="15" /><Maximize v-else :size="15" />
          <span>{{ fullscreen ? '退出全屏' : '全屏显示' }}</span>
        </button>
      </header>
      <div class="twin-main">
        <TwinViewport :view="view" :pins="pins" :switches="readings.switches" :points="points" :frame="readings" :point="selectedPoint" @choose="choose" @pick="pick"/>
        <CalculatedCards v-if="calculated" :device="device" :equipment="readings.devices.map(d => d.id)"
          :points="points" :telemetry-error="telemetryError" :point="selectedPoint" @pick="locateSource" />
        <TwinReadings v-else :points="points" :frame="readings" :telemetry="telemetry" :telemetry-error="telemetryError" :zone="view.zone" :device="view.instance ?? view.device" :point="selectedPoint" @pick="pick" />
      </div>
      <section class="twin-rack" aria-label="设备浏览">
        <div class="twin-rack-head">
          <h2>设备监测</h2>
          <span v-if="telemetry">在线 <b>{{ onlineCount }}</b> / {{ readings.devices.length }}</span>
          <span v-if="partialCount" class="twin-count">· 部分失效 <b>{{ partialCount }}</b></span>
          <span v-if="telemetry" class="twin-count-small">测点 <b>{{ readings.values.size }}</b> / {{ points.length }}</span>
          <div class="twin-spacer" />
          <template v-if="(canPrev || canNext) && expanded">
            <button type="button" aria-label="上一组设备" :disabled="!canPrev" @click="scroll(-1)"><ChevronLeft :size="16"/></button>
            <button type="button" aria-label="下一组设备" :disabled="!canNext" @click="scroll(1)"><ChevronRight :size="16"/></button>
          </template>
          <button type="button" :title="expanded ? '收起设备栏' : '展开设备栏'" :aria-label="expanded ? '收起设备栏' : '展开设备栏'" :aria-expanded="expanded" @click="expanded = !expanded">
            <PanelBottomClose v-if="expanded" :size="16"/><PanelBottomOpen v-else :size="16"/>
          </button>
        </div>
        <div v-show="expanded" ref="strip" class="twin-strip" :style="{ '--tw-slots': slots }" @scroll.passive="measure">
          <button v-for="item in readings.devices" :key="item.id" type="button" :data-equipment="item.id"
            :aria-pressed="item.id === device" :title="[zones[item.zone], item.name, healthLabel[item.health], item.caption, item.value, readings.hint(item.point)].filter(Boolean).join(' · ')"
            :data-condition="item.state" :data-health="item.health" @click="choose(item.id)">
            <img :src="'/twin-preview/' + (item.zone === 'solar' || item.zone === 'storage' ? item.zone : previewId(item.id)) + '.webp'" alt="" draggable="false"/>
            <span class="twin-device">
              <span>{{ item.name }}</span>
              <strong>{{ item.value }}</strong>
            </span>
            <i class="twin-indicator" :aria-label="item.state === 'alarm' ? '越限' : healthLabel[item.health]"/>
          </button>
        </div>
      </section>
    </div>
  </main>
</template>

<style scoped>
.twin-header .twin-calc[aria-pressed="true"] { color: var(--theme-link); background: var(--theme-accent-soft); border-color: var(--theme-accent-border); }
@container twin-page (width < 1120px) {
  .twin-header:has(.twin-calc) .twin-action span { display: none; }
}
@container twin-page (width < 475px) {
  .twin-header:has(.twin-calc) { gap: 5px; }
  .twin-header:has(.twin-calc) .twin-action { padding-inline: 6px; }
}
@container twin-page (width < 350px) {
  .twin-header:has(.twin-calc) .twin-time { display: none; }
  .twin-header:has(.twin-calc) h1 { margin-right: auto; }
}
</style>

<style scoped>
@container twin-page (width < 375px) {
  .twin-header:has(.twin-switch-list) { gap: 5px; }
  .twin-header:has(.twin-switch-list) .twin-action { padding-inline: 6px; }
}
</style>
