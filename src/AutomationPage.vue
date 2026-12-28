<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { Bell, ClipboardList, Clock3, Copy, Gauge, Pencil, Play, Plus, Trash2, TriangleAlert, WifiOff } from 'lucide-vue-next'
import OpsDialog from './OpsDialog.vue'
import StationRules from './StationRules.vue'
import { alarmLevelNames } from './alarmLevels'
import { appendExecution, availableOperators, connectionSource, evaluateRule, isNumericOperator, makeExecution, operators, validateRule, type AutomationExecution, type AutomationRule, type Condition, type RuleResult } from './automationModel'
import { useAutomationStore } from './automationStore'
import type { Delivery, Point } from './model'
import { routeHref, updateRouteQuery, useMonitorQuery } from './navigation'
import { allows } from './permissions'
import { isEnergyProject } from './projectProfile'
import { primaryDevice, primaryPower } from './stationDefaults'
import { session } from './session'
import { stamp } from './useMonitoringFeed'
import './automation.css'

const props = defineProps<{ points: Point[]; timestamp?: number; telemetryError: boolean; delivery?: Delivery; source?: string }>()
defineOptions({ inheritAttrs: false })
const store = useAutomationStore(session)
const query = useMonitorQuery()
const tab = computed(() => query.value.has('execution') || query.value.get('tab') === 'history' ? 'history'
  : query.value.get('tab') === 'station' ? 'station' : 'rules')
const edit = ref<AutomationRule>()
const deleting = ref<AutomationRule>()
const busy = ref(false)
const formError = ref('')
const error = ref('')
const feedback = ref('')
const time = ref(Date.now())
const selectedExecution = computed(() => store.history.value.executions.find(item => item.id === query.value.get('execution')))
const missingExecution = computed(() => query.value.has('execution') && !selectedExecution.value)
const orderedPoints = computed(() => [...props.points].sort((a, b) => (a.device + a.name).localeCompare(b.device + b.name, 'zh-CN')))
const pointsById = computed(() => new Map(props.points.map(point => [point.id, point])))
const snapshot = computed(() => ({ points: props.points, timestamp: props.timestamp, telemetryError: props.telemetryError, time: time.value }))
const preview = computed(() => edit.value ? evaluateRule(edit.value, snapshot.value) : undefined)
const templates = [
  { id: 'overload', title: '电流过载', description: '电流超过设定阈值时提醒', icon: Gauge },
  { id: 'stale', title: '测点失效', description: '关注测点采集值失效', icon: TriangleAlert },
  { id: 'offline', title: '采集离线', description: '采集连接中断或全部测点失效时提醒', icon: WifiOff },
] as const
type Template = typeof templates[number]['id']
let timer: number | undefined

function makeCondition(point?: Point): Condition {
  return { pointId: point?.id ?? '', operator: 'gt', threshold: null }
}

function requestedPoint(preferAmps = false) {
  const selected = pointsById.value.get(query.value.get('point') || '')
  if (selected) return selected
  const device = query.value.get('device')
  const candidates = device ? orderedPoints.value.filter(point => point.device === device) : orderedPoints.value
  if (isEnergyProject) return candidates.find(point => point.id === (preferAmps ? primaryDevice + '.i' : primaryPower)) ?? candidates[0]
  return candidates.find(point => preferAmps ? point.unit === 'A' : point.value !== null) ?? candidates[0]
}

function newRule(template?: Template) {
  if (!store.editable.value) return
  const point = requestedPoint(template === 'overload')
  const condition = makeCondition(point)
  const title = templates.find(item => item.id === template)?.title
  if (template === 'overload' && point?.value != null && point.value > 0) condition.threshold = Math.ceil(point.value * 1.15)
  if (template === 'stale') condition.operator = 'stale'
  if (template === 'offline') Object.assign(condition, { pointId: connectionSource, operator: 'offline' })
  edit.value = {
    id: crypto.randomUUID(), version: 0, name: title ? title + (point && template !== 'offline' ? ' · ' + point.device : '') : '',
    enabled: false, logic: 'all', conditions: [condition], hours: null, level: template === 'offline' ? 3 : 2,
    notice: true, workDraft: template === 'overload',
  }
  formError.value = ''
}

watch([query, () => props.points.length, store.editable], () => {
  if (tab.value === 'station' || query.value.get('new') !== '1' || !store.editable.value || edit.value) return
  if ((query.value.has('point') || query.value.has('device')) && !props.points.length && !props.telemetryError) return
  newRule()
  updateRouteQuery({ new: null, point: null, device: null })
}, { immediate: true })

function openEdit(rule: AutomationRule) {
  if (!store.editable.value) return
  edit.value = { ...rule, conditions: rule.conditions.map(condition => ({ ...condition })), hours: rule.hours ? { ...rule.hours } : null }
  formError.value = ''
}

function closeEdit() {
  if (!busy.value) edit.value = undefined
}

function configureOperator(condition: Condition) {
  const available = availableOperators(condition.pointId)
  if (!available.includes(condition.operator)) condition.operator = available[0]
  if (!isNumericOperator(condition.operator)) condition.threshold = null
}

function setThreshold(condition: Condition, event: Event) {
  const input = event.target as HTMLInputElement
  condition.threshold = Number.isFinite(input.valueAsNumber) ? input.valueAsNumber : null
}

function updateHours(event: Event) {
  if (!edit.value) return
  edit.value.hours = (event.target as HTMLInputElement).checked ? { start: '22:00', end: '06:00' } : null
}

function selectTab(next: 'history' | 'rules' | 'station') {
  feedback.value = ''
  error.value = ''
  updateRouteQuery({ tab: next === 'rules' ? null : next, execution: null, new: null, point: null, device: null, rule: null })
}

async function applyOperation(operation: () => Promise<unknown>, success: string, report = error) {
  if (busy.value || !store.editable.value) return
  busy.value = true
  error.value = ''
  report.value = ''
  feedback.value = ''
  try {
    await operation()
    feedback.value = success
  } catch (cause) {
    report.value = cause instanceof Error ? cause.message : '操作未完成。'
  } finally {
    busy.value = false
  }
}

async function saveRule() {
  const draft = edit.value
  if (!draft) return
  await applyOperation(async () => {
    await store.save(draft)
    edit.value = undefined
  }, '规则已保存。', formError)
}

function toggleRule(rule: AutomationRule) {
  return applyOperation(() => store.save({ ...rule, enabled: !rule.enabled }), rule.enabled ? '规则已暂停。' : '规则已启用，下次采集时评估。')
}

function deleteRule() {
  const rule = deleting.value
  if (!rule) return
  return applyOperation(async () => {
    await store.remove(rule)
    deleting.value = undefined
  }, '规则已删除，已有执行记录仍可查看。', formError)
}

function openExecution(execution: AutomationExecution) {
  updateRouteQuery({ execution: execution.id, tab: 'history' })
}

function testRule(rule: AutomationRule) {
  return applyOperation(async () => {
    const input = { ...snapshot.value, time: Date.now() }
    const execution = await store.update(current => {
      const stored = current.rules.find(candidate => candidate.id === rule.id)
      if (!stored || stored.version !== rule.version) throw new Error('规则已变化，请核对后再试。')
      const test = makeExecution(stored, evaluateRule(stored, input), 'manual', input.time)
      appendExecution(current, test)
      return { write: true, value: test }
    })
    openExecution(execution)
  }, '手动试算已记录。')
}

function resultLabel(result: RuleResult) {
  return !result.inWindow ? '未到生效时段' : result.matched === null ? '缺少有效读数' : result.matched ? '已命中' : '未命中'
}
const conditionState = (matched: boolean | null) => matched === null ? '待测' : matched ? '满足' : '不满足'

async function copyDraft(execution: AutomationExecution) {
  if (!execution.draft) return
  const { title, device, description } = execution.draft
  try {
    await navigator.clipboard.writeText([title, '涉及设备 ' + device, description].join('\n'))
    feedback.value = '已复制内部工单草稿。'
  } catch {
    feedback.value = '可选中草稿文字并复制。'
  }
}

onMounted(() => { timer = window.setInterval(() => { time.value = Date.now() }, 15_000) })
onBeforeUnmount(() => window.clearInterval(timer))
</script>

<template>
  <main class="business-page automation-page" aria-labelledby="automation-title">
    <header class="automation-heading">
      <div>
        <h1 id="automation-title">联动规则</h1>
        <p>{{ tab === 'station' ? '站端值守 · 关闭工作台后继续监测' : '本机联动 · 仅在工作台前台运行时生效' }}</p>
      </div>
      <button v-if="tab !== 'station' && store.editable.value" class="button primary" type="button" @click="newRule()"><Plus :size="16" />新建规则</button>
    </header>

    <nav class="automation-tabs section-tabs" aria-label="联动规则导航">
      <button type="button" aria-label="规则" :aria-current="tab === 'rules' ? 'page' : undefined" @click="selectTab('rules')">本机规则</button>
      <button type="button" :aria-current="tab === 'history' ? 'page' : undefined" @click="selectTab('history')">执行记录</button>
      <button type="button" :aria-current="tab === 'station' ? 'page' : undefined" @click="selectTab('station')">站端值守</button>
    </nav>
    <StationRules v-if="tab === 'station'" :points="orderedPoints" :telemetry-error="telemetryError" :delivery="delivery" :source="source" />
    <template v-else>
    <p v-if="!store.editable.value" class="automation-info">当前账号可查看本站点的本机记录。</p>
    <p v-if="!store.persisted.value" class="automation-info" role="status">浏览器存储不可用，本次会话仍可执行联动，刷新后无法保留记录。</p>
    <p v-if="error || feedback" class="automation-info" :class="{ failed: error }" :role="error ? 'alert' : 'status'">{{ error || feedback }}</p>

    <template v-if="tab === 'rules'">
      <section v-if="store.editable.value" class="automation-templates" aria-label="快速创建">
        <button v-for="template in templates" :key="template.id" type="button" class="automation-template" @click="newRule(template.id)">
          <component :is="template.icon" :size="19" :stroke-width="1.6" aria-hidden="true" />
          <span><strong>{{ template.title }}</strong><small>{{ template.description }}</small></span>
          <Plus :size="15" aria-hidden="true" />
        </button>
      </section>

      <section class="business-surface automation-surface" aria-labelledby="automation-list-title">
        <header class="automation-panel-heading"><h2 id="automation-list-title">已保存规则</h2><span>{{ store.history.value.rules.length }} 条</span></header>
        <ul v-if="store.history.value.rules.length" class="automation-list">
          <li v-for="rule in store.history.value.rules" :key="rule.id" class="automation-rule" :data-rule-id="rule.id">
            <div class="automation-rule-copy">
              <div><strong>{{ rule.name }}</strong><span class="automation-state" :class="{ active: rule.enabled }">{{ rule.enabled ? '已启用' : '已暂停' }}</span></div>
              <p>{{ rule.logic === 'all' ? '全部满足' : '任一满足' }} · {{ rule.conditions.length }} 条条件 · {{ rule.hours ? rule.hours.start + '–' + rule.hours.end : '全天' }}</p>
              <small>{{ [rule.notice ? '站内提醒' : '', rule.workDraft ? '内部工单草稿' : ''].filter(Boolean).join(' · ') }}</small>
            </div>
            <div v-if="store.editable.value" class="automation-buttons">
              <button class="button outline" type="button" :disabled="busy" @click="toggleRule(rule)">{{ rule.enabled ? '暂停' : '启用' }}</button>
              <button class="button outline" type="button" :disabled="busy" @click="testRule(rule)"><Play :size="14" />手动校验</button>
              <button class="button outline" type="button" :disabled="busy" @click="openEdit(rule)"><Pencil :size="14" />编辑</button>
              <button class="button outline automation-delete" type="button" :disabled="busy" @click="deleting = rule; formError = ''"><Trash2 :size="14" />删除</button>
            </div>
          </li>
        </ul>
        <p v-else class="automation-empty">{{ store.editable.value ? '暂无联动规则' : '当前账号暂无可查看的本机规则。' }}</p>
      </section>
    </template>

    <div v-else class="automation-executions" :class="{ 'has-execution': selectedExecution }">
      <section class="business-surface automation-surface" aria-labelledby="automation-history-title">
        <header class="automation-panel-heading"><h2 id="automation-history-title">本机执行记录</h2><span>最近 {{ store.history.value.executions.length }} 条</span></header>
        <p v-if="missingExecution" class="automation-empty">此执行记录在当前账号与浏览器中不可用。</p>
        <ul v-if="store.history.value.executions.length" class="automation-list">
          <li v-for="execution in store.history.value.executions" :key="execution.id">
            <button class="automation-execution-row" type="button" :aria-current="execution.id === selectedExecution?.id ? 'true' : undefined" :data-execution-id="execution.id" @click="openExecution(execution)">
              <span><strong>{{ execution.ruleName }}</strong><small>{{ execution.mode === 'auto' ? '自动触发' : '手动校验' }} · {{ stamp(execution.time) }}</small></span>
              <span class="alarm-level-tag" :data-alarm-level="execution.level">{{ resultLabel(execution.result) }}</span>
            </button>
          </li>
        </ul>
        <p v-else class="automation-empty">暂无执行记录</p>
      </section>

      <section v-if="selectedExecution" class="business-surface automation-surface" aria-labelledby="automation-result-title">
        <header class="automation-panel-heading">
          <div><h2 id="automation-result-title">{{ selectedExecution.ruleName }}</h2><p>{{ resultLabel(selectedExecution.result) }} · {{ stamp(selectedExecution.time) }}</p></div>
          <button class="button outline" type="button" @click="selectTab('history')">关闭详情</button>
        </header>
        <div class="automation-detail">
          <ul class="automation-check-list" aria-label="条件结果">
            <li v-for="(check, index) in selectedExecution.result.conditions" :key="index">
              <span><strong>{{ check.label }}</strong><small>{{ check.expectation }} · 当前 {{ check.reading }}</small></span>
              <span class="automation-check-status" :data-result="String(check.matched)">{{ conditionState(check.matched) }}</span>
            </li>
          </ul>
          <div v-if="selectedExecution.notice" class="automation-action-detail"><Bell :size="16" /><span>站内提醒</span></div>
          <div v-if="selectedExecution.draft" class="automation-draft">
            <div><h3><ClipboardList :size="16" />内部工单草稿</h3><div class="automation-buttons">
              <a v-if="allows('workorders.view') && allows('workorders.manage')" class="button outline" :href="routeHref('workorders', { new: '1', automationDraft: selectedExecution.id })">带入工单草稿</a>
              <button type="button" class="button outline" @click="copyDraft(selectedExecution)"><Copy :size="14" />复制草稿</button>
            </div></div>
            <strong>{{ selectedExecution.draft.title }}</strong>
            <span>{{ selectedExecution.draft.device }}</span>
            <p>{{ selectedExecution.draft.description }}</p>
          </div>
        </div>
      </section>
    </div>

    <OpsDialog v-if="edit && store.editable.value" :title="edit.version ? '编辑联动规则' : '新建联动规则'" :busy="busy" v-slot="{ close: dismissDialog }" @close="closeEdit">
      <form class="ops-form automation-form" @submit.prevent="saveRule">
        <label class="ops-field"><span>规则名称</span><input v-model="edit.name" maxlength="48" required /></label>
        <label class="ops-field"><span>提醒等级</span><select v-model.number="edit.level" aria-label="提醒等级"><option v-for="(label, level) in alarmLevelNames" :key="level" :value="level">{{ label }}</option></select></label>

        <fieldset class="automation-condition-group ops-full">
          <legend>触发条件</legend>
          <label class="automation-choice"><input v-model="edit.logic" type="radio" value="all" />全部满足</label>
          <label class="automation-choice"><input v-model="edit.logic" type="radio" value="any" />任一满足</label>
          <div v-for="(condition, index) in edit.conditions" :key="index" class="automation-condition">
            <label class="ops-field"><span>测点</span><select v-model="condition.pointId" required :aria-label="'条件 ' + (index + 1) + ' 测点'" @change="configureOperator(condition)">
              <option value="" disabled>请选择测点</option><option :value="connectionSource">站点采集连接</option>
              <option v-if="condition.pointId && condition.pointId !== connectionSource && !pointsById.has(condition.pointId)" :value="condition.pointId">{{ condition.pointId }} · 暂无数据</option>
              <option v-for="point in orderedPoints" :key="point.id" :value="point.id">{{ point.device }} · {{ point.name }}</option>
            </select></label>
            <label class="ops-field"><span>运算符</span><select v-model="condition.operator" :aria-label="'条件 ' + (index + 1) + ' 运算符'" @change="configureOperator(condition)">
              <option v-for="operator in availableOperators(condition.pointId)" :key="operator" :value="operator">{{ operators[operator] }}</option>
            </select></label>
            <label v-if="isNumericOperator(condition.operator)" class="ops-field"><span>阈值 {{ pointsById.get(condition.pointId)?.unit }}</span><input :value="condition.threshold ?? ''" type="number" step="any" required :aria-label="'条件 ' + (index + 1) + ' 阈值'" @input="setThreshold(condition, $event)" /></label>
            <button type="button" class="ops-button automation-condition-remove" :disabled="edit.conditions.length === 1" :aria-label="'移除条件 ' + (index + 1)" @click="edit.conditions.splice(index, 1)"><Trash2 :size="15" /></button>
          </div>
          <button type="button" class="ops-button" :disabled="edit.conditions.length >= 6" @click="edit.conditions.push(makeCondition())"><Plus :size="14" />添加条件</button>
        </fieldset>

        <fieldset class="automation-condition-group ops-full">
          <legend>生效时段</legend>
          <label class="automation-choice"><input type="checkbox" :checked="Boolean(edit.hours)" @change="updateHours" />指定本机时段</label>
          <div v-if="edit.hours" class="automation-hours">
            <label class="ops-field"><span>开始</span><input v-model="edit.hours.start" type="time" required aria-label="开始时间" /></label>
            <label class="ops-field"><span>结束</span><input v-model="edit.hours.end" type="time" required aria-label="结束时间" /></label>
            <small>结束早于开始时，时段延续到次日。</small>
          </div>
        </fieldset>

        <fieldset class="automation-condition-group ops-full">
          <legend>联动动作</legend>
          <label class="automation-choice"><input v-model="edit.notice" type="checkbox" />站内提醒</label>
          <label class="automation-choice"><input v-model="edit.workDraft" type="checkbox" />准备内部工单草稿</label>
          <label class="automation-choice"><input v-model="edit.enabled" type="checkbox" />保存后启用</label>
        </fieldset>

        <section v-if="preview" class="automation-preview ops-full" aria-labelledby="automation-preview-title">
          <div><h3 id="automation-preview-title"><Clock3 :size="15" />实时试算</h3><span>{{ resultLabel(preview) }}</span></div>
          <ul class="automation-check-list">
            <li v-for="(check, index) in preview.conditions" :key="index">
              <span><strong>{{ check.label }}</strong><small>{{ check.expectation }} · 当前 {{ check.reading }}</small></span>
              <span class="automation-check-status" :data-result="String(check.matched)">{{ conditionState(check.matched) }}</span>
            </li>
          </ul>
        </section>
        <p v-if="formError" class="ops-error ops-full" role="alert">{{ formError }}</p>
        <div class="ops-form-actions ops-full"><button class="ops-button" type="button" :disabled="busy" @click="dismissDialog">取消</button><button class="ops-button ops-primary" type="submit" :disabled="busy">保存规则</button></div>
      </form>
    </OpsDialog>

    <OpsDialog v-if="deleting && store.editable.value" title="删除联动规则" :subtitle="deleting.name" :busy="busy" v-slot="{ close: dismissDialog }" @close="!busy && (deleting = undefined)">
      <p class="automation-dialog-copy">停用后保留联动记录。</p>
      <p v-if="formError" class="ops-error" role="alert">{{ formError }}</p>
      <div class="ops-line-actions"><button class="ops-button" type="button" :disabled="busy" @click="dismissDialog">取消</button><button class="ops-button automation-delete" type="button" :disabled="busy" @click="deleteRule">确认删除</button></div>
    </OpsDialog>
    </template>
  </main>
</template>
