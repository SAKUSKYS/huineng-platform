<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue'

const props = defineProps<{ value: string }>()
const root = document.documentElement
function canRoll() {
  return root.dataset.motion === 'full' && ['electric-v2', 'clarity'].includes(root.dataset.shape ?? '')
}
const enabled = ref(canRoll())
const previous = ref('')
function reset() {
  enabled.value = canRoll()
  previous.value = ''
}
window.addEventListener('huineng-appearance', reset)
onUnmounted(() => window.removeEventListener('huineng-appearance', reset))

// Only swap actual readings of the same format. Sign, units, precision,
// missing values and interrupted samples always take effect immediately.
watch(() => props.value, (value, old) => {
  previous.value = enabled.value && !document.hidden &&
    value.replace(/\d/g, '#') === old.replace(/\d/g, '#') ? old : ''
})
const parts = computed(() => Array.from(props.value, (char, i) => ({
  char, old: /\d/.test(char) && previous.value[i] !== char ? previous.value[i] : undefined,
})))
</script>

<template>
  <span v-if="enabled" class="metric-value" role="img" :aria-label="value">
    <span v-for="(part, i) in parts" :key="i" class="metric-slot" aria-hidden="true"><span
      :key="part.char" class="metric-digit" :data-old="part.old">{{ part.char }}</span></span>
  </span>
  <template v-else>{{ value }}</template>
</template>

<style scoped>
.metric-value {
  display: inline-flex;
  font: inherit;
  color: inherit;
  font-variant-numeric: tabular-nums;
  white-space: pre;
  vertical-align: bottom;
}
.metric-slot { overflow: clip; display: inline-block; }
.metric-digit { display: block; position: relative; }
:root[data-motion="full"] .metric-digit[data-old] {
  animation: hn-digit .31s cubic-bezier(.18,.72,.19,1);
}
.metric-digit[data-old]::before {
  content: attr(data-old);
  position: absolute;
  bottom: 100%;
  left: 0;
  opacity: .76;
}
@keyframes hn-digit { from { transform: translateY(100%); } to { transform: translateY(0); } }
@media print { .metric-digit[data-old] { animation: none !important; } .metric-digit::before { display:none } }
</style>
