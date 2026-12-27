<script setup lang="ts">
import SearchHit from './SearchHit.vue'
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { ArrowLeft, ArrowRight, Search } from 'lucide-vue-next'
import { demoAssetAuditRows } from './assetManagement'
import { customerError, customerRequest, type AuditEvent, type AuditHistory, type AuditResult, type AuditType } from './customerAccess'
import { demoAuditRows } from './customerDemo'
import { routeHref, updateRouteQuery, useMonitorQuery } from './navigation'
import { session } from './session'
import './customer-access.css'

defineOptions({ inheritAttrs: false })

const demo = computed(() => session.value?.mode === 'demo')
const params = useMonitorQuery()
const kind = ref<AuditType>(params.value.get('type') === 'operation' ? 'operation' : 'login')
const action = ref(params.value.get('action')?.slice(0,64) ?? '')
const selectedId = ref<number>()
const result = ref<AuditResult | ''>('')
const keyword = ref(params.value.get('q')?.slice(0,100) ?? '')
const from = ref(params.value.get('from') ?? '')
const to = ref(params.value.get('to') ?? '')
const readFilter = () => ({ result: result.value, q: keyword.value.trim(), from: from.value, to: to.value, action: action.value })
const applied = ref(readFilter())
const before = ref<number>()
const trail = ref<(number | undefined)[]>([])
const response = ref<AuditHistory>({ events: [], nextCursor: null })
const loading = ref(false)
const error = ref('')
const formError = ref('')
const pageSize = 50
const utcOffsetMinutes = 480
const time = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
})
let request: AbortController | undefined

const actionLabels: Record<string, string> = {
  'mobile-access.update': '移动端接入设置',
  'security.password': '设置操作密码', 'security.phone': '绑定验证手机', 'security.method': '切换验证方式',
  'security.settings': '修改操作验证设置', 'security.verify': '开关操作验证', 'security.templates': '同步通知模板',
  'security.send-bind': '发送手机绑定验证码', 'security.send-current': '发送原手机验证码', 'security.send-control': '发送开关操作验证码',
  'notifications.update': '站级通知配置', 'notifications.distribute': '下发通知配置',
  'report.schedule': '日报计划调整', 'report.manual': '手工归档日报', 'report.scheduled': '定时归档日报',
  login: '登录', logout: '退出',
  'session.revoke': '注销登录会话', 'session.revoke-others': '注销其他会话',
  'account.setup': '启用账号管理', 'account.create': '新增子账号', 'account.update': '更新账号',
  'account.enable': '启用账号', 'account.disable': '停用账号', 'account.reset-password': '重置密码', 'account.change-password': '修改密码',
  'permission-group.create': '新增权限组', 'permission-group.update': '更新权限组', 'permission-group.delete': '删除权限组',
  'department.create': '新增部门', 'department.update': '更新部门', 'department.delete': '删除部门',
  'position.create': '新增岗位', 'position.update': '更新岗位', 'position.delete': '删除岗位',
  'analysis.plan.save': '保存负荷计划', 'analysis.response.append': '保存需求响应方案', 'analysis.templates.save': '更新报表模板',
  'analysis.dashboards.save': '保存个人看板',
  'analysis.tariffs.save': '更新分时电价', 'analysis.solar.save': '更新光伏测算参数', 'analysis.storage.save': '更新储能测算参数',
  'analysis.electricity-bill.save': '保存月度电费底稿',
  'meter.register': '登记表计', 'meter.read': '录入抄表', 'meter.replace': '登记换表', 'meter.archive': '归档用能账单',
  'asset.create': '新增资产', 'asset.update': '更新资产', 'asset.site-position.update': '更新站点定位',
}
const actionLabel = (row: AuditEvent) => actionLabels[row.action] ?? row.action

const actions = computed(() => Object.entries(actionLabels).filter(([id]) => (kind.value === 'login') === ['login','logout'].includes(id)))
const demoHistory = computed(() => {
  const rows = [...demoAuditRows(), ...demoAssetAuditRows()].sort((left, right) =>
    Date.parse(right.occurredAt) - Date.parse(left.occurredAt) || right.id - left.id)
  let previousTime = -1
  let rank = 0
  return rows.map(row => {
    const milliseconds = Date.parse(row.occurredAt)
    rank = milliseconds === previousTime ? rank + 1 : 0
    previousTime = milliseconds
    return { ...row, id: milliseconds * 1000 + 999 - rank }
  })
})

const history = computed<AuditHistory>(() => {
  if (!demo.value) return response.value
  const filter = applied.value
  const needle = filter.q.toLowerCase()
  const matches = demoHistory.value.filter(row => {
    const day = new Date(Date.parse(row.occurredAt) + utcOffsetMinutes * 60_000).toISOString().slice(0, 10)
    return row.type === kind.value && (!filter.action || row.action === filter.action) && (!filter.result || filter.result === row.result) &&
      (!filter.from || day >= filter.from) && (!filter.to || day <= filter.to) &&
      (before.value === undefined || row.id < before.value) &&
      (!needle || [row.actorUsername, row.targetLabel, row.detail, row.action, actionLabel(row)].some(value => value?.toLowerCase().includes(needle)))
  })
  const events = matches.slice(0, pageSize)
  return { events, nextCursor: matches.length > pageSize ? events.at(-1)!.id : null }
})

const failures = computed(() => history.value.events.filter(row => row.result === 'failure').length)
const selected = computed(() => history.value.events.find(row => row.id === selectedId.value))
const selectedDay = computed(() => selected.value ? new Date(Date.parse(selected.value.occurredAt) + utcOffsetMinutes * 60_000).toISOString().slice(0,10) : '')
const accountChange = computed(() => selected.value?.action.startsWith('account.') && !!selected.value.targetId)

function sameAction(row: AuditEvent) {
  action.value = row.action
  filter()
}
function sameDay() {
  from.value = to.value = selectedDay.value
  filter()
}
function related(text: string, type: AuditType) {
  kind.value = type
  keyword.value = text.slice(0,100)
  result.value = ''
  action.value = ''
  filter()
}
function toggleFailure() {
  result.value = applied.value.result === 'failure' ? '' : 'failure'
  filter()
}

async function load() {
  selectedId.value = undefined
  request?.abort()
  if (demo.value || session.value?.user?.administrator !== true) return
  const controller = new AbortController()
  request = controller
  error.value = ''
  loading.value = true
  const params = new URLSearchParams({ type: kind.value, limit: String(pageSize), utcOffsetMinutes: String(utcOffsetMinutes) })
  for (const [key, value] of Object.entries(applied.value)) if (value) params.set(key, value)
  if (before.value !== undefined) params.set('before', String(before.value))
  try {
    response.value = await customerRequest<AuditHistory>('/api/audit?' + params, { signal: controller.signal })
  } catch (cause) {
    if (!controller.signal.aborted) error.value = customerError(cause)
  } finally {
    if (request === controller) loading.value = false
  }
}

function resetPage() {
  response.value = { events: [], nextCursor: null }
  before.value = undefined
  trail.value = []
  void load()
}

function chooseTab(next: AuditType) {
  if (kind.value === next) return
  kind.value = next
  action.value = ''
  applied.value.action = ''
  saveFilter()
  resetPage()
}

function saveFilter() {
  const values = applied.value
  updateRouteQuery({type:kind.value, q:values.q || null,
    from:values.from || null, to:values.to || null, action:values.action || null})
}

function filter() {
  formError.value = ''
  if (from.value && to.value && from.value > to.value) {
    formError.value = '结束日期需晚于或等于开始日期。'
    return
  }
  applied.value = readFilter()
  saveFilter()
  resetPage()
}

function reset() {
  action.value = ''
  result.value = ''
  keyword.value = ''
  from.value = ''
  to.value = ''
  filter()
}

function step(older: boolean) {
  if (older) {
    if (history.value.nextCursor === null) return
    trail.value.push(before.value)
    before.value = history.value.nextCursor
  } else {
    if (!trail.value.length) return
    before.value = trail.value.pop()
  }
  void load()
}

onMounted(load)
onBeforeUnmount(() => request?.abort())
</script>

<template>
  <main class="business-page customer-access customer-audit" aria-labelledby="customer-audit-title">
    <header class="customer-access-head"><h1 id="customer-audit-title">审计日志</h1></header>
    <section class="business-surface customer-access-surface" aria-label="审计记录">
      <div class="customer-access-nav">
        <nav aria-label="日志类型">
          <button type="button" :aria-current="kind === 'login' ? 'true' : undefined" @click="chooseTab('login')">登录日志</button>
          <button type="button" :aria-current="kind === 'operation' ? 'true' : undefined" @click="chooseTab('operation')">操作审计</button>
        </nav>
        <div v-if="demo" class="customer-access-demo"><p><strong>本机记录</strong><span>账号变更仅保存在此浏览器</span></p></div>
      </div>
      <form class="customer-access-toolbar customer-audit-filters" aria-label="筛选日志" @submit.prevent="filter">
        <label class="customer-access-search"><Search :size="15" :stroke-width="1.5" aria-hidden="true" /><input v-model="keyword" type="search" aria-label="日志关键字" :placeholder="kind === 'login' ? '搜索账号' : '搜索操作者、对象或说明'" maxlength="100" /></label>
        <select v-model="action" aria-label="审计动作">
          <option value="">全部动作</option>
          <option v-for="[id,label] in actions" :key="id" :value="id">动作 · {{ label }}</option>
          <option v-if="action && !actions.some(([id]) => id===action)" :value="action">{{ action }}</option>
        </select>
        <select v-model="result" aria-label="操作结果"><option value="">全部结果</option><option value="success">成功</option><option value="failure">失败</option></select>
        <div class="customer-audit-dates">
          <label><span>开始</span><input v-model="from" type="date" aria-label="开始日期（北京时间）" /></label>
          <label><span>结束</span><input v-model="to" type="date" aria-label="结束日期（北京时间）" /></label>
        </div>
        <button type="submit" class="button outline">查询</button>
        <button v-if="keyword || result || from || to || action" type="button" class="customer-access-link" @click="reset">清除筛选</button>
        <span class="customer-audit-zone">北京时间 · UTC+8</span>
      </form>
      <p v-if="formError" class="customer-access-message is-error" role="alert">{{ formError }}</p>
      <p v-if="error" class="customer-access-message is-error" role="alert">{{ error }} <button type="button" class="customer-access-link" @click="load">重新加载</button></p>

      <div v-if="!loading && !error" class="audit-page-tools">
        <span>本页 {{ history.events.length }} 条</span>
        <span>成功 {{ history.events.length - failures }}</span>
        <span :class="{ warn: failures }">失败 {{ failures }}</span>
        <button type="button" class="customer-access-link" :aria-pressed="applied.result === 'failure'" @click="toggleFailure">{{ applied.result === 'failure' ? '显示全部结果' : '仅查失败' }}</button>
      </div>
      <div v-if="history.events.length && !loading && !error" class="customer-access-scroll" role="region" tabindex="0" :aria-label="kind === 'login' ? '登录日志列表' : '操作审计列表'">
        <table class="customer-access-table customer-audit-table">
          <thead><tr><th scope="col">时间</th><th scope="col">动作</th><th scope="col">账号</th><th scope="col">结果</th><th scope="col">对象 / 说明</th><th scope="col">核查</th></tr></thead>
          <tbody>
            <template v-for="row in history.events" :key="row.id">
            <tr :data-audit-event="row.id" :class="{ expanded: selectedId === row.id }" @click="selectedId = selectedId === row.id ? undefined : row.id">
              <td><time :datetime="row.occurredAt">{{ time.format(new Date(row.occurredAt)) }}</time></td>
              <td><SearchHit :text="actionLabel(row)" :query="applied.q" /></td>
              <td><SearchHit :text="row.actorUsername || '—'" :query="applied.q" /></td>
              <td><span class="customer-audit-result" :data-result="row.result">{{ row.result === 'success' ? '成功' : '失败' }}</span></td>
              <td><span v-if="row.targetLabel"><SearchHit :text="row.targetLabel" :query="applied.q" /></span><span v-if="row.detail" :class="{ 'customer-access-secondary': row.targetLabel }"><SearchHit :text="row.detail" :query="applied.q" /></span>
                <span v-if="!row.targetLabel && !row.detail">—</span>
              </td>
              <td><button type="button" class="customer-access-link" :aria-expanded="selectedId === row.id">{{ selectedId === row.id ? '收起' : '详情' }}</button></td>
            </tr>
            <tr v-if="selected?.id === row.id" class="audit-context">
              <td colspan="6">
                <div class="audit-links">
                  <strong>{{ actionLabel(row) }}</strong>
                  <button class="customer-access-link" type="button" @click="sameAction(row)">同类动作</button>
                  <button class="customer-access-link" type="button" @click="sameDay">同日记录</button>
                  <code v-if="!demo">#{{ row.id }}</code>
                </div>
                <div v-if="row.actorUsername" class="audit-links">
                  <span>操作者</span><strong>{{ row.actorUsername }}</strong>
                  <a v-if="row.actorId" class="customer-access-link" :href="routeHref('accounts',{user:row.actorId})">核查账号</a>
                  <button class="customer-access-link" type="button" @click="related(row.actorUsername,'login')">相关登录</button>
                  <button class="customer-access-link" type="button" @click="related(row.actorUsername,'operation')">相关操作</button>
                </div>
                <div v-if="row.targetLabel" class="audit-links">
                  <span>操作对象</span><strong>{{ row.targetLabel }}</strong>
                  <a v-if="accountChange" class="customer-access-link" :href="routeHref('accounts',{user:row.targetId})">核查对象权限</a>
                  <a v-if="row.action.startsWith('department.') && !row.action.endsWith('.delete') && row.targetId" class="customer-access-link" :href="routeHref('organization',{department:row.targetId})">核查部门</a>
                  <a v-if="row.action.startsWith('permission-group.') && !row.action.endsWith('.delete') && row.targetId" class="customer-access-link" :href="routeHref('accounts',{group:row.targetId})">核查组成员</a>
                  <button class="customer-access-link" type="button" @click="related(row.targetLabel,'operation')">对象相关记录</button>
                </div>
              </td>
            </tr>
            </template>
          </tbody>
        </table>
      </div>
      <p v-else-if="!error" class="customer-access-message" role="status">{{ loading ? '正在查询日志…' : '没有符合条件的记录。' }}</p>
      <footer v-if="trail.length || history.nextCursor !== null" class="customer-audit-pagination">
        <span>第 {{ trail.length + 1 }} 页</span>
        <button class="button outline" type="button" :disabled="loading || !trail.length" @click="step(false)"><ArrowLeft :size="14" aria-hidden="true" />上一页</button>
        <button class="button outline" type="button" :disabled="loading || history.nextCursor === null" @click="step(true)">下一页<ArrowRight :size="14" aria-hidden="true" /></button>
      </footer>
    </section>
  </main>
</template>

<style scoped>
.audit-page-tools,.audit-links { display:flex; flex-wrap:wrap; gap:4px 16px; align-items:center; color:var(--theme-text-muted); font-size:13px; }
.audit-page-tools { padding:4px 16px; }
.audit-page-tools .warn { color:var(--theme-danger); }
.customer-audit-table tr[data-audit-event] { cursor:pointer; }
.customer-audit-table tr.expanded { background:var(--theme-accent-soft); }
.customer-audit-table .audit-context td { white-space:normal; background:var(--theme-surface-muted); }
.audit-links strong { color:var(--theme-text); overflow-wrap:anywhere; }
.audit-links code { margin-left:auto; }
.audit-links + .audit-links { margin-top:4px; }
.customer-audit-table td:last-child button { white-space:nowrap; }
@media(max-width:500px){ .customer-audit-table .audit-context { display:block; } .audit-page-tools{ padding-inline:8px; } }
</style>
