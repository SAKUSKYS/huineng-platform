<script setup lang="ts">
import { computed } from 'vue'

const props = defineProps<{ text: string; query: string }>()
const fold = (value: string) => value.normalize('NFKC').toLowerCase()
const parts = computed(() => {
  const terms = new Set(fold(props.query).split(/\s+/).filter(Boolean))
  if (!terms.size || !props.text) return
  const text = fold(props.text)
  const hits = new Uint8Array(text.length)
  for (const term of terms) {
    for (let i = text.indexOf(term); i >= 0; i = text.indexOf(term, i + 1)) {
      hits.fill(1, i, i + term.length)
    }
  }
  if (!hits.includes(1)) return
  // Map folded matches back to the original glyphs, including full-width input.
  const runs: { value: string; hit: boolean }[] = []
  let offset = 0
  for (const char of props.text) {
    const end = offset + fold(char).length
    const hit = hits.subarray(offset, end).includes(1)
    const last = runs.at(-1)
    if (last?.hit === hit) last.value += char
    else runs.push({ value: char, hit })
    offset = end
  }
  return runs
})
</script>

<template>
  <template v-if="!parts">{{ text }}</template>
  <template v-else v-for="(part, index) in parts" :key="index">
    <mark v-if="part.hit">{{ part.value }}</mark><template v-else>{{ part.value }}</template>
  </template>
</template>

<style scoped>
mark {
  padding: 0;
  color: var(--theme-text, inherit);
  background: color-mix(in srgb, var(--theme-warning, #d9b279) 34%, transparent);
  box-shadow: inset 0 -1px var(--theme-warning, #d9b279);
  font: inherit;
  font-variant-numeric: inherit;
}
</style>
