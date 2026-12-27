<script setup lang="ts">
import { computed } from 'vue'
import type { Point } from './model'
import { livePins } from './twin/catalog'
import { modelLibrary } from './twin/modelLibrary'
import ModelPreview from './twin/ModelPreview.vue'

const props = defineProps<{ points: Point[]; device: string; time: number; source: string }>()
const model = computed(() => modelLibrary.find(m => m.device === props.device))
const readings = computed(() => livePins(props.points, {
  scenario: 'normal', timestamp: props.time, points: props.points, source: props.source,
}, false))
</script>

<template>
  <ModelPreview v-if="model" :model="model" :points="points" :frame="readings" :switches="readings.switches" />
  <p v-else>该设备未关联三维模型</p>
</template>

<style scoped>
.mp-stage {
  --ml-line: var(--theme-border);
  --ml-control: 3px;
  --ml-tile: var(--theme-surface);
}
</style>
