<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import OpsDialog from './OpsDialog.vue'
import { carbonRate, demoElectricalActivity, emissionKinds, type CarbonEditorMode, type CarbonPlan, type EmissionActivity, type EmissionKind } from './carbonAnalysis'
import { DAY, siteDate } from './energyCalendar'

const props = defineProps<{ mode: CarbonEditorMode
  id?: string; sourceId?: string; period?: string; plan: CarbonPlan; year: number; demo: boolean; storageError?: string }>()
const emit = defineEmits<{ close: []; save: [plan: CarbonPlan, feedback: string] }>()
const source = props.plan.sources.find(row => row.id === props.id)
const factor = props.plan.factors.find(row => row.id === props.id)
const activity = props.plan.activities.find(row => row.id === props.id)
const name = ref(source?.name ?? factor?.name ?? '')
const unit = ref(factor?.unit ?? '')
const kgPerUnit = ref<number | ''>(factor?.kgPerUnit ?? '')
const factorReference = ref(factor?.reference ?? '')
const factorYear = ref<number | ''>(factor?.year ?? props.year)
const chosenKind = ref<EmissionKind>(source?.kind ?? 'electricity')
const chosenFactor = ref(source?.factorId ?? props.plan.factors[0]?.id ?? '')
const chosenSource = ref(activity?.sourceId ?? props.sourceId ?? props.plan.sources[0]?.id ?? '')
const quantity = ref<number | ''>(activity?.quantity ?? '')
const month = ref(activity?.month ?? props.period ?? `${props.year}-${siteDate(Date.now()).slice(5, 7)}`)
const reference = ref(activity?.reference ?? '')
const method = ref<EmissionActivity['method']>(activity?.method ?? 'manual')
const useCurrentFactor = ref(false)
const budget = ref<number | ''>(props.plan.budgets[props.year] ?? '')
const error = ref('')
const pending = ref(false)
const importDay = ref(siteDate(Date.now() - DAY))
let importRequest: AbortController | undefined

const deleteMode = props.mode.startsWith('delete-')
const heading = ({
  activity: activity ? '更正活动量' : '新增活动量', source: source ? '编辑排放源' : '新增排放源',
  factor: factor ? '编辑排放因子' : '新增排放因子', budget: '设置年度预算', 'delete-activity': '移除活动量',
  'delete-source': '移除排放源', 'delete-factor': '移除排放因子', 'delete-budget': '移除年度预算',
})[props.mode]
const activeSource = computed(() => props.plan.sources.find(row => row.id === chosenSource.value))
const currentFactor = computed(() => props.plan.factors.find(row => row.id === activeSource.value?.factorId))
const retainsSnapshot = computed(() => activity && activity.sourceId === chosenSource.value && !useCurrentFactor.value)
const calculationFactor = computed(() => retainsSnapshot.value && activity ? activity.factor : currentFactor.value)
const showMeter = computed(() => props.demo && activeSource.value?.kind === 'electricity' && calculationFactor.value?.unit.toLowerCase() === 'kwh')
const removalName = ({
  'delete-activity': activity && activity.month + ' · ' + activity.sourceName,
  'delete-source': source?.name, 'delete-factor': factor?.name,
  'delete-budget': props.year + ' 年年度预算',
} as Record<string, string | undefined>)[props.mode]
const blocked = computed(() => {
  if (props.mode === 'delete-source' && props.plan.projects.some(row => row.sourceId === props.id)) return '此排放源仍有关联减碳项目，请先调整项目。'
  if (props.mode === 'delete-source' && props.plan.reviews.some(row => row.sourceId === props.id)) return '此排放源已有核查记录，请保留核查依据。'
  if (props.mode === 'delete-source' && props.plan.activities.some(row => row.sourceId === props.id)) return '此排放源仍有关联活动量，请先更正或移除相应活动量。'
  if (props.mode === 'delete-factor' && props.plan.sources.some(row => row.factorId === props.id)) return '此因子正在被排放源使用，请先为相关排放源选择其他因子。'
  return ''
})

watch(() => calculationFactor.value?.unit, (next, previous) => {
  if (next && previous && next !== previous) {
    quantity.value = ''
    method.value = 'manual'
  }
})

function replace<T extends { id: string }>(rows: T[], value: T) {
  return rows.some(row => row.id === value.id) ? rows.map(row => row.id === value.id ? value : row) : [...rows, value]
}

function manualQuantity() {
  if (method.value === 'demo-meter' || method.value === 'sample') reference.value = ''
  method.value = 'manual'
}

function submit() {
  error.value = ''
  const plan = props.plan
  if (deleteMode) {
    if (blocked.value) return
    if (props.mode === 'delete-budget') {
      const budgets = { ...plan.budgets }
      delete budgets[props.year]
      emit('save', { ...plan, budgets }, '年度预算已移除。')
    } else {
      const key = props.mode === 'delete-activity' ? 'activities' : props.mode === 'delete-source' ? 'sources' : 'factors'
      emit('save', { ...plan, [key]: plan[key].filter(row => row.id !== props.id) }, '记录已移除。')
    }
    return
  }
  if (props.mode === 'budget') {
    if (typeof budget.value !== 'number' || !Number.isFinite(budget.value) || budget.value <= 0 || budget.value > 1e9) {
      error.value = '请填写大于 0 的年度预算。'
      return
    }
    emit('save', { ...plan, budgets: { ...plan.budgets, [props.year]: budget.value } }, '年度预算已更新。')
    return
  }
  const id = props.id ?? crypto.randomUUID()
  if (props.mode === 'factor') {
    if (!name.value.trim() || !unit.value.trim() || !factorReference.value.trim() ||
      typeof factorYear.value !== 'number' || !Number.isInteger(factorYear.value) || factorYear.value < 1900 || factorYear.value > 2100 ||
      typeof kgPerUnit.value !== 'number' || !Number.isFinite(kgPerUnit.value) || kgPerUnit.value < 0 || kgPerUnit.value > 1e6) {
      error.value = '请填写因子名称、活动单位、非负系数、出处和有效年份。'
      return
    }
    if (plan.factors.some(row => row.id !== id && row.name === name.value.trim() && row.year === factorYear.value && row.unit === unit.value.trim())) {
      error.value = '同一年度和活动单位下已有同名因子。'
      return
    }
    const factors = replace(plan.factors, { id, name: name.value.trim(), unit: unit.value.trim(),
      reference: factorReference.value.trim(), kgPerUnit: kgPerUnit.value, year: factorYear.value })
    emit('save', { ...plan, factors }, '因子已保存。已录入的活动量保留原有因子版本。')
    return
  }
  if (props.mode === 'source') {
    const picked = plan.factors.find(row => row.id === chosenFactor.value)
    if (!name.value.trim() || !picked) { error.value = '请填写排放源名称并选择排放因子。'; return }
    if (plan.sources.some(row => row.id !== id && row.name === name.value.trim())) { error.value = '已有同名排放源。'; return }
    const sources = replace(plan.sources, { id, name: name.value.trim(), kind: chosenKind.value, factorId: picked.id })
    emit('save', { ...plan, sources }, '排放源已保存。')
    return
  }
  const chosen = activeSource.value
  const coefficient = calculationFactor.value
  if (!chosen || !coefficient || !/^(?:19\d{2}|20\d{2}|2100)-(?:0[1-9]|1[0-2])$/.test(month.value) ||
    typeof quantity.value !== 'number' || !Number.isFinite(quantity.value) || quantity.value < 0 || quantity.value > 1e12 ||
    !reference.value.trim()) {
    error.value = '请填写排放源、有效月份、非负活动量和数据出处。'
    return
  }
  if (month.value > siteDate(Date.now()).slice(0, 7)) { error.value = '不能提前填报未来月份的活动量。'; return }
  if (method.value === 'demo-meter' && !reference.value.includes(month.value + '-')) {
    error.value = '用电月份与出处不符，请重新引用数据。'
    return
  }
  if (plan.activities.some(row => row.id !== id && row.sourceId === chosen.id && row.month === month.value)) {
    error.value = '这个排放源本月已有活动量，可在明细中更正现有记录。'
    return
  }
  const saved: EmissionActivity = { id, sourceId: chosen.id, month: month.value, quantity: quantity.value, reference: reference.value.trim(),
    sourceName: retainsSnapshot.value && activity ? activity.sourceName : chosen.name,
    kind: retainsSnapshot.value && activity ? activity.kind : chosen.kind, factor: { ...coefficient }, method: method.value }
  emit('save', { ...plan, activities: replace(plan.activities, saved) }, '活动量已保存，测算结果已更新。')
}

async function importMeter() {
  if (!showMeter.value || pending.value) return
  const controller = new AbortController()
  importRequest = controller
  pending.value = true
  error.value = ''
  const day = importDay.value
  const sourceId = chosenSource.value
  const factorId = calculationFactor.value?.id
  try {
    const value = await demoElectricalActivity(day, controller.signal)
    if (controller.signal.aborted) return
    if (!showMeter.value || day !== importDay.value || sourceId !== chosenSource.value || factorId !== calculationFactor.value?.id) return
    quantity.value = value
    month.value = day.slice(0, 7)
    reference.value = `用能分析 · 主进线用电 ${day}（单日）`
    method.value = 'demo-meter'
  } catch (cause) {
    if (!controller.signal.aborted) error.value = cause instanceof Error ? cause.message : '主进线用电数据暂不可用。'
  } finally { pending.value = false }
}
onBeforeUnmount(() => importRequest?.abort())
</script>

<template>
  <OpsDialog :title="heading" v-slot="{ close: dismissDialog }" @close="emit('close')">
    <form class="ops-form carbon-editor" @submit.prevent="submit">
      <template v-if="deleteMode">
        <p class="ops-full">{{ removalName }}</p>
        <p v-if="blocked" class="ops-full ops-error" role="alert">{{ blocked }}</p>
      </template>
      <template v-else-if="mode === 'factor'">
        <label class="ops-field"><span>因子名称</span><input v-model="name" maxlength="80" required /></label>
        <label class="ops-field"><span>活动单位</span><input v-model="unit" placeholder="kWh、m³ 或 kg" maxlength="20" required /></label>
        <label class="ops-field"><span>排放因子（kgCO₂e / 活动单位）</span><input v-model.number="kgPerUnit" type="number" min="0" max="1000000" step="any" required /></label>
        <label class="ops-field"><span>因子年份</span><input v-model.number="factorYear" type="number" min="1900" max="2100" step="1" required /></label>
        <label class="ops-field ops-full"><span>因子出处</span><input v-model="factorReference" maxlength="200" placeholder="发布单位、文件、版本或自定义测算假设" required /></label>
      </template>
      <template v-else-if="mode === 'source'">
        <label class="ops-field"><span>排放源名称</span><input v-model="name" maxlength="80" required /></label>
        <label class="ops-field"><span>排放类型</span><select v-model="chosenKind">
          <option v-for="(label, value) in emissionKinds" :key="value" :value="value">{{ label }}</option>
        </select></label>
        <label class="ops-field ops-full"><span>适用因子</span><select v-model="chosenFactor" required>
          <option v-for="entry in plan.factors" :key="entry.id" :value="entry.id">{{ entry.name }} · {{ entry.year }} · {{ carbonRate(entry.kgPerUnit) }} kgCO₂e/{{ entry.unit }}</option>
        </select></label>
      </template>
      <template v-else-if="mode === 'budget'">
        <label class="ops-field ops-full"><span>{{ year }} 年排放预算（tCO₂e）</span>
          <input v-model.number="budget" type="number" min="0.001" max="1000000000" step="any" required />
        </label>
      </template>
      <template v-else>
        <label class="ops-field"><span>排放源</span><select v-model="chosenSource" required>
          <option v-for="entry in plan.sources" :key="entry.id" :value="entry.id">{{ entry.name }}</option>
        </select></label>
        <label class="ops-field"><span>所属月份</span><input v-model="month" type="month" min="1900-01" max="2100-12" required /></label>
        <label class="ops-field"><span>活动量<span v-if="calculationFactor">（{{ calculationFactor.unit }}）</span></span>
          <input v-model.number="quantity" type="number" min="0" max="1000000000000" step="any" required @input="manualQuantity" />
        </label>
        <label class="ops-field"><span>活动数据出处</span><input v-model="reference" maxlength="200" :readonly="method === 'demo-meter'" placeholder="表计读数、账单或台账记录" required /></label>
        <p v-if="method === 'demo-meter'" class="ops-full carbon-editor-note">单日用电仅计入已填报量。请用整月活动量及对应出处替换后再核查。</p>
        <p v-if="calculationFactor" class="ops-full carbon-editor-note">{{ calculationFactor.name }} · {{ calculationFactor.year }}
          · {{ carbonRate(calculationFactor.kgPerUnit) }} kgCO₂e/{{ calculationFactor.unit }} · {{ calculationFactor.reference }}</p>
        <label v-if="activity && activity.sourceId === chosenSource" class="ops-full carbon-editor-option">
          <input v-model="useCurrentFactor" type="checkbox" />使用排放源当前名称、分类及因子，重算此活动量
        </label>
        <div v-if="showMeter" class="ops-full carbon-editor-meter">
          <label>用电日期 <input v-model="importDay" type="date" :max="siteDate(Date.now() - DAY)" /></label>
          <button class="button outline" type="button" :disabled="pending" @click="importMeter">{{ pending ? '正在读取…' : '引用单日用电' }}</button>
        </div>
      </template>
      <p v-if="error || storageError" class="ops-full ops-error" role="alert">{{ error || storageError }}</p>
      <div class="ops-form-actions ops-full">
        <button type="button" class="ops-button" @click="dismissDialog">取消</button>
        <button v-if="!blocked" type="submit" class="ops-button ops-primary" :disabled="pending">{{ deleteMode ? '确认移除' : '保存' }}</button>
      </div>
    </form>
  </OpsDialog>
</template>
