<script setup lang="ts">
import { computed, ref } from 'vue'
import StorageSchedule from './StorageSchedule.vue'
import { scenarioFor, type StorageOptions } from './storagePreferences'
import { clock, number, trial, type stationTariff, type Scenario } from './storageOperations'
const props = defineProps<{ options?: StorageOptions; simulation: boolean; tariff: ReturnType<typeof stationTariff>; time?: number }>()
const baseline = scenarioFor(props.options)
const draft = ref<Scenario>({ ...baseline })
const result = computed(() => trial(draft.value, props.tariff.plan))
const base = computed(() => trial(baseline, props.tariff.plan).cost!)
const fields = [
  ['capacity', '容量 (kWh)'], ['efficiency', '单向效率 (%)'], ['startSoc', '初始 SOC (%)'],
  ['low', 'SOC 下限 (%)'], ['high', 'SOC 上限 (%)'],
] as const
const phases = [
  ['充电', 'chargeStart', 'chargeEnd', 'chargeKw'], ['放电', 'dischargeStart', 'dischargeEnd', 'dischargeKw'],
] as const
const ticks = Array.from({ length: 97 }, (_, i) => i * 15)
</script>

<template>
  <StorageSchedule v-if="simulation && time" :time="time" display />
  <section class="business-surface microgrid-panel">
    <header class="microgrid-panel-header">
      <h2>单日策略试算</h2>
      <span class="microgrid-source">仅本页计算 · 不下发设备</span>
      <button type="button" class="microgrid-link" @click="draft = { ...baseline }">重置参考方案</button>
    </header>
    <div class="microgrid-dispatch-form ess-form">
      <label v-for="[key, name] in fields" :key="key">{{ name }}<input v-model.number="draft[key]" type="number" step="any" min="0" :max="key !== 'capacity' ? 100 : undefined" /></label>
    </div>
    <div class="ess-phases">
      <div v-for="[name,start,end,kw] in phases" :key="kw" class="microgrid-dispatch-form">
        <label>{{ name }}开始<select v-model="draft[start]"><option v-for="tick in ticks" :key="tick" :value="tick">{{ clock(tick) }}</option></select></label>
        <label>{{ name }}结束<select v-model="draft[end]"><option v-for="tick in ticks" :key="tick" :value="tick">{{ clock(tick) }}</option></select></label>
        <label>{{ name }}功率 (kW)<input type="number" step="any" min="0" v-model.number="draft[kw]" /></label>
      </div>
    </div>
    <p class="microgrid-chart-meta">{{ options ? '本机容量与效率 · 初始 SOC 取下限' : '网关参考参数' }} · 先充后放 · 未校核设备额定功率</p>
  </section>
  <p v-if="result.error" class="business-surface microgrid-empty ess-warning" role="alert">{{ result.error }}</p>
  <section v-else-if="result.cost" class="business-surface microgrid-panel" aria-live="polite">
    <header class="microgrid-panel-header"><h2>试算结果</h2><span class="microgrid-source">{{ tariff.label }} · 元/kWh</span></header>
    <dl class="microgrid-stat-line ess-outcome">
      <div><dt>充入 / 放出 (kWh)</dt><dd>{{ number(result.cost.charge) }} / {{ number(result.cost.discharge) }}</dd></div>
      <div><dt>最高 / 结束 SOC</dt><dd>{{ number(result.peakSoc) }}% / {{ number(result.endSoc) }}%</dd></div>
      <div><dt>充电成本 / 放电价值 (元)</dt><dd>{{ number(result.cost.expense,2) }} / {{ number(result.cost.income,2) }}</dd></div>
      <div><dt>价差收益 (元)</dt><dd>{{ number(result.cost.net,2) }}</dd></div>
      <div><dt>参考方案收益 (元)</dt><dd>{{ number(base.net,2) }}</dd></div>
    </dl>
    <p v-if="result.shortCharge > .001 || result.shortDischarge > .001" class="microgrid-chart-meta ess-warning">受 SOC 边界限制，少充 {{ number(result.shortCharge,2) }} kWh，少放 {{ number(result.shortDischarge,2) }} kWh。</p>
    <p v-if="Math.abs(result.balance) > .01" class="microgrid-chart-meta">期末存电变化 {{ number(result.balance,2) }} kWh，收益未计存电价值。</p>
    <details class="ess-prices">
      <summary>分时时段与试算口径</summary>
      <p class="microgrid-chart-meta">{{ tariff.plan.bands.map(b => b.start + '–' + b.end + ' ' + b.kind + ' ' + tariff.plan.rates[b.kind]).join('　') }}</p>
      <p class="microgrid-chart-meta">恒功率运行至 SOC 边界。放电全部抵扣购电，不含需量、运维及衰减成本。</p>
    </details>
  </section>
</template>
