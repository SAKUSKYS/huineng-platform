<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { Download } from 'lucide-vue-next'
import { activityMethods, carbonNumber, carbonRate, emissionKinds, type CarbonPlan } from './carbonAnalysis'
import { displayTonnes, type Inventory, type SourceSummary } from './carbonAccounting'
import { siteDateTime } from './energyCalendar'
import OpsDialog from './OpsDialog.vue'

const props = defineProps<{ ledger: Inventory; plan: CarbonPlan; storageError: string; sourceId: string }>()
const emit = defineEmits<{ save: [next: CarbonPlan, message: string]; activity: [sourceId: string, month: string, id?: string]; report: [] }>()
const selected = ref(props.sourceId)
const section = computed(() => props.ledger.sources.find(row => row.source.id === selected.value) ?? props.ledger.sources[0])
const open = ref(false)
watch(() => props.plan, () => { open.value = false })
const reviewer = ref('')
const evidence = ref('')
const note = ref('')
const error = ref('')
const approve = ref(false)
const passed = computed(() => props.ledger.sources.filter(row => row.state === '已通过').length)
const canPass = computed(() => section.value.through && !section.value.gaps.length && section.value.state !== '待整改')
function begin(row: SourceSummary) {
  selected.value = row.source.id
  approve.value = !!canPass.value && row.state !== '已通过'
  error.value = reviewer.value = evidence.value = note.value = ''
  open.value = true
}
function submit() {
  const row = section.value
  if (!row.through || (approve.value && !canPass.value)) return
  if (!reviewer.value.trim() || !note.value.trim() || !evidence.value.trim()) {
    error.value = '请填写核查人、证据索引和核查意见。'
    return
  }
  const record = { sourceId: row.source.id, year: props.ledger.year, through: row.through,
    reviewer: reviewer.value.trim(), note: note.value.trim(), evidence: evidence.value.trim(), time: Date.now(),
    snapshot: row.snapshot, approved: approve.value, tonnes: row.closedTonnes }
  emit('save', { ...props.plan, reviews: [...props.plan.reviews, record] },
    row.source.name + (approve.value ? ' 已通过本期内部核查。' : ' 已退回，请更正活动量后复核。'))
}
</script>

<template>
  <section class="business-surface carbon-panel">
    <header class="carbon-panel-head">
      <h2>排放源核查</h2>
      <span class="carbon-mode-note">已通过 {{ passed }} / {{ ledger.sources.length }} 项 · {{ ledger.elapsed.length ? '截至 ' + ledger.elapsed.at(-1) : '暂无已结束月份' }}</span>
      <div class="carbon-actions">
        <slot />
        <button class="button outline" :disabled="!ledger.sources.some(s => s.rows.length)" @click="emit('report')"><Download :size="15" />导出企业报告</button>
      </div>
    </header>
    <div v-if="ledger.sources.length" class="carbon-review-layout">
      <div role="group" aria-label="选择核查对象" class="carbon-source-list">
        <button v-for="row in ledger.sources" :key="row.source.id" :aria-pressed="row === section"
          @click="selected = row.source.id">
          <b>{{ row.source.name }}</b><span :class="{ 'carbon-issue': row.gaps.length || row.state === '待整改' }">{{ row.state }}</span>
          <small>{{ emissionKinds[row.source.kind] }} · {{ ledger.elapsed.length - row.gaps.length }} / {{ ledger.elapsed.length }} 月齐备</small>
        </button>
      </div>
      <div class="carbon-evidence">
        <header class="carbon-panel-head">
          <h2>{{ section.source.name }} · {{ displayTonnes(section.closedTonnes) }} tCO₂e</h2>
          <button type="button" class="button primary" :disabled="!section.through" @click="begin(section)">登记核查意见</button>
        </header>
        <p v-if="section.gaps.length" class="carbon-remark carbon-issue">有 {{ section.gaps.length }} 个月缺少整月活动量，补齐后可通过核查。</p>
        <p v-else class="carbon-remark">仅核查已结束月份 · 活动量、出处或因子变更须复核</p>
        <div v-if="section.history.length" class="carbon-review-log">
          <details v-for="(entry, index) in [...section.history].reverse()" :key="section.history.length - index" :open="index === 0">
            <summary>{{ siteDateTime(entry.time) }} · {{ entry.reviewer }} · {{ entry.approved ? '通过' : '退回整改' }} · 截至 {{ entry.through }} · {{ displayTonnes(entry.tonnes) }} tCO₂e</summary>
            <p>证据索引　{{ entry.evidence }}</p><p>核查意见　{{ entry.note }}</p>
          </details>
        </div>
        <div v-if="section.through" class="carbon-table-scroll" tabindex="0" role="region" aria-label="核查依据">
          <table class="carbon-table carbon-ledger-table">
            <thead><tr><th>月份</th><th>活动量 / 出处</th><th>因子（kgCO₂e/单位） / 出处</th><th>排放（tCO₂e）</th><th>操作</th></tr></thead>
            <tbody><tr v-for="cell in section.cells.slice(0, ledger.elapsed.length)" :key="cell.period">
              <th>{{ cell.period }}</th>
              <template v-if="cell.row">
                <td>{{ carbonNumber(cell.row.quantity) }} {{ cell.row.factor.unit }}<small>{{ activityMethods[cell.row.method] }} · {{ cell.row.reference }}</small></td>
                <td>{{ carbonRate(cell.row.factor.kgPerUnit) }} · {{ cell.row.factor.name }}<small>{{ cell.row.factor.year }} · {{ cell.row.factor.reference }}</small></td>
                <td>{{ displayTonnes(cell.tonnes) }}<span class="carbon-mobile-unit"> tCO₂e</span></td>
              </template>
              <td v-else colspan="3" class="carbon-issue">缺报</td>
              <td><button class="carbon-link" @click="emit('activity', section.source.id, cell.period, cell.row?.id)">{{ cell.row ? '更正' : '补报' }}</button></td>
            </tr></tbody>
          </table>
        </div>
      </div>
    </div>
    <p v-else class="carbon-empty">请先登记本站排放源。</p>
    <OpsDialog v-if="open" title="登记核查意见" :subtitle="section.source.name + ' · 截至 ' + section.through" v-slot="{ close: dismissDialog }" @close="open = false">
      <form class="ops-form" @submit.prevent="submit">
        <label class="ops-field"><span>核查人</span><input v-model="reviewer" required maxlength="40" /></label>
        <label class="ops-field"><span>核查结论</span><select v-model="approve">
          <option v-if="canPass" :value="true">通过</option><option :value="false">退回整改</option>
        </select></label>
        <p v-if="!canPass" class="ops-full carbon-editor-note">当前仅可退回。请补齐或更正活动量后重新核查。</p>
        <label class="ops-field ops-full"><span>证据索引</span><input v-model="evidence" required maxlength="150" placeholder="账单编号、凭证位置或缺失清单" /></label>
        <label class="ops-field ops-full"><span>核查意见</span><textarea v-model="note" rows="3" maxlength="400" required /></label>
        <p v-if="error || storageError" class="ops-full ops-error" role="alert">{{ error || storageError }}</p>
        <div class="ops-full ops-form-actions"><button type="button" class="ops-button" @click="dismissDialog">取消</button>
          <button class="ops-button ops-primary" type="submit">保存意见</button></div>
      </form>
    </OpsDialog>
  </section>
</template>
