<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { ArrowUpRight, Cloud, RefreshCw, Save } from 'lucide-vue-next'
import { demoAssetDirectory } from './assetManagement'
import { demoWeatherLocation } from './demoWeather'
import { coverageText } from './energy'
import { DAY, siteDate, siteDateTime, siteDayStart } from './energyCalendar'
import { routeHref } from './navigation'
import { canOpen } from './permissions'
import { platformRouteRestriction } from './platformAuthorization'
import { demoSolarBuckets } from './solarEnergy'
import { solarSchemeBuckets, solarSchemeLimits } from './solarPerformance'
import { reusableSolarInputs, solarDecimal as fmt, summarizePlant, type PvSamples } from './solarPlant'
import { readSolarHistory } from './useSolarHistory'
import { solarHistory } from './solarFleet'
import { defaultSolarOptions, projectedGeneration, solarOptionsError, solarRecord, useSolarOptions, type SolarOptions } from './solarSettings'

const { key, source, site, label, devices, rating, ready, readLocal, permitted, record, fixed, dc, current } = useSolarOptions()
const { remote, state, readOnly, writable, revision, warning } = record
const editable = computed(() => permitted.value && (!remote.value || writable.value))
const busy = computed(() => state.value === 'reading' || state.value === 'saving')
const legacy = computed(() => source.value === 'legacy')
const names = { simulation: '', ingest: '设备上报', legacy: '园区历史估算' }
const schemeFields = [
  ['installedKwp', '直流装机', 'kWp'], ['ratedKw', '交流额定', 'kW'], ['lossPercent', '系统损耗', '%'],
  ['tilt', '倾角', '°'], ['azimuth', '方位角', '°'],
] as const
const draft = ref(defaultSolarOptions())
const saved = ref('')
const raw = ref<string | null>(null)
const error = ref('')
const message = ref('')
const localCandidate = shallowRef<SolarOptions>()
const capacity = computed(() => fixed.value ? dc.value : draft.value.installed)
const validation = computed(() => solarOptionsError({ ...draft.value, installed: capacity.value }, source.value, dc.value))
const fingerprint = (value: SolarOptions) => JSON.stringify(legacy.value ? value : solarRecord(value, fixed.value))
const dirty = computed(() => fingerprint(draft.value) !== saved.value)
const canImport = computed(() => remote.value && writable.value && revision.value === 0 &&
  !!localCandidate.value && !dirty.value)
const analysis = computed(() => routeHref('solar-analysis', { site: site.value, view: legacy.value ? 'scheme' : null }))
const canMonitor = computed(() => canOpen('solar-monitoring') && !platformRouteRestriction('solar-monitoring'))
function load() {
  const local = permitted.value && (!remote.value || (!readOnly.value && !revision.value)) ? readLocal() : undefined
  localCandidate.value = local?.raw && !local.error ? local.value : undefined
  draft.value = remote.value ? { ...current.value } : local?.value ?? defaultSolarOptions()
  raw.value = local?.raw ?? null
  error.value = remote.value ? '' : local?.error ?? ''
  saved.value = error.value && raw.value !== null ? '' : fingerprint(draft.value)
  message.value = ''
}
watch([key, permitted, remote, readOnly, revision, record.value], load, { immediate: true })
async function reload() {
  if (!remote.value || await record.reload()) load()
}
function migrate() {
  if (!canImport.value || !localCandidate.value) return
  Object.assign(draft.value, solarRecord(localCandidate.value, fixed.value))
  message.value = dirty.value ? '已载入本机参数，保存后生效' : '本机参数与默认值一致'
}
function reset() {
  draft.value = defaultSolarOptions(source.value, dc.value)
  message.value = dirty.value ? '默认值待保存' : '已是默认设置'
}
async function save() {
  if (!key.value || !editable.value || validation.value || !dirty.value) return
  if (remote.value) {
    const defaults = defaultSolarOptions(source.value, dc.value)
    const next = fingerprint(draft.value) === fingerprint(defaults) ? null : solarRecord(draft.value, fixed.value)
    message.value = ''
    if (await record.save(next, revision.value)) {
      load()
      message.value = '已保存到项目库'
    }
    return
  }
  try {
    if (localStorage.getItem(key.value) !== raw.value) {
      error.value = '其他窗口已修改配置，请重新读取后再编辑。'
      return
    }
    const value = fingerprint(draft.value)
    if (value === fingerprint(defaultSolarOptions(source.value, dc.value))) {
      localStorage.removeItem(key.value)
      raw.value = null
    } else {
      localStorage.setItem(key.value, value)
      raw.value = value
    }
    saved.value = value
    error.value = ''
    message.value = '已保存到当前浏览器'
  } catch { error.value = '保存失败，请检查浏览器存储权限或可用空间。' }
}
const yesterday = computed(() => {
  const end = siteDayStart(siteDate(Date.now()))!
  return { start: end - DAY, end }
})
const location = computed(() => demoWeatherLocation(site.value, demoAssetDirectory().positions.find(row => row.siteId === site.value)))
const generation = computed(() => {
  if (validation.value) return null
  const form = draft.value
  if (!legacy.value) return projectedGeneration(capacity.value || undefined, form.hours, form.pr)
  return solarSchemeBuckets('day', yesterday.value, location.value, form.scheme).reduce((sum, row) => sum + row.estimate, 0)
})
const historical = computed(() => legacy.value ? demoSolarBuckets('day', yesterday.value, undefined, location.value) : [])
const revenue = computed(() => {
  if (validation.value || generation.value === null) return null
  const form = draft.value
  if (legacy.value) return historical.value.reduce((sum, row) => sum + row.selfUsed * form.selfUsed + row.exported * form.exported, 0)
  return form.price === '' ? null : generation.value * form.price
})
const samples = shallowRef<PvSamples>()
const waiting = ref(false)
const historyError = ref('')
let controller: AbortController | undefined
function cancel() {
  controller?.abort()
  controller = undefined
  waiting.value = false
  samples.value = undefined
  historyError.value = ''
}
watch(key, cancel)
onBeforeUnmount(cancel)
async function fetchHistory() {
  cancel()
  const request = controller = new AbortController()
  waiting.value = true
  try {
    const list = devices.value
    const { history, error } = await readSolarHistory(list, 24, request.signal, ['p','irr'])
    const p = solarHistory(list, history, 'p').samples
    const irr = solarHistory(list, history, 'irr').samples
    if (error || !p.length || !irr.length) throw new Error()
    if (!request.signal.aborted) samples.value = { p, irr, pdc: [] }
  } catch {
    if (!request.signal.aborted) historyError.value = '网关历史不可用，请重试。'
  } finally {
    if (controller === request) waiting.value = false
  }
}
const recent = computed(() => {
  if (!samples.value) return
  const end = samples.value.p.at(-1)!.time
  return summarizePlant(samples.value, { start: end - DAY, end }, 24, capacity.value || undefined).total
})
const reference = computed(() => recent.value && reusableSolarInputs(recent.value))
function adopt() {
  if (!reference.value || !editable.value) return
  Object.assign(draft.value, reference.value)
  message.value = dirty.value ? '已采用历史读数，尚未保存' : ''
}
</script>

<template>
  <p v-if="!permitted" class="business-surface empty" role="status">当前账号无分析权限</p>
  <p v-else-if="!key || !source" class="business-surface empty" role="status">{{ ready ? '本站尚未接入可测算的光伏数据源。' : '正在确认本站数据来源…' }}</p>
  <form v-else class="solar-settings business-surface" novalidate @submit.prevent="save" @input="message = ''">
    <header>
      <h2>光伏测算参数</h2><span>{{ label }}<template v-if="names[source]"> · {{ names[source] }}</template></span>
      <nav v-if="!dirty">
        <a :href="analysis">{{ legacy ? '方案测算' : '光伏分析' }}<ArrowUpRight :size="14" /></a>
        <a v-if="legacy" :href="routeHref('solar-analysis', { site, view:'revenue' })">收益报表<ArrowUpRight :size="14" /></a>
        <a v-else-if="canMonitor" :href="routeHref('solar-monitoring', { site })">光伏监控<ArrowUpRight :size="14" /></a>
      </nav>
    </header>
    <div v-if="remote" class="sync-row">
      <span role="status"><Cloud :size="15" aria-hidden="true" />个人参数 · {{ state === 'reading' ? '读取中' :
        state === 'saving' ? '保存中' : state === 'stale' ? '待核对' : revision ? 'V' + revision : '默认值' }}{{ readOnly ? ' · 只读' : '' }}</span>
      <button v-if="canImport" class="button outline" type="button" @click="migrate">载入本机参数</button>
      <button class="button outline" type="button" :disabled="busy || (dirty && !warning)" @click="reload">
        <RefreshCw :size="14" aria-hidden="true" />{{ warning ? '重新读取' : '刷新参数' }}
      </button>
    </div>
    <div class="fields" v-if="legacy">
      <label v-for="[id, name, unit] in schemeFields" :key="id">{{ name }}（{{ unit }}）
        <input v-model.number="draft.scheme[id]" type="number" step=".1" :min="solarSchemeLimits[id].min" :max="solarSchemeLimits[id].max" />
        <small>{{ solarSchemeLimits[id].min }} – {{ solarSchemeLimits[id].max }} {{ unit }}</small>
      </label>
      <label>自用电价（元/kWh）<input v-model.number="draft.selfUsed" type="number" min="0" max="100" step=".01" /></label>
      <label>上网电价（元/kWh）<input v-model.number="draft.exported" type="number" min="0" max="100" step=".01" /></label>
    </div>
    <div v-else class="fields">
      <label>直流装机（kWp）
        <input v-if="fixed" :value="dc" readonly type="number" placeholder="等待铭牌" />
        <input v-else v-model.number="draft.installed" :readonly="!editable" type="number" min=".1" max="100000" step=".1" placeholder="按铭牌填写" />
        <small>{{ fixed ? (rating.ac ? '设备铭牌 · 交流 ' + rating.ac + ' kW' : '设备铭牌') : '0.1 – 100,000 kWp' }}</small></label>
      <label>峰值日照（h）<input v-model.number="draft.hours" :readonly="!editable" type="number" min="0" max="24" step=".1" placeholder="按单日填写" /><small>0 – 24 h</small></label>
      <label>性能比（%）<input v-model.number="draft.pr" :readonly="!editable" type="number" min="0" max="100" step=".1" placeholder="按本期统计" /><small>0 – 100%</small></label>
      <label>综合电价（元/kWh）<input v-model.number="draft.price" :readonly="!editable" type="number" min="0" max="100" step=".01" placeholder="留空不估算收益" /><small>0 – 100 元/kWh</small></label>
    </div>
    <div v-if="!legacy" class="reference">
      <button class="button outline" type="button" :disabled="waiting" @click="fetchHistory">{{ waiting ? '正在读取…' : '读取近 24 小时' }}</button>
      <span v-if="historyError" role="alert">{{ historyError }}</span>
      <template v-else-if="recent">
        <span>截至 {{ siteDateTime(recent.end) }} 北京时间 · 共同覆盖 {{ coverageText(recent.commonCoverage) }}</span>
        <span>辐照量 {{ fmt(recent.irradiation, 3) }} kWh/m² · 性能比 {{ fmt(recent.pr) }}%</span>
        <button v-if="reference && editable" type="button" class="button outline" @click="adopt">采用读数</button>
        <span v-else-if="!reference">请核对装机、覆盖率与读数范围</span>
      </template>
      <span v-else>读数要求 · 辐照与功率共同覆盖 ≥ 99%</span>
    </div>
    <section aria-label="测算预览">
      <div><span>{{ legacy ? '方案发电量' : '预计日发电量' }}</span><strong>{{ fmt(generation) }} <small>kWh</small></strong></div>
      <div><span>{{ legacy ? '基准方案收益' : '预计日收益' }}</span><strong>{{ fmt(revenue) }} <small>元</small></strong></div>
      <p v-if="legacy">{{ siteDate(yesterday.start) }} 北京时间 · 按历史辐照估算，收益采用基准方案的自用和上网电量。方位从正北顺时针计。</p>
      <p v-else>日发电量 = 直流装机 × 峰值日照 × 性能比<br />性能比留空时，分析和监控页采用本期统计值。</p>
    </section>
    <p class="scope">{{ remote ? '本站个人参数' : '本机测算默认值' }} · 仅供估算</p>
    <footer>
      <span v-if="warning || error || validation" role="alert">{{ warning || error || validation }}</span>
      <span v-else role="status">{{ message || (dirty ? '有未保存的更改' : '') }}</span>
      <template v-if="!readOnly">
        <button v-if="(error || dirty) && !warning" class="button outline" type="button" :disabled="busy" @click="load">{{ error ? '重新读取' : '撤销更改' }}</button>
        <button class="button outline" type="button" :disabled="!editable" @click="reset">恢复默认</button>
        <button class="button primary" type="submit" :disabled="!editable || !dirty || !!validation"><Save :size="15" />保存设置</button>
      </template>
    </footer>
  </form>
</template>

<style scoped>
.solar-settings { min-width: 0; overflow: hidden; }
header, footer, nav, a, .reference, .sync-row, .sync-row span { display: flex; align-items: center; flex-wrap: wrap; gap: 10px; }
.sync-row { padding: 10px 16px; border-bottom: 1px solid var(--business-rule); }
.sync-row span { margin-right: auto; gap: 6px; }
.reference { padding: 0 16px 14px; }
header { background: var(--theme-surface-muted); padding: 12px 16px; }
h2 { margin: 0; font-size: 16px; }
nav { margin-left: auto; gap: 16px; }
a { gap: 4px; color: var(--theme-link); font-weight: 600; }
.fields { padding: 16px; display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 16px; }
label { display: grid; align-content: start; gap: 7px; min-width: 0; }
input { min-width: 0; width: 100%; height: 35px; color: var(--theme-text); background: var(--theme-bg); border: 1px solid var(--theme-border); padding: 0 10px; border-radius: var(--business-control-radius); }
input:read-only { color: var(--theme-text-muted); }
span, small, p { margin: 0; color: var(--theme-text-muted); line-height: 1.6; font-size: 13px; }
small { font-size: 12px; font-weight: 400; }
section { display: grid; grid-template-columns: 1fr 1fr 2fr; align-items: center; gap: 16px; padding: 14px 16px; border-block: 1px solid var(--business-rule); background: var(--theme-accent-soft); }
strong { display: block; font-size: 24px; overflow-wrap: anywhere; font-variant-numeric: tabular-nums; }
.scope, .empty { padding: 12px 16px; }
footer { padding: 0 16px 16px; justify-content: flex-end; }
footer span { margin-right: auto; }
[role=alert] { color: var(--theme-danger); }
@media (max-width: 1050px) {
  .fields, section { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  section p { grid-column: 1 / -1; }
}
@media (max-width: 590px) {
  .fields { gap: 12px; padding: 12px; }
  label { font-size: 12px; }
  footer span { flex-basis: 100%; }
  nav { margin-left: 0; }
}
</style>
