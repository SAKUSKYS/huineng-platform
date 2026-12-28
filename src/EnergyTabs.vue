<script setup lang="ts">
import { computed } from 'vue'
import { energyView, energyViews } from './energyShifts'
import { followLink, routeHref, useMonitorQuery } from './navigation'

const query = useMonitorQuery('energy')
const links = computed(() => energyViews.map(([key, label]) => {
  const params = new URLSearchParams(query.value)
  params.delete('tab')
  if (key !== 'benchmark') for (const item of ['benchmark', 'project', 'site']) params.delete(item)
  if (key === 'circuits') params.delete('view')
  else params.set('view', key)
  if (!['shifts','deviation','diagnosis'].includes(key)) for (const item of ['day', 'shift', 'slot']) params.delete(item)
  if (key !== 'night') params.delete('night')
  if (key !== 'flow') params.delete('flowDay')
  return { key, label, href: routeHref('energy', params), current: key === energyView(query.value) }
}))
</script>

<template>
  <nav class="benchmark-view-tabs section-tabs" aria-label="用能分析视图">
    <a v-for="link in links" :key="link.key" :href="link.href" :aria-current="link.current ? 'page' : undefined"
      @click="followLink($event, link.href)">{{ link.label }}</a>
  </nav>
</template>
