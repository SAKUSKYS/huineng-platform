<script setup lang="ts">
defineProps<{ title: string; items: { key: string; label: string; count: number; warning?: boolean }[]; active: string }>()
defineEmits<{ select: [key: string] }>()
</script>
<template>
  <div class="ops-queue" role="group" :aria-label="title">
    <button v-for="item in items" :key="item.key" :aria-pressed="active === item.key" type="button"
      @click="$emit('select',active === item.key ? '' : item.key)">
      {{ item.label }} <strong :class="{warning:item.warning && item.count}">{{ item.count }}</strong>
    </button>
  </div>
</template>
<style scoped>
.ops-queue { display:flex; flex-wrap:wrap; border-block:1px solid var(--ops-rule); padding-inline:8px }
button { display:inline-flex; align-items:baseline; gap:8px; border:none; border-bottom:2px solid transparent; padding:8px 12px; font:inherit; font-variant-numeric:tabular-nums; background:none; color:var(--ops-muted) }
button:hover { background:var(--ops-hover) }
strong { color:var(--ops-ink); font-size:18px; font-weight:620 }
.warning { color:var(--theme-warning) }
button[aria-pressed=true],button[aria-pressed=true] strong { color:var(--ops-blue); border-color:currentColor }
@media (max-width:700px) {
  .ops-queue { padding:0 4px }
  button { min-height:40px; align-items:center; padding:4px 8px; gap:4px; font-size:13px }
  strong { font-size:16px }
}
</style>
