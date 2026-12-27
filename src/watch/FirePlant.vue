<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { Droplets, Zap } from 'lucide-vue-next'
import { valueText, type Sensor } from './watch'

const props = defineProps<{ sensors: Sensor[]; selected?: Sensor }>()
const emit = defineEmits<{ select: [point: Sensor] }>()
const water = ['level', 'lead', 'standby', 'pressure', 'flood']
const power = ['mainA', 'mainB', 'mainC', 'backupA', 'backupB', 'backupC', 'source']
// A schematic must never join two pump rooms or two supplies by kind alone.
function branch(family: string[]) {
  const rows = props.sensors.filter(s => family.includes(s.kind))
  const first = rows.find(row => row.zone === props.selected?.zone) || rows[0]
  return rows.filter(row => row.zone === first?.zone && row.gatewayId === first.gatewayId)
}
const kinds = computed(() => new Map([...branch(water),...branch(power)].map(s => [s.kind, s])))
const hasWater = computed(() => water.some(k => kinds.value.has(k)))
const hasPower = computed(() => power.some(k => kinds.value.has(k)))
const tab = ref<'water' | 'power'>('water')
watch(() => props.selected?.id, () => {
  const s = props.selected
  if (!s) return
  if (power.some(k => kinds.value.get(k)?.zone === s.zone)) tab.value = 'power'
  if (water.some(k => kinds.value.get(k)?.zone === s.zone)) tab.value = 'water'
}, { immediate: true })
const supply = computed(() => tab.value === 'power' ? hasPower.value : !hasWater.value)
const source = computed(() => kinds.value.get('source')?.value)
const supplyRows = [{ id: 'main', title: '主电源' }, { id: 'backup', title: '备用电源' }]
const points = [
  { id: 'level', x: 13, y: 73, name: '水池液位' }, { id: 'lead', x: 49, y: 27, name: '1 号消防泵' },
  { id: 'standby', x: 49, y: 76, name: '2 号消防泵' }, { id: 'pressure', x: 86, y: 34, name: '管网压力' },
  { id: 'flood', x: 86, y: 80, name: '泵坑水浸' },
]
function focus(id: string) {
  const sensor = kinds.value.get(id)
  if (sensor) emit('select', sensor)
}
function change(kind: 'water' | 'power') {
  tab.value = kind
  const choices = kind === 'water' ? ['pressure', ...water] : power
  const key = choices.find(item => kinds.value.has(item))
  if (key) focus(key)
}
</script>
<template>
  <section v-if="hasWater || hasPower" class="business-surface watch-panel fire-plant">
    <div class="watch-head">
      <div class="watch-tabs" aria-label="消防系统">
        <button v-if="hasWater" :aria-pressed="!supply" @click="change('water')"><Droplets :size="16" />消防供水</button>
        <button v-if="hasPower" :aria-pressed="supply" @click="change('power')"><Zap :size="16" />消防电源</button>
      </div>
      <span class="watch-muted">{{ (supply ? power : water).map(k => kinds.get(k)?.zone).find(Boolean) }}</span>
    </div>
    <div v-if="!supply" class="fire-water">
      <svg viewBox="0 0 640 200" preserveAspectRatio="none" aria-hidden="true">
        <g class="fire-plumbing" fill="none">
          <path d="M130 92H184V54H244 M184 92V152H244 M383 54H441V152H383 M441 95H488V68H505"/>
          <path class="pipe-inset" d="M130 92H184V54H244 M184 92V152H244 M383 54H441V152H383 M441 95H488V68H505"/>
        </g>
        <g stroke="currentColor" fill="none" stroke-width="1.7">
          <path d="M34 40V105H132V40" class="tank-side"/>
          <path d="M36 70Q48 67 60 70T84 70T108 70T130 70V103H36Z" stroke="none" fill="currentColor" opacity=".24"/>
          <path d="M36 70Q48 67 60 70T84 70T108 70T130 70"/>
          <path d="M41 48h10m-10 8h6m-6 8h10m-10 8h6m-6 8h10m-10 8h6m-6 8h10"/>
          <g v-for="h in [54,152]" :key="h" :transform="'translate(202 ' + h + ')'">
            <path d="M0 -6L16 6V-6L0 6Z M8 0V-12M3-12H13" fill="var(--theme-surface)"/>
            <path d="M204 -7L218 0L204 7Z M218 -7V7" fill="var(--theme-surface)"/>
          </g>
        </g>
        <circle v-for="(node,i) in [[184,92],[441,95]]" :key="i" :cx="node[0]" :cy="node[1]" r="5" fill="currentColor" />
      </svg>
      <button v-for="p in points" :key="p.id" :style="{ left:p.x+'%', top:p.y+'%' }"
        class="fire-node" :class="[p.id, kinds.get(p.id)?.state]" :aria-pressed="selected?.kind === p.id"
        :disabled="!kinds.has(p.id)" @click="focus(p.id)">
        <svg v-if="['lead','standby'].includes(p.id)" viewBox="0 0 32 32" aria-hidden="true">
          <path d="M15 4H30V10H26M8 26L6 30H25L22 26" stroke="currentColor" stroke-width="2.2" fill="none"/>
          <circle cx="15" cy="16" r="11" stroke="currentColor" stroke-width="2" fill="none"/>
          <g :class="{ 'pump-running': kinds.get(p.id)?.value === 1 }" fill="currentColor">
            <path v-for="n in 4" :key="n" :transform="'rotate('+(n * 90)+' 15 16)'" d="M15 16Q10 13 13 8Q20 8 15 16"/>
          </g>
        </svg>
        <span>{{ p.name }}<strong>{{ valueText(kinds.get(p.id)) }}</strong></span>
      </button>
    </div>
    <div v-else class="fire-power">
      <div v-for="(row, i) in supplyRows" :key="row.id" :class="{ feeding: source === i }">
        <b>{{ row.title }}</b>
        <button v-for="phase in ['A','B','C']" :key="phase" :disabled="!kinds.has(row.id + phase)"
          :aria-pressed="selected?.kind === row.id + phase" @click="focus(row.id + phase)">
          <span>{{ phase }}</span><strong>{{ valueText(kinds.get(row.id + phase)) }}</strong>
        </button>
      </div>
      <svg aria-hidden="true" viewBox="0 0 80 160" preserveAspectRatio="none" fill="none">
        <path d="M0 40H35M0 120H35M55 80H80" stroke="currentColor" stroke-width="2"/>
        <path :d="source === 1 ? 'M55 80L35 120' : source === 0 ? 'M55 80L35 40' : 'M55 80H18'" stroke="var(--theme-link)" stroke-width="3"/>
        <g fill="currentColor"><circle cx="35" cy="40" r="4"/><circle cx="35" cy="120" r="4"/><circle cx="55" cy="80" r="4"/></g>
      </svg>
      <button class="ats" :disabled="!kinds.has('source')" :aria-pressed="selected?.kind === 'source'" @click="focus('source')">供电切换<strong>{{ valueText(kinds.get('source')) }}</strong></button>
    </div>
  </section>
</template>
