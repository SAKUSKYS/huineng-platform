<script setup lang="ts">
import { computed, ref, shallowRef } from 'vue'
import { Download, Plus, Trash2 } from 'lucide-vue-next'
import { defaultRanges, queryLocalTime, queryTime, rangeDistribution, rangeIssue, type QueryStats, type RangePreset } from './dataQuery'
import { downloadReportCsv, type Span } from './energy'
import type { Point } from './model'
import type { HistorySample } from './useMonitoringFeed'
import { currentStation, demoStation, projectName } from './projectProfile'
import { session } from './session'
import type { PdfReport } from './reportPdf'
import ReportPdfButton from './ReportPdfButton.vue'
import OpsDialog from './OpsDialog.vue'

const props = defineProps<{ point: Point; window: Span; samples: HistorySample[]; step: number; source: string; stats: QueryStats }>()
const account = session.value
const key = ['huineng.query-ranges.v1', projectName, account?.mode === 'demo' ? demoStation : currentStation,
  account?.mode, account?.user?.id, props.point.id, props.point.unit].map(part => encodeURIComponent(part ?? '')).join('/')
const defaults = computed(() => defaultRanges(props.point.unit, props.stats))
const custom = shallowRef<RangePreset[]>([])
const choice = ref('default')
const current = computed(() => custom.value.find(p => p.id === choice.value) ?? defaults.value)
const draft = ref<RangePreset>()
const removing = ref(false)
const error = ref('')
const notice = ref('')
let previous: string | null = null
function load() {
  try {
    previous = localStorage.getItem(key)
    if (!previous) return
    const data = JSON.parse(previous)
    const seen: RangePreset[] = []
    if (!Array.isArray(data.items)) throw new Error()
    for (const item of data.items) {
      if (typeof item?.id !== 'string' || !/^[a-zA-Z0-9-]{1,64}$/.test(item.id) || item.id === 'default' ||
        seen.some(p => p.id === item.id) || rangeIssue(item, seen)) throw new Error()
      seen.push(item)
    }
    custom.value = seen
    if (seen.some(p => p.id === data.selected)) choice.value = data.selected
  } catch {
    previous = null
    notice.value = '未能读取本机方案，当前使用默认分段。'
  }
}
load()

function persist(items: RangePreset[], selected: string) {
  try {
    if (previous !== localStorage.getItem(key)) return '方案已在其他页面变更，请重新查询后再修改。'
    const data = JSON.stringify({ items, selected })
    localStorage.setItem(key, data)
    previous = data
    custom.value = items
    choice.value = selected
    return ''
  } catch { return '浏览器无法保存区间方案，请检查存储设置。' }
}

function select(event: Event) {
  choice.value = (event.target as HTMLSelectElement).value
  notice.value = persist(custom.value, choice.value)
}
function edit(create: boolean, remove = false) {
  removing.value = remove
  error.value = ''
  const source = current.value
  draft.value = { id: create ? '' : source.id, name: create ? '' : source.name, bands: source.bands.map(b => ({ ...b })) }
}
function save() {
  const item = draft.value
  if (!item || item.id === 'default') return
  if (removing.value) {
    error.value = persist(custom.value.filter(p => p.id !== item.id), 'default')
  } else {
    error.value = rangeIssue(item, [defaults.value, ...custom.value])
    if (error.value) return
    const next = { id: item.id || crypto.randomUUID(), name: item.name.trim(),
      bands: item.bands.map(b => ({ name: b.name.trim(), low: b.low, high: b.high })) }
    error.value = persist(item.id ? custom.value.map(p => p.id === item.id ? next : p) : [...custom.value, next], next.id)
  }
  if (!error.value) { draft.value = undefined; notice.value = '' }
}
const unit = computed(() => props.point.unit || '无单位')
const distribution = computed(() => rangeDistribution(props.samples, props.window, props.step, current.value.bands))
const percent = new Intl.NumberFormat('zh-CN', { style: 'percent', maximumFractionDigits: 2 })
const decimal = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 4 })
const format = (n: number | null) => n === null ? '—' : decimal.format(n)
const ratio = (value: number | null) => value === null ? '—' : percent.format(value)
function duration(ms: number) {
  const sec = Math.floor(ms / 1000)
  const clock = [Math.floor(sec / 3600), Math.floor(sec / 60) % 60, sec % 60].map(n => String(n).padStart(2, '0')).join(':')
  return ms % 1000 ? clock + '.' + String(ms % 1000).padStart(3, '0') : clock
}
const columns = computed(() => ['区间名', '数值范围 (' + unit.value + ')', '样本数', '有效样本占比', '时长', '时长占比', '样本均值', '最小值', '最大值'])
const hasSamples = computed(() => props.stats.valid + props.stats.missing > 0)
const pointLabel = computed(() => props.point.device + ' · ' + props.point.name + ' · ' + props.point.id)
const note = '区间含下界、不含上界。样本占比以有效样本为分母。连续时长按相邻有效样本的起始值归类，断档不补值。缺测行时长为查询期未覆盖时长。'
const report = computed<PdfReport>(() => ({
  title: '测点区间统计', filename: '区间统计-' + props.point.id + '-' + queryLocalTime(props.window.start).slice(0, 10) + '-' + current.value.name,
  subtitle: pointLabel.value + ' · ' + props.source + ' · 北京时间 ' + queryTime(props.window.start) + ' 至 ' + queryTime(props.window.end),
  metrics: [{ label: '区间方案', value: current.value.name }, { label: '有效样本', value: String(props.stats.valid) },
    { label: '缺测样本', value: String(props.stats.missing) }, { label: '连续覆盖', value: ratio(props.stats.coverage) }],
  columns: columns.value,
  rows: distribution.value.map(row => [row.name, row.range, row.count, ratio(row.sampleShare), duration(row.duration),
    ratio(row.timeShare), format(row.average), format(row.min), format(row.max)]),
  note,
}))
function csv() {
  if (!hasSamples.value) return
  const metadata = [pointLabel.value, props.source, queryTime(props.window.start), queryTime(props.window.end), current.value.name]
  downloadReportCsv([['测点', '来源', '起始时间（北京）', '截止时间（北京）', '方案', ...columns.value, '统计说明'],
    ...distribution.value.map(row => [...metadata, row.name, row.range, row.count, ratio(row.sampleShare), duration(row.duration),
      ratio(row.timeShare), row.average, row.min, row.max, note])], report.value.filename + '.csv')
}
</script>

<template>
  <div class="ranges">
    <div class="range-tools">
      <label>区间方案
        <select :value="choice" @change="select">
          <option value="default">{{ defaults.name }}（默认）</option>
          <option v-for="preset in custom" :key="preset.id" :value="preset.id">{{ preset.name }}</option>
        </select>
      </label>
      <button type="button" class="button outline" @click="edit(true)"><Plus :size="15" />新增方案</button>
      <template v-if="current.id !== 'default'">
        <button type="button" class="range-link" @click="edit(false)">编辑</button>
        <button type="button" class="range-link" @click="edit(false,true)">删除</button>
      </template>
      <div class="range-exports">
        <button type="button" class="button outline" :disabled="!hasSamples" @click="csv"><Download :size="15" />导出 CSV</button>
        <ReportPdfButton :report="report" :disabled="!hasSamples" />
      </div>
    </div>
    <p v-if="notice" class="range-warning" role="alert">{{ notice }}</p>
    <div v-if="hasSamples" class="range-scroll" role="region" tabindex="0" aria-label="数值区间分布">
      <table><thead><tr><th v-for="title in columns" :key="title">{{ title }}</th></tr></thead>
        <tbody><tr v-for="(row, index) in distribution" :key="index" :class="{ residual: index >= current.bands.length }">
          <th scope="row">{{ row.name }}</th><td>{{ row.range }}</td><td>{{ row.count }}</td>
          <td><div class="range-share"><i v-if="row.sampleShare !== null"><b :style="{width: row.sampleShare * 100 + '%'}" /></i>{{ ratio(row.sampleShare) }}</div></td>
          <td>{{ duration(row.duration) }}</td><td>{{ ratio(row.timeShare) }}</td>
          <td>{{ format(row.average) }}</td><td>{{ format(row.min) }}</td><td>{{ format(row.max) }}</td>
        </tr></tbody>
      </table>
    </div>
    <p>{{ note }}</p>
    <OpsDialog v-if="draft" :title="removing ? '删除区间方案' : draft.id ? '编辑区间方案' : '新增区间方案'"
      :subtitle="pointLabel + ' · ' + unit" v-slot="{ close: dismissDialog }" @close="draft = undefined">
      <form class="ops-form" @submit.prevent="save">
        <p v-if="removing" class="ops-full">删除“{{ draft.name }}”后恢复默认分段。</p>
        <template v-else>
          <label class="ops-field ops-full"><span>方案名称</span><input v-model="draft.name" required maxlength="40" /></label>
          <p class="ops-full">按下界递增排列。首行下界、末行上界留空表示不限。未覆盖的数值归入区间外。</p>
          <div class="ops-full range-fields">
            <span>区间名</span><span>下界（含）</span><span>上界（不含）</span><span></span>
            <template v-for="(band,index) in draft.bands" :key="index">
              <input v-model="band.name" required maxlength="24" :aria-label="'区间名 ' + (index+1)" />
              <input v-model.number="band.low" type="number" step="any" :required="index > 0" :placeholder="index ? '必填' : '不限'" :aria-label="'下界 ' + (index+1)" />
              <input v-model.number="band.high" type="number" step="any" :required="index < draft.bands.length - 1" :placeholder="index < draft.bands.length - 1 ? '必填' : '不限'" :aria-label="'上界 ' + (index+1)" />
              <button type="button" class="ops-button" :disabled="draft.bands.length === 1" :aria-label="'移除区间 ' + (index+1)" @click="draft.bands.splice(index,1)"><Trash2 :size="15" /></button>
            </template>
          </div>
          <button type="button" class="ops-button" :disabled="draft.bands.length >= 24"
            @click="draft.bands.push({name: '',low: draft.bands.at(-1)?.high ?? '',high: ''})">添加区间</button>
          <p class="ops-full">本机方案 · 按站点、账号、测点及单位保存</p>
        </template>
        <p v-if="error" class="ops-full ops-error" role="alert">{{ error }}</p>
        <div class="ops-full ops-form-actions">
          <button type="button" class="ops-button" @click="dismissDialog">取消</button>
          <button type="submit" class="ops-button ops-primary">{{ removing ? '确认删除' : '保存方案' }}</button>
        </div>
      </form>
    </OpsDialog>
  </div>
</template>

<style scoped>
.ranges { font-size: 13px; font-variant-numeric: tabular-nums; }
.range-tools,.range-tools label,.range-exports,.range-share { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.range-tools { padding: 8px 16px; }
.range-tools label { color: var(--theme-text-muted); }
.range-exports { margin-inline-start: auto; }
.range-link { color: var(--theme-link); background: none; border: 0; }
.range-tools select,.range-fields input { min-width: 0; min-height: 34px; padding: 4px 8px; color: var(--theme-text); background: var(--theme-row); border: 1px solid var(--theme-input-border); border-radius: var(--business-control-radius); font: inherit; }
.range-tools select { width: 208px; max-width: 100%; }
.range-scroll { overflow: auto; max-height: 480px; }
.ranges table { width: 100%; border-collapse: collapse; }
.ranges :is(td,th) { text-align: right; white-space: nowrap; padding: 8px 12px; border-block-end: 1px solid var(--business-rule); }
.ranges :is(td,th):nth-child(-n+2) { text-align: start; }
.ranges thead { position: sticky; top: 0; background: var(--theme-row); }
.ranges thead th,.ranges p { color: var(--theme-text-muted); font-size: 12px; }
.range-share { justify-content: flex-end; flex-wrap: nowrap; }
.range-share i { width: 84px; height: 6px; background: var(--theme-surface-muted); margin-right: auto; }
.range-share b { display: block; height: 100%; background: var(--theme-chart-primary); }
.residual { color: var(--theme-text-muted); }
.ranges p { line-height: 1.6; margin: 0; }
.ranges > p { padding: 8px 16px; }
.ranges p.range-warning,.ranges p.ops-error { color: var(--theme-danger); }
.range-fields { display: grid; grid-template-columns: 1.4fr 1fr 1fr 36px; gap: 8px; align-items: center; }
.range-fields span { color: var(--theme-text-muted); font-size: 12px; }
@media (max-width: 680px) {
  .range-tools,.ranges > p { padding-inline: 8px; }
  .range-tools label { width: 100%; }
  .range-fields { gap: 4px; grid-template-columns: 1.1fr 1fr 1fr 32px; }
  .range-fields input { padding-inline: 4px; }
  .range-fields .ops-button { padding: 0; }
  .range-share i { width: 48px; }
}
</style>
