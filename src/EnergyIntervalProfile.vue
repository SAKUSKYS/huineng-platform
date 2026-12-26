<script setup lang="ts">
import { computed } from 'vue'
import { coverageText, numberText } from './energy'
import { metrics, readingValue, type ReviewMetric, type ReviewInterval } from './energyReview'

const props = defineProps<{ rows: ReviewInterval[]; name: string; metric: ReviewMetric; active?: number }>()
const emit = defineEmits<{ select: [start: number]; metric: [metric: ReviewMetric] }>()
const readings = computed(() => props.rows.map(row => ({ ...row, value: readingValue(row.reading, props.metric) })))
const data = computed(() => readings.value.filter(r => r.value != null))
const peak = computed(() => [...data.value].sort((a,b) => b.value! - a.value!)[0])
const gap = computed(() => readings.value.filter(r => !r.later && (!r.reading || r.reading.coverage < .999)))
const nextGap = computed(() => gap.value.find(r => r.start > (props.active ?? -1)) ?? gap.value[0])
const min = computed(() => Math.min(0, ...data.value.map(r => r.value!)))
const max = computed(() => Math.max(0, ...data.value.map(r => r.value!)))
const scale = (v: number) => 100 * (v - min.value) / (max.value - min.value || 1)
const valueText = (v: number) => props.metric === 'coverage' ? coverageText(v / 100) : numberText(v) + ' ' + metrics[props.metric].unit
</script>
<template>
  <section class="business-surface profile" aria-label="时段分布">
    <header class="energy-panel-head">
      <h2>{{ name }}<small>{{ metrics[metric].unit }}</small></h2>
      <div class="business-segments" aria-label="分布指标">
        <button v-for="(item,id) in metrics" :key="id" type="button" :aria-pressed="id === metric" @click="emit('metric', id)">{{ item.label }}</button>
      </div>
    </header>
    <div class="profile-tools">
      <button v-if="peak" type="button" @click="emit('select', peak.start)">最高 {{ valueText(peak.value!) }} · {{ peak.label }}</button>
      <button v-if="nextGap" class="gap" type="button" title="定位下一个覆盖不足的时段" @click="emit('select', nextGap.start)">覆盖不足 {{ gap.length }} 段 ›</button>
    </div>
    <div class="profile-bars" :style="{ '--zero': scale(0) + '%' }">
      <button v-for="(r,i) in readings" :key="r.start" type="button" :disabled="r.later" :aria-pressed="r.start === active"
        :title="r.label + ' · ' + (r.later ? '未到时段' : r.value == null ? '缺测' : valueText(r.value))"
        :aria-label="r.label + ' ' + metrics[metric].label" @click="emit('select', r.start)">
        <i v-if="r.value != null" :style="{ bottom: scale(Math.min(0,r.value)) + '%', height: Math.abs(scale(r.value) - scale(0)) + '%' }" :class="{ partial: r.reading && r.reading.coverage < .999 }" />
        <i v-else-if="!r.later" class="missing" />
        <span v-if="readings.length <= 8 || i % 4 === 0">{{ r.label }}</span>
      </button>
    </div>
    <slot />
  </section>
</template>
<style scoped src="./energy.css"></style>
<style scoped>
.profile { min-width: 0; display: flex; flex-direction: column; container-type: inline-size; }
.profile-tools { display: flex; align-items: center; flex-wrap: wrap; gap: 4px 16px; padding: 4px 12px; }
.profile button:not(:where(.business-segments button)) { color: var(--energy-accent); background: none; border: 0; padding: 0; font: inherit; }
.profile-tools button { min-height: 24px; }
.profile-tools button:hover { text-decoration: underline; }
.profile-tools .gap { color: var(--energy-warning); }
.profile-bars { display: flex; flex: 1; min-height: 104px; margin: 8px 16px 32px; position: relative; background: repeating-linear-gradient(to top,var(--energy-rule) 0 1px,transparent 1px 50%); }
.profile-bars::before { content: ''; position: absolute; inset-inline: 0; bottom: var(--zero); border-bottom: 1px solid var(--energy-border); }
.profile-bars button { position: relative; flex: 1; min-width: 0; }
.profile-bars button:not(:disabled):hover, .profile-bars button[aria-pressed="true"] { background: var(--energy-hover); }
.profile-bars i { position: absolute; inset-inline: 20%; min-height: 2px; background: var(--energy-chart); }
.profile-bars .partial { background: repeating-linear-gradient(135deg, var(--energy-chart) 0 4px, color-mix(in srgb,var(--energy-chart) 60%,transparent) 4px 8px); }
.profile-bars .missing { bottom: var(--zero); background: none; border-top: 2px dashed var(--energy-warning); }
.profile-bars span { position: absolute; top: calc(100% + 4px); left: 50%; transform: translateX(-50%); font-size: 11px; color: var(--energy-soft); white-space: nowrap; }
.profile-bars button[aria-pressed="true"] span { color: var(--energy-accent); }
@container (max-width: 475px) { .profile-bars span { font-size: 10px; } .profile-bars button:nth-child(even) span { display: none; } }
@media print { .profile { display: none; } }
</style>
