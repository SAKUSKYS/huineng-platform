<script setup lang="ts">
import { computed, ref } from 'vue'
import { ArrowUpRight } from 'lucide-vue-next'
import { clock, midnight, number, reference as r } from './storageOperations'

const props = defineProps<{ time: number; display?: boolean }>()
defineEmits<{ trial: [] }>()
const slots = [
  [0, r.chargeStart, 0], [r.chargeStart, r.chargeEnd, -r.chargeKw], [r.chargeEnd, r.dischargeStart, 0],
  [r.dischargeStart, r.dischargeEnd, r.dischargeKw], [r.dischargeEnd, 1440, 0],
].map(([start, end, kw]) => ({ start, end, kw, name: kw < 0 ? '充电' : kw > 0 ? '放电' : '待机' }))
const minute = computed(() => (props.time - midnight(props.time)) / 60_000)
const selected = ref<number>()
const current = computed(() => slots.findIndex(slot => slot.end > minute.value))
const slot = computed(() => slots[selected.value ?? current.value])
</script>

<template>
  <section class="business-surface microgrid-panel ess-schedule">
    <header class="microgrid-panel-header">
      <h2>日内充放电计划 <small>网关仿真 · 北京时间</small></h2>
      <button v-if="!display" type="button" class="microgrid-link" @click="$emit('trial')">策略试算 <ArrowUpRight :size="14" /></button>
    </header>
    <div class="ess-lane">
      <button v-for="(item,index) in slots" :key="item.start" type="button" :style="{ flex: item.end - item.start }"
        :data-flow="Math.sign(item.kw)" :aria-pressed="slot === item" :title="clock(item.start) + '–' + clock(item.end)"
        @click="selected = index">{{ item.name }}</button>
      <i :style="{ left: minute/14.4 + '%' }" title="上报时刻"></i>
    </div>
    <div class="ess-ticks"><span v-for="tick in [0, 4, 8, 12, 16, 20, 24]" :key="tick">{{ clock(tick * 60) }}</span></div>
    <div class="ess-caption">
      <strong>{{ slot === slots[current] ? '当前计划' : '所选计划' }}</strong>
      <span>{{ clock(slot.start) }}–{{ clock(slot.end) }} · {{ slot.name }} {{ number(Math.abs(slot.kw), 2) }} kW</span>
      <span v-if="slot.kw">计划电量 {{ number(Math.abs(slot.kw) * (slot.end - slot.start) / 60, 2) }} kWh</span>
      <button v-if="selected != null" type="button" class="microgrid-link" @click="selected = undefined">跟随当前时刻</button>
    </div>
  </section>
</template>
