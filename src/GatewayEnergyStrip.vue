<script lang="ts">
import { computed, inject, type Ref } from 'vue'
import { menuVisible } from './menuPreferences'
import type { Point, Telemetry } from './model'
import { routeHref } from './navigation'
import { canOpen } from './permissions'
import { platformRouteRestriction } from './platformAuthorization'
import { isValidPoint, pointNumber } from './pointDisplay'
import { session } from './session'
import { isEnergyProject } from './projectProfile'
import { currentStation, hasCurrentStationAccess } from './siteScope'
import { parkSite } from './siteInventory'

type Device = 'pv1' | 'ess1'
type DeviceFrame = { code: Device; points: Map<string, Point>; source: string }

export function gatewayReading(device: Pick<DeviceFrame, 'points'>, key: string) {
  const point = device.points.get(key)
  return point?.value == null ? '—' : pointNumber(point.id, point.value)
}

// Scope this customer's existing telemetry to the local station. Asset records
// never establish a binding. The workbench expires the shared delivery on timeout.
export function useGatewayDevice(siteId: Ref<string | undefined>, code: Device) {
  const telemetry = inject<Readonly<Ref<Telemetry | undefined>>>('receivedTelemetry')
  return computed<DeviceFrame | undefined>(() => {
    const frame = telemetry?.value
    const link = frame?.delivery
    const demo = session.value?.mode === 'demo'
    if (!frame || !link || !hasCurrentStationAccess() || siteId.value !== (demo ? parkSite : currentStation)) return
    if (!demo && link.mode !== 'ingest' && !(isEnergyProject && link.mode === 'simulation')) return
    const device = frame.points.filter(point => point.id.startsWith(code + '.'))
    if (!device.length) return
    const points = new Map<string, Point>()
    if (link.connected && frame.scenario !== 'offline' && link.sentAt === frame.timestamp) {
      for (const point of device) {
        if (isValidPoint(point) && (link.mode === 'ingest' ? point.time <= frame.timestamp : point.time === frame.timestamp)) {
          points.set(point.id.split('.')[1]!, point)
        }
      }
    }
    const source = !link.connected ? (link.sentAt ? '网关上报中断' : '等待网关首次上报')
      : link.mode === 'ingest' ? (points.size ? '设备上报' : '暂无有效测点')
      : frame.scenario === 'offline' ? '网关在线 · 离线场景' : '网关仿真'
    return { code, points, source }
  })
}
</script>

<script setup lang="ts">
const props = defineProps<{ device: DeviceFrame }>()
const fields = {
  pv1: [['irr', '组件面辐照度'], ['panel', '组件温度'], ['udc', '直流电压'], ['idc', '直流电流'], ['temp', '逆变器温度'], ['eff', '逆变效率']],
  ess1: [['soh', '健康度 SOH'], ['vmin', '单体最低电压'], ['vmax', '单体最高电压'], ['tmin', '单体最低温度'], ['tmax', '单体最高温度'], ['insulation', '绝缘电阻']],
} as const
const readings = computed(() => {
  const { code, points } = props.device
  const link = canOpen('twin') && menuVisible('twin') && !platformRouteRestriction('twin')
  return fields[code].map(([key, name]) => {
    const point = points.get(key)
    const id = code + '.' + key
    return { id, name, unit: point?.unit, value: gatewayReading(props.device, key),
      href: link && point ? routeHref('twin', { zone: code === 'pv1' ? 'solar' : 'storage', point: id }) : undefined }
  })
})
</script>

<template>
  <section class="business-surface gateway-strip" :aria-label="device.code === 'pv1' ? '光伏逆变器实时参数' : '储能电池实时参数'">
    <div class="gateway-fields">
      <component v-for="field in readings" :key="field.id" :is="field.href ? 'a' : 'div'" :href="field.href"
        :data-gateway-point="field.id" :title="field.id" class="gateway-field">
        <span>{{ field.name }}</span>
        <strong>{{ field.value }}<small v-if="field.unit">{{ field.unit }}</small></strong>
      </component>
    </div>
  </section>
</template>

<style scoped>
.gateway-strip { container-type: inline-size; min-width: 0; }
.gateway-fields { display: grid; grid-template-columns: repeat(6, minmax(0, 1fr)); padding: 8px; }
.gateway-field { display: grid; gap: 4px; padding: 8px; color: var(--theme-text); font-variant-numeric: tabular-nums; text-decoration: none; }
.gateway-field span, .gateway-field small { color: var(--theme-text-muted); font-size: 12px; font-weight: 400; }
.gateway-field strong { display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px; font-size: 17px; font-weight: 600; overflow-wrap: anywhere; }
a.gateway-field:hover, a.gateway-field:focus-visible { background: var(--business-hover); color: var(--theme-link); }
@container (max-width: 760px) { .gateway-fields { grid-template-columns: repeat(3, minmax(0, 1fr)); } }
@container (max-width: 420px) { .gateway-fields { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
</style>
