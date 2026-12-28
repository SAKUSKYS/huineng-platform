<script setup lang="ts">
import { computed, ref } from 'vue'
import { Plus, X } from 'lucide-vue-next'
import OpsDialog from './OpsDialog.vue'
import StationRuleFlow from './StationRuleFlow.vue'
import { alarmLevelNames } from './alarmLevels'
import { siteDateTime } from './energyCalendar'
import type { Delivery, Point } from './model'
import { highlightName } from './pointDisplay'
import { isLivePoint, readingReason, reasonLabel } from './readingEvidence'
import { validateDraft, type StationDraft, type StationMutation } from './stationRules'

const props = defineProps<{
  action: 'save' | 'disable' | 'delete'
  draft: StationDraft
  points: Point[]
  derived?: import('./stationRules').DerivedInput[]
  delivery?: Delivery
  telemetryError: boolean
  busy: boolean
  conflict: boolean
  error: string
}>()
const emit = defineEmits<{ close: []; submit: [change: StationMutation] }>()
const form = ref({ ...props.draft, conditions: props.draft.conditions?.map(c => ({...c})) })
const fields = ref<HTMLFormElement>()
const reason = ref('')
const issue = ref('')
const point = computed(() => props.points.find(p => p.id === form.value.pointId))
const byId = computed(() => new Map(props.points.map(p => [p.id, p])))
const derivedById = computed(() => new Map(props.derived?.map(p => [p.pointId,p])))
const count = computed(() => 1 + (form.value.conditions?.length ?? 0))
const pointIssue = computed(() => point.value && readingReason(point.value, props.delivery, props.telemetryError))
const sample = computed(() => !pointIssue.value && isLivePoint(point.value) ? point.value : null)
const title = computed(() => props.action === 'disable' ? '强制停用站端规则' : props.action === 'delete' ? '删除站端规则'
  : form.value.id ? '编辑站端规则' : '新建站端规则')

function moveCondition(from:number, to:number) {
  if (from < 0 || from >= count.value || to < 0 || to >= count.value || from === to) return
  const { pointId, operator, threshold, recovery, conditions } = form.value
  const nodes = [{pointId,operator,threshold,recovery}, ...conditions ?? []]
  nodes.splice(to,0,nodes.splice(from,1)[0])
  if (derivedById.value.has(nodes[0].pointId)) {
    issue.value = '主测点需选用设备测点，虚拟测点仅可作附加条件。'
    return
  }
  Object.assign(form.value,nodes[0],{conditions:nodes.slice(1)})
  issue.value = ''
}

function edit(index:number) {
  const label = index ? '条件 ' + (index+1) + ' 触发值' : '触发阈值'
  fields.value?.querySelector<HTMLInputElement>('input[aria-label="'+label+'"]')?.focus()
}

function addCondition() {
  if (count.value >= 4) return
  form.value.logic ??= 'all'
  form.value.conditions ??= []
  form.value.conditions.push({ pointId: '', operator: 'gt', threshold: '', recovery: '' })
  issue.value = ''
}

function secondaryReading(id: string) {
  if (derivedById.value.has(id)) return '虚拟测点 · 仅同时标输入'
  const p = byId.value.get(id)
  if (!p) return '—'
  const unavailable = readingReason(p, props.delivery, props.telemetryError)
  if (unavailable) return reasonLabel(unavailable)
  return isLivePoint(p) ? p.value + ' ' + p.unit : '—'
}

function example() {
  const p = sample.value
  if (!p) return
  const step = Math.abs(p.value) * .1 || 1
  const above = form.value.operator === 'gt'
  form.value.threshold = Number((p.value + (above ? step : -step)).toPrecision(8))
  form.value.recovery = p.value
  form.value.holdSeconds = 30
  if (!form.value.name.trim()) form.value.name = (p.device + ' · ' + highlightName(p) + (above ? '上限' : '下限')).slice(0, 60)
  form.value.enabled = false
  issue.value = ''
}

function submit() {
  if (props.busy || props.conflict) return
  issue.value = ''
  if (props.action === 'save') {
    const rule = validateDraft(form.value)
    if (typeof rule === 'string') issue.value = rule
    else emit('submit', { action: 'save', rule })
    return
  }
  const { id, version } = form.value
  if (!id) return
  if (props.action === 'delete') emit('submit', { action: 'delete', id, version })
  else if (!reason.value.trim()) issue.value = '请填写强制停用原因。'
  else emit('submit', { action: 'disable', id, version, reason: reason.value.trim() })
}
</script>

<template>
  <OpsDialog :title="title" :subtitle="action === 'save' ? undefined : form.name" :busy="busy" v-slot="{ close: dismissDialog }" @close="emit('close')">
    <form ref="fields" class="ops-form automation-form station-rule-form" @submit.prevent="submit">
      <template v-if="action === 'save'">
        <label class="ops-field"><span>规则名称</span><input v-model="form.name" required maxlength="60" /></label>
        <label class="ops-field"><span>告警级别</span>
          <select v-model.number="form.level" aria-label="告警级别">
            <option v-for="(label, level) in alarmLevelNames" :key="level" :value="level">{{ label }}</option>
          </select>
        </label>
        <StationRuleFlow :draft="form" :points="byId" :derived="derivedById" @reorder="moveCondition" @edit="edit"
          @toggle="form.logic = form.logic === 'any' ? 'all' : 'any'" />
        <div v-if="count > 1" class="ops-full station-combination">
          <div class="business-segments" role="group" aria-label="组合逻辑">
            <button type="button" :aria-pressed="form.logic === 'all'" @click="form.logic = 'all'">全部满足</button>
            <button type="button" :aria-pressed="form.logic === 'any'" @click="form.logic = 'any'">任一满足</button>
          </div>
          <span>{{ form.logic === 'any' ? '全部恢复后结束' : '任一恢复后结束' }} · 缺测暂停判断</span>
        </div>
        <label class="ops-field ops-full"><span>{{ count > 1 ? '条件 1 · 主测点（事件定位与留档）' : '值守测点' }}</span>
          <select v-model="form.pointId" aria-label="值守测点" required>
            <option value="" disabled>请选择测点</option>
            <option v-if="form.pointId && !point" :value="form.pointId">{{ form.pointId }} · 暂无数据</option>
            <option v-for="p in points" :key="p.id" :value="p.id">{{ p.device }} · {{ highlightName(p) }} · {{ p.id }}</option>
          </select>
        </label>
        <div class="station-example ops-full">
          <span v-if="sample">采样 {{ sample.value }} {{ sample.unit }} · {{ siteDateTime(sample.time, true) }}</span>
          <span v-else>{{ pointIssue ? reasonLabel(pointIssue) : '暂无有效采样' }}</span>
          <button v-if="!form.id" class="ops-button" type="button" :disabled="!sample" @click="example">套用预设</button>
        </div>
        <label class="ops-field"><span>触发方向</span>
          <select v-model="form.operator" aria-label="触发方向"><option value="gt">上限 · 大于</option><option value="lt">下限 · 小于</option></select>
        </label>
        <label class="ops-field"><span>连续保持（秒）</span><input v-model.number="form.holdSeconds" type="number" min="0" max="3600" step="1" required /></label>
        <label class="ops-field"><span>触发阈值 {{ form.operator === 'gt' ? '>' : '<' }} {{ point?.unit }}</span>
          <input v-model.number="form.threshold" aria-label="触发阈值" type="number" required step="any" min="-1000000000" max="1000000000" />
        </label>
        <label class="ops-field"><span>恢复阈值 {{ form.operator === 'gt' ? '≤' : '≥' }} {{ point?.unit }}</span>
          <input v-model.number="form.recovery" aria-label="恢复阈值" type="number" required step="any" min="-1000000000" max="1000000000" />
        </label>
        <section v-for="(condition, index) in form.conditions" :key="index"
          class="ops-full station-extra" :aria-label="'条件 ' + (index + 2)">
          <div class="station-extra-head">
            <b>条件 {{ index + 2 }}</b>
            <span v-if="condition.pointId">{{ secondaryReading(condition.pointId) }}</span>
            <button type="button" class="ops-button" :aria-label="'移除条件 ' + (index + 2)"
              @click="form.conditions?.splice(index, 1); issue = ''"><X :size="14" />移除</button>
          </div>
          <label class="ops-field station-input-point"><span>关联测点</span>
            <select v-model="condition.pointId" :aria-label="'条件 ' + (index + 2) + ' 测点'" required>
              <option value="" disabled>请选择测点</option>
              <option v-if="condition.pointId && !byId.has(condition.pointId) && !derivedById.has(condition.pointId)" :value="condition.pointId">{{ condition.pointId }} · 暂无数据</option>
              <option v-for="p in derived" :key="p.pointId" :value="p.pointId">虚拟 · {{ p.name }} · {{ p.unit }} · v{{ p.pointId.split('@')[1] }}</option>
              <option v-for="p in points" :key="p.id" :value="p.id">{{ p.device }} · {{ highlightName(p) }} · {{ p.id }}</option>
            </select>
          </label>
          <label class="ops-field"><span>方向</span>
            <select v-model="condition.operator" :aria-label="'条件 ' + (index + 2) + ' 方向'">
              <option value="gt">上限</option><option value="lt">下限</option>
            </select>
          </label>
          <label class="ops-field"><span>触发 {{ condition.operator === 'gt' ? '>' : '<' }} {{ byId.get(condition.pointId)?.unit ?? derivedById.get(condition.pointId)?.unit }}</span>
            <input v-model.number="condition.threshold" type="number" :aria-label="'条件 ' + (index + 2) + ' 触发值'"
              required step="any" min="-1000000000" max="1000000000" />
          </label>
          <label class="ops-field"><span>恢复 {{ condition.operator === 'gt' ? '≤' : '≥' }} {{ byId.get(condition.pointId)?.unit ?? derivedById.get(condition.pointId)?.unit }}</span>
            <input v-model.number="condition.recovery" type="number" :aria-label="'条件 ' + (index + 2) + ' 恢复值'"
              required step="any" min="-1000000000" max="1000000000" />
          </label>
        </section>
        <div class="ops-full station-combination">
          <button type="button" class="ops-button" :disabled="count >= Math.min(4, points.length+derivedById.size)"
            @click="addCondition"><Plus :size="14" />添加条件</button>
          <label class="automation-choice"><input v-model="form.enabled" type="checkbox" />保存后启用</label>
        </div>
      </template>
      <template v-else-if="action === 'disable'">
        <p class="ops-error ops-full">强制停用会人工结束当前告警，并记录操作原因。</p>
        <label class="ops-field ops-full"><span>停用原因</span><textarea v-model="reason" required rows="3" maxlength="120"></textarea></label>
      </template>
      <p v-else class="automation-dialog-copy ops-full">删除后停止值守，保留已有事件记录。</p>
      <p v-if="issue || error" class="ops-error ops-full" role="alert">{{ issue || error }}</p>
      <div class="ops-form-actions ops-full">
        <button type="button" class="ops-button" :disabled="busy" @click="dismissDialog">{{ conflict ? '关闭' : '取消' }}</button>
        <button type="submit" class="ops-button" :class="action === 'save' ? 'ops-primary' : 'automation-delete'" :disabled="busy || conflict">
          {{ action === 'save' ? '保存规则' : action === 'delete' ? '确认删除' : '确认强制停用' }}
        </button>
      </div>
    </form>
  </OpsDialog>
</template>
