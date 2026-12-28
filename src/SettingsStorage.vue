<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import OpsDialog from './OpsDialog.vue'
import { tariffKinds } from './energyCalendar'
import { number, reference, trial } from './storageOperations'
import { optionsError, scenarioFor, socState, useStoragePreferences, type StorageOptions } from './storagePreferences'

const { key, name, device, simulation, source, options, problem, unavailable, raw, stationPrice, selectedPrice, save, load,
  remote, revision, readOnly, busy, legacy, state } = useStoragePreferences()
const draft = ref<StorageOptions>()
const previous = ref<string | null>(null)
const feedback = ref('')
const error = ref('')
const confirm = ref<'save' | 'reset'>()
const dirty = computed(() => previous.value !== raw.value)
const soc = computed(() => device.value?.points.get('soc')?.value)
const validSoc = computed(() => soc.value != null && soc.value >= 0 && soc.value <= 100 ? soc.value : undefined)
const notice = computed(() => draft.value && socState(validSoc.value, draft.value))
const fields = [
  ['capacity', '额定容量', 'kWh'], ['efficiency', '单向效率', '%'],
  ['low', 'SOC 下限', '%'], ['high', 'SOC 上限', '%'],
] as const
function fill(item = options.value) {
  previous.value = raw.value
  const defaults = simulation.value
    ? { capacity: reference.capacity, efficiency: reference.efficiency, low: reference.startSoc, high: 100 }
    : { capacity: NaN, efficiency: NaN, low: NaN, high: NaN }
  draft.value = { ...defaults, customPrice: false, ...item, rates: { ...(item?.customPrice ? item.rates : stationPrice.value.plan.rates) } }
  feedback.value = error.value = ''
  confirm.value = undefined
}
async function reload() {
  const owner = key.value
  if (await load() && key.value === owner) fill()
}
watch(key, () => fill(), { immediate:true, flush:'sync' })
watch(busy, pending => {
  if (!pending && remote.value && ((state.value === 'ready' && !confirm.value) ||
      (state.value === 'stale' && !revision.value))) fill()
})
watch(readOnly, () => fill())
watch(draft, () => { error.value = feedback.value = '' }, { deep: true, flush: 'sync' })
const validation = computed(() => draft.value ? optionsError(draft.value) : '')
const changed = computed(() => {
  const item = draft.value
  if (!item || !options.value) return true
  const before = options.value
  return fields.some(([field]) => item[field] !== before[field]) || item.customPrice !== before.customPrice ||
    (item.customPrice && tariffKinds.some(k => item.rates[k] !== before.rates[k]))
})
const plan = computed(() => ({ bands: stationPrice.value.plan.bands, rates: draft.value?.customPrice ? draft.value.rates : stationPrice.value.plan.rates }))
function preview(item: StorageOptions) {
  return trial(scenarioFor(item), plan.value)
}
const result = computed(() => draft.value && !validation.value ? preview(draft.value) : undefined)
const oldResult = computed(() => options.value || simulation.value ? trial(scenarioFor(options.value), selectedPrice.value.plan) : undefined)
const usable = computed(() => draft.value && !validation.value ? draft.value.capacity * (draft.value.high - draft.value.low) / 100 : undefined)
const canSave = computed(() => key.value && !unavailable.value && !dirty.value && !problem.value && !validation.value && changed.value)
async function apply() {
  if (!draft.value || !confirm.value || dirty.value || !key.value || (confirm.value === 'save' && !canSave.value)) return
  const reset = confirm.value === 'reset'
  const owner = key.value
  const failure = await save(reset ? null : draft.value, previous.value)
  if (owner !== key.value) return
  confirm.value = undefined
  if (failure) { feedback.value = ''; error.value = failure; return }
  fill()
  feedback.value = reset ? '已恢复默认，个人 SOC 提示已关闭。' : '已保存，当前账号的储能监控和分析已应用。'
}
</script>

<template>
  <section class="business-surface storage-settings" aria-label="储能参数">
    <header>
      <div><h2>储能参数</h2><span v-if="key">{{ name }} · {{ source?.gatewayId }}<template v-if="!simulation"> · 设备上报</template></span></div>
      <span v-if="key && remote" class="ss-version">{{ busy ? state === 'saving' ? '保存中' : '读取中' : readOnly ? '只读' : state === 'stale' ? '待核对' : '项目库 · V' + revision }}</span>
      <span v-else-if="key">{{ options ? '已启用本机参数' : '使用默认参数' }}</span>
    </header>
    <p v-if="!key" role="status">等待本站储能网关和测点信息，暂不能设置。</p>
    <template v-else-if="draft">
      <div v-if="legacy" class="ss-legacy">
        <span>本机记录　{{ legacy.capacity }} kWh · SOC {{ legacy.low }}–{{ legacy.high }}%</span>
        <button type="button" class="ops-button" @click="fill(legacy)">载入本机参数</button>
      </div>
      <p v-if="problem" class="ss-message" role="alert">{{ problem }}</p>
      <p v-if="dirty" class="ss-message" role="alert">其他页面已更改这些参数，请重新读取后再编辑。</p>
      <fieldset class="ss-columns" :disabled="busy || readOnly || unavailable">
        <div class="ss-editor">
          <h3>容量与工作区间</h3>
          <div class="ss-grid">
            <label v-for="[field, label, unit] in fields" :key="field">{{ label }} ({{ unit }})
              <input v-model.number="draft[field]" :aria-label="label" type="number" min="0" :max="field === 'capacity' ? 1e9 : 100" step="any" />
            </label>
          </div>
          <p>循环分析按放电量、效率及额定容量折算。策略试算从 SOC 下限开始，采用相同的充电和放电效率。</p>
          <h3>峰谷收益与策略试算</h3>
          <label class="ss-toggle"><input type="checkbox" v-model="draft.customPrice" />使用储能专用单价（元/kWh）</label>
          <div class="ss-grid ss-prices">
            <label v-for="k in tariffKinds" :key="k">{{ k }}段
              <input v-if="draft.customPrice" v-model.number="draft.rates[k]" :aria-label="k + '段单价'" type="number" min="0" max="10000" step="any" />
              <output v-else>{{ stationPrice.plan.rates[k] }}</output>
            </label>
          </div>
          <p>时段沿用{{ stationPrice.label }} · 北京时间</p>
          <div class="ss-bands">
            <span v-for="band in stationPrice.plan.bands" :key="band.start">{{ band.start }}–{{ band.end }} {{ band.kind }}</span>
          </div>
        </div>
        <div class="ss-preview">
          <h3>运行提示预览</h3>
          <div class="ss-live">
            <span>当前 SOC <b>{{ number(validSoc) }}%</b></span>
            <span v-if="!validation" :class="{ 'ss-message': notice?.outside }">{{ notice?.label }}</span>
          </div>
          <p v-if="validation" role="alert" class="ss-message">{{ validation }}</p>
          <template v-else>
            <div class="ss-gauge" aria-hidden="true">
              <i :style="{ left: draft.low + '%', width: (draft.high - draft.low) + '%' }" />
              <b v-if="validSoc != null" :style="{ left: validSoc + '%' }" />
            </div>
            <div class="ss-axis"><span>0%</span><span>{{ draft.low }}% — {{ draft.high }}%</span><span>100%</span></div>
            <p>理论区间容量 <b>{{ number(usable, 2) }} kWh</b> · 未扣除衰减和待机损耗</p>
            <h3>单日策略对照</h3>
            <table aria-label="策略参数对照">
              <thead><tr><th>项目</th><th>当前</th><th>编辑后</th></tr></thead>
              <tbody>
                <tr><th>充入 (kWh)</th><td>{{ number(oldResult?.cost?.charge) }}</td><td>{{ number(result?.cost?.charge) }}</td></tr>
                <tr><th>放出 (kWh)</th><td>{{ number(oldResult?.cost?.discharge) }}</td><td>{{ number(result?.cost?.discharge) }}</td></tr>
                <tr><th>峰值 SOC (%)</th><td>{{ number(oldResult?.peakSoc) }}</td><td>{{ number(result?.peakSoc) }}</td></tr>
                <tr><th>价差收益 (元)</th><td>{{ number(oldResult?.cost?.net, 2) }}</td><td>{{ number(result?.cost?.net, 2) }}</td></tr>
              </tbody>
            </table>
            <p>参考试算采用 10:00–14:00 充电 {{ reference.chargeKw }} kW，17:30–21:00 放电 {{ number(reference.dischargeKw,3) }} kW，达到边界即停止。仅计购电与放电抵扣。</p>
          </template>
        </div>
      </fieldset>
      <footer>
        <button type="button" v-if="!readOnly" :disabled="!options || unavailable || dirty" @click="confirm = 'reset'">恢复默认</button>
        <button type="button" :disabled="busy" @click="reload">重新读取</button>
        <span v-if="feedback" role="status">{{ feedback }}</span>
        <span v-else-if="error && error !== problem" class="ss-message" role="alert">{{ error }}</span>
        <button v-if="!readOnly" class="ss-save" type="button" :disabled="!canSave" @click="confirm = 'save'">保存储能参数</button>
      </footer>
      <OpsDialog v-if="confirm" :title="confirm === 'reset' ? '恢复储能默认值' : '确认储能参数'" :subtitle="name" v-slot="{ close: dismissDialog }" @close="confirm = undefined">
        <p v-if="dirty">其他页面已更改设置，请关闭并重新读取。</p>
        <p v-else-if="confirm === 'reset'">将移除当前账号的{{ remote ? '项目库参数' : '本机参数' }}，关闭 SOC 提示并恢复原试算单价。{{ simulation ? '循环分析恢复默认参数。' : '循环分析需重新填写现场参数。' }}</p>
        <template v-else>
          <p>监控提示区间 {{ draft.low }}% 至 {{ draft.high }}% · 额定容量 {{ draft.capacity }} kWh · 单向效率 {{ draft.efficiency }}%</p>
          <p>{{ draft.customPrice ? '储能专用单价' : stationPrice.label }} · {{ tariffKinds.map(k => k + ' ' + plan.rates[k]).join(' / ') }} 元/kWh</p>
        </template>
        <div class="ops-form-actions">
          <button type="button" class="ops-button" @click="dismissDialog">取消</button>
          <button type="button" class="ops-button ops-primary" :disabled="dirty || unavailable || busy" @click="apply">{{ confirm === 'reset' ? '确认恢复' : '确认保存' }}</button>
        </div>
      </OpsDialog>
    </template>
  </section>
</template>

<style scoped>
.storage-settings { color: var(--theme-text); font-size: 14px; container: battery / inline-size; }
.storage-settings header, .storage-settings footer, .ss-live, .ss-axis, .storage-settings header div, .ss-toggle { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 16px; }
.storage-settings header, .ss-axis, .ss-live { justify-content: space-between; }
.storage-settings header, .storage-settings footer { padding: 12px 16px; }
.storage-settings header { border-bottom: 1px solid var(--business-rule); }
.storage-settings header span, .storage-settings p, .ss-bands, .ss-axis { color: var(--theme-text-muted); font-size: 13px; line-height: 1.6; margin: 0; }
.storage-settings > p { margin: 10px 16px; }
.storage-settings h2, .storage-settings h3 { margin: 0; font-size: 16px; }
.storage-settings h3 { font-size: 14px; margin-bottom: 12px; }
.storage-settings p + h3 { margin-top: 20px; }
.ss-legacy { display:flex; flex-wrap:wrap; gap:6px 16px; align-items:center; padding:8px 16px; color:var(--theme-text-muted); font-size:13px }
.ss-columns { margin:0; padding:0; min-width:0; border:0; display: grid; grid-template-columns: minmax(0,1.12fr) minmax(0,1fr); border-top: 1px solid var(--business-rule); }
.ss-columns > div { padding: 16px; min-width: 0; overflow-wrap: anywhere; }
.ss-grid { display: grid; grid-template-columns: repeat(2,minmax(0,1fr)); gap: 12px; margin-bottom: 10px; }
.ss-prices { grid-template-columns: repeat(3,minmax(0,1fr)); margin-top: 10px; }
.ss-grid label { display: grid; gap: 4px; min-width: 0; color: var(--theme-text-muted); font-size: 13px; }
.ss-grid input, .ss-grid output, .storage-settings footer button { padding: 7px 9px; border: 1px solid var(--theme-border); border-radius: var(--business-control-radius); color: var(--theme-text); background: var(--theme-row); font: inherit; min-width: 0; width: 100%; box-sizing: border-box; }
.ss-grid output { border-color: transparent; background: var(--theme-surface-muted); }
.ss-bands { display: flex; flex-wrap: wrap; gap: 3px 12px; }
.ss-preview { border-left: 1px solid var(--business-rule); }
.ss-live b { font-size: 22px; margin-left: 8px; }
.ss-gauge { margin-top: 16px; height: 9px; background: var(--theme-surface-muted); position: relative; }
.ss-gauge i { position: absolute; height: 100%; background: var(--theme-accent); }
.ss-gauge b { position: absolute; top: -4px; width: 2px; height: 17px; background: var(--theme-text); }
.ss-axis { margin: 8px 0; }
.ss-preview table { border-collapse: collapse; width: 100%; margin-bottom: 10px; font-size: 13px; }
.ss-preview :is(th, td) { border-bottom: 1px solid var(--business-rule); text-align: end; padding: 8px 4px; overflow-wrap: anywhere; }
.ss-preview th { color: var(--theme-text-muted); font-weight: 500; }
.ss-preview th:first-child { text-align: start; }
.storage-settings footer { border-top: 1px solid var(--business-rule); }
.storage-settings footer button { width: auto; }
.storage-settings footer button.ss-save { color: var(--theme-on-accent); background: var(--theme-accent); margin-inline-start: auto; border-color: var(--theme-accent); }
.storage-settings button:disabled { opacity: .5; }
.storage-settings .ss-message { color: var(--theme-danger); }
@container battery (max-width: 740px) {
  .ss-columns { grid-template-columns: minmax(0,1fr); }
  .ss-preview { border-left: none; border-top: 1px solid var(--business-rule); }
  .storage-settings footer { gap: 8px; }
  .ss-columns > div, .storage-settings footer { padding: 12px; }
}
</style>
