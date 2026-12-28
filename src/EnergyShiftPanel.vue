<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { Download, RefreshCw, Settings2 } from 'lucide-vue-next'
import EnergyMethod from './EnergyMethod.vue'
import EnergyTabs from './EnergyTabs.vue'
import OpsDialog from './OpsDialog.vue'
import { circuitList, coverageText, downloadReportCsv, filterHref, numberText, type Span } from './energy'
import { DAY, siteDate, siteDateTime, siteDayStart } from './energyCalendar'
import { defaultPolicy, policyError, prioritizeHours, shiftAdvice, shiftAnalysis, shiftDay, type ShiftHour, type ShiftPolicy } from './energyShifts'
import type { Point } from './model'
import { updateRouteQuery, useMonitorQuery } from './navigation'
import { canOpen } from './permissions'
import { projectName } from './projectProfile'
import { session } from './session'
import { useEnergyHistory } from './useEnergyHistory'

const props = defineProps<{ points: Point[]; timestamp?: number; telemetryError: boolean; view: 'shifts' | 'deviation' | 'diagnosis' }>()
const query = useMonitorQuery('energy')
const circuits = computed(() => circuitList(props.points).filter(circuit => props.points.some(point => point.id === circuit.id && point.unit === 'kW')))
const selected = computed(() => circuits.value.find(item => item.id === query.value.get('point')) ?? circuits.value[0])
const { snapshot, pending, failures, stale, refresh } = useEnergyHistory(computed(() => selected.value ? [selected.value] : []), ref<168>(168), '5m')
const feed = computed(() => snapshot.value?.reads.get(selected.value?.id ?? ''))
const source = computed(() => feed.value?.source === 'simulation' ? '网关历史' : feed.value?.source === 'ingest' ? '采集历史' : '回路历史')
const status = computed(() => {
  if (!selected.value) return props.telemetryError ? '回路目录读取失败' : props.timestamp ? '暂无用电回路' : '正在读取回路目录'
  if (pending.value) return '正在读取历史数据'
  if (stale.value) return '刷新失败，保留上次快照'
  if (failures.value.length) return '回路历史读取失败'
  return snapshot.value ? '更新于 ' + siteDateTime(snapshot.value.updatedAt, true) : '等待历史数据'
})

const storageKey = computed(() => ['huineng.energy.shifts.v1', projectName, session.value?.mode, session.value?.user?.id, selected.value?.id].map(part => encodeURIComponent(part ?? '')).join('/'))
const policy = ref(defaultPolicy())
const draft = ref<ShiftPolicy>()
const warning = ref('')
const editingError = ref('')
type Review = { time: number; text: string; note: string }
const reviews = ref<Review[]>([])
const note = ref('')
const reviewOpen = ref(false)

watch(storageKey, key => {
  warning.value = ''
  draft.value = undefined
  reviews.value = []
  policy.value = defaultPolicy()
  try {
    const raw = localStorage.getItem(key)
    if (!raw) return
    const data = JSON.parse(raw)
    if (policyError(data.policy) || !Array.isArray(data.reviews)) throw new Error()
    policy.value = data.policy
    reviews.value = data.reviews.filter((item: Review) => item && Number.isSafeInteger(item.time) && Math.abs(item.time) < 8e15 &&
      typeof item.text === 'string' && typeof item.note === 'string').slice(0, 50)
  } catch {
    warning.value = '无法读取本机设置，当前使用默认排班。'
  }
}, { immediate: true })

function save() {
  try {
    localStorage.setItem(storageKey.value, JSON.stringify({ policy: policy.value, reviews: reviews.value }))
    warning.value = ''
  } catch { warning.value = '浏览器未能保存，本次设置和复核仅在当前页有效。' }
}
function editPolicy() {
  editingError.value = ''
  draft.value = { ...policy.value, shifts: policy.value.shifts.map(item => ({ ...item })) }
}
function setCount(count: number) {
  if (!draft.value) return
  const previous = draft.value.shifts
  draft.value.shifts = Array.from({ length: count }, (_, index) => ({
    team: previous[index]?.team ?? '甲乙丙丁'[index] + '班',
    begin: String(6 + 24 / count * index - (count === 4 ? 6 : 0)).padStart(2, '0') + ':00',
  }))
}
function applyPolicy() {
  if (!draft.value) return
  editingError.value = policyError(draft.value)
  if (editingError.value) return
  policy.value = draft.value
  draft.value = undefined
  save()
  updateRouteQuery({ shift: null, slot: null })
}
const asOf = computed(() => snapshot.value?.updatedAt ?? Date.now())
const latestDay = computed(() => shiftDay(asOf.value, policy.value.shifts))
const days = computed(() => Array.from({ length: 7 }, (_, index) => siteDate(siteDayStart(latestDay.value)! - index * DAY)))
const day = computed(() => days.value.find(value => value === query.value.get('day')) ?? latestDay.value)
const basis = computed(() => policy.value.basis === 'previous' ? '前日同期' : policy.value.basis === 'hour' ? '前一小时' : '目标 ' + policy.value.target + ' kW')
const analysis = computed(() => shiftAnalysis(feed.value?.samples ?? [], day.value, policy.value, asOf.value))
const shifts = computed(() => analysis.value.shifts)
const allHours = computed(() => shifts.value.flatMap(item => item.hours))
const activeShift = computed(() => props.view === 'shifts' ? undefined : shifts.value.find(item => String(item.index) === query.value.get('shift')))
const hours = computed(() => activeShift.value?.hours ?? allHours.value)
const ranked = computed(() => prioritizeHours(hours.value))
const focus = computed(() => ranked.value.find(row => row.start === Number(query.value.get('slot'))) ?? ranked.value[0])
const onlyExcess = ref(false)
const excess = computed(() => ranked.value.filter(row => row.state === '超耗'))
const rows = computed(() => onlyExcess.value ? excess.value : ranked.value)
const total = computed(() => {
  const observed = hours.value.filter(row => row.energy != null)
  const duration = hours.value.reduce((sum, row) => sum + row.end - row.start, 0)
  const covered = hours.value.reduce((sum, row) => sum + row.coverage * (row.end - row.start), 0)
  return {
    energy: observed.length ? observed.reduce((sum, row) => sum + row.energy!, 0) : null,
    valid: ranked.value.filter(row => row.state === '超耗' || row.state === '未超阈值').length,
    covered: covered / duration,
  }
})
const axis = computed(() => {
  const data = allHours.value.map(item => item.energy ?? 0)
  const low = Math.min(0, ...data)
  const high = Math.max(1, ...data)
  return { low, high, height: high - low }
})
const pct = (value: number) => (value - axis.value.low) * 100 / axis.value.height + '%'
const signed = (value: number | null) => value == null ? '—' : (value > 0 ? '+' : '') + numberText(value)
const rate = (value: number | null) => value == null ? '—' : signed(value) + '%'
const clock = (time: number) => siteDateTime(time).slice(11)
const windowText = (item: Span) => clock(item.start) + '–' + (siteDate(item.start) !== siteDate(item.end) ? '次日 ' : '') + clock(item.end)
const period = (item: Span) => siteDateTime(item.start).slice(5) + '–' + (siteDate(item.start) !== siteDate(item.end) ? siteDateTime(item.end).slice(5) : clock(item.end))
const describe = (row: ShiftHour) => row.team + ' ' + period(row) + '，估算 ' + numberText(row.energy) + ' kWh，覆盖 ' + coverageText(row.coverage) + '，' + row.state
function drill(view: 'deviation' | 'diagnosis', index?: number, slot?: number) {
  updateRouteQuery({ point: selected.value?.id, view, tab: null, day: day.value, shift: index ?? null, slot: slot ?? null }, { replace: false })
}
watch([day, activeShift, () => props.view, storageKey], () => { onlyExcess.value = false })
watch([() => focus.value?.start, storageKey, () => props.view], () => { note.value = ''; reviewOpen.value = false })

function review() {
  const row = focus.value
  if (!row || !note.value.trim()) return
  const text = [source.value, siteDateTime(row.start) + '–' + clock(row.end), row.team, row.state, basis.value,
    '阈值 ' + policy.value.threshold + '%', '共同覆盖 ' + coverageText(row.common), '偏差 ' + rate(row.rate),
    '可比电量 / 基准 ' + numberText(row.observed) + ' / ' + numberText(row.baseline) + ' kWh'].join(' · ')
  reviews.value = [{ time: Date.now(), text, note: note.value.trim() }, ...reviews.value].slice(0, 50)
  save()
  note.value = ''
  reviewOpen.value = true
}
function download() {
  const data = props.view === 'shifts' ? shifts.value : props.view === 'deviation' ? rows.value : ranked.value
  const result = data.map(row => [source.value, selected.value!.name, selected.value!.id, day.value, row.team, siteDateTime(row.start), siteDateTime(row.end),
    row.energy, coverageText(row.coverage), row.average, row.peak?.value ?? null, row.peak ? siteDateTime(row.peak.time, true) : null,
    basis.value, coverageText(row.common), row.observed, row.baseline, row.difference, row.rate, policy.value.threshold, row.state, shiftAdvice(row)])
  downloadReportCsv([['来源', '回路', '测点', '生产日', '班组', '开始（北京）', '结束（北京）', '估算电量 kWh', '实际覆盖', '平均负荷 kW', '峰值 kW', '峰值时刻（北京）',
    '基准类型', '共同覆盖', '可比用电 kWh', '基准 kWh', '偏差 kWh', '偏差率 %', '超耗阈值 %', '判定', '核对建议'], ...result],
    (props.view === 'shifts' ? '班组能耗' : props.view === 'deviation' ? '偏差分析' : '用能诊断') + '-' + day.value + '-' + selected.value!.id + '.csv')
}
</script>

<template>
  <main class="business-page energy-view shift-page" aria-labelledby="shift-title">
    <header class="energy-header">
      <div class="energy-heading"><h1 id="shift-title">用能分析</h1><span class="energy-source">{{ source }}</span></div>
      <div class="energy-actions">
        <span class="energy-status" :class="{ warn: failures.length || telemetryError }" aria-live="polite">{{ status }}</span>
        <button type="button" class="energy-button" :disabled="!selected || pending" @click="refresh"><RefreshCw :size="15" />刷新</button>
        <button type="button" class="energy-button" :disabled="!feed || pending || (view === 'deviation' && !rows.length)" @click="download"><Download :size="15" />导出 CSV</button>
      </div>
    </header>
    <EnergyTabs />
    <div class="energy-toolbar">
      <div class="energy-filters">
        <label class="energy-field">回路<select :value="selected?.id" aria-label="计量回路" @change="updateRouteQuery({ point: ($event.target as HTMLSelectElement).value, shift: null, slot: null })">
          <option v-for="item in circuits" :key="item.id" :value="item.id">{{ item.name }}</option></select></label>
        <label class="energy-field">生产日<select :value="day" aria-label="生产日" @change="updateRouteQuery({ day: ($event.target as HTMLSelectElement).value, slot: null })">
          <option v-for="item in days" :key="item" :value="item">{{ item }}</option></select></label>
        <label v-if="view !== 'shifts'" class="energy-field">班次<select :value="activeShift?.index ?? ''" aria-label="班次" @change="updateRouteQuery({ shift: ($event.target as HTMLSelectElement).value || null, slot: null })">
          <option value="">全部班次</option><option v-for="item in shifts" :key="item.index" :value="item.index">{{ item.team }} · {{ clock(item.start) }}</option>
        </select></label>
      </div>
      <div class="energy-actions">
        <EnergyMethod>北京时间，跨日班次计入开班日。按小时分段积分，末段按实际时长计算，采样间隔超过 5 分钟或缺测时留空。偏差仅计共同有效时段，已结束且共同覆盖 ≥ 80%、基准为正时才判定超耗。</EnergyMethod>
        <span class="energy-period">{{ basis }} · 超耗阈值 {{ policy.threshold }}%</span>
        <button type="button" class="energy-button" :disabled="!selected" @click="editPolicy"><Settings2 :size="15" />排班与基准</button>
      </div>
    </div>
    <p v-if="warning" class="warn" role="alert">{{ warning }}</p>
    <p v-if="!feed" class="energy-empty business-surface">{{ status }}</p>
    <template v-else>
      <dl class="benchmark-metrics">
        <div><dt>有效时段用电量</dt><dd>{{ numberText(total.energy) }} <small>kWh</small></dd></div>
        <div><dt>排班时段覆盖</dt><dd>{{ coverageText(total.covered) }}</dd></div>
        <div><dt>可判定时段</dt><dd>{{ total.valid }} <small>/ {{ hours.length }} 段</small></dd></div>
        <div><dt>超耗时段</dt><dd :class="{ warn: excess.length }">{{ total.valid ? excess.length : '—' }} <small>段</small></dd></div>
      </dl>
      <template v-if="view === 'shifts'">
        <section class="business-surface shift-section">
          <header class="energy-panel-head"><h2>班组能耗<small>kWh</small></h2><span>北京时间 · {{ period({ start: shifts[0].start, end: shifts.at(-1)!.end }) }}</span></header>
          <div class="shift-scroll">
            <table>
              <thead><tr><th>班组</th><th>班次</th><th>用电量</th><th>实际覆盖</th><th>平均负荷 kW</th><th>采样峰值 kW</th><th>超耗 / 可判定</th><th>操作</th></tr></thead>
              <tbody><tr v-for="item in shifts" :key="item.start">
                <th scope="row">{{ item.team }}</th><td>{{ windowText(item) }}</td><td>{{ numberText(item.energy) }}</td><td>{{ coverageText(item.coverage) }}</td>
                <td>{{ numberText(item.average) }}</td><td>{{ numberText(item.peak?.value) }}</td>
                <td>{{ item.valid ? item.excess + ' / ' + item.valid : '—' }}</td>
                <td><button type="button" class="shift-link" :aria-label="item.team + '偏差分析'" @click="drill('deviation', item.index)">查看偏差</button></td>
              </tr></tbody>
            </table>
          </div>
        </section>
        <section class="business-surface shift-section">
          <header class="energy-panel-head">
            <h2>分时用电<small>kWh</small></h2>
            <div class="shift-key"><span>估算用电</span><span>超耗</span><span>部分覆盖</span><span>缺测</span></div>
          </header>
          <div class="shift-scroll">
            <div class="shift-plot" :style="{ gridTemplateColumns: 'repeat(' + allHours.length + ', minmax(0,1fr))' }">
              <div class="shift-line" :style="{ bottom: pct(0) }"><span>0</span></div>
              <div class="shift-line" style="bottom: 100%"><span>{{ numberText(axis.high) }}</span></div>
              <div v-if="axis.low < 0" class="shift-line" style="bottom:0"><span>{{ numberText(axis.low) }}</span></div>
              <button v-for="(row, index) in allHours" :key="row.start" type="button" class="shift-bar"
                :class="{ 'shift-edge': index && allHours[index - 1].index !== row.index, over: row.state === '超耗', partial: row.coverage < 1 }"
                :title="describe(row)" :aria-label="describe(row)" @click="drill('diagnosis', row.index, row.start)">
                <i v-if="row.energy != null" :style="{ bottom: pct(Math.min(0, row.energy)), height: Math.abs(row.energy) * 100 / axis.height + '%' }" />
                <em v-else :style="{ bottom: pct(0) }" />
                <span v-if="index % 2 === 0">{{ clock(row.start) }}</span>
              </button>
            </div>
          </div>

        </section>
      </template>
      <section v-else-if="view === 'deviation'" class="business-surface shift-section">
        <header class="energy-panel-head">
          <h2>分时偏差<small>按超耗量优先</small></h2>
          <label class="energy-field"><input v-model="onlyExcess" type="checkbox" />仅看超耗</label>
        </header>
        <div class="shift-scroll shift-list">
          <table>
            <thead><tr><th>时段（北京）</th><th>班组</th><th>实际覆盖</th><th>共同覆盖</th><th>可比用电 kWh</th><th>基准 kWh</th><th>偏差 kWh</th><th>偏差率</th><th>判定</th><th>操作</th></tr></thead>
            <tbody><tr v-for="item in rows" :key="item.start">
              <th scope="row">{{ period(item) }}</th><td>{{ item.team }}</td><td>{{ coverageText(item.coverage) }}</td><td>{{ coverageText(item.common) }}</td>
              <td>{{ numberText(item.observed) }}</td><td>{{ numberText(item.baseline) }}</td><td>{{ signed(item.difference) }}</td>
              <td :class="{ warn: item.state === '超耗' }">{{ rate(item.rate) }}</td><td :class="{ warn: item.state === '超耗' }">{{ item.state }}</td>
              <td><button class="shift-link" type="button" @click="drill('diagnosis', activeShift?.index, item.start)">诊断</button></td>
            </tr></tbody>
          </table>
          <p v-if="!rows.length" class="shift-hint">{{ total.valid ? '已判定时段均未超耗。' : '暂无可判定时段，请核对共同覆盖和基准。' }}</p>
        </div>
      </section>
      <div v-else-if="focus" class="shift-diagnosis">
        <section class="business-surface">
          <header class="energy-panel-head"><h2>时段列表</h2><span>超耗优先</span></header>
          <div class="shift-queue">
            <button v-for="item in ranked" :key="item.start" type="button" :aria-pressed="focus.start === item.start" @click="updateRouteQuery({ slot: item.start })">
              <span>{{ siteDateTime(item.start).slice(5) }} · {{ item.team }}</span>
              <span :class="{ warn: item.state === '超耗' }">{{ item.state }} {{ rate(item.rate) }}</span>
            </button>
          </div>
        </section>
        <section class="business-surface shift-detail">
          <header class="energy-panel-head"><h2>{{ period(focus) }}<small :class="{ warn: focus.state === '超耗' }">{{ focus.state }}</small></h2>
            <a v-if="canOpen('history') && selected" class="energy-link" :href="filterHref('history', 168, selected.id, focus.peak?.time ?? focus.start)">查看功率历史</a></header>
          <p class="shift-advice">{{ shiftAdvice(focus) }}</p>
          <dl class="shift-factors">
            <div><dt>可比平均负荷</dt><dd>{{ numberText(focus.commonPower) }} kW</dd></div>
            <div><dt>基准平均负荷</dt><dd>{{ numberText(focus.referencePower) }} kW</dd></div>
            <div><dt>采样峰值 {{ focus.peak ? clock(focus.peak.time) : '' }}</dt><dd>{{ numberText(focus.peak?.value) }} kW</dd></div>
            <div><dt>用电偏差</dt><dd>{{ signed(focus.difference) }} kWh</dd></div>
          </dl>
          <div class="shift-scroll">
            <table>
              <thead><tr><th>分段</th><th>共同覆盖</th><th>可比用电 kWh</th><th>基准 kWh</th><th>偏差率</th></tr></thead>
              <tbody><tr v-for="part in analysis.quarters(focus)" :key="part.start">
                <th scope="row">{{ windowText(part) }}</th><td>{{ coverageText(part.common) }}</td><td>{{ numberText(part.observed) }}</td>
                <td>{{ numberText(part.baseline) }}</td><td>{{ rate(part.rate) }}</td>
              </tr></tbody>
            </table>
          </div>
          <form class="shift-note" @submit.prevent="review">
            <input v-model="note" maxlength="200" aria-label="复核说明" placeholder="填写复核说明，仅保存在本机" />
            <button type="submit" class="energy-button" :disabled="!note.trim() || focus.state === '未开始'">记录复核</button>
            <button type="button" class="shift-link" @click="reviewOpen = true">复核记录 ({{ reviews.length }})</button>
          </form>
        </section>
      </div>
      <p v-if="!total.valid && total.energy != null && policy.basis === 'previous'" class="shift-hint">暂无可判定的前日同期时段。<button class="shift-link" type="button" @click="editPolicy">改用前一小时或目标负荷对照</button></p>

    </template>
    <OpsDialog v-if="draft" title="排班与基准" :subtitle="selected?.name + ' · 本机按回路保存，历史按当前规则重算'" v-slot="{ close: dismissDialog }" @close="draft = undefined">
      <form class="shift-form" @submit.prevent="applyPolicy">
        <div class="energy-toolbar">
          <strong>每日排班 · 北京时间</strong>
          <label class="energy-field">班次数<select aria-label="班次数" :value="draft.shifts.length"
            @change="setCount(Number(($event.target as HTMLSelectElement).value))"><option v-for="count in [2, 3, 4]" :key="count" :value="count">{{ count }} 班</option></select></label>
        </div>
        <div v-for="(item, index) in draft.shifts" :key="index" class="energy-filters">
          <label class="energy-field">第 {{ index + 1 }} 班<input v-model.trim="item.team" maxlength="16" required /></label>
          <label class="energy-field">开班<input v-model="item.begin" :aria-label="'第 ' + (index + 1) + ' 班开班时间'" type="time" required /></label>
        </div>
        <p class="shift-hint">从首班开始顺排，末班至次日首班。修改班次数会重新均分开班时间。</p>
        <div class="energy-filters">
          <label class="energy-field">用电基准<select v-model="draft.basis" aria-label="用电基准"><option value="previous">前日同期</option><option value="hour">前一小时</option><option value="target">目标负荷</option></select></label>
          <label v-if="draft.basis === 'target'" class="energy-field">目标 kW<input v-model.number="draft.target" type="number" min="0.001" step="any" required /></label>
        </div>
        <label class="energy-field">超耗阈值 %<input v-model.number="draft.threshold" type="number" min="0" max="1000" step="any" required /></label>
        <p v-if="editingError" class="warn" role="alert">{{ editingError }}</p>
        <div class="energy-actions">
          <button type="button" class="shift-link" @click="draft = defaultPolicy()">恢复默认</button>
          <button type="button" class="energy-button" @click="dismissDialog">取消</button>
          <button type="submit" class="energy-button energy-primary">应用设置</button>
        </div>
      </form>
    </OpsDialog>
    <OpsDialog v-if="reviewOpen" title="复核记录" :subtitle="selected?.name + ' · 本机最近 50 条，保留复核时的判定'" @close="reviewOpen = false">
      <p v-if="!reviews.length" class="shift-hint">该回路暂无复核记录。</p>
      <article v-for="item in reviews" :key="item.time" class="shift-record">
        <small>{{ siteDateTime(item.time, true) }} 复核</small>
        <p>{{ item.note }}</p><small>{{ item.text }}</small>
      </article>
    </OpsDialog>
  </main>
</template>

<style scoped src="./energy.css"></style>
<style scoped src="./energy-shifts.css"></style>
