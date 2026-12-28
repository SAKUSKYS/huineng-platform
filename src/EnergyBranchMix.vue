<script setup lang="ts">
import { vRowSelection } from './rowSelection'
import { coverageText, numberText } from './energy'
import type { branchMix } from './energyReview'
defineProps<{ mix: ReturnType<typeof branchMix>; active: string; period: string; interval?: string; single: boolean }>()
const emit = defineEmits<{ scope: [single: boolean]; select: [id: string] }>()
</script>
<template>
  <section class="business-surface energy-card mix" aria-label="支路用电对比">
    <header class="energy-panel-head">
      <h2>支路用电对比</h2>
      <div class="business-segments">
        <button type="button" :aria-pressed="!single" @click="emit('scope', false)">{{ period }}</button>
        <button type="button" :aria-pressed="single" :disabled="!interval" @click="emit('scope', true)">{{ interval || '所选时段' }}</button>
      </div>
    </header>
    <table class="branch-table">
      <thead><tr><th>回路</th><th>用电量 kWh</th><th>占比</th></tr></thead>
      <tbody><tr v-row-selection v-for="branch in mix.rows" :key="branch.id" :class="{ 'branch-selected': active === branch.id }">
        <th><button data-row-select type="button" class="energy-link branch" :aria-pressed="branch.id === active" @click="emit('select', branch.id)">{{ branch.name }}</button></th>
        <td>{{ numberText(branch.energy) }} <span class="branch-track" aria-hidden="true"><i v-if="branch.share !== null" :style="{ width: 100 * branch.share + '%' }" /></span></td>
        <td>{{ branch.share === null ? '—' : numberText(branch.share * 100) + '%' }}</td>
      </tr></tbody>
    </table>
    <footer>共同覆盖 {{ mix.coverage == null ? '—' : coverageText(mix.coverage) }}<slot /></footer>
  </section>
</template>
<style scoped src="./energy.css"></style>
<style scoped>
.mix { container-type: inline-size; }
.mix button.branch { padding: 0; background: transparent; border: 0; font-weight: 550; }
.mix .branch-table :is(th,td) { padding: 4px 12px; height: 36px; }
.mix footer { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; padding: 8px 12px; color: var(--energy-soft); font-size: 12px; }
@media (prefers-reduced-motion: no-preference) { .branch-track i { transition: width 410ms var(--data-change-easing, cubic-bezier(.22, .68, .25, 1)); } }
@container (max-width: 338px) { .mix .branch-table :is(th,td) { padding-inline: 6px; } }
</style>
