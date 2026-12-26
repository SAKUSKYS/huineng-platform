<script setup lang="ts">
import ElectricalGlyph from './ElectricalGlyph.vue'
import type { Kind } from './model'

defineProps<{ kind: Kind }>()
</script>

<template>
  <svg v-if="kind === 'meter' || kind === 'lamp' || kind === 'text'" viewBox="0 0 32 32" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <g v-if="kind === 'meter'">
      <rect x="4" y="7" width="24" height="18" rx="3" />
      <path d="M9 19h5m-4 0v-7h2m6 1h6v6h-6Z" />
    </g>
    <g v-else-if="kind === 'lamp'">
      <circle cx="16" cy="16" r="6" />
      <path d="M16 3v3m0 20v3M3 16h3m20 0h3M7 7l2 2m14 14 2 2M7 25l2-2M23 9l2-2" />
    </g>
    <path v-else d="M7 10V7h18v3m-9-3v18m-4 0h8" />
  </svg>
  <ElectricalGlyph v-else :kind="kind" />
</template>
