<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { ChevronLeft, ChevronRight, Download, RefreshCw, Save } from 'lucide-vue-next'
import { downloadReportCsv } from './energy'
import { basicCharges, billCsv, billFields, billKinds, billModes, bandAmount, calculateBill, compareMonths,
  decimal, decodeBill, difference, errorsForBill, money, newBill, requiredBasic, unitKeys, type Bill, type Mode } from './electricityBill'
import { moveMonth, recentClosedMonth, fixedText, type ArchivedBill } from './metering'
import { readStationBook } from './meteringApi'
import { canOpen } from './permissions'
import { platformRouteRestriction } from './platformAuthorization'
import { session } from './session'
import { useAnalysisSetting } from './useAnalysisSetting'
import { updateRouteQuery, useMonitorQuery } from './navigation'
import OpsDialog from './OpsDialog.vue'

const props = defineProps<{ point:string; name:string }>()
const params = useMonitorQuery()
const validMonth = (s:string) => /^20\d{2}-(0[1-9]|1[0-2])$/.test(s)
const date = computed(() => {
  const month = params.value.get('month') ?? ''
  return validMonth(month) ? month : recentClosedMonth(Date.now())
})
const previous = computed(() => moveMonth(date.value,-1))
const scope = computed(() => ({ point:props.point,date:date.value }))
const { value,revision,state,warning,remote,writable,readOnly,save,reload } =
  useAnalysisSetting('electricity-bill',scope,decodeBill)
const prior = useAnalysisSetting('electricity-bill',computed(() =>
  validMonth(previous.value) ? { point:props.point,date:previous.value } : undefined),decodeBill)
const last = computed(() => prior.state.value === 'ready' ? prior.value.value : null)
const draft = ref<Bill>(newBill())
const saved = ref('')
const busy = computed(() => state.value === 'reading' || state.value === 'saving')
const dirty = computed(() => JSON.stringify(draft.value) !== JSON.stringify(value.value ?? newBill()))
const label = computed(() => !remote.value ? '本页测算' : busy.value ? (state.value === 'reading' ? '读取中' : '保存中')
  : state.value === 'stale' ? '待复核' : (revision.value ? 'V'+revision.value : '新底稿') + (readOnly.value ? ' · 只读' : dirty.value ? ' · 未保存' : ''))
const issues = computed(() => errorsForBill(draft.value))
const result = computed(() => calculateBill(draft.value))
const bridge = computed(() => last.value && result.value ? compareMonths(draft.value,result.value,last.value) : null)
const pending = shallowRef<() => void>()
const requestChange = (action:() => void) => {
  if (state.value === 'saving') return
  if (dirty.value) pending.value = action
  else action()
}
defineExpose({requestChange})
function proceed() {
  const action = pending.value
  pending.value = undefined
  action?.()
}
function selectMonth(next:string, el?:HTMLInputElement) {
  if (el) el.value = date.value
  if (validMonth(next) && next !== date.value) requestChange(() => updateRouteQuery({ month:next }))
}
function loadDraft() {
  draft.value = value.value ? structuredClone(value.value) : newBill()
  saved.value = ''
}
watch([scope,() => session.value?.user?.id,remote,readOnly], () => {
  pending.value = undefined
  loadDraft()
}, {flush:'sync'})
watch(value,loadDraft,{flush:'sync'})
async function refresh() {
  if (!remote.value) { loadDraft(); return }
  void prior.reload()
  if (await reload()) loadDraft()
}
async function store() {
  if (!writable.value || !result.value || !dirty.value) return
  if (await save(draft.value,revision.value)) saved.value = '已保存'
}
function reuse() {
  const old = last.value
  if (!old || dirty.value || value.value) return
  draft.value = { ...structuredClone(old),peak:'',invoice:'',adjustBase:'',adjustPercent:'',other:'',
    bands: old.bands.map(({price}) => ({price,kwh:''})) }
}
function exportReview() {
  if (!result.value) return
  const csv = billCsv(draft.value,result.value,props.name+' · '+props.point,date.value,label.value,last.value)
  downloadReportCsv(csv,'月度电费-'+date.value+'-'+props.point+'.csv')
}
const archiveAllowed = computed(() => remote.value && props.point === 'in1.p' && canOpen('metering') && !platformRouteRestriction('metering'))
const archive = shallowRef<ArchivedBill>()
const archiveStatus = ref('')
let request:AbortController | undefined
watch([scope,archiveAllowed,() => session.value?.user?.id],() => {
  request?.abort()
  archive.value = undefined
  archiveStatus.value = ''
},{flush:'sync'})
onBeforeUnmount(() => request?.abort())
async function checkMeter() {
  if (!archiveAllowed.value) return
  request?.abort()
  const task = request = new AbortController()
  archiveStatus.value = '正在读取'
  archive.value = undefined
  try {
    const book = await readStationBook(task.signal)
    if (task.signal.aborted) return
    const supply = book.meters.find(m => m.medium === 'electricity' && m.role === 'supply')
    archive.value = book.bills.find(b => b.period === date.value && b.medium === 'electricity' && b.meterId === supply?.id)
    archiveStatus.value = archive.value ? '' : '本月总表未归档'
  } catch {
    if (!task.signal.aborted) archiveStatus.value = '总表读取失败'
  }
}
function importMeter() {
  if (!archive.value || dirty.value || value.value) return
  const kwh = fixedText((BigInt(archive.value.usage)+500n)/1000n,3,false)
  draft.value.bands[5] = { kwh,price:fixedText(archive.value.rate,4,false) }
}
const terms = [
  ['capacity','kVA'],['capacityPrice','元/kVA'],['peak','kW'],['demandPrice','元/kW'],
  ['contract','kW'],['allowance','%'],['multiplier','倍'],
] as const
const options: Mode[] = ['capacity','actual','contract']
const sensitivity = computed(() => {
  if (!result.value || !draft.value.peak || !draft.value.demandPrice || draft.value.mode === 'none') return []
  const [whole, fraction=''] = draft.value.peak.split('.')
  const observed = BigInt(whole + fraction.padEnd(3,'0'))
  if (observed < 10n) return []
  return [80n,90n,100n,110n,120n].map(scale => {
    const peak = (observed*scale+50n)/100n
    return { factor:String(scale),peak, fees:basicCharges(draft.value,peak).fees }
  })
})
const changed = (n:bigint|null) => n == null || n === 0n ? '' : n > 0n ? 'higher' : 'lower'
</script>

<template>
  <section class="bill" aria-label="月度电费复核" :aria-busy="state === 'reading' || prior.state.value === 'reading'">
    <div class="bill-bar">
      <div class="period">
        <button aria-label="上一账期" :disabled="busy || !validMonth(previous)" @click="selectMonth(previous)"><ChevronLeft :size="16"/></button>
        <input aria-label="账期" type="month" min="2000-01" max="2099-12" :value="date" :disabled="busy"
          @change="selectMonth(($event.target as HTMLInputElement).value,$event.target as HTMLInputElement)" />
        <button aria-label="下一账期" :disabled="busy || !validMonth(moveMonth(date,1))" @click="selectMonth(moveMonth(date,1))"><ChevronRight :size="16"/></button>
      </div>
      <span role="status">{{ label }} {{ dirty ? '' : saved }}</span>
      <div class="tools">
        <button v-if="last && !value && !dirty && !readOnly" @click="reuse">沿用上月单价与合同</button>
        <button :disabled="busy" @click="requestChange(refresh)"><RefreshCw :size="14"/>{{ remote ? '重读底稿' : '清空' }}</button>
        <button :disabled="!result || busy" @click="exportReview"><Download :size="14"/>导出复核表</button>
        <button v-if="remote && !readOnly" class="primary" :disabled="!writable || !dirty || !result" @click="store"><Save :size="14"/>保存底稿</button>
      </div>
    </div>
    <div v-if="warning" class="message" role="alert">{{ warning }}{{ dirty ? ' · 当前输入已保留，可先导出' : '' }}</div>
    <div class="bill-layout">
      <div class="inputs">
        <section class="business-surface">
          <header><h2>电量与单价</h2><span>按账单录入，单一价与分时价选其一</span></header>
          <fieldset :disabled="busy || readOnly">
            <div class="band labels"><span>时段</span><span>电量 / kWh</span><span>元/kWh</span><span>金额 / 元</span></div>
            <div v-for="(band,i) in draft.bands" :key="i" class="band">
              <span>{{ billKinds[i] }}</span>
              <input :aria-label="billKinds[i]+'电量'" v-model.trim="band.kwh" inputmode="decimal" maxlength="32" />
              <input :aria-label="billKinds[i]+'单价'" v-model.trim="band.price" inputmode="decimal" maxlength="32" />
              <output>{{ money(bandAmount(band)) }}</output>
            </div>
          </fieldset>
          <footer v-if="archiveAllowed">
            <button @click="checkMeter">核对总表归档</button>
            <span v-if="archiveStatus">{{ archiveStatus }}</span>
            <span v-if="archive">{{ archive.meterId }} · {{ fixedText(archive.usage,6) }} kWh · {{ fixedText(archive.rate,4) }} 元/kWh</span>
            <span v-if="archive && result">录入减总表 {{ fixedText(result.energy*1000n-BigInt(archive.usage),6) }} kWh</span>
            <button v-if="archive && !value && !dirty && writable" @click="importMeter">按单一价带入（电量保留三位）</button>
          </footer>
        </section>
        <section class="business-surface">
          <header><h2>基本电费</h2><span>按月计 · 选定方式计入合计</span></header>
          <fieldset :disabled="busy || readOnly">
            <div class="modes" role="group" aria-label="基本费方式">
              <button v-for="(name,key) in billModes" :key="key" :aria-pressed="draft.mode===key" @click="draft.mode=key">{{ name }}</button>
            </div>
            <div class="fields" v-if="draft.mode !== 'none'">
              <label v-for="[key,unit] in terms" :key="key">
                <span :class="{ required:requiredBasic[draft.mode].includes(key) }">{{ billFields[key] }} / {{ unit }}</span>
                <input v-model.trim="draft[key]" :aria-label="billFields[key]" inputmode="decimal" maxlength="32" :placeholder="requiredBasic[draft.mode].includes(key)?'必填':'用于比选'" />
              </label>
            </div>
          </fieldset>
        </section>
        <section class="business-surface">
          <header><h2>分项费用</h2><span>已含在电量单价内的项目留空</span></header>
          <fieldset class="fields" :disabled="busy || readOnly">
            <label v-for="key in unitKeys" :key="key"><span>{{ billFields[key] }}（元/kWh）</span>
              <input :aria-label="billFields[key]" v-model.trim="draft[key]" inputmode="decimal" maxlength="32" /></label>
            <label v-for="key in (['adjustBase','adjustPercent','other','invoice'] as const)" :key="key">
              <span>{{ billFields[key] }} / {{ key==='adjustPercent'?'%':'元' }}</span>
              <input :aria-label="billFields[key]" v-model.trim="draft[key]" maxlength="32" :inputmode="key==='adjustBase'?'decimal':'text'"
                :placeholder="key==='adjustPercent'?'奖减为负，罚增为正':key==='other'?'可正可负':''" />
            </label>
          </fieldset>
        </section>
      </div>
      <div class="results">
        <section class="business-surface">
          <header><h2>账单复核</h2><span>元 · 分项四舍五入到分</span></header>
          <div class="headline">
            <div><span>核算合计</span><strong data-test="bill-total">{{ money(result?.total) }}</strong></div>
            <div><span>综合单价（元/kWh）</span><strong>{{ result?.mean != null ? decimal(result.mean,4) : '—' }}</strong></div>
          </div>
          <div class="message" v-if="issues.length && !busy" :class="{quiet:!dirty}" role="status">{{ issues[0] }}{{ issues.length>1?' · 另有 '+(issues.length-1)+' 项':'' }}</div>
          <dl>
            <div><dt>电量费 <small v-if="result">{{ fixedText(result.energy,3) }} kWh</small></dt><dd>{{ money(result?.power) }}</dd></div>
            <div v-for="(key,i) in unitKeys" :key="key"><dt>{{ billFields[key] }}</dt><dd>{{ money(result?.unitsByType[i].amount) }}</dd></div>
            <div><dt>基本电费 <small>{{ billModes[draft.mode] }}</small></dt><dd>{{ money(result?.base) }}</dd></div>
            <div><dt>力调电费</dt><dd>{{ money(result?.adjustment) }}</dd></div>
            <div><dt>其他调整</dt><dd>{{ money(draft.other ? result?.other : null) }}</dd></div>
            <div><dt>账单应付</dt><dd>{{ money(result?.delta != null ? result.total-result.delta : null) }}</dd></div>
            <div class="balance"><dt>差额 · 核算减应付</dt><dd :class="{mismatch:result?.delta, match:result?.delta===0n}">{{ difference(result?.delta) }}</dd></div>
          </dl>
        </section>
        <section v-if="draft.mode !== 'none'" class="business-surface">
          <header><h2>基本费比选</h2><span>其他分项不变 · 元</span></header>
          <table><thead><tr><th>方式</th><th>基本费</th><th>比选定方式</th></tr></thead>
            <tbody><tr v-for="key in options" :key="key" :class="{chosen:draft.mode===key}">
              <th>{{ billModes[key] }}</th><td>{{ money(result?.basic.fees[key]) }}</td>
              <td :class="changed(result && result.basic.fees[key]!=null ? result.basic.fees[key]-result.base : null)">
                {{ difference(result && result.basic.fees[key]!=null ? result.basic.fees[key]-result.base : null) }}</td>
            </tr></tbody>
          </table>
          <dl v-if="result">
            <div v-if="result.basic.crossover!=null"><dt>容量与实际需量等费点</dt><dd>{{ fixedText(result.basic.crossover,3) }} kW</dd></div>
            <div v-if="result.basic.ceiling!=null"><dt>合同宽限上限</dt><dd>{{ fixedText(result.basic.ceiling,8) }} kW</dd></div>
            <div v-if="result.basic.excess!=null"><dt>合同内 / 超限费</dt><dd>{{ money(result.basic.signedBase) }} / {{ money(result.basic.excess) }}</dd></div>
          </dl>
          <details v-if="sensitivity.length">
            <summary>最大需量敏感性 · ±20%</summary>
            <table><thead><tr><th>需量 / kW</th><th>实际需量费</th><th>合同需量费</th></tr></thead>
              <tbody><tr v-for="s in sensitivity" :key="s.factor" :class="{chosen:s.factor==='100'}">
                <th>{{ fixedText(s.peak,3) }}</th><td>{{ money(s.fees.actual) }}</td><td>{{ money(s.fees.contract) }}</td>
              </tr></tbody>
            </table>
          </details>
          <footer>合同基本费＝合同需量 × 单价＋超过宽限上限的需量 × 单价 × 倍率</footer>
        </section>
        <section v-if="remote && validMonth(previous)" class="business-surface">
          <header><h2>环比拆分</h2><span>较 {{ previous }} · 元</span></header>
          <dl v-if="bridge">
            <div v-for="[title,n] in bridge.items" :key="title"><dt>{{ title }}</dt><dd :class="changed(n)">{{ difference(n) }}</dd></div>
            <div class="balance"><dt>合计变化</dt><dd :class="changed(bridge.total)">{{ difference(bridge.total) }}</dd></div>
          </dl>
          <footer v-if="bridge">同档位以本月电量、上月单价重算，分解量价差。</footer>
          <footer v-else>{{ prior.warning.value || (prior.state.value==='reading' ? '读取中' : last?'待本月录入完整':'该回路上月未保存底稿') }}</footer>
        </section>
      </div>
    </div>
    <OpsDialog v-if="pending" title="放弃未保存的底稿？" :subtitle="date+' · '+name" @close="pending=undefined">
      <div class="tools"><button @click="pending=undefined">继续编辑</button><button @click="proceed">放弃修改</button></div>
    </OpsDialog>
  </section>
</template>
<style scoped src="./electricityBill.css"></style>
