<script setup lang="ts">
import { computed, ref } from 'vue'
import { Download } from 'lucide-vue-next'
import { downloadReportCsv, numberText } from './energy'
import { siteDateTime } from './energyCalendar'
import { defaultNight, nightDates, nightReview, type PowerTrace } from './energyFlow'
import { intervalTrend, roundReading } from './energyReview'
import { updateRouteQuery, useMonitorQuery } from './navigation'
import { canOpen } from './permissions'

const props = defineProps<{ traces:PowerTrace[]; asOf:number; blocked:boolean }>()
const query = useMonitorQuery('energy')
const auto = ref(true)
const fixed = ref<number|string>('')
const margin = ref<number|string>(defaultNight.margin)
const begin = ref(defaultNight.begin), end = ref(defaultNight.end), minutes = ref(defaultNight.minutes)
const invalid = computed(() => auto.value ? typeof margin.value !== 'number' || margin.value<0 || margin.value>1000
  : typeof fixed.value !== 'number' || fixed.value<=0 || fixed.value>1e7)
const settings = computed(() => ({begin:begin.value,end:end.value,minutes:minutes.value,margin:Number(margin.value),fixed:auto.value?null:Number(fixed.value)}))
const nights = computed(() => nightDates(props.asOf,settings.value))
const night = computed(() => nights.value.find(n => n.day === query.value.get('night')) ??
  nights.value.find(n => n.end <= props.asOf) ?? nights.value[0])
const date = computed({get:() => night.value.day,set:(night:string) => updateRouteQuery({night})})
const reviews = computed(() => invalid.value ? [] : props.traces.map(trace => nightReview(trace,night.value,settings.value,props.asOf)))
const selected = computed(() => reviews.value.find(r => r.id===query.value.get('point')) ?? reviews.value[0])
const focus = ref<number>()
const cell = computed(() => selected.value?.cells.find(c => c.start===focus.value) ??
  selected.value?.cells.find(c => c.abnormal) ?? selected.value?.cells.find(c => c.actual!==null) ?? selected.value?.cells[0])
const clock = (at:number) => siteDateTime(at).slice(11)
const hour = (h:number) => String(h).padStart(2,'0')+':00'
const area = (r:{start:number;end:number}) => clock(r.start)+'–'+clock(r.end)
function inspect(point:string,time?:number) {
  focus.value = time
  updateRouteQuery({point})
}
function download() {
  const strategy = auto.value ? '中位数上浮 '+margin.value+'%' : '固定限值 '+fixed.value+' kW'
  downloadReportCsv([
    ['排查时段（北京）','至（北京）','策略','最短持续（分）'],
    [siteDateTime(night.value.start),siteDateTime(night.value.end),strategy,minutes.value],
    ['回路','测点','来源','网关','本夜含补传','开始（北京）','结束（北京）','平均功率(kW)','可比夜数','中位数(kW)','限值(kW)','结论','连续异常超限量(kWh)'],
    ...reviews.value.flatMap(r => r.cells.map(c => [r.name,r.id,r.feed?.source ?? '',r.feed?.gatewayId ?? '',r.replay?'是':'否',
      siteDateTime(c.start),siteDateTime(c.end),roundReading(c.actual),auto.value?c.count:null,roundReading(c.baseline),roundReading(c.limit),
      c.abnormal?'连续异常':c.state,c.abnormal?roundReading((c.actual!-c.limit!)/2):null])),
  ],'夜间排查-'+date.value+'.csv')
}
</script>

<template>
  <section class="business-surface benchmark-bar benchmark-filter" aria-label="夜间排查条件">
    <div class="benchmark-actions">
      <label>起始日<select v-model="date"><option v-for="n in nights" :key="n.day" :value="n.day">{{ n.day }}{{ n.end>asOf?'（进行中）':'' }}</option></select></label>
      <label>时段<select v-model="begin" aria-label="夜间开始"><option v-for="h in [18,19,20,21,22,23]" :key="h" :value="h">{{ hour(h) }}</option></select></label>
      <label>至次日<select v-model="end" aria-label="夜间结束"><option v-for="h in [4,5,6,7,8,9]" :key="h" :value="h">{{ hour(h) }}</option></select></label>
      <label>限值<select v-model="auto"><option :value="true">同期基线</option><option :value="false">固定功率</option></select></label>
      <label v-if="auto">上浮<input type="number" v-model.number="margin" min="0" max="1000" aria-label="基线上浮百分比" />%</label>
      <label v-else><input type="number" v-model.number="fixed" min="0" max="10000000" placeholder="限值" aria-label="固定限值" />kW</label>
      <label>持续<select v-model="minutes"><option v-for="n in [30,60,90,120]" :key="n" :value="n">{{n}} 分钟</option></select></label>
    </div>
    <button type="button" class="energy-button" :disabled="blocked || invalid || !selected" @click="download"><Download :size="14" />导出 CSV</button>
  </section>
  <p v-if="invalid" role="alert" class="business-surface flow-empty warn">{{ auto ? '上浮范围 0% 至 1000%':'请输入大于 0 且不超过 1000 万 kW 的固定限值' }}</p>
  <template v-else-if="selected && cell">
    <section class="business-surface" aria-label="夜间负荷分布">
      <header class="benchmark-bar">
        <h2>夜间负荷 · 北京时间</h2>
        <span class="night-key"><i data-state="未超限" />未超限<i data-state="短时偏高" />短时偏高<i data-state="连续异常" />连续异常<i />未判定</span>
      </header>
      <div class="night-rows" :style="{'--slots':selected.cells.length}">
        <div class="night-axis" aria-hidden="true"><div class="night-grid"><span v-for="(c,i) in selected.cells" :key="c.start">{{ i%4===0?clock(c.start):'' }}</span></div></div>
        <div v-for="r in reviews" :key="r.id" class="night-row" :data-night="r.id" :class="{active:selected.id===r.id}">
          <button type="button" :aria-pressed="selected.id===r.id" @click="inspect(r.id)">{{ r.name }}</button>
          <div class="night-grid">
            <button v-for="c in r.cells" :key="c.start" type="button" :data-state="c.abnormal?'连续异常':c.state"
              :title="area(c)+' · '+(c.abnormal?'连续异常':c.state)+' · '+numberText(c.actual)+' kW'"
              :aria-label="r.name+' '+area(c)+' '+(c.abnormal?'连续异常':c.state)" :aria-pressed="selected.id===r.id && cell.start===c.start"
              @click="inspect(r.id,c.start)"></button>
          </div>
          <span :class="{warn:r.minutes}">{{ !r.feed?'读取失败':!r.assessed?'未判定':r.minutes?r.minutes+' 分异常':'无连续异常' }}</span>
        </div>
      </div>
      <p class="flow-help">
        {{ auto ? '基线取此前同一半小时的中位数，至少 3 个完整夜间样本。' : '按固定功率限值排查。' }}缺测及反送时段不判定。
      </p>
    </section>
    <section class="business-surface" aria-label="异常复核">
      <header class="benchmark-bar"><h2>{{ selected.name }} · {{ selected.id }}</h2><span>{{ selected.feed?.gatewayId || (selected.feed ? '功率历史':'读取失败') }}{{ selected.replay?' · 含补传':'' }}</span></header>
      <dl class="flow-kpi">
        <div><dt>可判定 / 已结束</dt><dd>{{ selected.assessed }} / {{ selected.finished }} 段</dd></div>
        <div><dt>连续异常</dt><dd>{{ selected.assessed ? selected.events.length+' 次' : '—' }}</dd></div>
        <div><dt>异常时长</dt><dd>{{ selected.assessed ? selected.minutes+' 分钟' : '—' }}</dd></div>
        <div><dt>异常超限电量 / kWh</dt><dd>{{ selected.assessed ? numberText(selected.excess) : '—' }}</dd></div>
      </dl>
      <div class="flow-grid">
        <article>
          <h2>连续超限区间</h2>
          <p v-if="!selected.events.length" class="flow-empty">
            {{ !selected.assessed ? '无可判定时段' : '已判定时段内无连续异常' }}
          </p>
          <div v-for="event in selected.events" :key="event.start" class="night-event">
            <button type="button" @click="inspect(selected.id,event.start)">{{ area(event) }}</button>
            <span>{{ (event.end-event.start)/60000 }} 分钟</span>
            <span>最高均值 {{ numberText(event.peak) }} kW</span>
            <strong>{{ numberText(event.excess) }} kWh</strong>
            <a v-if="canOpen('history')" :href="intervalTrend(selected.id,168,event)">趋势</a>
          </div>
        </article>
        <aside>
          <header class="benchmark-bar">
            <div class="benchmark-actions">
              <select aria-label="复核半小时" :value="cell.start" @change="focus=Number(($event.target as HTMLSelectElement).value)">
                <option v-for="c in selected.cells" :key="c.start" :value="c.start">{{ area(c) }}</option>
              </select>
            </div>
            <strong :class="{warn:cell.abnormal}">{{ cell.abnormal?'连续异常':cell.state }}</strong>
          </header>
          <dl class="flow-data">
            <div><dt>平均功率</dt><dd>{{ numberText(cell.actual) }} kW</dd></div>
            <div v-if="auto"><dt>基线 · {{cell.count}} 夜</dt><dd>{{ numberText(cell.baseline) }} kW</dd></div>
            <div><dt>限值</dt><dd>{{ numberText(cell.limit) }} kW</dd></div>
          </dl>
          <a v-if="canOpen('history') && cell.end<=asOf" :href="intervalTrend(selected.id,168,cell)">历史趋势</a>
        </aside>
      </div>
    </section>
  </template>
</template>
