<script setup lang="ts">
import { computed } from 'vue'
import { isEnergyProject } from './projectProfile'
import { useCalculatedAccess } from './useCalculatedReadings'
import { followLink, routeHref, useMonitorQuery } from './navigation'

const params = useMonitorQuery('reports')
const access = useCalculatedAccess()
const calendar = { id: 'calendar', title: '日月报表' }
const station = { id: 'station', title: '站级日报' }
const baseViews = isEnergyProject ? [station, calendar] : [
  { id: '', title: '标准报表' },
  { id: 'custom', title: '自定义报表' },
  calendar, station,
]
const tabs = computed(() => {
  const views = access.value ? [...baseViews, { id:'calculated', title:'虚拟测点' }] : baseViews
  const active = views.find(view => view.id === params.value.get('view')) ?? views[0]
  return views.map(view => {
    const query = new URLSearchParams(params.value)
    if (view.id) query.set('view', view.id)
    else query.delete('view')
    if (view.id !== 'custom') query.delete('template')
    if (view.id !== 'station') {
      query.delete('reportDate')
      query.delete('reportMonth')
    }
    return { ...view, href: routeHref('reports', query), current: view === active }
  })
})
</script>

<template>
  <nav class="report-view-tabs section-tabs" aria-label="运行报表视图">
    <a v-for="tab in tabs" :key="tab.id" :href="tab.href" :aria-current="tab.current ? 'page' : undefined"
      @click="followLink($event, tab.href)">{{ tab.title }}</a>
    <a href="#/settings?tab=reports">报表管理</a>
  </nav>
</template>
