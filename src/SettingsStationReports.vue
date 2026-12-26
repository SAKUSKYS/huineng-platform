<script setup lang="ts">
import { computed, ref, shallowRef, watch } from 'vue'
import { ArrowUpRight, CalendarClock, RefreshCw } from 'lucide-vue-next'
import { DAY, siteDateTime } from './energyCalendar'
import { HOUR } from './energy'
import { routeHref } from './navigation'
import { canOpen } from './permissions'
import { platformRouteRestriction } from './platformAuthorization'
import { project } from './projectProfile'
import { session } from './session'
import StationReportPlan from './StationReportPlan.vue'
import { choices, coverage, generation, loadDay, metric, origin, period, reportError, request,
  scheduleState, show, status, type Catalogue, type Detail, type Plan } from './stationReports'

const unavailable = computed(() => {
  if (!project.modules.includes('reports') || !project.modules.includes('history')) return '本站未同时开通运行报表和历史查询。'
  if (!canOpen('reports') || !canOpen('history') || session.value?.user?.mustChangePassword) return '当前账号没有本站日报查看权限。'
  const restriction = platformRouteRestriction('reports') || platformRouteRestriction('history')
  return restriction?.checking ? '正在核对平台授权…' : restriction?.reason || ''
})
const reload = ref(0)
const index = shallowRef<Catalogue>()
const detail = shallowRef<Detail>()
const error = ref('')
const detailError = ref('')
const message = ref('')
const editing = ref(false)
const selected = ref('')
const point = ref('')
const hour = ref<number>()
const active = computed(() => index.value?.points.find(p => p.id === index.value?.schedule.pointId))
const latest = computed(() => index.value?.items.filter(item => item.pointId === active.value?.id)
  .sort((a, b) => b.generatedAt - a.generatedAt)[0])
const recent = computed(() => {
  const data = index.value
  if (!data || !point.value) return []
  return choices(data, point.value, '').filter(choice => choice.date >= data.minDate && choice.date <= data.maxDate)
    .map(choice => ({ ...choice, state: scheduleState(choice, data.schedule, point.value) })).reverse()
})
const current = computed(() => recent.value.find(row => row.date === selected.value) ?? recent.value.at(-1))
const ready = computed(() => recent.value.filter(row => row.item?.status === 'ready').length)
const due = computed(() => recent.value.filter(row => ['到期缺报', '无数据', '生成失败'].includes(row.state)).length)
const focused = computed(() => detail.value?.hours.find(row => row.hour === hour.value))
const link = (date: string, id = point.value) => routeHref('reports', { view: 'station', point: id, reportMonth: date.slice(0, 7), reportDate: date })

function refresh(plan?: Plan) {
  editing.value = false
  message.value = plan ? (plan.enabled ? '已保存并启用定时归档' : '已保存，当前未启用定时归档') : ''
  if (plan) point.value = plan.pointId
  reload.value++
}
watch([unavailable, () => session.value?.user?.id, reload], async (_, __, cleanup) => {
  editing.value = false
  error.value = ''
  index.value = undefined
  if (unavailable.value) return
  const abort = new AbortController()
  cleanup(() => abort.abort())
  try {
    const data = await request<Catalogue>('', abort.signal)
    if (abort.signal.aborted) return
    if (!Array.isArray(data.points) || !Array.isArray(data.items) || !data.schedule) throw Error('日报服务未返回有效的计划。')
    if (!data.points.some(row => row.id === point.value)) point.value = data.schedule.pointId
    index.value = data
  } catch (cause) {
    if (!abort.signal.aborted) error.value = reportError(cause)
  }
}, { immediate: true })
watch(current, async (choice, _, cleanup) => {
  detail.value = undefined
  detailError.value = ''
  hour.value = undefined
  if (!choice) return
  const abort = new AbortController()
  cleanup(() => abort.abort())
  try {
    // Read only the selected day. Missing archive slots are previews, never writes.
    const report = await loadDay(choice, point.value, abort.signal)
    if (!abort.signal.aborted) detail.value = report
  } catch (cause) {
    if (!abort.signal.aborted) detailError.value = reportError(cause)
  }
})
</script>

<template>
  <section class="business-surface station-archive" aria-labelledby="archive-plan-title">
    <header>
      <h2 id="archive-plan-title">站级日报计划</h2>
      <span v-if="index">{{ index.stationName }} · {{ origin(index) }} · 北京时间</span>
      <span class="feedback" v-if="message && !unavailable" role="status">{{ message }}</span>
      <div class="actions">
        <button v-if="!unavailable" class="button outline" :disabled="!index && !error" @click="refresh()"><RefreshCw :size="14" />刷新状态</button>
        <button v-if="index?.canManage && active" class="button primary" @click="editing=true"><CalendarClock :size="15" />调整计划</button>
      </div>
    </header>
    <p v-if="unavailable || error || !index" :role="error ? 'alert' : 'status'">{{ unavailable || error || '正在读取站点计划…' }}</p>
    <p v-else-if="!active" role="status">本站没有可用于生成日报的有功功率测点。</p>
    <template v-else>
      <dl class="schedule">
        <div><dt>站点定时归档</dt>
          <dd :class="{ success:index.schedule.enabled }">{{ index.schedule.enabled ? '已启用' : '未启用' }}</dd>
          <small>{{ index.canManage ? '站点服务执行' : '当前账号只读' }}</small>
        </div>
        <div><dt>{{ index.schedule.revision ? '计划测点' : '默认测点' }}</dt>
          <dd>{{ active.name }}</dd><small>{{ active.id }} · kW</small>
        </div>
        <div><dt>前一日 00:00 – 24:00</dt>
          <dd>每日 {{ index.schedule.time }}</dd>
          <small>{{ index.schedule.nextRunAt ? '下次 ' + siteDateTime(index.schedule.nextRunAt) : '未安排下次执行' }}</small>
        </div>
        <div><dt>最近归档尝试 · 近 30 天</dt>
          <dd v-if="latest"><a :href="link(latest.date, active.id)">{{ latest.date }} · {{ status(latest) }}<ArrowUpRight :size="14"/></a></dd>
          <dd v-else>暂无记录</dd>
          <small v-if="latest">{{ generation[latest.trigger] }} · {{ siteDateTime(latest.generatedAt) }}</small>
          <small v-else>站点保留历史快照</small>
        </div>
      </dl>
      <div class="archive-state">
        <div class="toolbar">
          <h3>近期归档</h3>
          <select v-model="point" aria-label="查询归档测点">
            <option v-for="item in index.points" :key="item.id" :value="item.id">{{ item.name }} · {{ item.id }}</option>
          </select>
          <span>已归档 <b>{{ ready }} / {{ recent.length }}</b></span>
          <span :class="{ warn: due > 0 }">缺报或待重试 <b>{{ due }}</b></span>
          <span class="range">可补报 {{ index.minDate }} 至 {{ index.maxDate }}</span>
        </div>
        <div class="days" role="group" aria-label="最近六日归档状态">
          <button v-for="row in recent" :key="row.date" :aria-pressed="row === current" @click="selected=row.date">
            <span>{{ row.date }}</span>
            <b :class="{success:row.item?.status === 'ready',warn:['到期缺报','无数据','生成失败'].includes(row.state)}">{{ row.state }}</b>
            <small v-if="row.item?.status === 'ready'">{{ row.item.trigger === 'manual' ? '手工' : '定时' }} · 覆盖 {{ coverage(row.item, DAY) }}</small>
            <small v-else>{{ row.item ? '归档未完成' : row.state === '待执行' ? '等待计划运行' : '未留档' }}</small>
          </button>
        </div>
        <div v-if="current" class="toolbar">
          <h3>{{ current.date }} · {{ current.item ? '归档记录' : '历史预览' }}</h3>
          <template v-if="detail && detail.status !== 'failed'">
            <span>{{ origin(detail) }} · {{ detail.sampleCount }} 个采样</span>
            <span>有效覆盖 <b>{{ coverage(detail, DAY) }}</b></span>
            <span>{{ metric(point) }} <b>{{ show(detail.energyKwh) }}</b> kWh</span>
          </template>
          <a :href="link(current.date)" class="range">{{ !index.canManage || current.item?.status === 'ready' ? '查看日报' : current.item ? '前往重试' : '预览与补报' }}<ArrowUpRight :size="14" /></a>
        </div>
        <p v-if="detailError || !detail" :role="detailError ? 'alert' : 'status'">{{ detailError || '正在读取逐时覆盖…' }}</p>
        <template v-else>
          <span v-if="detail.message" class="warn" role="status">{{ detail.message }}</span>
          <template v-if="detail.status !== 'failed'">
            <div class="coverage" role="group" aria-label="逐时数据覆盖">
              <button v-for="row in detail.hours" :key="row.hour" :aria-label="period(row.hour) + ' 覆盖 ' + coverage(row)"
                :aria-pressed="row.hour === hour" @click="hour=row.hour" @focus="hour=row.hour" @mouseenter="hour=row.hour">
                <i :style="{ '--fill':row.coveredMs / HOUR * 100 + '%' }" :class="{partial:row.coveredMs<HOUR}"></i>
                <small>{{ String(row.hour).padStart(2, '0') }}</small>
              </button>
            </div>
            <div class="legend">
              <span v-if="focused">{{ period(focused.hour) }} · 有效覆盖 {{ coverage(focused) }} · {{ focused.sampleCount }} 个采样 · {{ show(focused.energyKwh) }} kWh</span>
              <span v-else>逐时覆盖 · 按有效采样时长统计</span>
              <span><i/>完整</span><span><i class="partial"/>部分</span><span><i class="missing"/>缺测</span>
            </div>
          </template>
        </template>
      </div>
      <StationReportPlan v-if="editing && index.canManage" :catalogue="index" @close="editing=false"
        @reload="refresh()" @saved="refresh" />
    </template>
  </section>
</template>

<style scoped>
.station-archive { font-size:13px;container-type:inline-size;font-variant-numeric:tabular-nums }
header,.toolbar,.actions,.legend,.legend span,a { display:flex;align-items:center;flex-wrap:wrap;gap:8px }
header { background:var(--theme-surface-muted);padding:8px 16px;min-height:48px }
h2,h3,p,dl,dd { margin:0 }
h2 { font-size:16px }
h3 { font-size:14px }
header span,.toolbar span,.legend,dt,small,p { color:var(--theme-text-muted);font-size:12px }
header span { margin-left:8px }
.feedback,.success { color:var(--theme-success) }
.actions,.range { margin-left:auto }
p { padding:16px;font-size:13px }
.archive-state p { padding:0 }
.warn,[role=alert] { color:var(--theme-warning) }
a { color:var(--theme-link);gap:4px;white-space:nowrap }
a:hover { text-decoration:underline }
.schedule { display:grid;grid-template-columns:1fr 1.3fr 1.3fr 1.6fr;padding:16px 0;border-bottom:1px solid var(--business-rule);row-gap:12px }
.schedule>div { display:grid;align-content:start;gap:4px;padding:0 16px }
.schedule>div+div { border-left:1px solid var(--business-rule) }
dd { font-size:15px;font-weight:620 }
.archive-state { display:grid;gap:12px;padding:12px 16px 16px }
.toolbar { gap:8px 16px }
.toolbar b { color:inherit }
select { height:32px;max-width:100%;padding:0 8px;background:var(--theme-surface);color:var(--theme-text);border:1px solid var(--theme-input-border);border-radius:var(--business-control-radius);font:inherit }
.days { display:grid;gap:8px;grid-template-columns:repeat(6,minmax(0,1fr)) }
.days button { display:grid;gap:4px;padding:8px 12px;background:var(--theme-surface-muted);text-align:left;
  border:1px solid transparent;color:var(--theme-text);font:inherit;border-radius:var(--business-control-radius) }
.days button span { color:var(--theme-text-muted);font-size:12px }
.days button[aria-pressed=true],.days button:hover { background:var(--theme-accent-soft);border-color:var(--theme-accent-border) }
.days button[aria-pressed=true] { box-shadow:inset 0 -2px var(--theme-link) }
.coverage { display:grid;gap:3px;grid-template-columns:repeat(24,minmax(0,1fr)) }
.coverage button { display:grid;gap:4px;padding:0;border:0;background:transparent;min-width:0 }
.coverage i { height:10px;background:var(--theme-chart-grid);position:relative }
.coverage i::after { content:'';position:absolute;inset:0 auto 0 0;width:var(--fill);background:var(--theme-chart-primary) }
.coverage .partial::after,.legend .partial { background:var(--theme-chart-3) }
.coverage [aria-pressed=true] small { color:var(--theme-link);font-weight:700 }
.legend { gap:8px 16px }
.legend span:first-child { margin-right:auto }
.legend i { width:12px;height:8px;background:var(--theme-chart-primary) }
.legend .missing { background:var(--theme-chart-grid) }
@container (max-width:970px) {
  .days button {padding:8px}
  .schedule>div {padding:0 12px}
}
@container (max-width:880px) {
  .days {grid-template-columns:repeat(3,minmax(0,1fr))}
  .schedule {grid-template-columns:repeat(2,minmax(0,1fr))}
  .schedule>div:nth-child(3) {border:0}
}
@container (max-width:570px) {
  .actions,.range,header span {margin-left:0}
  .archive-state,header {padding:8px}
  .schedule>div {padding:0 8px}
  .days {grid-template-columns:repeat(2,minmax(0,1fr))}
  .days button {padding:8px}
  .coverage {grid-template-columns:repeat(12,minmax(0,1fr));row-gap:8px}
  dd {font-size:13px}
  dd a {white-space:normal}
}
</style>
