<script setup lang="ts">
import { vRowSelection } from './rowSelection'
import { computed, ref, watch } from 'vue'
import { Download, PencilLine, Plus, RefreshCw, Trash2 } from 'lucide-vue-next'
import EnergyTabs from './EnergyTabs.vue'
import OpsDialog from './OpsDialog.vue'
import { circuitList, coverageText, downloadReportCsv, numberText } from './energy'
import { siteDateTime } from './energyCalendar'
import { energySource, intervalTrend, roundReading } from './energyReview'
import { prepareCircuits } from './energyFlow'
import { budgetUsage, compareProject, completeDays, consumption, observedDays, type EnergyProject } from './energyEfficiency'
import { useEfficiencyBook } from './useEfficiencyBook'
import { useEnergyHistory } from './useEnergyHistory'
import { canOpen } from './permissions'
import { updateRouteQuery, useMonitorQuery } from './navigation'
import type { Point } from './model'
import './energy-efficiency.css'

const props = defineProps<{ points: Point[]; telemetryError: boolean }>()
const query = useMonitorQuery('energy')
const circuits = computed(() => circuitList(props.points).filter(c => props.points.some(p => p.id === c.id && p.unit === 'kW')))
const point = computed(() => circuits.value.find(c => c.id === query.value.get('point')) ?? circuits.value[0])
const id = computed(() => point.value?.id ?? '')
const requested = computed(() => point.value ? [point.value] : [])
const { snapshot, pending, failures, stale, refresh } = useEnergyHistory(requested, ref<168>(168), '5m')
const { scopeKey, local, revision, readOnly, warning, writable, loading, book, reload, save } = useEfficiencyBook(id)
const trace = computed(() => {
  if (point.value && snapshot.value?.reads.has(id.value)) return consumption(prepareCircuits(requested.value, snapshot.value.reads)[0])
})
const end = computed(() => snapshot.value?.window.end ?? Date.now())
const blocked = computed(() => !trace.value || pending.value || !!failures.value.length || stale.value)
const status = computed(() => pending.value ? '正在读取历史' : stale.value ? '刷新失败 · 保留上次快照'
  : failures.value.length ? '回路历史读取失败' : props.telemetryError || props.points.find(p => p.id === id.value)?.quality === 'stale'
    ? '采集失效 · 历史快照' : !trace.value?.lastReadingAt ? '暂无有效采样' : '')
const days = computed(() => completeDays(end.value))
const daily = computed(() => trace.value ? observedDays(trace.value, end.value) : [])
const dailyMax = computed(() => Math.max(1, ...daily.value.map(d => d.energy ?? 0)))
const budgets = computed(() => trace.value ? [
  budgetUsage(trace.value, end.value, 24, book.value?.daily ?? null),
  budgetUsage(trace.value, end.value, 168, book.value?.weekly ?? null),
] : [])
const selected = ref('')
const current = computed(() => book.value?.projects.find(p => p.id === selected.value))
const preview = computed<EnergyProject>(() => ({ id: '', name: '最近两日', before: days.value[4], after: days.value[5], price: null }))
const result = computed(() => trace.value ? compareProject(trace.value, end.value, current.value ?? preview.value) : undefined)
const peak = computed(() => Math.max(.001, ...result.value?.periods.flatMap(h => [h.base ?? 0, h.actual ?? 0]) ?? []))
const hour = ref(0)
const inspected = computed(() => result.value?.periods[hour.value])
const show = (v: number | null) => v === null ? '—' : numberText(v)
const percent = (v: number | null) => v === null ? '—' : numberText(100 * v) + '%'
const width = (n: number | null, max = 1) => 100 * Math.min(1, (n ?? 0) / max) + '%'

const dialog = ref<'budget' | 'project' | 'remove'>()
const draft = ref<EnergyProject>({ ...preview.value })
const targetDay = ref(''), targetWeek = ref(''), price = ref('')
const issue = ref(''), notice = ref(''), busy = ref(false)
const expected = ref(0)
const dialogTitle = computed(() => dialog.value === 'budget' ? '设置用能预算' : dialog.value === 'remove'
  ? '删除节能项目' : draft.value.id ? '编辑节能项目' : '新增节能项目')
const message = computed(() => issue.value || warning.value)
watch(scopeKey, () => {
  selected.value = ''
  dialog.value = undefined
  notice.value = ''
  busy.value = false
}, { flush: 'sync' })
watch([selected, end], () => { hour.value = 0 })

function open(kind: NonNullable<typeof dialog.value>, project?: EnergyProject) {
  if (!writable.value || !book.value) return
  expected.value = revision.value
  dialog.value = kind
  notice.value = issue.value = ''
  targetDay.value = String(book.value.daily ?? '')
  targetWeek.value = String(book.value.weekly ?? '')
  price.value = String(project?.price ?? '')
  draft.value = project ? { ...project } : { ...preview.value, name: '' }
}

function decimal(raw: string) {
  const text = raw.trim()
  return text === '' ? null : /^\d+(\.\d{1,4})?$/.test(text) ? Number(text) : NaN
}

async function submit() {
  if (!dialog.value || !writable.value || !book.value || busy.value) return
  issue.value = ''
  const next = { ...book.value }
  let selection = selected.value
  if (dialog.value === 'budget') {
    next.daily = decimal(targetDay.value)
    next.weekly = decimal(targetWeek.value)
    if ([next.daily, next.weekly].some(n => n !== null && !(n > 0 && n <= 1e10))) {
      issue.value = '预算须为正数，最多四位小数，上限 100 亿 kWh'
      return
    }
  } else if (dialog.value === 'remove') {
    next.projects = next.projects.filter(p => p.id !== draft.value.id)
    if (selection === draft.value.id) selection = ''
  } else {
    const project = { ...draft.value, name: draft.value.name.normalize('NFKC').trim(), price: decimal(price.value) }
    if (!project.name || project.name.length > 40) issue.value = '请填写 1 至 40 字的项目名称'
    else if (!days.value.includes(project.before) || !days.value.includes(project.after) || project.before >= project.after) issue.value = '请选择更早的基准日'
    else if (project.price !== null && !(project.price >= 0 && project.price <= 10000)) issue.value = '请输入 0 至 10000 元/kWh，最多四位小数'
    else if (!project.id && next.projects.length >= 40) issue.value = '本回路最多保存 40 个项目'
    if (issue.value) return
    if (project.id) next.projects = next.projects.map(p => p.id === project.id ? project : p)
    else {
      project.id = Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('')
      next.projects = [project, ...next.projects]
    }
    selection = project.id
  }
  const context = scopeKey.value
  busy.value = true
  try {
    const ok = await save(next, expected.value)
    if (context !== scopeKey.value) return
    if (ok) {
      selected.value = selection
      notice.value = dialog.value === 'budget' ? '预算已更新' : dialog.value === 'remove' ? '项目已删除' : '项目已保存'
      dialog.value = undefined
    } else issue.value = warning.value || '保存失败，请重新读取'
  } finally { if (context === scopeKey.value) busy.value = false }
}

function download() {
  const item = result.value
  if (!item || blocked.value || warning.value || loading.value) return
  downloadReportCsv([
    ['回路', point.value?.name ?? '', id.value, '截至（北京时间）', siteDateTime(end.value, true), energySource(snapshot.value)],
    ['范围', '正向电量 (kWh)', '覆盖率', '预算 (kWh)', '余量 (kWh)', '状态', '离线补传'],
    ...budgets.value.map(b => [b.hours + ' h', roundReading(b.energy), coverageText(b.coverage), b.target, roundReading(b.remaining), b.state, b.replay ? '有' : '无']),
    ['项目', item.project.name, '基准日', item.project.before, '评估日', item.project.after, item.state],
    ['估算单价 (元/kWh)', item.project.price, '电费差额 (元)', roundReading(item.amount), '共同覆盖率', coverageText(item.coverage), item.replay ? '含离线补传' : ''],
    ['共同观测时段', '基准用电 (kWh)', '评估用电 (kWh)', '电量减少 (kWh)', '覆盖率'],
    ['合计', roundReading(item.base), roundReading(item.actual), roundReading(item.saving), coverageText(item.coverage)],
    ...item.periods.map(h => [h.hour, roundReading(h.base), roundReading(h.actual), roundReading(h.delta), coverageText(h.coverage)]),
  ], '节能管理-' + id.value + '-' + item.project.after + '.csv')
}
</script>

<template>
  <main class="business-page energy-view energy-benchmark efficiency-page" aria-labelledby="efficiency-title">
    <header class="benchmark-bar">
      <h1 id="efficiency-title">用能分析</h1>
      <div class="benchmark-actions">
        <label>计量回路<select :value="id" :disabled="!circuits.length" @change="updateRouteQuery({ point: ($event.target as HTMLSelectElement).value })">
          <option v-for="p in circuits" :key="p.id" :value="p.id">{{ p.name }} · {{ p.id }}</option>
        </select></label>
        <button type="button" class="energy-button" :disabled="pending || !id" @click="refresh"><RefreshCw :size="14" />刷新</button>
        <button type="button" class="energy-button" :disabled="blocked || !book || !!warning || loading || !!result?.outside" @click="download"><Download :size="14" />导出 CSV</button>
      </div>
    </header>
    <EnergyTabs />
    <p v-if="!id" class="business-surface benchmark-message" role="status">当前站点暂无可用的配电有功回路</p>
    <template v-else>
      <div class="business-surface benchmark-bar benchmark-filter">
        <div class="benchmark-actions">
          <span v-if="status" :class="{ warn: !pending }" role="status">{{ status }}</span>
          <span v-if="snapshot">{{ energySource(snapshot) }} · 正向电量</span>
          <span v-if="snapshot">截至 {{ siteDateTime(end) }}（北京）</span>
          <span v-if="trace?.feed?.gatewayId">网关 {{ trace.feed.gatewayId }}</span>
        </div>
        <div class="benchmark-actions">
          <span v-if="warning" role="alert" class="warn">{{ warning }}</span>
          <span v-else-if="notice" role="status" class="ok">{{ notice }}</span>
          <span>{{ loading ? '读取中' : (local ? '本机' : '个人档案') + ' · 修订 ' + revision }}{{ readOnly ? ' · 只读' : '' }}</span>
          <button class="energy-button" type="button" :disabled="loading || busy" @click="notice = '';reload()">重新读取</button>
        </div>
      </div>

      <section class="business-surface" aria-labelledby="budget-title">
        <header class="benchmark-bar benchmark-panel-head">
          <h2 id="budget-title">滚动用能预算</h2>
          <button v-if="writable" type="button" class="energy-button" @click="open('budget')"><PencilLine :size="14" />设置预算</button>
        </header>
        <div v-if="budgets.length" class="eff-budgets">
          <article v-for="b in budgets" :key="b.hours">
            <header class="benchmark-bar">
              <b>近 {{ b.hours }} 小时</b>
              <span :class="{ warn: b.state.includes('超预算') || b.coverage < 1, ok: b.state==='预算内' }">{{ book ? b.state : '预算未读取' }}</span>
            </header>
            <div class="eff-use">
              <strong>{{ show(b.energy) }}</strong>
              <span v-if="b.target"> / {{ b.target.toLocaleString('zh-CN', { maximumFractionDigits: 4 }) }}</span> kWh
              <b v-if="b.ratio !== null">{{ percent(b.ratio) }}</b>
            </div>
            <div v-if="b.target" class="eff-meter" :class="{ over: b.ratio && b.ratio > 1 }" aria-hidden="true">
              <i :style="{ width: width(b.ratio) }"></i>
            </div>
            <footer class="benchmark-bar">
              <span>覆盖 {{ coverageText(b.coverage) }}{{ b.replay ? ' · 含离线补传' : '' }}</span>
              <b v-if="b.remaining !== null" :class="{ warn: b.remaining < -1e-8 }">{{ b.remaining < -1e-8 ? '超出' : '余量' }} {{ show(Math.abs(b.remaining)) }} kWh</b>
              <a v-if="canOpen('history')" class="detail-link" :href="intervalTrend(id, 168, b)">查看曲线</a>
            </footer>
          </article>
        </div>
        <p v-else class="benchmark-message">等待回路历史</p>
      </section>

      <div class="eff-grid" v-if="result && inspected">
        <section class="business-surface" aria-labelledby="daily-title">
          <header class="benchmark-bar benchmark-panel-head"><h2 id="daily-title">每日用电</h2><span>最近 6 个完整日</span></header>
          <table class="benchmark-table">
            <thead><tr><th scope="col">日期</th><th scope="col">电量 / kWh</th><th scope="col">覆盖率</th></tr></thead>
            <tbody>
              <tr v-for="d in daily" :key="d.date">
                <th scope="row"><a v-if="canOpen('history')" class="detail-link" :href="intervalTrend(id, 168, d)">{{ d.date.slice(5) }}</a><span v-else>{{ d.date.slice(5) }}</span>
                  <small v-if="d.replay">含补传</small>
                </th>
                <td>{{ show(d.energy) }}<div class="eff-meter"><i :style="{ width: width(d.energy, dailyMax) }"></i></div></td>
                <td :class="{ warn: d.coverage < 1 }">{{ coverageText(d.coverage) }}</td>
              </tr>
            </tbody>
          </table>
        </section>
        <section class="business-surface" aria-labelledby="before-after-title">
          <header class="benchmark-bar benchmark-panel-head">
            <h2 id="before-after-title">节能项目前后对比</h2>
            <div class="benchmark-actions">
              <label>对比项目<select v-model="selected">
                <option value="">最近两日</option><option v-for="p in book?.projects" :key="p.id" :value="p.id">{{ p.name }}</option>
              </select></label>
              <button v-if="writable" type="button" class="energy-button" :disabled="blocked || (book?.projects.length ?? 0) >= 40" @click="open('project')">
                <Plus :size="14" />新增项目
              </button>
            </div>
          </header>
          <div class="eff-summary benchmark-bar">
            <div class="benchmark-actions">
              <span class="eff-legend">基准 {{ result.project.before }}</span>
              <span class="eff-legend after">评估 {{ result.project.after }}</span>
            </div>
            <span :class="{ warn: result.saving === null }">{{ result.state }}{{ result.replay ? ' · 含离线补传' : '' }}</span>
          </div>
          <template v-if="!result.outside">
            <dl class="eff-numbers">
              <div><dt>电量减少 / kWh</dt><dd :class="{ warn: result.saving !== null && result.saving < 0 }">{{ show(result.saving) }}</dd></div>
              <div><dt>降幅</dt><dd>{{ percent(result.rate) }}</dd></div>
              <div><dt>估算电费减少 / 元</dt><dd>{{ show(result.amount) }}</dd></div>
              <div><dt>共同覆盖率</dt><dd>{{ coverageText(result.coverage) }}</dd></div>
            </dl>
            <div class="eff-chart" role="group" aria-label="每小时共同观测电量">
              <button v-for="(row,i) in result.periods" :key="row.hour" type="button" :aria-pressed="i === hour"
                :aria-label="row.hour + ' 基准 ' + show(row.base) + '，评估 ' + show(row.actual) + ' kWh'"
                :class="{ missing: !row.coverage, incomplete: row.coverage < 1 }"
                @click="hour = i" @pointerenter="hour = i" @focus="hour = i">
                <i :style="{ height: width(row.base, peak) }"></i><i :style="{ height: width(row.actual, peak) }"></i>
                <small v-if="i % 3 === 0">{{ row.hour.slice(0, 2) }}</small>
              </button>
            </div>
            <div class="benchmark-bar eff-detail" aria-live="polite">
              <b>{{ inspected.hour }}</b>
              <span>基准 {{ show(inspected.base) }} kWh</span><span>评估 {{ show(inspected.actual) }} kWh</span>
              <span>覆盖 {{ coverageText(inspected.coverage) }}</span>
              <a v-if="canOpen('history')" class="detail-link" :href="intervalTrend(id, 168, inspected)">评估时段</a>
            </div>
            <footer class="eff-help">同段合计 {{ show(result.base) }} → {{ show(result.actual) }} kWh · 未校正产量及天气</footer>
          </template>
          <p v-else class="benchmark-message">保留项目设定，历史已超出可查询范围。</p>
        </section>
      </div>

      <section v-if="book" class="business-surface" aria-label="节能项目">
        <header class="benchmark-bar benchmark-panel-head">
          <h2>节能项目 · {{ book.projects.length }}</h2>
          <span>可查近 7 天 · 可导出对比结果</span>
        </header>
        <div v-if="book.projects.length" class="benchmark-scroll">
          <table class="benchmark-table">
            <thead><tr><th>项目名称</th><th>基准日</th><th>评估日</th><th>电价（元/kWh）</th><th v-if="writable">操作</th></tr></thead>
            <tbody>
              <tr v-row-selection v-for="p in book.projects" :key="p.id" :class="{ chosen: p.id === selected }">
                <th scope="row"><button data-row-select type="button" class="detail-link" @click="selected = p.id">{{ p.name }}</button></th>
                <td>{{ p.before }}</td><td>{{ p.after }}</td>
                <td>{{ p.price ?? '—' }}</td>
                <td v-if="writable">
                  <button type="button" class="detail-link" :aria-label="'编辑 ' + p.name" :disabled="blocked" @click="open('project', p)">编辑</button>
                  <button type="button" class="detail-link" :aria-label="'删除 ' + p.name" @click="open('remove', p)"><Trash2 :size="14" /> 删除</button>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        <p v-else class="benchmark-message">本回路暂无节能项目</p>
      </section>
    </template>
    <OpsDialog v-if="dialog" :title="dialogTitle" :subtitle="point?.name" :busy="busy" v-slot="{ close: dismissDialog }" @close="dialog = undefined">
      <form class="ops-form" @submit.prevent="submit">
        <template v-if="dialog === 'budget'">
          <label class="ops-field"><span>24 小时预算（kWh）</span><input v-model="targetDay" inputmode="decimal" maxlength="16" placeholder="留空取消" /></label>
          <label class="ops-field"><span>168 小时预算（kWh）</span><input v-model="targetWeek" inputmode="decimal" maxlength="16" placeholder="留空取消" /></label>
        </template>
        <template v-else-if="dialog === 'project'">
          <label class="ops-field"><span>项目名称</span><input v-model="draft.name" maxlength="40" required /></label>
          <label class="ops-field"><span>电价（元/kWh）</span><input v-model="price" inputmode="decimal" maxlength="10" placeholder="选填" /></label>
          <label class="ops-field"><span>基准日</span><select v-model="draft.before" required><option v-for="d in days.slice(0,-1)" :key="d">{{ d }}</option></select></label>
          <label class="ops-field"><span>评估日</span><select v-model="draft.after" required><option v-for="d in days.slice(1)" :key="d">{{ d }}</option></select></label>
        </template>
        <p v-else class="ops-full">确认删除项目「{{ draft.name }}」？</p>
        <p v-if="message" class="ops-error ops-full" role="alert">{{ message }}</p>
        <div class="ops-form-actions ops-full">
          <button type="button" class="ops-button" :disabled="busy" @click="dismissDialog">取消</button>
          <button type="submit" class="ops-button ops-primary" :disabled="busy || !writable">{{ dialog === 'remove' ? '确认删除' : '保存' }}</button>
        </div>
      </form>
    </OpsDialog>
  </main>
</template>
