<script setup lang="ts">
import { vRowSelection } from './rowSelection'
import { computed, ref, watch } from 'vue'
import { Download } from 'lucide-vue-next'
import { siteDate, siteDateTime } from './energyCalendar'
import { coverageText, downloadReportCsv, type EnergyHours, type Span } from './energy'
import { solarDecimal as fmt, solarNumber, type PvSamples } from './solarPlant'
import { projectName } from './projectProfile'
import { session } from './session'
import type { SolarDevice, SolarHistory } from './solarFleet'
import { cleaningReturn, peers, planDate, strings, underproduction } from './solarDiagnosis'

const props = defineProps<{ site:string; device?:string; devices:SolarDevice[]; scope:string; hours:EnergyHours
  history:SolarHistory; range:Span; periods:Span[]; samples:PvSamples; capacity?:number; rated?:number
  price:number|null; performance:number|string; pending:boolean; error:boolean }>()
const emit = defineEmits<{locate:[start:number]; select:[code:string]}>()
const views = ['欠发复核','逆变器对比','组串离散','清洗计划']
const tab = ref(0)
const target = ref('')
const current = ref('')
const last = ref('')
const interval = ref('')
const cost = ref('')
const extra = ref('')
const message = ref('')
const today = siteDate(Date.now())
const unitPrice = ref('')
const key = computed(()=> 'huineng.solar.clean.v1/'+JSON.stringify([projectName,props.site,session.value?.mode,
  session.value?.user?.id,props.device,props.devices.map(d=>[d.gatewayId,d.code,d.link?.mode])]))
watch(key,()=>{
  current.value = target.value = last.value = interval.value = cost.value = extra.value = unitPrice.value = message.value = ''
  try {
    const stored = JSON.parse(localStorage.getItem(key.value) ?? 'null')
    if (stored && typeof stored.last==='string' && typeof stored.interval==='string') {
      last.value = stored.last
      interval.value = stored.interval
      message.value = '已载入本机计划'
    }
  } catch { message.value = '本机计划不可用' }
},{immediate:true})
const pr = computed(()=>solarNumber(target.value || props.performance,100))
const checks = computed(()=>underproduction(props.samples,props.hours,props.periods,props.capacity,props.rated,pr.value))
const compare = computed(()=>peers(props.devices,props.history,props.hours,props.range))
const group = computed(()=>strings(current.value))
const schedule = computed(()=>planDate(last.value,Number(interval.value),today))
const payback = computed(()=>cleaningReturn(solarNumber(cost.value,1e9),solarNumber(extra.value,1e8),
  unitPrice.value ? solarNumber(unitPrice.value,1e5) : props.price))
const label = (start:number)=>siteDateTime(start).slice(5,props.hours===24 ? 16 : 10)
const dateRange = computed(()=>label(props.range.start)+' – '+siteDateTime(props.range.end).slice(5))
const desc = computed(()=>['同期采样','同窗比较','现场录入','本机计划'][tab.value])
function save(clear=false) {
  try {
    if (clear) {
      localStorage.removeItem(key.value)
      last.value = interval.value = ''
    } else if (schedule.value) localStorage.setItem(key.value,JSON.stringify({last:last.value,interval:interval.value}))
    message.value = clear ? '已删除本机计划' : '已保存至本机'
  } catch { message.value = '本机存储不可用' }
}
function exportRows() {
  const rows:(string|number|null)[][] = [['项目',props.site,'范围',tab.value===1 ? '全站' : props.scope,'来源',desc.value]]
  if (tab.value===0) rows.push(['直流容量 kWp',props.capacity??null,'目标 PR %',pr.value],['时段','同窗覆盖','面辐照 kWh/m²','发电 kWh','估算基准 kWh','欠发 kWh','PR %','含补传'],
    ...checks.value.rows.map(r=>[siteDateTime(r.start),r.coverage,r.irradiation,r.energy,r.expected,r.gap,r.pr,r.recovered?'是':'否']))
  if (tab.value===1) rows.push(['周期',dateRange.value,'同窗覆盖',compare.value.coverage],['逆变器','通道','直流 kWp','发电 kWh','等效小时','PR %','偏离中位数 pp','含补传'],
    ...compare.value.rows.map(r=>[r.device.name,r.device.gatewayId,r.dc??null,r.energy,r.specific,r.pr,r.delta,r.recovered?'是':'否']))
  if (tab.value===2 && group.value.rows) rows.push(['离散率 %',group.value.cv],['组串','电流 A','偏离均值 %'],
    ...group.value.rows.map(r=>[r.id,r.value,r.diff]))
  if (tab.value===3 && schedule.value) rows.push(['上次清洗','间隔天数','计划日期','预计回收天数'],[last.value,interval.value,schedule.value.next,payback.value])
  downloadReportCsv(rows,'光伏-'+views[tab.value]+'.csv')
}
</script>

<template>
  <section class="solar-surface solar-check" aria-label="光伏运维分析">
    <header class="solar-card-head">
      <div class="business-segments" role="group" aria-label="光伏运维分析分类">
        <button v-for="(name,i) in views" :key="i" type="button" :aria-pressed="tab===i" @click="tab=i">{{ name }}</button>
      </div>
      <span>{{ tab===1 ? '全站' : scope }} · {{ tab<2 ? dateRange : desc }}</span>
      <button type="button" class="button outline" @click="exportRows" :disabled="tab===2 ? !group.rows : tab===3 ? !schedule : pending">
        <Download :size="14" />导出{{ views[tab] }}</button>
    </header>
    <p v-if="tab<2 && (pending||error)" role="status">{{ pending ? '正在读取历史…' : '部分历史不可用，仅核对已有样本' }}</p>
    <template v-if="tab===0">
      <div class="inputs">
        <label>目标 PR · %<input v-model="target" inputmode="decimal" maxlength="10" :placeholder="String(performance || '按项目输入')" /></label>
        <span>参与对标<b>{{ checks.evaluated }} 段</b></span><span>低于基准<b>{{ checks.evaluated ? checks.below : '—' }} 段</b></span>
        <span>基准电量<b>{{ fmt(checks.expected) }} kWh</b></span><span>估算欠发<b>{{ fmt(checks.gap) }} kWh</b></span>
      </div>
      <p v-if="!capacity">缺少直流装机容量，请核对设备绑定或下方测算参数。</p>
      <p v-else-if="!pr">请输入大于 0 且不超过 100 的目标 PR。</p>
      <p v-else-if="!checks.evaluated">暂无同时具备有功和正辐照量的时段。</p>
      <div v-if="checks.evaluated" class="solar-table-scroll" tabindex="0">
        <table class="solar-table">
          <thead><tr><th>时段</th><th>同窗覆盖</th><th>面辐照 (kWh/m²)</th><th>已发 (kWh)</th><th>基准 (kWh)</th><th>欠发 (kWh)</th><th>PR (%)</th></tr></thead>
          <tbody><tr v-for="r in checks.rows.filter(r=>r.expected!==null)" :key="r.start">
            <th><button type="button" class="locate" @click="emit('locate',r.start)">{{ label(r.start) }}</button> {{ r.recovered ? '补传' : '' }}</th>
            <td>{{ coverageText(r.coverage) }}</td><td>{{ fmt(r.irradiation,3) }}</td>
            <td>{{ fmt(r.energy) }}</td><td>{{ fmt(r.expected) }}</td><td :class="{warn:(r.gap??0)>.005}">{{ fmt(r.gap) }}</td><td>{{ fmt(r.pr) }}</td>
          </tr></tbody>
        </table>
      </div>
      <p>5 分钟趋势 · 同窗面辐照 × 直流装机 × 目标 PR，{{ rated ? '按交流额定限幅' : '未提供交流额定，未限幅' }}。各时段仅累计正缺口。</p>
    </template>
    <template v-else-if="tab===1">
      <p v-if="devices.length<2">当前仅接入一台逆变器，暂无同站对照。</p>
      <p v-else>同窗覆盖 {{ coverageText(compare.coverage) }} · PR 中位数 {{ fmt(compare.median) }} % · 只比较所有设备同时有效的时段</p>
      <div class="solar-table-scroll" tabindex="0">
        <table class="solar-table">
          <thead><tr><th>逆变器</th><th>来源</th><th>装机 (kWp)</th><th>发电 (kWh)</th><th>等效小时</th><th>PR (%)</th><th>偏离中位数 (百分点)</th></tr></thead>
          <tbody><tr v-row-selection v-for="r in compare.rows" :key="r.device.code">
            <th><button data-row-select type="button" class="locate" @click="emit('select',r.device.code)">{{ r.device.name }}</button></th>
            <td>{{ r.device.gatewayId }}{{ r.recovered ? ' · 补传' : '' }}</td><td>{{ fmt(r.dc) }}</td><td>{{ fmt(r.energy) }}</td>
            <td>{{ fmt(r.specific,3) }}</td><td>{{ fmt(r.pr) }}</td><td>{{ fmt(r.delta) }}</td>
          </tr></tbody>
        </table>
      </div>
      <p v-if="!compare.coverage">缺少全站共同有功记录。</p>
      <p v-else-if="compare.median===null">至少两台设备具备装机容量和同窗正辐照量时，才计算 PR 偏差。</p>
    </template>
    <template v-else-if="tab===2">
      <div class="strings">
        <label>现场同期电流 · A
          <textarea v-model="current" rows="6" maxlength="16384" placeholder="每行填写组串编号和电流，用空格或逗号分隔。也可粘贴一列电流。"></textarea>
        </label>
        <div>
          <p v-if="group.error" role="alert" class="warn">{{ group.error }}</p>
          <p v-else-if="!group.rows">网关未配置逐串电流，请录入同朝向、同规格的 2–256 路同期读数。</p>
          <template v-else>
            <p>平均 {{ fmt(group.mean,3) }} A · 离散率 {{ fmt(group.cv) }} % · 零电流 {{ group.zero }} 路</p>
            <div class="solar-table-scroll">
              <table class="solar-table"><thead><tr><th>组串</th><th>电流 (A)</th><th>偏离均值 (%)</th></tr></thead>
              <tbody><tr v-for="row in group.rows" :key="row.id"><th>{{ row.id }}</th><td>{{ fmt(row.value,3) }}</td><td>{{ fmt(row.diff) }}</td></tr></tbody></table>
            </div>
          </template>
        </div>
      </div>
      <p>离散率按总体标准差除以均值计算。零电流参与统计，均值为零时不计算百分比。输入仅在本页保留。</p>
    </template>
    <template v-else>
      <div class="inputs" @input="message=''">
        <label>上次清洗<input v-model="last" type="date" :max="today" /></label>
        <label>清洗间隔 · 天<input v-model="interval" inputmode="numeric" maxlength="4" placeholder="1–3650" /></label>
        <span>下次计划<b>{{ schedule?.next || '—' }}</b></span>
        <span>距计划日<b :class="{warn:schedule && schedule.remaining<0}">{{ !schedule?'—':schedule.remaining<0?'逾期 '+(-schedule.remaining)+' 天':schedule.remaining===0?'今天':schedule.remaining+' 天' }}</b></span>
      </div>
      <div class="inputs">
        <label>清洗成本 · 元<input v-model="cost" inputmode="decimal" maxlength="12" /></label>
        <label>预计日增发 · kWh<input v-model="extra" inputmode="decimal" maxlength="12" /></label>
        <label>电价 · 元/kWh<input v-model="unitPrice" inputmode="decimal" maxlength="10" :placeholder="String(props.price??'')" /></label>
        <span>预计回收期<b>{{ payback??'—' }} 天</b></span>
      </div>
      <footer>
        <button type="button" class="button outline" :disabled="!schedule" @click="save()">保存本机计划</button>
        <button type="button" class="button outline" @click="save(true)">清除计划</button>
        <span role="status">{{ message || '仅保存清洗日期与间隔，费用试算不入库' }}</span>
      </footer>
    </template>
  </section>
</template>

<style scoped>
.solar-check { min-width:0; container-type:inline-size; }
.solar-check .solar-card-head,footer { display:flex; align-items:center; flex-wrap:wrap; gap:8px; }
.solar-card-head .business-segments { margin-right:auto; max-width:100%; flex-wrap:wrap; }
.solar-check p,footer,.inputs,.strings { margin:0; padding:10px 16px; }
.solar-check p,.solar-card-head span,footer span,.inputs,.strings label { font-size:12px; color:var(--pv-label); }
.inputs,.strings { display:grid; grid-template-columns:repeat(auto-fit,minmax(124px,1fr)); gap:12px; }
.inputs>* { display:grid; gap:6px; align-content:start; min-width:0; }
.inputs b { font-size:16px; color:var(--theme-text); line-height:32px; overflow-wrap:anywhere; }
.inputs input,textarea { box-sizing:border-box; min-width:0; width:100%; min-height:32px; padding:4px 8px; background:var(--theme-row); color:var(--theme-text); border:1px solid var(--pv-line); font-size:13px; }
textarea { display:block; margin-top:8px; resize:vertical; }
.strings { grid-template-columns:minmax(0,1fr) minmax(0,2fr); }
.strings>div { min-width:0; }
.solar-check .solar-table-scroll { max-height:248px; }
.solar-table thead { position:sticky; top:0; }
.solar-check .warn { color:var(--theme-warning); }
.locate { padding:2px; border:0; background:none; color:var(--theme-link); font:inherit; }
.locate:hover { text-decoration:underline; }
@container (max-width:540px) {
  .strings { grid-template-columns:minmax(0,1fr); }
  .inputs { grid-template-columns:repeat(2,minmax(0,1fr)); gap:8px; }
  .solar-check .solar-card-head,.solar-check p,footer,.inputs,.strings { padding:8px; }
  .solar-card-head .business-segments { display:grid; grid-template-columns:1fr 1fr; width:100%; }
}
</style>
