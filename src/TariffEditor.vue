<script setup lang="ts">
import { dismissModal } from './dialogMotion'
import { computed, onMounted, ref } from 'vue'
import { Plus, X } from 'lucide-vue-next'
import { defaultPlan, tariffKinds, validateTariffPlan, type TariffPlan } from './energyCalendar'
import { bookError, chooseRule, fromStation, levels, rulePeriod, type ComparisonBook, type RateRule } from './tariffComparison'

const props = defineProps<{
  station: boolean; book: ComparisonBook; date: string; failure: string
  remote: boolean; busy: boolean; readOnly: boolean; blocked: boolean
}>()
const emit = defineEmits<{ close: []; reload: []; stationSave: [value: TariffPlan]; bookSave: [value: ComparisonBook] }>()
const dialog = ref<HTMLDialogElement>()
const copy = <T,>(value: T): T => JSON.parse(JSON.stringify(value))
const draft = ref<ComparisonBook>(copy(props.book))
const side = ref<keyof ComparisonBook>(props.station ? 'current' : 'alternative')
const rules = computed(() => draft.value[side.value])
const index = ref(0)
const rule = computed(() => rules.value[index.value])
const inherited = computed(() => !props.station && side.value === 'current' && index.value === 0)
const fixed = computed(() => props.readOnly || inherited.value)
const allowed = computed(() => props.station ? tariffKinds : levels)
const error = ref('')
const checkDate = ref(props.date)
const matched = computed(() => checkDate.value ? chooseRule(rules.value, checkDate.value) : undefined)
onMounted(() => dialog.value?.showModal())

async function dismiss() {
  if (!props.busy && await dismissModal(dialog.value)) emit('close')
}

function selectSide(key: keyof ComparisonBook) {
  side.value = key
  index.value = 0
}

function newRule() {
  const next: RateRule = { ...copy(rule.value), scope: 'date', from: checkDate.value, to: '', name: '日期规则 ' + rules.value.length }
  rules.value.push(next)
  index.value = rules.value.length - 1
}

function reset() {
  const base = fromStation(defaultPlan, '默认分时电价')
  rule.value.rates = base.rates
  rule.value.bands = base.bands
}

function save() {
  if (props.readOnly || props.busy || props.blocked) return
  error.value = ''
  if (props.station) {
    const { rates: { 峰, 平, 谷 }, bands } = rule.value
    const plan = { rates: { 峰, 平, 谷 }, bands: bands.map(({ start, end, kind }) => ({ start, end, kind })) } as TariffPlan
    error.value = validateTariffPlan(plan).error
    if (!error.value) emit('stationSave', plan)
    return
  }
  const value = copy({ current: draft.value.current.slice(1), alternative: draft.value.alternative })
  for (const candidate of [...value.current, ...value.alternative]) {
    candidate.name = candidate.name.trim()
    if (candidate.flat) {
      // Only the flat rate is active. A partial time-of-use draft must not block a flat price.
      const base = draft.value.current[0]
      if (validateTariffPlan({ rates: base.rates, bands: candidate.bands.map(b => ({ ...b, kind: '平' })) }).error)
        candidate.bands = copy(base.bands)
      for (const key of levels) if (key !== '平' && (!Number.isFinite(candidate.rates[key]) || candidate.rates[key] < 0 || candidate.rates[key] > 10000)) candidate.rates[key] = base.rates[key]
    }
    candidate.bands.sort((a, b) => a.start.localeCompare(b.start))
  }
  error.value = bookError(value)
  if (!error.value) emit('bookSave', value)
}
</script>

<template>
  <dialog ref="dialog" class="tariff-editor business-surface" aria-labelledby="rule-title" @cancel.prevent="dismiss">
    <form novalidate @submit.prevent="save">
      <header class="energy-panel-head">
        <h2 id="rule-title">{{ station ? '峰平谷基础规则' : '电价方案' }}{{ readOnly ? ' · 只读' : '' }}</h2>
        <button type="button" class="tariff-text-button" aria-label="关闭" :disabled="busy" @click="dismiss"><X :size="18" /></button>
      </header>
      <div class="editor-content" :inert="busy">
        <p v-if="station" class="hint">{{ remote ? '本人账户' : '浏览器共用基础价' }} · 储能采用站点电价时同步使用</p>
        <template v-else>
          <div class="line">
            <div class="business-segments">
              <button type="button" :aria-pressed="side === 'current'" @click="selectSide('current')">当前方案</button>
              <button type="button" :aria-pressed="side === 'alternative'" @click="selectSide('alternative')">备选方案</button>
            </div>
            <label class="energy-field">核对日期<input v-model="checkDate" type="date" /></label>
            <span v-if="matched">命中 {{ matched.name }}</span>
          </div>
          <p v-if="rules.length > 1" class="hint">指定日期优先，其次取最短区间，同长按列表顺序。区间含首尾，单边可留空。</p>
          <div class="rule-list" aria-label="规则列表">
            <button v-for="(item,i) in rules" :key="i" type="button" class="business-option" :aria-pressed="i === index" @click="index = i">
              {{ item.name || '未命名' }} <small>{{ rulePeriod(item) }}</small>
            </button>
            <button v-if="!readOnly" :disabled="rules.length >= (side === 'current' ? 101 : 100)" class="tariff-text-button" type="button" @click="newRule"><Plus :size="14" />添加日期规则</button>
          </div>
          <div v-if="!fixed" class="line">
            <label class="energy-field">规则名<input v-model="rule.name" maxlength="24" /></label>
            <template v-if="index">
              <select v-model="rule.scope" aria-label="执行方式"><option value="date">指定日期</option><option value="range">日期区间</option></select>
              <input v-model="rule.from" type="date" :aria-label="rule.scope === 'date' ? '指定日期' : '开始日期'" />
              <input v-if="rule.scope === 'range'" v-model="rule.to" type="date" aria-label="结束日期" />
              <button class="tariff-text-button" type="button" @click="rules.splice(index, 1); index = 0">删除规则</button>
            </template>
          </div>
        </template>
        <div class="line">
          <div v-if="!station && !fixed" class="business-segments">
            <button type="button" :aria-pressed="!rule.flat" @click="rule.flat = false">分时</button>
            <button type="button" :aria-pressed="rule.flat" @click="rule.flat = true">不分时</button>
          </div>
          <span>单价（元/kWh）</span>
          <button v-if="station && !readOnly" type="button" class="tariff-text-button" @click="reset">恢复默认值</button>
        </div>
        <div class="line prices">
          <label v-for="kind in (rule.flat ? ['平'] as const : inherited ? tariffKinds : allowed)" :key="kind" class="energy-field">
            {{ rule.flat ? '全天' : kind }}<input v-model.number="rule.rates[kind]" :disabled="fixed" type="number" min="0" max="10000" step="0.001"
              :aria-label="(rule.flat ? '全天' : kind) + '价（元/kWh）'" />
          </label>
        </div>
        <template v-if="!rule.flat">
          <div class="tariff-table-scroll"><table class="report-table tariff-edit-table">
            <thead><tr><th>开始</th><th>结束</th><th>档位</th><th v-if="!fixed">操作</th></tr></thead>
            <tbody>
              <tr v-for="(band, i) in rule.bands" :key="i">
                <td><input v-model.trim="band.start" :disabled="fixed" :aria-label="'第 ' + (i + 1) + ' 段开始'" maxlength="5" placeholder="00:00" /></td>
                <td><input v-model.trim="band.end" :disabled="fixed" :aria-label="'第 ' + (i + 1) + ' 段结束'" maxlength="5" placeholder="24:00" /></td>
                <td><select v-model="band.kind" :disabled="fixed" :aria-label="'第 ' + (i + 1) + ' 段类别'">
                  <option v-for="kind in (inherited ? tariffKinds : allowed)" :key="kind" :value="kind">{{ kind }}</option></select></td>
                <td v-if="!fixed"><button type="button" class="tariff-text-button" :aria-label="'删除第 ' + (i + 1) + ' 段'" @click="rule.bands.splice(i, 1)">删除</button></td>
              </tr>
            </tbody>
          </table></div>
          <div v-if="!fixed" class="line">
            <button type="button" class="tariff-text-button" :disabled="rule.bands.length >= 96" @click="rule.bands.push({ start: '', end: '', kind: '平' })"><Plus :size="14" />添加时段</button>
            <span class="hint">连续覆盖 00:00 至 24:00</span>
          </div>
        </template>
      </div>
      <p v-if="error || failure" class="business-warning" role="alert">{{ blocked ? failure : error || failure }}</p>
      <footer class="tariff-editor-actions">
        <span v-if="!blocked">{{ station ? '' : (remote ? '本人试算' : '本机试算') + ' · 不改储能电价' }}</span>
        <button type="button" class="energy-button" :disabled="busy" @click="dismiss">{{ readOnly ? '返回' : '取消' }}</button>
        <button v-if="blocked && !readOnly" type="button" class="energy-button energy-primary" @click="emit('reload')">放弃修改并重载</button>
        <button v-else-if="!readOnly" type="submit" class="energy-button energy-primary" :disabled="busy">{{ busy ? '正在保存…' : station ? '保存规则' : '保存方案' }}</button>
      </footer>
    </form>
  </dialog>
</template>

<style scoped src="./energy.css"></style>
<style scoped src="./energy-calendar.css"></style>
<style scoped>
dialog.tariff-editor { width:min(740px,96vw); padding:0; max-height:94dvh; margin:auto; color:var(--energy-text); border-radius:var(--business-card-radius) }
dialog::backdrop { background:rgb(0 0 0 / .48) }
form { display:flex; flex-direction:column; max-height:92dvh }
.editor-content { min-height:0; overflow:auto; padding:8px 16px; display:grid; grid-auto-rows:max-content; gap:8px }
.line,.rule-list { display:flex; align-items:center; flex-wrap:wrap; gap:8px; overflow-wrap:anywhere }
.rule-list { padding-block:8px; border-block:1px solid var(--energy-rule) }
.rule-list button { display:grid; gap:4px; padding:8px; text-align:left; border:none; max-width:100%; overflow-wrap:anywhere }
.tariff-editor .tariff-text-button { display:inline-flex; gap:4px; align-items:center; font-size:13px }
small,.hint { color:var(--energy-soft); font-size:12px; margin:0 }
.tariff-edit-table { min-width:295px }
.tariff-edit-table :is(th,td) { padding:4px; height:36px }
.line input,.line select { max-width:160px; min-height:32px; border:1px solid var(--energy-border); border-radius:var(--business-control-radius); background:var(--energy-panel); color:inherit; padding:4px 8px }
.prices input { width:88px; color:var(--energy-text) }
.editor-content > * { min-width:0 }
</style>
