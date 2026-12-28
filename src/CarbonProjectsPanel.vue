<script setup lang="ts">
import { vRowSelection } from './rowSelection'
import SearchHit from './SearchHit.vue'
import { computed, nextTick, ref, watch } from 'vue'
import { Columns2, Plus, Table2 } from 'lucide-vue-next'
import { carbonNumber, carbonRate, type CarbonPlan, type CarbonProject } from './carbonAnalysis'
import { displayTonnes, projectError, type Inventory, type Assessment } from './carbonAccounting'
import OpsDialog from './OpsDialog.vue'

const props = defineProps<{ ledger: Inventory; plan: CarbonPlan; assessment: Assessment; storageError: string }>()
const emit = defineEmits<{ save: [next: CarbonPlan, message: string]; review: [source: string, year: number] }>()
const draft = ref<CarbonProject>()
const remove = ref(false)
const error = ref('')
const selected = ref('')
const active = computed(() => props.assessment.projects.find(p => p.project.id === selected.value) ?? props.assessment.projects[0])
const ledgerView = ref(false)
const search = ref('')
const onlyIssues = ref(false)
const projectList = ref<HTMLElement>()
const tableScroll = ref<HTMLElement>()
const shown = computed(() => {
  const needle = search.value.trim().toLowerCase()
  return props.assessment.projects.filter(row => [row.project.name, row.project.owner, row.source.source.name]
    .some(text => text.toLowerCase().includes(needle)))
})
const monthlyRows = computed(() => (onlyIssues.value ? active.value?.missing : active.value?.comparisons) ?? [])
const chosen = computed({
  get: () => active.value?.project.id ?? '',
  set: (id: string) => { selected.value = id },
})
watch(() => props.ledger.year, () => {
  selected.value = search.value = ''
  draft.value = undefined
})
watch(active, () => {
  onlyIssues.value = false
  if (tableScroll.value) tableScroll.value.scrollTop = 0
})
async function switchView(table: boolean, id = chosen.value) {
  selected.value = id
  search.value = ''
  ledgerView.value = table
  await nextTick()
  const root = table ? tableScroll.value : projectList.value
  const current = root?.querySelector<HTMLElement>(table ? 'tr[aria-current=true]' : 'button[aria-pressed=true]')
  if (root && current) {
    root.scrollTop += current.getBoundingClientRect().top - root.getBoundingClientRect().top - 48
    const target = table ? current.querySelector('button') : current
    target?.focus({ preventScroll: true })
  }
}
const unused = computed(() => props.plan.sources.find(s => !props.assessment.projects.some(row => row.project.sourceId === s.id)))
watch(() => props.plan, () => { draft.value = undefined })
function edit(project?: CarbonProject, deleting = false) {
  remove.value = deleting
  error.value = ''
  draft.value = project ? { ...project } : { year: props.ledger.year, name: '', owner: '', id: '',
    sourceId: unused.value?.id ?? '', target: 1, weight: Math.max(1, 100 - props.assessment.weight) }
}
function save() {
  const row = draft.value!
  let projects = props.plan.projects.filter(p => p.id !== row.id)
  if (!remove.value) {
    error.value = projectError(props.plan, row)
    if (error.value) return
    const next = { ...row, id: row.id || crypto.randomUUID(), name: row.name.trim(), owner: row.owner.trim() }
    projects = row.id ? props.plan.projects.map(p => p.id === row.id ? next : p) : [...projects, next]
    selected.value = next.id
  }
  emit('save', { ...props.plan, projects }, remove.value ? '已移除项目。' : '减碳项目已保存。')
}
</script>

<template>
  <section class="business-surface carbon-panel">
    <header class="carbon-panel-head">
      <h2>减碳项目与目标考核</h2>
      <span class="carbon-mode-note">{{ ledger.elapsed.length ? '对比 ' + (ledger.year - 1) + ' 年同期 · 截至 ' + ledger.elapsed.at(-1) : '暂无已结束月份' }}</span>
      <div class="carbon-actions">
        <button v-if="active" class="button outline" @click="switchView(!ledgerView)">
          <component :is="ledgerView ? Columns2 : Table2" :size="15" />{{ ledgerView ? '项目测算' : '项目台账' }}
        </button>
        <button class="button primary" :disabled="!plan.sources.length" @click="edit()"><Plus :size="15" />新增项目</button>
      </div>
    </header>
    <template v-if="assessment.projects.length">
      <dl class="carbon-budget-totals">
        <div><dt>年度减排目标（tCO₂e）</dt><dd>{{ displayTonnes(assessment.target) }}</dd></div>
        <div><dt>同期减排估算（tCO₂e）</dt><dd>{{ displayTonnes(assessment.reduction) }}</dd></div>
        <div><dt>已分配权重</dt><dd>{{ assessment.weight }}%</dd></div>
        <div><dt>{{ assessment.final ? '年度得分' : '预估得分' }}（满分 100）</dt><dd>{{ assessment.score === null ? '—' : carbonNumber(assessment.score) }}</dd></div>
      </dl>
    </template>
    <p v-else class="carbon-empty">{{ plan.sources.length ? '尚无年度项目。按排放源分配减排目标、责任人和考核权重。' : '请先登记排放源，再设置年度减排目标。' }}</p>
  </section>
  <section v-if="active && ledgerView" class="business-surface carbon-panel">
      <header class="carbon-panel-head">
        <h2>项目台账 · {{ assessment.projects.length }} 项</h2>
        <span class="carbon-mode-note">单位 tCO₂e</span>
      </header>
      <div ref="tableScroll" class="carbon-table-scroll project-table-scroll" role="region" aria-label="减碳项目台账" tabindex="0">
        <table class="carbon-table carbon-project-table">
          <thead><tr><th>项目 / 排放源</th><th>责任人 / 权重</th><th>年度目标</th><th>同期基线</th><th>本期排放</th><th>减排估算</th><th>完成率</th><th>得分</th><th>操作</th></tr></thead>
          <tbody><tr v-row-selection v-for="item in assessment.projects" :key="item.project.id" :aria-current="active === item">
            <td><button data-row-select class="carbon-link" @click="switchView(false,item.project.id)">{{ item.project.name }}</button><small>{{ item.source.source.name }}</small></td>
            <td>{{ item.project.owner }}<small>{{ item.project.weight }}%</small></td>
            <td>{{ displayTonnes(item.project.target) }}</td><td>{{ displayTonnes(item.baseline) }}</td>
            <td>{{ displayTonnes(item.actual) }}</td><td>{{ displayTonnes(item.reduction) }}</td>
            <td v-if="item.progress !== null">{{ carbonNumber(item.progress) }}%
              <progress :aria-label="item.project.name + '完成率'" max="100" :value="Math.max(0, item.progress)" /></td>
            <td v-else><button class="carbon-link" @click="switchView(false,item.project.id)">{{ item.missing.length ? '缺少可比数据' : '未到期' }}</button></td>
            <td>{{ item.points === null ? '—' : carbonNumber(item.points) }}</td>
            <td><div class="carbon-row-actions">
              <button class="carbon-link" @click="edit(item.project)">编辑</button>
              <button class="carbon-link" @click="edit(item.project, true)">移除</button>
            </div></td>
          </tr></tbody>
        </table>
      </div>
      <p class="carbon-remark">单位为 tCO₂e。得分按完成率乘权重，单项最低 0 分、最高为该项权重。
        {{ assessment.weight < 100 ? '权重未分满 100%，暂不汇总得分。' : '全年齐报且两期核查通过后，预估分转为年度得分。' }}</p>
  </section>
  <div v-else-if="active" class="project-workspace">
   <div class="project-split">
    <aside class="business-surface project-directory" aria-label="减碳项目目录">
      <header class="carbon-panel-head"><h2>减碳项目</h2><span>{{ shown.length }} / {{ assessment.projects.length }}</span></header>
      <div class="project-search">
        <input v-model="search" type="search" placeholder="项目、责任人或排放源" aria-label="搜索减碳项目" />
      </div>
      <div class="project-list" ref="projectList">
        <button v-for="item in shown" :key="item.project.id" class="business-option" :aria-pressed="item === active"
          @click="chosen = item.project.id">
          <b><SearchHit :text="item.project.name" :query="search" /></b>
          <small><SearchHit :text="item.source.source.name" :query="search" /></small>
          <span>责任人 <SearchHit :text="item.project.owner" :query="search" /></span>
          <span v-if="item.progress !== null" class="project-progress">
            <progress max="100" :value="Math.max(0, item.progress)" :aria-label="item.project.name + '完成率'" />
            {{ carbonNumber(item.progress) }}%
          </span>
          <span v-else :class="{ 'carbon-issue':item.missing.length }">{{ item.missing.length ? item.missing.length + ' 个月待核对' : '未到期' }}</span>
        </button>
        <p v-if="!shown.length" class="carbon-empty">没有匹配项目。</p>
      </div>
    </aside>
    <label class="business-surface project-select">切换项目
      <select v-model="chosen" aria-label="选择减碳项目">
        <option v-for="item in assessment.projects" :key="item.project.id" :value="item.project.id">{{ item.project.name }}</option>
      </select>
    </label>
    <section class="business-surface carbon-panel project-detail" aria-label="项目测算明细">
      <table class="carbon-table selected-project" aria-label="当前减碳项目">
        <tbody><tr>
          <th scope="row">{{ active.project.name }}<small>{{ active.source.source.name }}</small></th>
          <td>{{ active.project.owner }}<small>权重 {{ active.project.weight }}%</small></td>
          <td>
            <template v-if="active.progress !== null">完成 {{ carbonNumber(active.progress) }}%</template>
            <button v-else-if="active.missing.length" class="carbon-link" :aria-pressed="onlyIssues" @click="onlyIssues=!onlyIssues">缺少可比数据</button>
            <template v-else>未到期</template>
            <small>得分 {{ active.points == null ? '—' : carbonNumber(active.points) }}</small>
          </td>
          <td><div class="carbon-row-actions">
            <button class="carbon-link" @click="edit(active.project)">编辑</button>
            <button class="carbon-link" @click="edit(active.project,true)">移除</button>
          </div></td>
        </tr></tbody>
      </table>
      <dl class="carbon-budget-totals project-totals">
        <div><dt>年度目标 · tCO₂e</dt><dd>{{ displayTonnes(active.project.target) }}</dd></div>
        <div><dt>同期基线 · tCO₂e</dt><dd>{{ displayTonnes(active.baseline) }}</dd></div>
        <div><dt>本期排放 · tCO₂e</dt><dd>{{ displayTonnes(active.actual) }}</dd></div>
        <div><dt>减排估算 · tCO₂e</dt><dd>{{ displayTonnes(active.reduction) }}</dd></div>
      </dl>
    <header class="carbon-panel-head">
      <h2>月度测算</h2>
      <div class="carbon-actions">
        <label v-if="active.missing.length" class="project-missing"><input type="checkbox" v-model="onlyIssues"/>仅看待核对月份 ({{ active.missing.length }})</label>
        <button v-if="ledger.year > 1900" class="carbon-link" @click="emit('review', active.project.sourceId, ledger.year - 1)">核查基期</button>
        <button class="carbon-link" @click="emit('review', active.project.sourceId, ledger.year)">核查本期</button>
      </div>
    </header>
    <div v-if="active.comparisons.length" ref="tableScroll" class="carbon-table-scroll project-table-scroll" role="region" aria-label="月度减排测算" tabindex="0">
      <table class="carbon-table carbon-ledger-table">
        <thead><tr><th>月份</th><th>上年用量</th><th>本期用量</th><th>本期因子（kgCO₂e/单位）</th><th>基线（tCO₂e）</th><th>减排估算（tCO₂e）</th></tr></thead>
        <tbody><tr v-for="c in monthlyRows" :key="c.period">
          <th>{{ c.period }}</th>
          <td>{{ c.previous ? carbonNumber(c.previous.quantity) + ' ' + c.previous.factor.unit : '—' }}</td>
          <td>{{ c.row ? carbonNumber(c.row.quantity) + ' ' + c.row.factor.unit : '—' }}</td>
          <td>{{ c.row ? carbonRate(c.row.factor.kgPerUnit) : '—' }}</td>
          <td>{{ displayTonnes(c.baseline) }}</td>
          <td :class="{ 'carbon-issue': c.issue }">{{ c.issue || displayTonnes(c.baseline! - c.actual!) }}</td>
        </tr></tbody>
      </table>
    </div>
    <p v-else class="carbon-empty">本年度暂无已结束月份。</p>
    <p class="carbon-remark">用上年同月活动量乘本期因子得到基线。基线减本期排放为减排估算，不从排放总量扣除。</p>
    </section>
   </div>
  </div>
  <OpsDialog v-if="draft" :title="remove ? '移除减碳项目' : draft.id ? '编辑减碳项目' : '新增减碳项目'" v-slot="{ close: dismissDialog }" @close="draft = undefined">
    <form class="ops-form" @submit.prevent="save">
      <p v-if="remove" class="ops-full">{{ draft.year }} 年 · {{ draft.name }}，移除后将重新计算考核结果。</p>
      <template v-else>
        <label class="ops-field"><span>项目名称</span><input v-model="draft.name" maxlength="60" required /></label>
        <label class="ops-field"><span>责任人或班组</span><input v-model="draft.owner" maxlength="40" required /></label>
        <label class="ops-field ops-full"><span>排放源</span><select v-model="draft.sourceId" required>
          <option v-for="s in plan.sources" :key="s.id" :value="s.id">{{ s.name }}</option></select></label>
        <label class="ops-field"><span>{{ draft.year }} 年减排目标（tCO₂e）</span><input v-model.number="draft.target" type="number" min="0.001" max="1000000000" step="0.001" required /></label>
        <label class="ops-field"><span>考核权重（%）</span><input v-model.number="draft.weight" type="number" min="1" max="100" step="1" required /></label>
        <p class="ops-full carbon-editor-note">每个排放源每年限一个项目，年度总权重上限为 100%。</p>
      </template>
      <p v-if="error || storageError" role="alert" class="ops-full ops-error">{{ error || storageError }}</p>
      <div class="ops-full ops-form-actions"><button type="button" class="ops-button" @click="dismissDialog">取消</button>
        <button type="submit" class="ops-button ops-primary">{{ remove ? '确认移除' : '保存' }}</button></div>
    </form>
  </OpsDialog>
</template>

<style scoped>
.project-workspace { min-width:0;container:project-workspace / inline-size }
.project-split { display:grid;grid-template-columns:clamp(215px,23%,310px) minmax(0,1fr);align-items:start;gap:8px }
.project-directory,.project-detail { min-width:0 }
.project-directory { overflow:hidden }
.project-directory header,.project-list small,.project-list span,.project-select,.project-missing { font-size:12px;color:var(--theme-text-muted) }
.project-directory h2 { color:var(--theme-text) }
.project-search { padding:8px }
.project-search input,.project-select select {
  display:block;min-width:0;width:100%;height:34px;padding:0 8px;font:inherit;font-size:13px;border:1px solid var(--theme-input-border);
  border-radius:var(--business-control-radius);background:var(--theme-bg);color:var(--theme-text)
}
.project-list,.project-table-scroll { overflow:auto;max-height:clamp(255px,49vh,630px);scrollbar-width:thin }
.project-list button { display:grid;gap:4px;padding:12px 16px;width:100%;border:0;border-radius:0;
  border-bottom:1px solid var(--business-rule);text-align:start;overflow-wrap:anywhere;font-size:13px }
.project-list button:last-of-type { border-bottom:0 }
.project-list .project-progress { display:flex;align-items:center;gap:8px;font-weight:550;color:var(--theme-text);margin-top:4px }
.project-progress progress { min-width:0;flex:1;height:8px;accent-color:var(--theme-link) }
.project-list button[aria-pressed=true] { box-shadow:inset 3px 0 var(--theme-link) }
.project-list .carbon-issue { color:var(--theme-warning) }
.project-select { display:none }
.project-detail { container:project-detail / inline-size }
.project-detail .selected-project { min-width:0 }
.selected-project th { font-size:15px }
.selected-project th small { display:block;margin-top:4px;color:var(--theme-text-muted);font-size:12px;font-weight:400 }
.selected-project td:last-child { width:1% }
.selected-project tr { background:var(--theme-surface-muted) }
.project-totals { border-bottom:1px solid var(--business-rule);grid-template-columns:repeat(4,minmax(0,1fr)) }
.project-totals dd { overflow-wrap:anywhere }
.project-missing { display:flex;align-items:center;gap:4px }
.project-table-scroll thead { position:sticky;top:0;z-index:1;background:var(--theme-surface-raised) }
.project-table-scroll .carbon-ledger-table :is(td,th):not(:first-child) { text-align:right }
.project-table-scroll .carbon-ledger-table :is(td,th):first-child { white-space:nowrap }
@container project-workspace (max-width:820px) {
  .project-split { grid-template-columns:minmax(0,1fr) }
  .project-directory { display:none }
  .project-select { display:grid;align-items:center;grid-template-columns:auto minmax(0,1fr);gap:8px;padding:8px }
  .project-select :deep(.select-enhancer-trigger) { max-width:100%;width:100% }
}
@container project-detail (max-width:620px) {
  .project-totals { grid-template-columns:repeat(2,minmax(0,1fr)) }
  .selected-project,.selected-project tbody { display:block }
  .selected-project tr { display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;padding:8px }
  .selected-project tr :is(td,th) { display:block;width:auto;padding:0 }
  .project-detail .selected-project td:last-child { width:auto;max-width:100%;grid-column:2;grid-row:1;justify-self:end }
}
</style>
