<script setup lang="ts">
import { computed } from 'vue'
import { gatewayReading } from './GatewayEnergyStrip.vue'
import type { SolarFrame } from './solarFleet'
import { isSolarProject } from './projectProfile'
import { menuVisible } from './menuPreferences'
import { routeHref } from './navigation'
import { canOpen } from './permissions'
import { platformRouteRestriction } from './platformAuthorization'

const props = defineProps<{ fields: string[][]; gateway?: SolarFrame; display?: boolean }>()
const twinKeys = ['irr', 'panel', 'udc', 'idc', 'temp', 'eff']
const twin = computed(() => !props.display && canOpen('twin') && menuVisible('twin') && !platformRouteRestriction('twin'))
const history = computed(() => !props.display && canOpen('history') && menuVisible('history') && !platformRouteRestriction('history'))
const fields = computed(() => props.fields.map(([key, label]) => {
  const point = props.gateway?.points.get(key)
  const id = point?.id ?? (props.gateway?.code || 'station') + '.' + key
  const target = twinKeys.includes(key)
  const href = !point || props.gateway?.code === 'station' ? undefined : target && twin.value && (isSolarProject || props.gateway?.code === 'pv1') ? routeHref('twin', { zone: 'solar', point: id })
    : history.value ? routeHref('history', { point: id }) : undefined
  return { id, label, point, href, target, text: props.gateway ? gatewayReading(props.gateway, key) : '—' }
}))
</script>

<template>
  <dl>
    <div v-for="field in fields" :key="field.id">
      <dt>{{ field.label }}</dt>
      <dd>
        <component :is="field.href ? 'a' : 'span'" :href="field.href" :data-gateway-point="field.target && !display ? field.id : undefined"
          :title="field.id" :class="{ 'pv-alarm': field.point?.quality === 'alarm' }">
          {{ field.text }} <small>{{ field.point?.unit }}</small>
        </component>
      </dd>
    </div>
  </dl>
</template>

<style scoped>
a { color: inherit; text-decoration: underline dotted var(--theme-text-muted); text-underline-offset: 4px; }
a:hover, a:focus-visible { color: var(--theme-link); }
.pv-alarm { color: var(--theme-warning); }
</style>
