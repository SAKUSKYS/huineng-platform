<script setup lang="ts">
import { computed, reactive } from 'vue'
import { Download } from 'lucide-vue-next'
import { downloadReportCsv } from './energy'
import { fixedText, meterMedia, type Medium, type Meter, type MeterBook } from './metering'
import { newAllocation, reconcileMeter, summarizeAllocations, type AllocationDraft } from './meterAllocation'
import { routeHref } from './navigation'

const props = defineProps<{
  medium: Medium; media: Medium[]; period: string; site: string; stationName: string
  meters: Meter[]; book: MeterBook; revision?: number
}>()
const emit = defineEmits<{ medium: [id: Medium] }>()
const methods = { usage: '按用量', equal: '按户均摊', weight: '自定权重' }
const drafts = reactive(Object.fromEntries(props.media.map(id =>
  [id, newAllocation(props.meters.filter(m => m.medium === id))])) as Record<Medium, AllocationDraft>)
const draft = computed(() => drafts[props.medium])
const reviews = computed(() => props.media.map(id => reconcileMeter(props.book, props.meters, id, props.period, drafts[id], Date.now())))
const current = computed(() => reviews.value.find(r => r.medium === props.medium)!)
const summary = computed(() => summarizeAllocations(reviews.value))
const unit = computed(() => meterMedia[props.medium].unit)
const volume = (n: bigint | null) => n === null ? '—' : fixedText(n,6)
const money = (n: bigint | null | undefined) => {
  if (n == null) return '—'
  const [whole, fraction = ''] = fixedText(n,2).split('.')
  return whole + '.' + fraction.padEnd(2, '0')
}
function exportRows(combined: boolean) {
  const active = current.value
  const summaryRows = summary.value
  if (combined ? !summaryRows.complete : !active.valid) return
  const rows: (string | number | null)[][] = [
    ['站点', props.stationName, '账期', props.period, '台账', props.revision ?? '本机', '仅供核对'],
  ]
  for (const r of combined ? summaryRows.available : [active]) {
    const rule = drafts[r.medium]
    rows.push(['介质', meterMedia[r.medium].label, '单位', meterMedia[r.medium].unit, '分摊方式', methods[rule.method],
      '表差', rule.includeDifference ? '计入公摊' : '单列', '异常标记', r.flagged],
    ['总表用量', fixedText(r.target!,6,false), '价格来源', r.invoice?.id ?? (r.rate !== null ? '手工试算' : '未录入'),
      '单价', r.rate === null ? null : fixedText(r.rate,4,false), '合计（元）', r.total === null ? null : fixedText(r.total,2,false)],
    ['表号', '表计', '分户或公用', '分表用量', '换表次数'],
    ...r.branches.map(b => [b.meter.code, b.meter.name, rule.members[b.meter.id].shared ? '公用' : rule.members[b.meter.id].name,
      fixedText(b.used!,6,false), b.changes]),
    ['分户', '表号', '自用量', '分摊量', '核对用量', '费用（元）', '自定权重'],
    ...r.recipients.map(h => [h.name, h.meters.join(' / '), fixedText(h.self,6,false), fixedText(h.share!,6,false), fixedText(h.usage!,6,false),
      h.amount === null ? null : fixedText(h.amount,2,false), rule.method === 'weight' ? rule.weights.get(h.name) ?? null : null]),
    ['单列表差', '', '', '', fixedText(r.retained!,6,false), r.retainedCents === null ? null : fixedText(r.retainedCents,2,false)])
  }
  if (combined) rows.push(['分户', ...summaryRows.available.map(r => meterMedia[r.medium].label+'费（元）'), '核对合计（元）'],
    ...summaryRows.lines.map(line => [line.name, ...line.parts.map(p => p ? fixedText(p.amount!,2,false) : null), fixedText(line.amount!,2,false)]),
    ['单列表差合计', fixedText(summaryRows.retained!,2,false)], ['总计（元）', fixedText(summaryRows.total!,2,false)])
  downloadReportCsv(rows, (combined ? '多能源对账' : meterMedia[props.medium].label+'分户核对') + '-' + props.period + '.csv')
}
</script>

<template>
  <div class="allocation">
    <section class="business-surface metering-panel" aria-labelledby="allocation-title">
      <header class="metering-panel-head">
        <h2 id="allocation-title">分户对账 · {{ meterMedia[medium].label }}</h2>
        <div class="metering-tools">
          <span class="metering-revision">{{ current.invoice ? '归档账单 · ' + current.invoice.id : '账期未归档' }}</span>
          <button class="button outline" type="button" :disabled="!current.valid" @click="exportRows(false)"><Download :size="14" />分户 CSV</button>
        </div>
      </header>
      <dl class="metering-metrics metering-balance" aria-label="分户核对指标">
        <div><dt>总表 / {{ unit }}</dt><dd>{{ volume(current.target) }}</dd></div>
        <div><dt>公摊量 / {{ unit }}</dt><dd>{{ volume(current.pool) }}</dd></div>
        <div><dt>总分表差 / {{ unit }}</dt><dd>{{ volume(current.difference) }}</dd></div>
        <div><dt>{{ current.invoice ? '归档金额' : '试算金额' }} / 元</dt><dd>{{ money(current.total) }}</dd></div>
      </dl>
      <div class="metering-tools allocation-settings">
        <label>分摊方式<select v-model="draft.method"><option v-for="(label,method) in methods" :key="method" :value="method">{{ label }}</option></select></label>
        <label>表差处理<select v-model="draft.includeDifference"><option :value="false">表差单列</option><option :value="true">计入公摊</option></select></label>
        <span v-if="current.invoice">归档单价 {{ fixedText(current.invoice.rate,4) }} 元/{{ unit }}</span>
        <label v-else>参考单价（元/{{ unit }}）<input type="text" v-model="draft.price" inputmode="decimal" maxlength="10" placeholder="选填" /></label>
      </div>
      <p v-if="current.issue" class="metering-note metering-warning" role="alert">
        {{ current.issue }}<template v-if="current.missing.length"> · {{ current.missing.map(r => r.meter.code).join('、') }}</template>
      </p>
      <p v-if="current.flagged" class="metering-note metering-warning" role="status">{{ current.flagged }} 只表计含已标记异常的读数</p>
    </section>

    <div class="allocation-grid">
      <section class="business-surface metering-panel" aria-labelledby="members-title">
        <header class="metering-panel-head"><h2 id="members-title">表计归属</h2><span class="metering-revision">同名合并 · 仅本次核对</span></header>
        <div class="metering-scroll" v-if="current.branches.length">
          <table class="metering-table meter-owners">
            <thead><tr><th>分表</th><th>用量 / {{ unit }}</th><th>分户名称</th><th>公用</th></tr></thead>
            <tbody><tr v-for="row in current.branches" :key="row.meter.id">
              <th scope="row">
                <a class="detail-link" :href="routeHref('metering',{site,medium,meter:row.meter.id,tab:'readings'})">{{ row.meter.name }}</a>
                <small>{{ row.meter.id }}{{ row.changes ? ' · 换表 ' + row.changes : '' }}{{ row.flagged ? ' · 待核' : '' }}</small>
              </th>
              <td>{{ volume(row.used) }}</td>
              <td><input type="text" v-model="draft.members[row.meter.id].name" maxlength="48" :aria-label="row.meter.id+' 分户名称'"
                :disabled="draft.members[row.meter.id].shared" /></td>
              <td><input type="checkbox" v-model="draft.members[row.meter.id].shared" :aria-label="row.meter.id+' 公用'" /></td>
            </tr></tbody>
          </table>
        </div>
        <p v-else class="metering-empty">本介质暂无分表</p>
      </section>
      <section class="business-surface metering-panel" aria-labelledby="assigned-title">
        <header class="metering-panel-head">
          <h2 id="assigned-title">分户明细</h2>
          <span class="metering-revision">{{ current.recipients.length }} 户 · {{ unit }}</span>
        </header>
        <div class="metering-scroll" v-if="current.recipients.length">
          <table class="metering-table">
            <thead><tr><th>分户</th><th v-if="draft.method === 'weight'">权重</th><th>自用</th><th>公摊</th><th>合计</th><th>金额 / 元</th></tr></thead>
            <tbody>
              <tr v-for="row in current.recipients" :key="row.name">
                <th scope="row">{{ row.name }}<small>{{ row.meters.join(' / ') }}</small></th>
                <td v-if="draft.method === 'weight'"><input :value="draft.weights.get(row.name)" inputmode="decimal" type="text" maxlength="12"
                  :aria-label="row.name+' 权重'" class="weight" @input="draft.weights.set(row.name, ($event.target as HTMLInputElement).value)" /></td>
                <td>{{ current.missing.length ? '—' : volume(row.self) }}</td>
                <td>{{ volume(row.share) }}</td><td><strong>{{ volume(row.usage) }}</strong></td><td>{{ money(row.amount) }}</td>
              </tr>
              <tr v-if="current.valid && current.retained">
                <th scope="row">单列表差</th><td v-if="draft.method === 'weight'"></td><td>—</td><td>—</td>
                <td>{{ volume(current.retained) }}</td><td>{{ money(current.retainedCents) }}</td>
              </tr>
            </tbody>
          </table>
        </div>
        <p v-if="current.valid" class="metering-note">分户合计与单列表差已核至总表{{ current.total !== null ? '，尾差按余数从大到小分配' : '' }}。</p>
      </section>
    </div>

    <section v-if="media.length > 1" class="business-surface metering-panel" aria-labelledby="multi-title">
      <header class="metering-panel-head">
        <h2 id="multi-title">多能源对账 · {{ period }}</h2>
        <div class="metering-tools">
          <span class="metering-revision">仅合并已登记介质金额</span>
          <button type="button" class="button outline" :disabled="!summary.complete" @click="exportRows(true)"><Download :size="14" />汇总 CSV</button>
        </div>
      </header>
      <div class="allocation-media">
        <button v-for="r in reviews" :key="r.medium" :aria-pressed="r.medium === medium" type="button" @click="emit('medium',r.medium)">
          <strong>{{ meterMedia[r.medium].label }} · {{ volume(r.target) }} {{ meterMedia[r.medium].unit }}</strong>
          <span :class="{issue: r.issue || r.total === null}">
            {{ r.issue || (r.total === null ? '待录入单价' : (r.invoice ? '归档' : '试算') + ' · ' + money(r.total) + ' 元') }}
          </span>
        </button>
      </div>
      <div class="metering-scroll" v-if="summary.lines.length">
        <table class="metering-table">
          <thead><tr><th>分户</th><th v-for="r in summary.available" :key="r.medium">{{ meterMedia[r.medium].label }}费 / 元</th><th>合计 / 元</th></tr></thead>
          <tbody>
            <tr v-for="line in summary.lines" :key="line.name"><th scope="row">{{ line.name }}</th>
              <td v-for="(part,i) in line.parts" :key="i">{{ money(part?.amount) }}</td><td><b>{{ money(line.amount) }}</b></td>
            </tr>
            <tr><th scope="row">单列表差</th><td v-for="r in summary.available" :key="r.medium">{{ money(r.retainedCents) }}</td><td>{{ money(summary.retained) }}</td></tr>
          </tbody>
          <tfoot><tr><th scope="row">总表金额</th><td v-for="r in summary.available" :key="r.medium">{{ money(r.total) }}</td><td>{{ money(summary.total) }}</td></tr></tfoot>
        </table>
      </div>
    </section>
  </div>
</template>

<style scoped>
.allocation { display: grid; grid-template-columns: minmax(0,1fr); gap: var(--business-section-gap); container-type: inline-size; }
.allocation-grid { display: grid; grid-template-columns: minmax(0, .9fr) minmax(0, 1.1fr); gap: var(--business-section-gap); }
.allocation-settings { padding: 10px 12px; border-top: 1px solid var(--business-rule); font-size: 13px; }
.allocation input[type=text] {
  width: 116px; padding: 5px 7px; font: inherit; color: var(--theme-text);
  background: var(--theme-row); border: 1px solid var(--theme-input-border);
  border-radius: var(--shape-component-radius,0); min-height: 33px;
}
.allocation input.weight { width: 82px; }
.allocation input[type=checkbox] { accent-color: var(--theme-link); width: 17px; height: 17px; cursor: pointer; }
.allocation input:disabled { opacity: .5; }
.allocation :is(table, .allocation-media) { font-variant-numeric: tabular-nums; }
.allocation th small { display: block; margin-top: 2px; color: var(--theme-text-muted); font-size: 11px; font-weight: 400; }
.allocation tfoot { font-weight: 650; background: var(--theme-row); }
.allocation-media { display: grid; grid-template-columns: repeat(3,minmax(0,1fr)); }
.allocation-media button {
  background: transparent; border: none; border-bottom: 2px solid transparent; padding: 10px 12px; text-align: left;
  font-size: 13px; color: var(--theme-text); cursor: pointer; display: grid; gap: 4px; overflow-wrap: anywhere;
}
.allocation-media button:hover, .allocation-media button[aria-pressed=true] { background: var(--theme-accent-soft); }
.allocation-media button[aria-pressed=true] { border-color: var(--theme-link); }
.allocation-media span { color: var(--theme-text-muted); font-size: 12px; }
.allocation-media .issue { color: var(--theme-warning); }
@container (max-width: 1060px) {
  .allocation-grid { grid-template-columns: minmax(0,1fr); }
}
@container (max-width: 560px) {
  .allocation-media { grid-template-columns: minmax(0,1fr); }
  .allocation-media button { display: flex; flex-wrap: wrap; justify-content: space-between; }
  .allocation-settings { display: grid; grid-template-columns: minmax(0,1fr); }
  .allocation-settings label { justify-content: space-between; }
  .allocation .meter-owners input[type=text] { width: clamp(75px, 26vw, 110px); }
  .allocation .meter-owners :is(td,th) { padding-inline: 5px; }
  .allocation .meter-owners :is(th,td):nth-child(2) { white-space: normal; overflow-wrap: anywhere; }
}
</style>
