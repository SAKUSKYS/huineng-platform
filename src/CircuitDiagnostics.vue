<script setup lang="ts">
import { computed, ref, shallowRef, watch } from 'vue'
import { Activity, ChevronDown } from 'lucide-vue-next'
import { apiFetch, session } from './session'
import { routeHref } from './navigation'
import { projectName } from './projectProfile'
import { siteDateTime } from './energyCalendar'
import { alarmDuration } from './alarmAnalysis'
import { decimal, endurance, estimateLosses, validDiagnosis, type Diagnosis, type Metric, type Parameters } from './circuitDiagnostics'

const props = defineProps<{device:string; days:number; refresh:number; offline:boolean}>()
const expanded = ref(false)
const pane = ref('health')
const pending = ref(false)
const error = ref('')
const reload = ref(0)
const result = shallowRef<Diagnosis>()
const params = ref<Parameters>({})
const notice = ref('')
const confirmed = ref(false)
const meter = computed(() => result.value?.metrics.find(m => m.point === result.value?.transformerPoint))
const switching = computed(() => result.value?.switching)
const lifetime = computed(() => endurance(params.value))
const loss = computed(() => estimateLosses(params.value, meter.value))
const invalid = computed(() => {
  const p = params.value
  if ((p.rated || p.counter) && !lifetime.value) return '额定循环和计数器读数需填整数，额定循环应大于零'
  if ((p.capacity || p.core || p.copper) && !loss.value) return '请填写三项正数铭牌参数'
  if (result.value?.metrics.some(m => p[m.point] && limit(m) === null)) return '请核对上限数值，仅温度可填负数'
  return ''
})
function limit(metric:Metric) {
  const upper = decimal(params.value[metric.point])
  return upper !== null && (upper >= 0 || metric.unit === '℃') ? upper : null
}
function exceeds(metric:Metric) {
  const upper = limit(metric)
  return upper !== null && metric.maximum !== null && metric.maximum > upper
}
function number(value?:number|null, unit='') {
  if (value == null || !Number.isFinite(value)) return '—'
  const text = value > 0 && value < .001 ? '<0.001' : +value.toFixed(3)
  return String(text) + (unit ? ' ' + unit : '')
}
function time(value:number|null) {
  return value ? siteDateTime(value,true).slice(5) : '—'
}
function key(data:Diagnosis) {
  return 'huineng.circuit.v1/' + JSON.stringify([projectName,session.value?.mode,session.value?.user?.id,
    data.gatewayId,data.source,data.device])
}
function restore(data:Diagnosis) {
  params.value = {}
  notice.value = ''
  try {
    const values = JSON.parse(localStorage.getItem(key(data)) ?? '{}')
    for (const name of ['counter','rated','core','copper','capacity',...data.metrics.map(m => m.point)]) {
      if (typeof values?.[name] === 'string') params.value[name] = values[name]
    }
  } catch { notice.value = '无法读取本机参数' }
}
function save(clear=false) {
  if (!result.value || (!clear && invalid.value)) return
  try {
    if (clear) {
      localStorage.removeItem(key(result.value))
      params.value = {}
      confirmed.value = false
    } else localStorage.setItem(key(result.value),JSON.stringify(params.value))
    notice.value = clear ? '本机参数已清除' : '已存至本机'
  } catch { notice.value = '本机存储不可用' }
}
watch([expanded,()=>props.device,()=>props.days,()=>props.refresh,reload,()=>session.value?.user?.id],
  async ([open, device, days,,,user], prior, cleanup) => {
    const controller = new AbortController()
    cleanup(() => controller.abort())
    pending.value = false
    if (prior?.[1] !== device || prior?.[5] !== user) {
      pane.value = 'health'
      confirmed.value = false
      result.value = undefined
      params.value = {}
    }
    if (!open) return
    error.value = ''
    pending.value = true
    try {
      const query = new URLSearchParams({device,days:String(days)})
      const response = await apiFetch('/api/circuit-diagnostics?' + query,{
        cache:'no-store',signal:AbortSignal.any([controller.signal,AbortSignal.timeout(15_000)]),
      })
      if (!response.ok) throw new Error()
      const reply:Diagnosis = await response.json()
      if (!validDiagnosis(reply,device,days)) throw new Error()
      if (controller.signal.aborted) return
      if (!result.value || key(result.value) !== key(reply)) {
        restore(reply)
        confirmed.value = false
      }
      result.value = reply
      if ((!switching.value && pane.value === 'switch') || (!meter.value && pane.value === 'loss')) pane.value = 'health'
    } catch {
      if (!controller.signal.aborted) error.value = '设备诊断读取失败'
    } finally {
      if (!controller.signal.aborted) pending.value = false
    }
  })
</script>

<template>
  <section class="business-surface diagnostic" aria-label="设备诊断" @input="notice=''">
    <button class="disclosure" type="button" :aria-expanded="expanded" @click="expanded=!expanded">
      <Activity :size="16" /><strong>设备诊断</strong><small>{{ device }}</small>
      <ChevronDown class="chevron" :size="16" />
    </button>
    <template v-if="expanded">
      <p v-if="pending" role="status">读取采样记录…</p>
      <p v-else-if="error" role="alert">{{ error }} <button type="button" class="ops-button" @click="reload++">重试</button></p>
      <template v-else-if="result">
        <div class="bar">
          <div class="business-segments" role="group" aria-label="设备诊断分类">
            <button type="button" :aria-pressed="pane==='health'" @click="pane='health'">健康测点</button>
            <button v-if="switching" type="button" :aria-pressed="pane==='switch'" @click="pane='switch'">开关寿命</button>
            <button v-if="meter" type="button" :aria-pressed="pane==='loss'" @click="pane='loss'">主变经济运行</button>
          </div>
          <small>{{ result.name }} · {{ time(result.generatedAt) }}</small>
          <small v-if="offline || result.stale" class="warning">当前值失效</small>
          <small v-if="result.partial" class="warning">仅统计最近记录</small>
        </div>
        <template v-if="pane==='health'">
          <div v-if="result.metrics.length" class="readings">
            <div class="reading headings">
              <span>测点 / 单位</span><span>当前</span><span>时均</span><span>最高 / 时刻</span>
              <span>覆盖 / 补传</span><span>复核上限</span>
            </div>
            <div v-for="m in result.metrics" :key="m.point" class="reading" :class="{exceeds:exceeds(m)}">
              <a :href="routeHref('history',{point:m.point,hours:days*24,at:m.peakAt ?? undefined})">
                {{ m.label }} · {{ m.unit }}<small>{{ m.point }}</small>
              </a>
              <span data-title="当前">{{ offline || m.stale ? '失效' : number(m.current) }}</span>
              <span data-title="时均">{{ number(m.mean) }}</span>
              <span data-title="最高" class="peak">{{ number(m.maximum) }}
                <small>{{ time(m.peakAt) }}</small>
              </span>
              <span data-title="覆盖">{{ number(m.coverage,'%') }}<small>补传 {{ m.backfillCount }} 条</small></span>
              <label><small>复核上限</small>
                <input v-model="params[m.point]" :aria-label="m.label+'复核上限'" inputmode="decimal" maxlength="16" placeholder="未设" />
                <b v-if="exceeds(m)" class="warning">峰值超限</b>
              </label>
            </div>
          </div>
          <p v-else>本回路仅有开关状态，暂无模拟量测点。</p>
          <p v-if="result.metrics.length">按有效时长加权，缺测不计。复核上限仅用于本次对比，不修改告警规则。</p>
        </template>
        <template v-else-if="switching && pane==='switch'">
          <dl>
            <div><dt>完整合分循环</dt><dd>{{ switching.observedMs ? switching.cycles : '—' }}</dd></div>
            <div><dt>合闸 / 分闸</dt><dd>{{ switching.observedMs ? switching.closes+' / '+switching.opens : '—' }}</dd></div>
            <div><dt>开关覆盖率</dt><dd>{{ number(switching.coverage,'%') }}</dd></div>
            <div><dt>补传样本</dt><dd>{{ switching.backfillCount }}</dd></div>
          </dl>
          <div class="fields">
            <label>额定机械循环次数<input v-model="params.rated" inputmode="numeric" maxlength="10" placeholder="厂家额定值" /></label>
            <label>累计机械循环次数<input v-model="params.counter" inputmode="numeric" maxlength="10" placeholder="现场计数器" /></label>
          </div>
          <dl v-if="lifetime">
            <div><dt>额定次数使用率</dt><dd :class="{warning:lifetime.reached}">{{ number(lifetime.used,'%') }}</dd></div>
            <div><dt>距额定次数</dt><dd>{{ lifetime.reached ? '已达额定次数' : lifetime.remaining+' 次' }}</dd></div>
          </dl>
          <p>连续合闸后分闸计一次。机械次数以同口径计数器为准，区间记录不累加，不推算电气寿命。</p>
        </template>
        <template v-else-if="meter && pane==='loss'">
          <dl>
            <div><dt>视在功率测点</dt><dd>{{ meter.point }}</dd></div>
            <div><dt>带载时长</dt><dd>{{ alarmDuration(meter.loadedMs ?? null) }}</dd></div>
            <div><dt>等效负载</dt><dd>{{ number(meter.loadedRms,'kVA') }}</dd></div>
            <div><dt>测点补传</dt><dd>{{ meter.backfillCount }} 条</dd></div>
          </dl>
          <label v-if="!result.template" class="confirm">
            <input v-model="confirmed" type="checkbox" />确认此测点反映主变负载
          </label>
          <div class="fields">
            <label>额定容量 · kVA<input v-model="params.capacity" inputmode="decimal" maxlength="16" placeholder="铭牌容量" /></label>
            <label>空载损耗 · W<input v-model="params.core" inputmode="decimal" maxlength="16" placeholder="空载试验值" /></label>
            <label>额定负载损耗 · W<input v-model="params.copper" inputmode="decimal" maxlength="16" placeholder="负载试验值" /></label>
          </div>
          <dl v-if="loss && (confirmed || result.template)">
            <div><dt>等效负载率</dt><dd>{{ number(loss.load && loss.load*100,'%') }}</dd></div>
            <div><dt>理论效率峰值负载</dt><dd>{{ loss.ratio > 1 ? '超出额定范围' : number(loss.target,'kVA') }}</dd></div>
            <div><dt>固定 / 可变损耗 · kWh</dt><dd>{{ number(loss.fixed) }} / {{ number(loss.variable) }}</dd></div>
            <div><dt>估算带载损耗</dt><dd>{{ number(loss.total,'kWh') }}</dd></div>
          </dl>
          <p v-if="!meter.loadedMs" class="warning">缺少连续带载记录</p>
          <p>仅计正负载时段，按恒定电压和功率因数估算。负载损耗按负载率平方折算，未作温度校正。</p>
        </template>
        <footer>
          <button class="ops-button" type="button" :disabled="!!invalid" @click="save()">保存本机参数</button>
          <button class="ops-button" type="button" @click="save(true)">清空参数</button>
          <small role="status" :class="{warning:invalid}">{{ invalid || notice }}</small>
        </footer>
      </template>
    </template>
  </section>
</template>

<style scoped>
.diagnostic { min-width:0; container-type:inline-size; font-variant-numeric:tabular-nums; }
.disclosure,.bar,footer,.confirm { display:flex; gap:8px; align-items:center; padding:8px 12px; flex-wrap:wrap; }
.disclosure { width:100%; border:none; background:transparent; min-height:42px; color:inherit; font:inherit; text-align:left; }
.disclosure:hover,.reading:hover { background:var(--ops-hover); }
.disclosure svg,a { color:var(--ops-blue); }
.disclosure strong { font-size:15px; }
.chevron { margin-left:auto; transition:transform 160ms; }
.disclosure[aria-expanded=true] .chevron { transform:rotate(180deg); }
p,small,dt,.headings,.fields label { color:var(--ops-muted); font-size:12px; font-weight:400; }
.reading small { display:block; margin-top:3px; }
.bar,.reading,footer { border-top:1px solid var(--ops-rule); }
.bar .business-segments { max-width:100%; flex-wrap:wrap; margin-right:auto; }
.reading { padding:8px 12px; display:grid; align-items:center; gap:8px; grid-template-columns:1.4fr .7fr .7fr 1.1fr 1fr .8fr; font-size:13px; }
.reading.headings { font-size:12px; }
.reading label small { display:none; }
.warning,.exceeds .peak { color:var(--theme-warning); }
.reading b { font-size:12px; }
.fields,dl { display:grid; grid-template-columns:repeat(auto-fit,minmax(min(164px,100%),1fr)); padding:8px 12px; gap:12px; margin:0; }
.fields label,input:not([type=checkbox]) { display:block; min-width:0; width:100%; box-sizing:border-box; }
.fields input { margin-top:4px; }
input:not([type=checkbox]) { padding:4px 8px; font-size:13px; border:1px solid var(--ops-line); border-radius:var(--business-control-radius); background:var(--theme-row); color:var(--ops-ink); min-height:32px; }
dd { margin:4px 0 0; font-size:16px; font-weight:600; }
p { margin:0; padding:8px 12px; }
.reading>*,dd,small { min-width:0; overflow-wrap:anywhere; }
@container (max-width:720px) {
  .reading.headings { display:none; }
  .reading { grid-template-columns:repeat(3,minmax(0,1fr)); align-items:start; }
  .reading span:before { display:block; content:attr(data-title); font-size:12px; color:var(--ops-muted); margin-bottom:4px; }
  .reading label small { display:block; margin:0 0 4px; }
}
@container (max-width:420px) {
  .reading,.fields,dl { grid-template-columns:repeat(2,minmax(0,1fr)); }
  .reading,.fields,dl,.bar,footer { padding:8px; }
  .bar .business-segments button { min-height:32px; }
}
@media (prefers-reduced-motion:reduce) { .chevron { transition:none; } }
</style>
