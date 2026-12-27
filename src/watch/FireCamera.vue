<script setup lang="ts">
import { computed } from 'vue'
import { ArrowUpRight, VideoOff } from 'lucide-vue-next'
import { navigateTo } from '../navigation'
import CameraViewport from './CameraViewport.vue'
import { useWatchFeed, type Camera, type VideoReport } from './watch'

const props = defineProps<{ id: string; href: string; vision: boolean }>()
const path = computed(() => '/api/' + (props.vision ? 'vision' : 'equipment') + '-monitoring')
const {data, loading, error, stale, refresh} = useWatchFeed<VideoReport>(path)
const camera = computed<Camera|undefined>(() => {
  const c = data.value?.cameras.find(row => row.id === props.id)
  return c && stale.value ? {...c,state:'offline'} : c
})
</script>
<template>
  <section class="business-surface watch-panel fire-camera">
    <div class="watch-head"><h2>关联画面</h2>
      <a v-if="camera" class="watch-link" :href="href">查看通道<ArrowUpRight :size="14"/></a>
    </div>
    <CameraViewport v-if="camera && data" :key="camera.id" :camera="camera" :now="data.generatedAt" :single="false"
      :active="false" :vision="vision" :overlay="false" highlight="" :threshold="0"
      @choose="navigateTo(href)" @enlarge="navigateTo(href)"/>
    <div v-else class="watch-empty"><VideoOff :size="18"/>{{ loading ? '读取画面中…' : error || '未收到关联通道' }}
      <button v-if="error" class="watch-link" @click="refresh">重试</button>
    </div>
  </section>
</template>
<style scoped>
.fire-camera .camera-tile { flex: 1; }
.fire-camera .watch-empty { align-content: center; gap: 6px; }
@media (max-width:800px) { .fire-camera { height:clamp(250px, calc(56vw + 76px), 360px); } }
</style>
