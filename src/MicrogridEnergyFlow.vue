<script setup lang="ts">
import { computed } from 'vue'
import { ArrowDown, ArrowUp, BatteryCharging, Building2, Minus, Sun, UtilityPole } from 'lucide-vue-next'
import { energyNumber, type MicrogridReading } from './microgridAnalysis'

const props = defineProps<{ frame: MicrogridReading }>()
const sources = computed(() => [
  { id: 'solar', label: '光伏', icon: Sun, kw: props.frame.solarKw, flow: props.frame.solarKw > 0 ? '发电' : '无发电' },
  { id: 'battery', label: '储能', icon: BatteryCharging, kw: props.frame.batteryKw,
    flow: props.frame.batteryKw > 0 ? '放电' : props.frame.batteryKw < 0 ? '充电' : '待机' },
  { id: 'grid', label: '公共电网', icon: UtilityPole, kw: props.frame.gridKw,
    flow: props.frame.gridKw < 0 ? '上网' : props.frame.gridKw > 0 ? '购电' : '无交换' },
])
</script>

<template>
  <div class="microgrid-flow" role="group" aria-label="光伏、储能、电网和负荷之间的能量流">
    <div class="microgrid-flow-sources">
      <div v-for="source in sources" :key="source.id" class="microgrid-flow-branch" :data-source="source.id">
        <div class="microgrid-flow-node">
          <span><component :is="source.icon" :size="17" aria-hidden="true" />{{ source.label }}</span>
          <strong>{{ energyNumber(Math.abs(source.kw)) }} <small>kW</small></strong>
        </div>
        <span class="microgrid-flow-direction" :data-flow="Math.sign(source.kw)">
          <span><component :is="source.kw > 0 ? ArrowDown : source.kw < 0 ? ArrowUp : Minus" :size="15" aria-hidden="true" />{{ source.flow }}</span>
        </span>
      </div>
    </div>
    <div class="microgrid-flow-bus"><span>交流母线</span></div>
    <div class="microgrid-flow-load">
      <span class="microgrid-flow-direction" data-flow="1"><span><ArrowDown :size="15" aria-hidden="true" />供电</span></span>
      <div class="microgrid-flow-node">
        <span><Building2 :size="17" aria-hidden="true" />园区负荷</span>
        <strong>{{ energyNumber(frame.loadKw) }} <small>kW</small></strong>
      </div>
    </div>
  </div>
</template>
