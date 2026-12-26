<script setup lang="ts">
import { useSimulationSwitch } from './simulationSwitch'

defineProps<{ pointId: string }>()
const control = useSimulationSwitch()
</script>

<template>
  <button v-if="control?.has(pointId)" type="button" class="sim-switch-open" :data-switch-point="pointId"
    aria-haspopup="dialog" :title="'仿真开关 · ' + pointId" @click.stop="control.open(pointId)">
    {{ control.writable.value ? '仿真分合闸' : '开关记录' }}
  </button>
</template>

<style scoped>
button.sim-switch-open {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 30px;
  padding: 4px 9px;
  border: 1px solid var(--theme-accent-border);
  background: var(--theme-accent-soft);
  color: var(--theme-link);
  border-radius: var(--business-control-radius, 5px);
  font-size: 13px;
  font-weight: 600;
  line-height: 1.3;
  white-space: nowrap;
}
button.sim-switch-open:hover { color: var(--theme-on-accent); background: var(--theme-accent); }
.tv-bar button.sim-switch-open {
  margin-left: auto;
  color: var(--tv-bright);
  border-color: var(--tv-line);
  background: transparent;
}
.tv-bar .tv-switch + button.sim-switch-open { margin-left: 0; }
.tv-bar button.sim-switch-open:hover { background: var(--tv-line); }
.meter-top button.sim-switch-open {
  color: #addefd;
  border-color: #58819e;
  background: #103049;
  padding: 3px 5px;
  min-height: 26px;
  font-size: 12px;
}
.meter-top button.sim-switch-open:hover { background: #224c6a; }
@container tv-stage (max-width: 620px) {
  .tv-bar button.sim-switch-open { padding-inline: 5px; font-size: 12px; }
}
</style>
