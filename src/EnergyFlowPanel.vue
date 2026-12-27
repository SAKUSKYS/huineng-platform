<script setup lang="ts">
import { computed, ref } from 'vue'
import { ChartNoAxesCombined, Download, RefreshCw } from 'lucide-vue-next'
import type { Point } from './model'
import EnergyTabs from './EnergyTabs.vue'
import EnergySankey from './EnergySankey.vue'
import NightReview from './NightReview.vue'
import { HOUR, INCOMER, circuitList, coverageText, downloadReportCsv, numberText, readHours } from './energy'
import { DAY, siteDate, siteDateTime, siteDayStart } from './energyCalendar'
import { energySource, intervalTrend, roundReading } from './energyReview'
import { balance, prepareCircuits } from './energyFlow'
import { canOpen } from './permissions'
import { updateRouteQuery, useMonitorQuery } from './navigation'
import { useEnergyHistory } from './useEnergyHistory'
import './energy-flow.css'

const props = defineProps<{ points: Point[]; telemetryError: boolean; view:'flow'|'night' }>()
const query = useMonitorQuery('energy')
const circuits = computed(() => circuitList(props.points).filter(c => props.points.some(p => p.id === c.id && p.unit === 'kW')))
const { snapshot,pending,failures,stale,refresh } = useEnergyHistory(circuits,ref<168>(168),'5m')
const traces = computed(() => prepareCircuits(circuits.value,snapshot.value?.reads ?? new Map()))
const asOf = computed(() => snapshot.value?.window.end ?? 0)
const status = computed(() => pending.value ? '正在读取功率历史' : stale.value ? '刷新失败 · 上次快照'
  : failures.value.length ? failures.value.length+' 条回路读取失败' : props.telemetryError ? '采集失效 · 历史快照'
    : !circuits.value.length ? '本站暂无配电有功回路' : '')
const hours = computed(() => readHours(query.value))
const dayOptions = computed(() => {
  if (!asOf.value) return []
  const today = siteDayStart(siteDate(asOf.value))!
  return Array.from({length:6},(_,i) => siteDate(today-(i+1)*DAY))
})
const day = computed({
  get:() => dayOptions.value.find(d => d===query.value.get('flowDay')) ?? '',
  set:(flowDay:string) => updateRouteQuery({flowDay:flowDay||null}),
})
const flow = computed(() => {
  const start = siteDayStart(day.value)
  const range = start == null ? {start:asOf.value-hours.value*HOUR,end:asOf.value} : {start,end:start+DAY}
  return balance(traces.value,range)
})
const active = computed(() => query.value.get('point') ?? INCOMER)
const difference = ref(false)
function choose(id:string) {
  difference.value = id === 'difference'
  if (!difference.value) updateRouteQuery({point:id})
}
const observed = computed(() => flow.value.lines.find(row => row.id === active.value) ?? flow.value.lines[0])
const blocked = computed(() => pending.value || stale.value || !snapshot.value || !!failures.value.length)

function download() {
  const { start,end,coverage,lines,supply,demand,delta } = flow.value
  downloadReportCsv([
    ['开始（北京）','结束（北京）','共同覆盖 (%)','流入 (kWh)','流出 (kWh)','差额 (kWh)'],
    [siteDateTime(start,true),siteDateTime(end,true),roundReading(coverage*100),roundReading(supply),roundReading(demand),roundReading(delta)],
    ['回路','测点','来源','网关','包含补传','最新有效采样（北京）','本回路覆盖 (%)','本回路净电量 (kWh)','共同正向 (kWh)','共同反送 (kWh)'],
    ...lines.map(row => [row.name,row.id,row.feed?.source ?? '',row.feed?.gatewayId ?? '',row.replay?'是':'否',
      row.lastReadingAt ? siteDateTime(row.lastReadingAt,true) : null,roundReading(row.coverage*100),roundReading(row.energy),
      roundReading(row.forward),roundReading(row.reverse)]),
  ],'能流分析-'+siteDate(start)+'.csv')
}
</script>

<template>
  <main class="business-page energy-view energy-benchmark flow-page" aria-labelledby="flow-title">
    <header class="benchmark-bar">
      <h1 id="flow-title">用能分析</h1>
      <div class="benchmark-actions">
        <span v-if="status" :class="{warn:!pending}" role="status">{{ status }}</span>
        <span v-if="snapshot">{{ energySource(snapshot) }} · 截至 {{ siteDateTime(asOf) }}</span>
        <button class="energy-button" type="button" :disabled="pending || !circuits.length" @click="refresh"><RefreshCw :size="14" />刷新</button>
        <button v-if="view==='flow'" class="energy-button" type="button" :disabled="blocked || !flow.coverage" @click="download"><Download :size="14" />导出 CSV</button>
      </div>
    </header>
    <EnergyTabs />
    <div class="business-surface flow-empty" v-if="!snapshot" role="status">
      {{ pending ? '正在读取回路数据…' : circuits.length ? '暂时无法读取历史，请重试' : '等待接入配电回路' }}
    </div>
    <NightReview v-else-if="view==='night'" :traces="traces" :as-of="asOf" :blocked="blocked" />
    <template v-else>
      <div class="business-surface benchmark-bar benchmark-filter">
        <div class="benchmark-actions">
          <div class="business-segments" role="group" aria-label="能流时段">
            <button v-for="h in [24,168]" :key="h" type="button" :aria-pressed="!day && hours===h"
              @click="updateRouteQuery({hours:h,flowDay:null})">{{ h===24 ? '近 24 小时':'近 7 天' }}</button>
          </div>
          <label>按日<select v-model="day"><option value="">滚动时段</option><option v-for="d in dayOptions" :key="d">{{ d }}</option></select></label>
        </div>
        <span>{{ siteDateTime(flow.start) }} — {{ siteDateTime(flow.end) }}（北京）</span>
      </div>
      <section class="business-surface" aria-label="能流分析">
        <dl class="flow-kpi">
          <div><dt>共同流入 / kWh</dt><dd>{{ numberText(flow.supply) }}</dd></div>
          <div><dt>共同流出 / kWh</dt><dd>{{ numberText(flow.demand) }}</dd></div>
          <div><dt>流入 − 流出 / kWh</dt><dd :class="{warn:flow.delta!==null && flow.delta<0}">{{ numberText(flow.delta) }}</dd></div>
          <div><dt>共同覆盖率</dt><dd>{{ coverageText(flow.coverage) }}</dd></div>
        </dl>
        <div class="flow-grid">
          <article>
            <header class="benchmark-bar"><h2>电量流向</h2><span>kWh · 仅统计进出线共同有效时段</span></header>
            <p v-if="flow.reason" class="flow-empty">{{ flow.reason }}</p>
            <EnergySankey v-else :incoming="flow.incoming" :outgoing="flow.outgoing" :active="difference ? 'difference' : observed?.id ?? ''" @choose="choose" />
          </article>
          <aside v-if="difference">
            <h2>计量差额</h2>
            <dl class="flow-data">
              <div><dt>流入电量</dt><dd>{{ numberText(flow.supply) }} kWh</dd></div>
              <div><dt>流出电量</dt><dd>{{ numberText(flow.demand) }} kWh</dd></div>
              <div><dt>差额</dt><dd>{{ numberText(flow.delta) }} kWh</dd></div>
            </dl>
            <p>差额仅反映进出线计量差异，需核对分项范围、方向和采样时刻。</p>
          </aside>
          <aside v-else-if="observed">
            <header class="benchmark-bar">
              <h2>{{ observed.name }}</h2>
              <a v-if="canOpen('history')" :href="intervalTrend(observed.id,168,flow)"><ChartNoAxesCombined :size="14"/>历史趋势</a>
            </header>
            <dl class="flow-data">
              <div><dt>有功测点</dt><dd>{{ observed.id }}</dd></div>
              <div><dt>正向 / 反送</dt><dd>{{ numberText(observed.forward) }} / {{ numberText(observed.reverse) }} kWh</dd></div>
              <div><dt>本回路净电量</dt><dd>{{ numberText(observed.energy) }} kWh</dd></div>
              <div><dt>网关</dt><dd>{{ observed.feed?.gatewayId || energySource(snapshot,false,observed.id) }}</dd></div>
              <div><dt>最近有效采样</dt><dd>{{ observed.lastReadingAt ? siteDateTime(observed.lastReadingAt,true) : '—' }}</dd></div>
            </dl>
            <p v-if="observed.replay" class="warn">含离线补传</p>
          </aside>
        </div>
      </section>
      <section class="business-surface flow-ledger" aria-label="回路对账">
        <header class="benchmark-bar"><h2>回路对账</h2><span>电量按有功功率积分估算 · kWh</span></header>
        <div class="flow-line heading"><span>回路 / 测点</span><span>共同正向</span><span>共同反送</span><span>本回路净电量</span><span>本回路覆盖</span><span>数据状态</span></div>
        <button v-for="row in flow.lines" type="button" class="flow-line" :key="row.id" :data-circuit="row.id"
          :aria-pressed="!difference && row.id===observed?.id" @click="choose(row.id)">
          <span><strong>{{ row.name }}</strong><small>{{ row.id }}</small></span>
          <span data-name="共同正向">{{ numberText(row.forward) }}</span><span data-name="共同反送">{{ numberText(row.reverse) }}</span>
          <span data-name="本回路净电量">{{ numberText(row.energy) }}</span><span data-name="本回路覆盖">{{ coverageText(row.coverage) }}</span>
          <span :class="{warn:!row.feed||!row.coverage||row.replay}">{{ !row.feed?'读取失败':!row.coverage?'缺测':row.replay?'含补传':row.coverage<1?'部分覆盖':'完整' }}</span>
        </button>
      </section>
    </template>
  </main>
</template>
