<script setup lang="ts">
import { computed, ref } from 'vue'
import OpsDialog from './OpsDialog.vue'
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
  delivery?: Delivery
  telemetryError: boolean
  busy: boolean
  conflict: boolean
  error: string
}>()
const emit = defineEmits<{ close: []; submit: [change: StationMutation] }>()
const form = ref({ ...props.draft })
const reason = ref('')
const issue = ref('')
const point = computed(() => props.points.find(p => p.id === form.value.pointId))
const pointIssue = computed(() => point.value && readingReason(point.value, props.delivery, props.telemetryError))
const sample = computed(() => !pointIssue.value && isLivePoint(point.value) ? point.value : null)
const title = computed(() => props.action === 'disable' ? '强制停用站端规则' : props.action === 'delete' ? '删除站端规则'
  : form.value.id ? '编辑站端规则' : '新建站端规则')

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
  <OpsDialog :title="title" :subtitle="action === 'save' ? undefined : form.name" :busy="busy" @close="emit('close')">
    <form class="ops-form automation-form station-rule-form" @submit.prevent="submit">
      <template v-if="action === 'save'">
        <label class="ops-field"><span>规则名称</span><input v-model="form.name" required maxlength="60" /></label>
        <label class="ops-field"><span>告警级别</span>
          <select v-model.number="form.level" aria-label="告警级别">
            <option v-for="(label, level) in alarmLevelNames" :key="level" :value="level">{{ label }}</option>
          </select>
        </label>
        <label class="ops-field ops-full"><span>值守测点</span>
          <select v-model="form.pointId" aria-label="值守测点" required>
            <option value="" disabled>请选择测点</option>
            <option v-if="form.pointId && !point" :value="form.pointId">{{ form.pointId }} · 暂无数据</option>
            <option v-for="p in points" :key="p.id" :value="p.id">{{ p.device }} · {{ highlightName(p) }} · {{ p.id }}</option>
          </select>
        </label>
        <div class="station-example ops-full">
          <span v-if="sample">采样 {{ sample.value }} {{ sample.unit }} · {{ siteDateTime(sample.time, true) }}</span>
          <span v-else>{{ pointIssue ? reasonLabel(pointIssue) : '暂无有效采样' }}</span>
          <button v-if="!form.id" class="ops-button" type="button" :disabled="!sample" @click="example">填入示例</button>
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
        <label class="automation-choice ops-full"><input v-model="form.enabled" type="checkbox" />保存后启用</label>
      </template>
      <template v-else-if="action === 'disable'">
        <p class="ops-error ops-full">强制停用会人工结束当前告警，并记录操作原因。</p>
        <label class="ops-field ops-full"><span>停用原因</span><textarea v-model="reason" required rows="3" maxlength="120"></textarea></label>
      </template>
      <p v-else class="automation-dialog-copy ops-full">删除后停止值守，保留已有事件记录。</p>
      <p v-if="issue || error" class="ops-error ops-full" role="alert">{{ issue || error }}</p>
      <div class="ops-form-actions ops-full">
        <button type="button" class="ops-button" :disabled="busy" @click="emit('close')">{{ conflict ? '关闭' : '取消' }}</button>
        <button type="submit" class="ops-button" :class="action === 'save' ? 'ops-primary' : 'automation-delete'" :disabled="busy || conflict">
          {{ action === 'save' ? '保存规则' : action === 'delete' ? '确认删除' : '确认强制停用' }}
        </button>
      </div>
    </form>
  </OpsDialog>
</template>
