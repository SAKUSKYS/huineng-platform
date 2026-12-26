<script setup lang="ts">
import { ChartNoAxesCombined } from 'lucide-vue-next'

defineProps<{ message: string; state: 'loading' | 'empty' | 'error' }>()
</script>

<template>
  <div class="chart-data-status" :data-chart-state="state" role="status">
    <ChartNoAxesCombined v-if="state === 'empty'" class="chart-data-icon" :size="20" :stroke-width="1.5" aria-hidden="true" />
    <span>{{ message }}</span>
  </div>
</template>

<style scoped>
.chart-data-status {
  position: absolute;
  inset: 0;
  display: grid;
  align-content: center;
  justify-items: center;
  gap: 8px;
  padding: 12px;
  text-align: center;
  color: var(--chart-status-color, var(--theme-text-muted));
  pointer-events: none;
}
.chart-data-status > .chart-data-icon {
  position: static;
  display: block;
  inline-size: 20px;
  block-size: 20px;
  max-inline-size: 20px;
  max-block-size: 20px;
}
</style>
