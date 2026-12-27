<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { Pencil, Plus, RefreshCw, Trash2 } from 'lucide-vue-next'
import StationRuleDialog from './StationRuleDialog.vue'
import StationRuleTrend from './StationRuleTrend.vue'
import StationRuleReadings from './StationRuleReadings.vue'
import { alarmLevelNames } from './alarmLevels'
import { siteDateTime } from './energyCalendar'
import type { Delivery, Point } from './model'
import { routeHref, updateRouteQuery, useMonitorQuery } from './navigation'
import { allows, canOpen } from './permissions'
import { highlightName } from './pointDisplay'
import { project } from './projectProfile'
import { readingReason, reasonLabel, sourceLabel } from './readingEvidence'
import { session } from './session'
import { configuration, dispatchChannels, dispatchSummary, eventKinds, groupLabel, limits, newStationDraft,
  requestStationRules, starterPoints, stationStates, StationError, type StationDraft, type StationMutation,
  type StationCondition, type StationEvent, type StationRule, type StationSnapshot } from './stationRules'
import './stationRules.css'

const props = defineProps<{ points: Point[]; delivery?: Delivery; source?: string; telemetryError: boolean }>()
const query = useMonitorQuery()
const snapshot = shallowRef<StationSnapshot>()
const rules = computed(() => snapshot.value?.rules ?? [])
const pointsById = computed(() => new Map(props.points.map(p => [p.id, p])))
const starters = computed(() => starterPoints(pointsById.value, project.profile).map(point => ({
  point, reason: readingReason(point, props.delivery, props.telemetryError),
})))
const selectedId = computed(() => query.value.get('rule'))
const selected = computed(() => selectedId.value ? rules.value.find(rule => rule.id === selectedId.value) : rules.value[0])
const currentOnly = ref(false)
const events = computed(() => (snapshot.value?.events ?? []).filter(event =>
  !currentOnly.value || event.ruleId === (selectedId.value || selected.value?.id)))
const canManage = computed(() => snapshot.value?.canManage && allows('alarms.configure'))
const mode = computed(() => props.delivery?.mode ?? props.source)
const unavailable = computed(() => !allows('alarms.view') ? '当前账号无权查看站端值守。'
  : mode.value === 'ingest' && session.value?.mode === 'demo' ? '现场上报站点需登录正式账号后查看站端值守。'
  : mode.value === 'unbound' ? '本站尚未绑定采集网关。' : '')
const dialog = shallowRef<{ action: StationMutation['action']; draft: StationDraft }>()
const loading = ref(false)
const busy = ref(false)
const error = ref('')
const feedback = ref('')
const formError = ref('')
const conflict = ref(false)
const detail = ref<HTMLElement>()
let revision = 0
let timer: number | undefined
let autoRefresh = true

function pointName(id: string) {
  const point = pointsById.value.get(id)
  return point ? point.device + ' · ' + highlightName(point) : id
}
function reading(value: number | null, id: string, unit = pointsById.value.get(id)?.unit) {
  return value == null ? '—' : String(value) + (unit ? ' ' + unit : '')
}
function eventCondition(event: StationEvent, clause: StationCondition) {
  const ref = event.derived?.find(item => item.pointId === clause.pointId)
  const label = ref ? ref.name + ' · V' + ref.pointId.split('@')[1] : clause.pointId
  const unit = ref?.unit ?? pointsById.value.get(clause.pointId)?.unit
  return label + ' · ' + (event.readings
    ? reading(event.readings[clause.pointId]?.[1] ?? null, clause.pointId, unit) : limits(clause, unit))
}
function sampleIssue(rule: StationRule) {
  if (rule.conditions?.length) return '等待完整采样'
  const point = pointsById.value.get(rule.pointId)
  const reason = point && readingReason(point, props.delivery, props.telemetryError)
  return reason ? reasonLabel(reason) : '暂无有效采样'
}
function select(rule: StationRule) {
  updateRouteQuery({ rule: rule.id })
  if (detail.value && detail.value.getBoundingClientRect().bottom > window.innerHeight)
    detail.value.scrollIntoView({ block: 'nearest' })
}

async function load() {
  if (busy.value || loading.value || unavailable.value) return
  const current = ++revision
  loading.value = true
  try {
    const result = await requestStationRules()
    if (current !== revision) return
    snapshot.value = result
    if (!result.canManage) dialog.value = undefined
    error.value = ''
    autoRefresh = true
  } catch (err) {
    if (current !== revision) return
    const status = err instanceof StationError ? err.status : 0
    autoRefresh = ![401, 403, 404].includes(status)
    error.value = err instanceof StationError ? err.message : '暂时无法读取站端规则，请刷新。'
    if (!autoRefresh) {
      snapshot.value = undefined
      dialog.value = undefined
    }
  } finally {
    if (current === revision) loading.value = false
  }
}

watch([unavailable, () => session.value?.user?.id], () => {
  ++revision
  snapshot.value = dialog.value = undefined
  busy.value = loading.value = false
  feedback.value = error.value = ''
  void load()
}, { immediate: true })
function poll() {
  if (autoRefresh && !document.hidden && !dialog.value) void load()
}
onMounted(() => {
  timer = window.setInterval(poll, 5000)
  document.addEventListener('visibilitychange', poll)
})
onBeforeUnmount(() => {
  ++revision
  window.clearInterval(timer)
  document.removeEventListener('visibilitychange', poll)
})

function open(action: StationMutation['action'], rule?: StationRule, preset?: Point) {
  if (!canManage.value || busy.value || error.value) return
  const requested = pointsById.value.get(query.value.get('point') ?? '')
  const point = preset ?? requested ?? starters.value.find(entry => !entry.reason)?.point ??
    props.points.find(p => !readingReason(p, props.delivery, props.telemetryError)) ?? starters.value[0]?.point ?? props.points[0]
  dialog.value = { action, draft: rule ? configuration(rule) : newStationDraft(point) }
  conflict.value = false
  formError.value = feedback.value = ''
}

async function submit(change: StationMutation) {
  if (!canManage.value || busy.value || (conflict.value && dialog.value)) return
  const current = ++revision
  loading.value = false
  busy.value = true
  feedback.value = error.value = formError.value = ''
  const previous = rules.value
  let reload = false
  try {
    const result = await requestStationRules(change)
    if (current !== revision) return
    snapshot.value = result
    if (change.action === 'save') {
      const saved = change.rule
      const id = saved.id ?? result.rules.find(r => !previous.some(old => old.id === r.id) &&
        r.name === saved.name && r.pointId === saved.pointId)?.id
      updateRouteQuery({ rule: id ?? null })
      feedback.value = saved.enabled ? '站端规则已启用。' : '规则已保存，当前停用。'
    } else {
      if (change.action === 'delete') {
        currentOnly.value = false
        updateRouteQuery({ rule: null })
      }
      feedback.value = change.action === 'delete' ? '站端规则已删除。' : '已强制停用，告警已人工结束。'
    }
    dialog.value = undefined
  } catch (err) {
    if (current !== revision) return
    const status = err instanceof StationError ? err.status : 0
    reload = status === 0 || status >= 500 || [401, 403, 404, 409].includes(status)
    const message = status === 409 && change.action === 'save' && !change.rule.id && err instanceof StationError ? err.message
      : status === 409 ? '规则已变化，请核对最新状态后重新操作。'
      : status === 0 || status >= 500 ? '操作结果未确认，请核对站端记录后再试。'
      : err instanceof StationError ? err.message : '站端操作失败。'
    if (dialog.value) {
      formError.value = message
      conflict.value = reload
    } else feedback.value = message
  } finally {
    if (current === revision) {
      busy.value = false
      if (reload) void load()
    }
  }
}
</script>

<template>
  <section class="station-rules" aria-label="站端值守">
    <p v-if="unavailable" class="automation-info">{{ unavailable }}</p>
    <template v-else>
      <div class="station-toolbar">
        <span v-if="snapshot"><template v-if="mode !== 'simulation'">{{ sourceLabel(delivery, source) }} · </template>{{ rules.length }} / 100 条{{ canManage ? '' : ' · 只读' }}</span>
        <span v-else>{{ loading ? '正在读取站端规则…' : '站端规则不可用' }}</span>
        <div class="automation-buttons">
          <button type="button" class="button outline" :disabled="busy || loading" @click="load"><RefreshCw :size="14" />刷新</button>
          <button v-if="canManage" type="button" class="button primary" :disabled="busy || !!error || rules.length >= 100 || !points.length" @click="open('save')">
            <Plus :size="15" />新建站端规则
          </button>
        </div>
      </div>
      <p v-if="error || feedback" class="automation-info" :class="{ failed: error }" :role="error ? 'alert' : 'status'">
        {{ error || feedback }}{{ error && snapshot ? ' 以下为上次读取结果。' : '' }}
      </p>
      <template v-if="snapshot">
        <p v-if="selectedId && !selected" class="automation-info" role="status">该规则已删除或当前账号不可见。</p>
        <div v-if="rules.length" class="station-columns" :class="{ 'station-no-detail': !selected }">
          <section class="business-surface station-list" aria-label="站端规则列表">
            <div class="station-row station-head"><span>规则 / 测点</span><span>触发 / 恢复</span><span>采样值</span><span>状态</span></div>
            <button v-for="rule in rules" :key="rule.id" class="station-row" type="button" :data-station-rule="rule.id"
              :aria-current="rule.id === selected?.id ? 'true' : undefined" @click="select(rule)">
              <span><strong>{{ rule.name }}</strong><small>{{ rule.conditions ? groupLabel(rule) : pointName(rule.pointId) }}</small></span>
              <span>{{ rule.conditions ? pointName(rule.pointId) : limits(rule) }}<small>{{ rule.holdSeconds ? '保持 ' + rule.holdSeconds + ' 秒' : '即时触发' }}</small></span>
              <span>{{ reading(rule.value, rule.pointId) }}<small v-if="rule.sampleTime">{{ siteDateTime(rule.sampleTime, true).slice(11) }}</small></span>
              <span :data-rule-state="rule.state">{{ stationStates[rule.state] }}</span>
            </button>
          </section>
          <section v-if="selected" ref="detail" class="business-surface station-detail" aria-label="规则详情">
            <header class="automation-panel-heading">
              <h2>{{ selected.name }}</h2>
              <b :data-rule-state="selected.state">{{ stationStates[selected.state] }}</b>
            </header>
            <StationRuleReadings v-if="selected.conditions" :rule="selected" :primary="selected.pointId"
              :points="points" :derived="snapshot.derived" :readings="selected.readings" />
            <dl>
              <template v-if="!selected.conditions">
                <dt>测点</dt><dd>{{ pointName(selected.pointId) }}<small>{{ selected.pointId }}</small></dd>
                <dt>触发 / 恢复</dt><dd>{{ limits(selected, pointsById.get(selected.pointId)?.unit) }}</dd>
              </template>
              <dt v-if="!selected.conditions || (selected.enabled && !selected.sampleTime)">站端采样</dt>
              <dd v-if="!selected.conditions || (selected.enabled && !selected.sampleTime)">
                <strong>{{ reading(selected.value, selected.pointId) }}</strong>
                <small v-if="selected.sampleTime">{{ siteDateTime(selected.sampleTime, true) }}</small>
                <small v-else-if="selected.enabled">{{ sampleIssue(selected) }}{{ selected.state === 'active' ? ' · 告警未恢复' : '' }}</small>
              </dd>
              <dt>连续保持</dt><dd>{{ selected.holdSeconds ? selected.holdSeconds + ' 秒' : '无需保持' }} · {{ alarmLevelNames[selected.level] }}</dd>
              <template v-if="selected.since">
                <dt>{{ selected.state === 'pending' ? '开始保持' : '告警开始' }}</dt><dd>{{ siteDateTime(selected.since, true) }}</dd>
              </template>
              <dt>最后修改</dt><dd>{{ selected.updatedBy }} · v{{ selected.version }}<small>{{ siteDateTime(selected.updatedAt, true) }}</small></dd>
            </dl>
            <div v-if="canManage || selected.alarmId" class="automation-buttons">
              <a v-if="selected.alarmId && canOpen('alarms')" class="button outline" :href="routeHref('alarms', { alarm: selected.alarmId })">查看告警</a>
              <template v-if="canManage">
                <button v-if="selected.state === 'active'" class="button outline automation-delete" type="button" :disabled="busy || !!error" @click="open('disable', selected)">强制停用</button>
                <template v-else>
                  <button class="button outline" type="button" :disabled="busy || !!error" @click="submit({ action: 'save', rule: { ...configuration(selected), enabled: !selected.enabled } })">{{ selected.enabled ? '停用' : '启用' }}</button>
                  <button class="button outline" type="button" :disabled="busy || !!error" @click="open('save', selected)"><Pencil :size="14" />编辑</button>
                  <button class="button outline automation-delete" type="button" :disabled="busy || !!error" @click="open('delete', selected)"><Trash2 :size="14" />删除</button>
                </template>
              </template>
            </div>
          </section>
          <StationRuleTrend v-if="selected && rules.length <= 3 && delivery" :rule="selected"
            :point="pointsById.get(selected.pointId)" :count="rules.length" />
        </div>
        <section v-else-if="canManage && starters.length" class="business-surface station-starters" aria-label="从测点新建">
          <header class="automation-panel-heading"><h2>从测点新建</h2><span>新建时可套用预设</span></header>
          <div class="station-starter station-head"><span>设备 / 测点</span><span>采样值</span><span>采样时间</span><span>操作</span></div>
          <div v-for="{ point, reason } in starters" :key="point.id" class="station-starter" :data-starter-point="point.id">
            <span>{{ pointName(point.id) }}<small>{{ point.id }}</small></span>
            <strong>{{ reason ? '—' : reading(point.value, point.id) }}</strong>
            <span>{{ reason ? reasonLabel(reason) : siteDateTime(point.time, true) }}</span>
            <div class="automation-buttons"><button class="button outline" type="button"
              :disabled="busy || !!error" :aria-label="'按 ' + point.id + ' 新建规则'" @click="open('save', undefined, point)">
              <Plus :size="14" />新建规则
            </button></div>
          </div>
        </section>
        <p v-else class="business-surface automation-empty">{{ canManage ? '暂无可选测点' : '暂无站端规则' }}</p>
        <section v-if="rules.length || snapshot.events.length" class="business-surface station-events" aria-label="站端事件">
          <header class="automation-panel-heading">
            <h2>值守事件 <span>最近 {{ snapshot.events.length }} 条</span></h2>
            <label v-if="selected || selectedId" class="automation-choice"><input v-model="currentOnly" type="checkbox" />仅当前规则</label>
          </header>
          <div v-if="events.length" class="station-event-list">
            <div class="station-event station-head"><span>事件 / 时间</span><span>规则 / 版本</span><span>采样 / 触发与恢复</span><span>通知分配 / 操作人</span></div>
            <div v-for="event in events" :key="event.id" class="station-event" :data-station-event="event.kind">
              <span>
                <a v-if="event.alarmId && canOpen('alarms')" :href="routeHref('alarms', { alarm: event.alarmId })">{{ event.kind === 'disabled' ? '人工结束' : eventKinds[event.kind] }}</a>
                <strong v-else>{{ eventKinds[event.kind] }}</strong>
                <small>{{ siteDateTime(event.time, true) }}</small>
              </span>
              <span>{{ event.ruleName }} · v{{ event.version }}<small>{{ event.pointId }} · {{ alarmLevelNames[event.level] }}</small></span>
              <span>{{ reading(event.value, event.pointId) }}<small>{{ event.conditions ? groupLabel(event) : limits(event) }} · {{ event.holdSeconds }} 秒</small>
                <small v-for="extra in event.conditions" :key="extra.pointId" :title="extra.pointId">{{ eventCondition(event, extra) }}</small>
              </span>
              <span v-if="event.dispatch" :data-dispatch="event.dispatch.status">
                {{ dispatchSummary(event.dispatch) }}
                <small v-if="event.dispatch.assigned">{{ dispatchChannels(event.dispatch) }}</small>
                <small v-if="event.dispatch.processedAt">{{ siteDateTime(event.dispatch.processedAt, true) }}{{ event.dispatch.revision == null ? '' : ' · 策略 v' + event.dispatch.revision }}</small>
                <details v-if="event.dispatch.preview" class="notice-preview">
                  <summary>通知预览{{ event.dispatch.preview.revision ? ' · v' + event.dispatch.preview.revision : '' }}</summary>
                  <strong>短信</strong>{{ event.dispatch.preview.sms }}
                  <strong>邮件 · {{ event.dispatch.preview.subject }}</strong>{{ event.dispatch.preview.email }}
                </details>
              </span>
              <span v-else-if="event.kind === 'trigger' || event.kind === 'recovery'">暂无分配记录</span>
              <span v-else>{{ event.actor }}<small v-if="event.reason">{{ event.reason }}</small></span>
            </div>
          </div>
          <p v-else class="automation-empty">{{ currentOnly && selected ? '最近事件中没有当前规则的记录' : '暂无值守事件' }}</p>
        </section>
      </template>
      <StationRuleDialog v-if="dialog && canManage" v-bind="dialog" :points="points" :delivery="delivery" :derived="snapshot?.derived"
        :telemetry-error="telemetryError" :busy="busy" :error="formError" :conflict="conflict" @submit="submit" @close="dialog = undefined" />
    </template>
  </section>
</template>

<style scoped>
.notice-preview { white-space: pre-line; overflow-wrap: anywhere; margin-top: 4px; }
.notice-preview summary { cursor: pointer; color: var(--accent, #63b9ff); }
.notice-preview strong { display: block; margin-top: 6px; }
</style>
