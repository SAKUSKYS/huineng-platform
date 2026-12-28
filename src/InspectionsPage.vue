<script setup lang="ts">
import SearchHit from './SearchHit.vue'
import './business-page.css'
import { computed, ref } from 'vue'
import { ChevronLeft, ChevronRight, Download, Plus, RefreshCw, Search } from 'lucide-vue-next'
import OpsQueue from './OpsQueue.vue'
import { opsSearch } from './operationsQueue'
import OpsDateRange from './OpsDateRange.vue'
import { inPeriod, missedDay } from './inspectionReview'
import { downloadReportCsv } from './energy'
import OpsDialog from './OpsDialog.vue'
import { navigateTo, routeHref, updateRouteQuery } from './navigation'
import { clockTime, useMonitoringFeed, useMonitorQuery } from './useMonitoringFeed'
import { inspectionRecordHref, opsFilter, useOpsMutation } from './useOperations'
import { allows, canOpen } from './permissions'
import { platformRouteRestriction } from './platformAuthorization'
import { dateInput, inspectionDate, inspectionTime, paginate, type InspectionPlan, type InspectionPlanFeed, type InspectionRecord } from './useInspections'

defineOptions({ inheritAttrs: false })
const query = useMonitorQuery()
const device = opsFilter(query, 'device')
const status = opsFilter(query, 'status', ['active', 'due', 'paused'])
const search = opsFilter(query, 'q')
const requestedPlan = computed(() => query.value.get('plan') ?? '')
const { data, pending, updatedAt, error, refresh } = useMonitoringFeed<InspectionPlanFeed>(ref('/api/inspections'))
const devices = computed(() => data.value?.devices ?? [])
const plans = computed(() => data.value?.plans ?? [])
const canManage = computed(() => allows('inspections.manage'))
const now = computed(() => updatedAt.value ?? Date.now())
const isDue = (plan: InspectionPlan) => plan.active && plan.nextDue <= now.value
const canReadRecords = computed(() => canOpen('inspection-records') && !platformRouteRestriction('inspection-records'))
const from = opsFilter(query,'from')
const to = opsFilter(query,'to')
const queue = opsFilter(query,'queue',['missed','today','soon','first'])
const weekEnd = computed(() => {
  const day = new Date(now.value)
  day.setDate(day.getDate()+7)
  return dateInput(day.getTime())
})
const matching = computed(() => {
  const matches = opsSearch(search.value)
  return plans.value.filter(plan => {
    if (requestedPlan.value && plan.id !== requestedPlan.value) return false
    if (device.value && plan.device !== device.value) return false
    if (status.value === 'due' && !isDue(plan)) return false
    if (status.value === 'active' && !plan.active) return false
    if (status.value === 'paused' && plan.active) return false
    if (!inPeriod(dateInput(plan.nextDue),from.value,to.value)) return false
    return matches(plan.name, plan.id, plan.checklist, plan.device)
  })
})
const groups = computed(() => {
  const active = matching.value.filter(p => p.active)
  const today = dateInput(now.value)
  return [
    {key:'',label:'全部',rows:matching.value},
    {key:'missed',label:'已过期未检',warning:true,rows:active.filter(p=>missedDay(p,now.value))},
    {key:'today',label:'今日应检',rows:active.filter(p=>dateInput(p.nextDue) === today)},
    {key:'soon',label:'明起 7 天',rows:active.filter(p=>dateInput(p.nextDue)>today && dateInput(p.nextDue)<=weekEnd.value)},
    {key:'first',label:'尚未首检',rows:active.filter(p=>p.lastRun === null)},
  ]
})
const filtered = computed(() => groups.value.find(g=>g.key === queue.value)!.rows)
const { page, pageCount, rows } = paginate(filtered, computed(() => query.value.toString()))
function download() {
  downloadReportCsv([['计划编号','名称','设备','周期（天）','下次巡检','上次巡检','状态','检查内容'], ...filtered.value.map(p=>[
    p.id,p.name,p.device,p.intervalDays,inspectionTime(p.nextDue),p.lastRun === null ? '' : inspectionTime(p.lastRun),
    !p.active ? '暂停' : missedDay(p,now.value) ? '已过期未检' : isDue(p) ? '到期' : '启用',p.checklist])],
  '巡检计划-' + dateInput(now.value) + '.csv')
}
const dialog = ref<'edit' | 'execute' | ''>('')
const selected = ref<InspectionPlan>()
const formDevice = ref('')
const planName = ref('')
const checklist = ref('')
const interval = ref(7)
const plannedDate = ref('')
const result = ref<'normal' | 'abnormal'>('normal')
const note = ref('')
const { busy, error: mutationError, conflict, submit } = useOpsMutation()

function openEditor(plan?: InspectionPlan) {
  selected.value = plan
  formDevice.value = plan?.device ?? device.value
  planName.value = plan?.name ?? ''
  checklist.value = plan?.checklist ?? ''
  interval.value = plan?.intervalDays ?? 7
  plannedDate.value = dateInput(plan?.nextDue ?? Date.now())
  mutationError.value = ''
  dialog.value = 'edit'
}

function openExecution(plan: InspectionPlan) {
  selected.value = plan
  result.value = 'normal'
  note.value = ''
  mutationError.value = ''
  dialog.value = 'execute'
}

function close() {
  if (busy.value) return
  dialog.value = ''
  mutationError.value = ''
}

async function save() {
  const plan = selected.value
  const nextDue = plan && dateInput(plan.nextDue) === plannedDate.value
    ? plan.nextDue
    : new Date(`${plannedDate.value}T00:00:00`).getTime()
  const value = await submit<InspectionPlan>('/api/inspections', {
    id: plan?.id, revision: plan?.revision, device: formDevice.value, name: planName.value,
    checklist: checklist.value, intervalDays: interval.value, nextDue,
  })
  if (value) {
    close()
    void refresh()
  } else if (conflict.value) {
    void refresh()
  }
}

async function changeStatus(plan: InspectionPlan) {
  const value = await submit<InspectionPlan>('/api/inspections/status', { id: plan.id, revision: plan.revision, active: !plan.active })
  if (value || conflict.value) void refresh()
}

async function execute() {
  const plan = selected.value
  if (!plan) return
  const source = location.hash
  const value = await submit<{ plan: InspectionPlan; record: InspectionRecord }>('/api/inspections/execute', {
    id: plan.id, revision: plan.revision, result: result.value, note: note.value,
  })
  if (value) {
    close()
    if (location.hash === source) navigateTo(inspectionRecordHref(value.record.id, plan.id))
    else void refresh()
  } else if (conflict.value) {
    void refresh()
  }
}
</script>

<template>
  <main class="business-page ops-list-page inspection-view" aria-labelledby="inspection-title">
    <header class="inspection-heading">
      <h1 id="inspection-title">巡检计划</h1>
      <div class="inspection-actions">
        <button v-if="filtered.length" class="ops-button" @click="download"><Download :size="15" />导出 CSV</button>
        <button v-if="canManage" class="ops-button ops-primary" type="button" :disabled="!devices.length" @click="openEditor()"><Plus :size="15" />新建计划</button>
      </div>
    </header>

    <section class="business-surface inspection-panel" aria-label="巡检计划列表">
      <div class="inspection-filters">
        <label class="inspection-search"><Search :size="15" /><input v-model="search" type="search" aria-label="搜索巡检计划" placeholder="计划、编号或检查内容"></label>
        <select v-model="device" aria-label="设备筛选">
          <option value="">全部设备</option>
          <option v-if="device && !devices.includes(device)" :value="device">{{ device }}</option>
          <option v-for="name in devices" :key="name" :value="name">{{ name }}</option>
        </select>
        <select v-model="status" aria-label="状态筛选">
          <option value="">全部状态</option><option value="active">启用</option><option value="due">到期</option><option value="paused">暂停</option>
        </select>
        <button v-if="requestedPlan" type="button" class="inspection-link" @click="updateRouteQuery({ plan: null })">清除计划筛选</button>
        <OpsDateRange v-if="plans.length || from || to" label="下次巡检" :from="from" :to="to" />
        <button v-if="device || status || search || queue || from || to" class="inspection-link" @click="updateRouteQuery({device:null,status:null,q:null,queue:null,from:null,to:null,plan:null})">清除筛选</button>
        <span class="inspection-sync" :class="{ failed: error }" role="status">{{ error ? '读取失败' : updatedAt ? `更新于 ${clockTime(updatedAt)}` : '正在读取' }}</span>
        <button class="ops-button inspection-refresh" type="button" :disabled="pending" @click="refresh"><RefreshCw :size="14" />刷新</button>
      </div>
      <p v-if="mutationError && !dialog" class="ops-error" role="alert">{{ mutationError }}</p>
      <OpsQueue v-if="plans.length" title="巡检排期" :active="queue" :items="groups.map(g=>({...g,count:g.rows.length}))" @select="queue = $event" />
      <div v-if="rows.length" class="inspection-table-scroll" tabindex="0" role="region" aria-label="巡检计划表格">
        <table class="inspection-table">
          <thead><tr><th scope="col">计划编号 / 名称</th><th scope="col">设备</th><th scope="col">周期</th><th scope="col">下次巡检</th><th scope="col">上次巡检</th><th scope="col">状态</th><th v-if="canManage || canReadRecords" scope="col">操作</th></tr></thead>
          <tbody>
            <tr v-for="plan in rows" :key="plan.id" :data-inspection-plan-id="plan.id">
              <td><strong><SearchHit :text="plan.name" :query="search" /></strong><code><SearchHit :text="plan.id" :query="search" /></code></td>
              <td><SearchHit :text="plan.device" :query="search" /></td><td>每 {{ plan.intervalDays }} 天</td>
              <td><time :datetime="new Date(plan.nextDue).toISOString()">{{ inspectionDate(plan.nextDue) }}</time></td>
              <td><time v-if="plan.lastRun !== null" :datetime="new Date(plan.lastRun).toISOString()">{{ inspectionTime(plan.lastRun) }}</time><span v-else>—</span></td>
              <td><span class="inspection-state" :class="!plan.active ? 'paused' : isDue(plan) ? 'due' : 'enabled'">{{ !plan.active ? '暂停' : missedDay(plan,now) ? '已过期未检' : isDue(plan) ? '到期' : '启用' }}</span></td>
              <td v-if="canManage || canReadRecords">
                <div class="inspection-row-actions">
                  <a v-if="canReadRecords" class="inspection-link" :href="routeHref('inspection-records',{plan:plan.id})">历史记录</a>
                  <template v-if="canManage">
                  <button v-if="plan.active" type="button" class="inspection-link" :disabled="busy" @click="openExecution(plan)">执行巡检</button>
                  <button type="button" class="inspection-link" :disabled="busy" @click="openEditor(plan)">编辑</button>
                  <button type="button" class="inspection-link" :disabled="busy" @click="changeStatus(plan)">{{ plan.active ? '暂停' : '启用' }}</button>
                  </template>
                </div>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <p v-else class="inspection-empty" role="status">{{ !data ? (error ? '无法读取巡检计划' : '正在读取巡检计划') : plans.length ? '没有符合条件的计划' : '暂无巡检计划' }}</p>
      <footer v-if="plans.length" class="inspection-footer">
        <span>共 {{ filtered.length }} 项</span>
        <div v-if="pageCount > 1" class="inspection-pagination">
          <button type="button" class="ops-button" aria-label="上一页" :disabled="page === 1" @click="page--"><ChevronLeft :size="15" /></button>
          <span>{{ page }} / {{ pageCount }}</span>
          <button type="button" class="ops-button" aria-label="下一页" :disabled="page === pageCount" @click="page++"><ChevronRight :size="15" /></button>
        </div>
      </footer>
    </section>

    <OpsDialog v-if="dialog === 'edit'" :title="selected ? '编辑计划' : '新建计划'" :busy="busy" v-slot="{ close: dismissDialog }" @close="close">
      <form class="ops-form" @submit.prevent="save">
        <label class="ops-field"><span>设备</span><select v-model="formDevice" aria-label="设备" required><option value="">选择设备</option><option v-for="name in devices" :key="name" :value="name">{{ name }}</option></select></label>
        <label class="ops-field"><span>计划名称</span><input v-model="planName" aria-label="计划名称" maxlength="100" required></label>
        <label class="ops-field"><span>巡检周期（天）</span><input v-model.number="interval" aria-label="巡检周期" type="number" min="1" max="365" step="1" required></label>
        <label class="ops-field"><span>{{ selected ? '下次巡检日期' : '首次巡检日期' }}</span><input v-model="plannedDate" :aria-label="selected ? '下次巡检日期' : '首次巡检日期'" type="date" required></label>
        <label class="ops-field ops-full"><span>检查内容</span><textarea v-model="checklist" aria-label="检查内容" maxlength="1000" rows="4" required /></label>
        <p v-if="mutationError" class="ops-error ops-full" role="alert">{{ mutationError }}</p>
        <div class="ops-form-actions ops-full">
          <button type="button" class="ops-button" :disabled="busy" @click="dismissDialog">取消</button>
          <button type="submit" class="ops-button ops-primary" :disabled="busy">保存计划</button>
        </div>
      </form>
    </OpsDialog>

    <OpsDialog v-else-if="dialog === 'execute' && selected" title="执行巡检" :subtitle="selected.id" :busy="busy" v-slot="{ close: dismissDialog }" @close="close">
      <section class="ops-section execution-summary">
        <h3>{{ selected.name }}</h3>
        <dl class="ops-grid">
          <div><dt>设备</dt><dd>{{ selected.device }}</dd></div>
          <div><dt>计划日期</dt><dd>{{ inspectionDate(selected.nextDue) }}</dd></div>
          <div class="ops-full"><dt>检查内容</dt><dd class="ops-paragraph">{{ selected.checklist }}</dd></div>
        </dl>
      </section>
      <form class="ops-form execution-form" @submit.prevent="execute">
        <label class="ops-field"><span>巡检结果</span><select v-model="result" aria-label="巡检结果"><option value="normal">正常</option><option value="abnormal">异常</option></select></label>
        <label class="ops-field ops-full"><span>巡检说明</span><textarea v-model="note" aria-label="巡检说明" maxlength="1000" rows="4" :required="result === 'abnormal'" /></label>
        <p v-if="mutationError" class="ops-error ops-full" role="alert">{{ mutationError }}</p>
        <div class="ops-form-actions ops-full">
          <button type="button" class="ops-button" :disabled="busy" @click="dismissDialog">取消</button>
          <button type="submit" class="ops-button ops-primary" :disabled="busy">保存巡检记录</button>
        </div>
      </form>
    </OpsDialog>
  </main>
</template>

<style scoped>
.execution-form { margin-top: 12px; }
</style>
<style scoped src="./inspectionLayout.css"></style>
