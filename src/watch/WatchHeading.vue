<script setup lang="ts">
import { computed } from 'vue'
import { RefreshCw } from 'lucide-vue-next'
import { clock, type Feed } from './watch'

const props = defineProps<{ title: string; report?: Feed; loading: boolean; stale: boolean; error: string }>()
defineEmits<{ refresh: [] }>()
const sources = computed(() => props.report?.channels ?? [])
const online = computed(() => props.stale ? 0 : sources.value.filter(ch => ch.connected).length)
const last = computed(() => Math.max(0, ...sources.value.map(c => c.lastAt ?? 0)))
</script>
<template>
  <header class="watch-title">
    <div class="watch-row">
      <h1>{{ title }}</h1>
      <span v-if="report" class="watch-row watch-source" :title="sources.map(c => c.gatewayId + '  ' + clock(c.lastAt)).join(' / ')">
        <i class="watch-dot" :class="online && online === sources.length ? 'normal' : online ? 'attention' : 'offline'"/>
        {{ !online ? last ? '采集中断' : '等待上报' : online === sources.length ? '采集正常' : online + ' / ' + sources.length + ' 路在线' }}
        <span v-if="last">{{ clock(last) }}</span>
      </span>
    </div>
    <div class="watch-actions">
      <slot />
      <button type="button" class="watch-icon" :disabled="loading" aria-label="刷新" title="刷新" @click="$emit('refresh')"><RefreshCw :size="15" /></button>
    </div>
  </header>
  <div v-if="error || stale" role="status" class="watch-error">
    {{ error || '本次采集已超时' }}<span v-if="report"> · 上次接收 {{ clock(report.generatedAt) }}</span>
    <button v-if="!loading" class="watch-link" @click="$emit('refresh')">重试</button>
  </div>
</template>
