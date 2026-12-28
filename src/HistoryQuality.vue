<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { ChevronDown, ChevronLeft, ChevronRight, Download, RefreshCw, Search, Timer, X } from 'lucide-vue-next'
import type { Point } from './model'
import { downloadReportCsv } from './energy'
import { DAY, siteDate, siteDateTime, siteDayStart } from './energyCalendar'
import { routeHref, updateRouteQuery, useMonitorQuery } from './navigation'
import { historyLabel } from './pointDisplay'
import { apiFetch } from './session'
import SearchHit from './SearchHit.vue'
import PointSignal from './PointSignal.vue'
import { channelMissing, clock, exceptionRuns, hourDescription, hourState, hours, isQualityReport, MINUTE,
  intervalLength, minuteMap, pad, percentage, shownIntervals, summarize, type QualityReport, type SamplingPair } from './historyQuality'

const props = defineProps<{ points: Point[] }>()
const query = useMonitorQuery()
const arg = (name: string) => query.value.get(name) ?? ''
const day = computed(() => arg('date'))
const data = shallowRef<QualityReport>()
const today = ref(siteDate(Date.now()))
const earliest = computed(() => siteDate(siteDayStart(today.value)! - 30*DAY))
const date = computed(() => day.value || today.value)
const failure = ref('')
const pending = ref(false)
let active: AbortController | undefined

async function refresh() {
  if (active) return
  const req = new AbortController()
  active = req
  pending.value = true
  const selected = day.value
  try {
    const response = await apiFetch('/api/history-quality' + (selected ? '?' + new URLSearchParams({ date: selected }) : ''),
      { signal: AbortSignal.any([req.signal, AbortSignal.timeout(12000)]) })
    if (req.signal.aborted) return
    if ([400,401,403,404,409].includes(response.status)) {
      data.value = undefined
      failure.value = response.status === 400 ? '请选择最近 31 天内的日期' :
        [404,409].includes(response.status) ? '本站尚未启用采集质量统计' : '当前账号无法读取采集质量'
      return
    }
    if (!response.ok) throw new Error()
    const report: QualityReport = await response.json()
    if (req.signal.aborted) return
    if (!isQualityReport(report, selected)) throw new Error()
    today.value = siteDate(report.generatedAt)
    data.value = report
    failure.value = ''
  } catch {
    if (!req.signal.aborted) failure.value = data.value ? '刷新失败 · 保留上次记录' : '无法读取采集质量'
  } finally {
    if (active === req) {
      active = undefined
      pending.value = false
    }
  }
}

watch(day, () => {
  active?.abort()
  active = undefined
  data.value = undefined
  failure.value = ''
  void refresh()
}, { immediate: true })
function visibleRefresh() {
  if (!document.hidden && (!day.value || date.value === today.value)) void refresh()
}
const timer = window.setInterval(visibleRefresh, 60_000)
document.addEventListener('visibilitychange', visibleRefresh)
onBeforeUnmount(() => {
  window.clearInterval(timer)
  document.removeEventListener('visibilitychange', visibleRefresh)
  active?.abort()
})

function filter(values: Record<string,string | null>) {
  updateRouteQuery({ ...values, page:null, inspect:null, slot:null, locate:null })
}
function changeDay(event: Event) {
  const input = event.target as HTMLInputElement
  if (input.checkValidity()) filter({ date:input.value || null })
  else { input.reportValidity(); input.value = date.value }
}
function moveDay(delta: number) {
  const t = siteDayStart(date.value)
  const next = t == null ? today.value : siteDate(t + delta*DAY)
  filter({ date:next === today.value ? null : next })
}
const stamp = (t: number | null) => t == null ? '—' : siteDateTime(t, true)
const number = new Intl.NumberFormat('zh-CN')
const compactStamp = (t: number | null) => t == null ? '—' : stamp(t).slice(siteDate(t) === today.value ? 11 : 5)
const rows = computed(() => {
  const report = data.value
  if (!report) return []
  return report.channels.flatMap(channel => {
    const allMissing = channelMissing(channel)
    const offset = ((channel.observedFrom ?? report.start) - report.start) / MINUTE
    return channel.points.map(point => {
      const map = minuteMap(report.start, channel, point)
      const byHour = hours.map(h => summarize(map.slice(h*60,(h+1)*60)))
      const info = channel.intervals?.byPoint[point.point]
      const intervalList = shownIntervals(info).map(pair => ({
        pair, hour:Math.floor((pair[1]-report.start)/MINUTE/60), minute:Math.floor((pair[1]-report.start)/MINUTE),
      }))
      return { ...point, channel, offset, allMissing, map, byHour, ...summarize(point.minutes),
        info, intervalList, longestMs:info ? info.longest[1] - info.longest[0] : 0,
        incomplete:channel.intervals?.incomplete.includes(point.point),
        deviceId:point.point.split('.')[0] }
    })
  })
})
type Row = (typeof rows.value)[number]
const catalog = computed(() => new Map(props.points.map(p => [p.id,p])))
const deviceName = (row: Row) => catalog.value.get(row.point)?.device || row.deviceId
const pointName = (row: Row) => catalog.value.get(row.point)?.name || row.point
const gateways = computed(() => data.value?.channels ?? [])
const gateway = computed(() => arg('gateway'))
const device = computed(() => arg('asset'))
const gatewayRows = computed(() => rows.value.filter(row => !gateway.value || row.channel.gatewayId === gateway.value))
const devices = computed(() => {
  const entries = new Map<string, { name:string; count:number; missing:number }>()
  for (const row of gatewayRows.value) {
    const entry = entries.get(row.deviceId) ?? { name:deviceName(row), count:0, missing:0 }
    entry.count++
    if (row.missing) entry.missing++
    entries.set(row.deviceId, entry)
  }
  return [...entries]
})
const scope = computed(() => gatewayRows.value.filter(row => !device.value || row.deviceId === device.value))
const totals = computed(() => filtered.value.reduce((s, row) => ({
  total:s.total + row.total, missing:s.missing + row.missing,
  valid:s.valid + row.count, backfill:s.backfill + row.backfillCount,
  longest:Math.max(s.longest,row.longest),
}), { total:0, missing:0, valid:0, backfill:0, longest:0 }))
const threshold = computed(() => gateways.value.find(c => c.intervals)?.intervals?.thresholdMs || 0)
const hasIntervals = computed(() => threshold.value > 0)
const tabs = computed(() => [
  { key:'', title:'全部', match:(_r: Row) => true },
  { key:'gap', title:'有缺口', match:(r:Row) => r.missing > 0 },
  { key:'replay', title:'含补传', match:(r:Row) => r.backfillCount > 0 },
  { key:'stale', title:'已失效', match:(r:Row) => r.stale },
  ...(hasIntervals.value ? [{ key:'interval', title:'长间隔', match:(r:Row) => !!r.info }] : []),
])
const tab = computed(() => tabs.value.find(t => t.key === arg('condition')) ?? tabs.value[0])
const search = computed(() => arg('find'))
const fold = (s:string) => s.normalize('NFKC').toLowerCase()
const found = computed(() => {
  const q = fold(search.value.trim())
  if (!q) return scope.value
  return scope.value.filter(r => fold([r.point, deviceName(r), pointName(r)].join(' ')).includes(q))
})
const sorters = [
  { key:'gap', title:'缺口优先', compare:(a:Row,b:Row) => b.missing-a.missing || b.longest-a.longest },
  { key:'longest', title:'连续无样最长', compare:(a:Row,b:Row) => b.longest-a.longest },
  { key:'replay', title:'补传最多', compare:(a:Row,b:Row) => b.backfillCount-a.backfillCount },
  { key:'interval', title:'采样间隔最长', compare:(a:Row,b:Row) => b.longestMs-a.longestMs },
  { key:'point', title:'按点号', compare:(_a: Row, _b: Row) => 0 }
]
const order = computed(() => sorters.find(s => s.key === arg('order')) ?? sorters[0])
const filtered = computed(() => found.value.filter(tab.value.match).sort((a,b) =>
  order.value.compare(a,b) || a.point.localeCompare(b.point,'zh-CN',{ numeric:true })))
const pageSize = 16
const pages = computed(() => Math.ceil(filtered.value.length / pageSize))
const page = computed(() => Math.max(1,Math.min(pages.value,Math.floor(Number(arg('page')) || 1))))
const visible = computed(() => filtered.value.slice((page.value-1)*pageSize, page.value*pageSize))
function turn(delta: number) {
  updateRouteQuery({ page:page.value+delta, inspect:null, slot:null, locate:null })
  document.getElementById('quality-filters')?.scrollIntoView({block:'nearest'})
}
function reset() {
  filter({ gateway:null, asset:null, find:null, condition:null, order:null })
}

const inspected = computed(() => visible.value.find(r => r.point === arg('inspect')))
const slot = computed(() => {
  const row = inspected.value
  if (!row) return 0
  const chosen = Number(arg('slot'))
  if (arg('slot') && row.byHour[chosen]?.total) return chosen
  if (row.info && (tab.value.key === 'interval' || order.value.key === 'interval')) return row.intervalList[0].hour
  const first = row.byHour.findIndex(s => s.missing || s.replayed)
  if (first < 0 && row.info) return row.intervalList[0].hour
  return first >= 0 ? first : row.byHour.reduce((last,s,h) => s.total ? h : last, 0)
})
const runsFor = (row:Row) => exceptionRuns(row, row.offset, row.allMissing)
const runs = computed(() => inspected.value ? runsFor(inspected.value) : [])
function inspect(row:Row, h?:number) {
  const close = inspected.value === row && (h == null || slot.value === h)
  updateRouteQuery({ inspect:close ? null : row.point, slot:close ? null : h ?? null, locate:null })
}
function jumpHour(row:Row, h:number, at?:number) {
  updateRouteQuery({ inspect:row.point, slot:h, locate:at ?? null })
}
// Recheck the selected evidence on every refresh. A replay may close the gap.
const selectedTime = computed(() => inspected.value?.intervalList.find(t =>
  t.hour === slot.value && String(t.pair[1]) === arg('locate')))
const locatedMinute = computed(() => {
  if (selectedTime.value) return selectedTime.value.minute
  const start = data.value?.start
  if (start == null || !arg('locate')) return
  return runs.value.find(r => Math.floor(r.start/60) === slot.value && String(start+r.start*MINUTE) === arg('locate'))?.start
})
function moveFocus(e:KeyboardEvent, row:Row, h:number) {
  const enabled = hours.filter(t => row.byHour[t].total)
  const i = enabled.indexOf(h)
  const to = e.key === 'ArrowLeft' ? i-1 : e.key === 'ArrowRight' ? i+1 :
    e.key === 'Home' ? 0 : e.key === 'End' ? enabled.length-1 : null
  if (to == null || enabled[to] === undefined) return
  e.preventDefault()
  const btn = e.currentTarget as HTMLButtonElement
  const next = btn.parentElement!.querySelectorAll('button')[enabled[to]]
  btn.tabIndex = -1
  next.tabIndex = 0
  next.focus()
}
const statsLink = (row:Row, hour?:number) => routeHref('history', {
  point:row.point, view:'statistics', days:1, date:date.value, hour,
  minute:hour != null && locatedMinute.value != null ? locatedMinute.value % 60 : null,
})
function intervalStamp(at:number, full = false) {
  return stamp(at).slice(full ? 0 : siteDate(at) === date.value ? 11 : 5) +
    (full ? '.' + String(at%1000).padStart(3,'0') : '')
}
function spanLabel(pair:SamplingPair, full = false) {
  return intervalStamp(pair[0],full) + ' → ' + intervalStamp(pair[1],full)
}
function download() {
  const report = data.value
  if (!report) return
  downloadReportCsv([
    ['日期（北京）','网关','来源','设备','测点','点号','观察起点','统计截至（不含）','观察分钟','有样本分钟','无样本分钟',
      '含补传分钟','分钟覆盖','最长连续无样本（分钟）','有效样本','其中补传','采集状态','最近收帧','查询时刻','异常时段（起含止不含）',
      '长间隔阈值（秒）','长间隔次数','最长采样间隔（秒）','最长间隔前后采样时间','最近 8 次长间隔'],
    ...filtered.value.map(r => [
      date.value,r.channel.gatewayId,historyLabel(r.channel.source),deviceName(r),pointName(r),r.point,
      stamp(r.channel.observedFrom),stamp(report.end),r.total,r.total-r.missing,r.missing,r.replayed,percentage(r),
      r.longest,r.count,r.backfillCount,failure.value ? '上次快照' : r.stale ? '已失效' : '正常',
      stamp(r.channel.lastReceivedAt),stamp(report.generatedAt),
      runsFor(r).map(run => clock(run.start)+'–'+clock(run.end)+' '+run.kind).join(' / '),
      r.channel.intervals ? r.channel.intervals.thresholdMs/1000 : '',
      r.incomplete ? '明细待核对' : r.channel.intervals && r.count ? r.info?.count ?? 0 : '未统计',
      r.info ? r.longestMs/1000 : '', r.info ? spanLabel(r.info.longest,true) : '',
      r.info?.latest.map(pair => spanLabel(pair,true)).join(' / ') ?? '',
    ])
  ], '采集质量-' + date.value + '.csv')
}
</script>

<template>
  <section class="quality" aria-label="采集质量" :aria-busy="pending">
    <div class="quality-top business-surface">
      <div class="date-tools">
        <button class="icon-control" aria-label="前一天" :disabled="date <= earliest" @click="moveDay(-1)"><ChevronLeft /></button>
        <input type="date" aria-label="统计日期" :min="earliest" :max="today" :value="date" @change="changeDay">
        <button class="icon-control" aria-label="后一天" :disabled="date >= today" @click="moveDay(1)"><ChevronRight /></button>
        <button v-if="day" class="link" @click="filter({ date:null })">今天</button>
      </div>
      <span v-if="data" class="time" :title="'北京时间 · 查询于 ' + stamp(data.generatedAt)">
        <span>北京时间 · </span>截至 {{ clock((data.end - data.start)/MINUTE) }}
      </span>
      <div class="top-actions">
        <span v-if="data && failure" class="warning" role="alert">{{ failure }}</span>
        <button class="control" :disabled="pending" @click="refresh"><RefreshCw />刷新</button>
        <button class="control" :disabled="!filtered.length" @click="download"><Download />导出 CSV</button>
      </div>
    </div>
    <div v-if="!data" class="quality-empty business-surface" :role="pending ? 'status' : 'alert'">{{ pending ? '正在读取采集记录' : failure }}</div>

    <div v-else class="workspace">
      <aside class="directory business-surface" aria-label="采集范围">
        <button class="directory-item all business-option" :aria-pressed="!gateway && !device" @click="filter({gateway:null,asset:null})">
          <span>全部测点</span><b>{{ rows.length }}</b>
        </button>
        <div class="gateway-list">
          <button v-for="c in gateways" :key="c.gatewayId" class="directory-item gateway business-option"
            :aria-pressed="gateway === c.gatewayId && !device" @click="filter({gateway:c.gatewayId,asset:null})">
            <span><i class="status" :class="{ down:!c.connected || failure }"/>{{ c.gatewayId }}</span>
            <small>{{ c.points.length }}</small>
            <small>{{ historyLabel(c.source) }} · {{ failure ? '上次快照' : c.connected ? '已连接' : '未连接' }}</small>
            <small>收帧 {{ stamp(c.lastReceivedAt) }}</small>
          </button>
        </div>
        <div class="device-title"><span>设备</span><span>缺口 / 测点</span></div>
        <div class="device-list">
          <button v-for="[id, d] in devices" :key="id" class="directory-item business-option"
            :aria-pressed="device === id" @click="filter({asset:device === id ? null : id})">
            <span>{{ d.name }}</span><small><b :class="{ warning:d.missing }">{{ d.missing }}</b> / {{ d.count }}</small>
          </button>
        </div>
      </aside>
      <div class="compact-selects">
        <select aria-label="选择网关" :value="gateway" @change="filter({ gateway:($event.target as HTMLSelectElement).value || null,asset:null })">
          <option value="">全部网关</option>
          <option v-for="c in gateways" :key="c.gatewayId" :value="c.gatewayId">{{ c.gatewayId }}</option>
        </select>
        <select aria-label="选择设备" :value="device" @change="filter({ asset:($event.target as HTMLSelectElement).value || null })">
          <option value="">全部设备</option>
          <option v-for="[id,d] in devices" :key="id" :value="id">{{ d.name }}</option>
        </select>
        <small v-for="c in gateways.filter(c => !gateway || gateway === c.gatewayId)" :key="c.gatewayId">
          <i class="status" :class="{ down:!c.connected || failure }"/>{{ c.gatewayId }} · {{ historyLabel(c.source) }} · {{ failure ? '上次快照' : c.connected ? '已连接' : '未连接' }}
          <span :title="stamp(c.lastReceivedAt)">收帧 {{ compactStamp(c.lastReceivedAt) }}</span>
        </small>
      </div>
      <div class="content">
        <dl class="metrics business-surface" aria-label="筛选结果汇总">
          <div><dt>分钟覆盖</dt><dd>{{ percentage(totals) }}</dd></div>
          <div><dt>有效样本</dt><dd>{{ totals.total ? number.format(totals.valid) : '—' }}</dd></div>
          <div><dt>其中补传</dt><dd>{{ totals.total ? number.format(totals.backfill) : '—' }}</dd></div>
          <div><dt>最长连续无样本</dt><dd :class="{warning:totals.longest}">{{ totals.total ? number.format(totals.longest) : '—' }} <small>分钟</small></dd></div>
        </dl>
        <section class="matrix business-surface" aria-label="逐时采集记录">
          <header id="quality-filters">
            <div class="business-segments" role="group" aria-label="状态筛选">
              <button v-for="item in tabs" :key="item.key" :aria-pressed="tab === item" @click="filter({ condition:item.key || null })">
                <span>{{ item.title }}</span> <span>{{ found.filter(item.match).length }}</span>
              </button>
            </div>
            <label class="find"><Search /><input type="search" placeholder="设备、测点或编号" aria-label="搜索采集测点"
              :value="search" @input="filter({ find:($event.target as HTMLInputElement).value || null })"></label>
            <select aria-label="测点排序" :value="order.key" @change="filter({ order:($event.target as HTMLSelectElement).value })">
              <option v-for="s in sorters" :key="s.key" :value="s.key">{{ s.title }}</option>
            </select>
          </header>
          <div class="legend">
            <span><i class="covered" />有样本</span><span><i class="partial" />部分缺口</span>
            <span><i class="missing" />无样本</span><span><i class="covered replay" />含补传</span>
            <span><i class="outside" />未统计</span>
            <span v-if="hasIntervals"><Timer />长间隔 ≥ {{ threshold / 1000 }} 秒</span>
            <details><summary>统计口径</summary><p>按测点统计有样本的分钟占比。从各网关首个有效样本所在分钟起，统计至上一完整分钟。补传计入原时段。无样本不一定表示离线。近 7 天可核对相邻实测间隔，按后一次采样归入当日，含补传，低频测点请结合上报周期判断。</p></details>
          </div>
          <div class="quality-rows" :key="page">
          <div v-if="visible.length" class="row columns">
            <span>测点 / 设备</span><div class="hours"><span v-for="h in hours" :key="h">{{ pad(h) }}</span></div>
            <span>分钟覆盖</span><span>无样分钟</span><span>补传样本</span>
          </div>
          <div v-for="row in visible" :key="row.point" class="record" :class="{expanded:inspected === row}">
            <div class="row">
              <button class="identity" :aria-expanded="inspected === row" :title="pointName(row) + ' · ' + deviceName(row) + ' · ' + row.point"
                @click="inspect(row)">
                <ChevronDown class="disclose" />
                <span class="title-line">
                  <b><SearchHit :text="pointName(row)" :query="search"/></b>
                  <small v-if="row.info" class="interval-flag" :title="'长间隔 ' + row.info.count + ' 次 · 最长 ' + intervalLength(row.info.longest)">
                    <Timer />{{ row.info.count }}
                  </small>
                  <small v-if="row.incomplete">待核对</small>
                  <small v-if="row.stale" class="warning">已失效</small>
                </span>
                <small><SearchHit :text="deviceName(row)" :query="search"/> · <SearchHit :text="row.point" :query="search"/></small>
              </button>
              <div class="hours" role="group" :aria-label="row.point + ' 逐小时覆盖'">
                <button v-for="(cell,h) in row.byHour" :key="h" :disabled="!cell.total"
                  :class="{selected:inspected === row && slot === h}" :title="hourDescription(h,cell)"
                  :tabindex="(inspected === row ? slot === h : row.byHour.findIndex(item=>item.total) === h) ? 0 : -1"
                  :aria-label="hourDescription(h,cell)" :aria-expanded="inspected === row && slot === h"
                  @click="inspect(row,h)" @keydown="moveFocus($event,row,h)">
                  <i :class="[hourState(cell),{ replay:cell.replayed }]"/><small>{{ pad(h) }}</small>
                </button>
              </div>
              <strong :class="{warning:row.missing}"><small>覆盖 </small>{{ percentage(row) }}</strong>
              <span :class="{warning:row.missing}"><small>无样分钟 </small>{{ row.total ? row.missing : '—' }}</span>
              <span><small>补传样本 </small>{{ row.total ? number.format(row.backfillCount) : '—' }}</span>
            </div>
            <div v-if="inspected === row" class="detail" role="region" :aria-label="row.point + ' 采集明细'">
              <div class="detail-info">
                <b>{{ deviceName(row) }} · {{ pointName(row) }}</b>
                <span>{{ row.channel.gatewayId }} · {{ row.point }}</span>
                <a :href="statsLink(row)">当日统计 <ChevronRight /></a>
                <button class="icon-control" aria-label="收起明细" @click="inspect(row)"><X /></button>
              </div>
              <PointSignal v-if="date === today" :key="row.point" :point="row.point" :unit="catalog.get(row.point)?.unit ?? ''" />
              <template v-if="row.total">
                <div class="hour-bar">
                  <button class="icon-control" aria-label="上一小时" :disabled="!row.byHour[slot-1]?.total" @click="jumpHour(row,slot-1)"><ChevronLeft /></button>
                  <b>{{ clock(slot*60) }}–{{ clock(slot*60+60) }}</b>
                  <button class="icon-control" aria-label="下一小时" :disabled="!row.byHour[slot+1]?.total" @click="jumpHour(row,slot+1)"><ChevronRight /></button>
                  <span>有样本 {{ row.byHour[slot].total-row.byHour[slot].missing }} / {{ row.byHour[slot].total }} 分钟</span>
                  <a :href="statsLink(row,slot)">分钟明细 <ChevronRight /></a>
                </div>
                <div class="minute-track" :aria-label="hourDescription(slot,row.byHour[slot])" role="img">
                  <i v-for="(m,k) in row.map.slice(slot*60,slot*60+60).split('')" :key="k"
                    :class="[m === '-' ? 'outside' : m === '0' ? 'missing' : m === '2' ? 'covered replay' : 'covered',
                      { 'after-interval': row.intervalList.some(t => t.minute === slot*60+k), located:locatedMinute === slot*60+k }]"
                    :title="clock(slot*60+k)+' · '+(m === '-' ? '未统计' : m === '0' ? '无样本' : m === '2' ? '含补传' : '有样本')" />
                </div>
                <div class="ticks"><span v-for="n in [0,10,20,30,40,50,60]" :key="n">{{ n === 60 ? clock((slot+1)*60) : pad(n) }}</span></div>
                <div v-if="row.info" class="sampling" role="group" aria-label="长采样间隔">
                  <div class="sampling-title">
                    <Timer /><b>长间隔 {{ row.info.count }} 次</b>
                    <span v-if="row.info.count > 8">最长及最近 8 次</span>
                    <span>前次采样 → 后次采样</span>
                  </div>
                  <div class="sampling-list">
                    <button v-for="(entry,index) in row.intervalList" :key="entry.pair[1]"
                      :class="{ 'in-hour':selectedTime ? entry === selectedTime : entry.hour === slot }"
                      :title="spanLabel(entry.pair,true)" :aria-pressed="entry === selectedTime"
                      @click="jumpHour(row,entry.hour,entry.pair[1])">
                      <span>{{ spanLabel(entry.pair) }}</span>
                      <strong>{{ index ? '' : '最长 ' }}{{ intervalLength(entry.pair) }}</strong>
                      <ChevronRight/>
                    </button>
                  </div>
                </div>
                <p v-else-if="row.incomplete" class="warning">采样间隔明细待核对，请刷新。</p>
                <div class="exceptions">
                  <span>当日异常时段 {{ runs.length }}</span>
                  <button v-for="run in runs" :key="run.start" :class="{warning:run.kind !== '含补传'}"
                    @click="jumpHour(row,Math.floor(run.start/60),data.start+run.start*MINUTE)">
                    {{ clock(run.start) }}–{{ clock(run.end) }} · {{ run.kind }} · {{ run.end-run.start }} 分钟
                  </button>
                </div>
              </template>
              <span v-else>当日尚无可统计的完整分钟</span>
            </div>
          </div>
          <div v-if="!visible.length" class="quality-empty" role="status">
            {{ rows.length ? '没有符合条件的测点' : '本站暂无可用测点' }}
            <button v-if="rows.length" class="link" @click="reset">清除筛选</button>
          </div>
          </div>
          <footer v-if="visible.length">
            <span>共 {{ filtered.length }} 个测点</span>
            <button class="icon-control" :disabled="page === 1" aria-label="上一页" @click="turn(-1)"><ChevronLeft /></button>
            {{ page }} / {{ pages }}
            <button class="icon-control" :disabled="page >= pages" aria-label="下一页" @click="turn(1)"><ChevronRight /></button>
          </footer>
        </section>
      </div>
    </div>
  </section>
</template>

<style scoped>
.quality {
  container-type: inline-size;
  --muted: var(--theme-text-muted);
  --line: var(--business-rule);
  --accent: var(--theme-link);
  --pad: 16px;
  font-size: 13px;
  color: var(--theme-text);
  line-height: 1.4;
  font-variant-numeric: tabular-nums;
  overflow-wrap: anywhere;
}
.quality, .content { display: grid; grid-template-columns: minmax(0,1fr); gap: var(--business-section-gap); align-content: start; }
button, select, input { font: inherit; color: inherit; }
button { cursor: pointer; }
button:disabled { cursor: default; opacity: .5; }
svg { width: 16px; height: 16px; flex: none; stroke-width: 1.6; }
button:focus-visible, a:focus-visible, summary:focus-visible, .find:focus-within { outline: 2px solid var(--theme-focus); outline-offset: -2px; }
.quality-top, .date-tools, .top-actions, header, footer, .legend, .legend span, .detail-info, .hour-bar, .exceptions, .device-title {
  display: flex; flex-wrap: wrap; align-items: center; gap: 8px;
}
.quality-top, header, footer { padding: 8px var(--pad); }
.quality-top, header, .detail-info { gap: 8px 16px; }
.time, small, dt, .device-title, .legend, footer, .quality-empty, .detail, .columns { color: var(--muted); }
small, .device-title, .time, .legend, .columns, .ticks { font-size: 12px; font-weight: 400; }
.top-actions { margin-left: auto; }
.control, .icon-control, .find, select, input[type=date] {
  display: inline-flex; align-items: center; gap: 4px; min-width: 0; min-height: 32px;
  border: 1px solid var(--theme-border); border-radius: var(--business-control-radius);
  padding: 4px 8px; color: var(--theme-text); background: var(--theme-row);
}
.icon-control { justify-content: center; width: 32px; padding: 0; }
:is(.control,.icon-control):hover:not(:disabled) { color: var(--accent); background: var(--business-hover); }
.link, a { color: var(--accent); border: 0; padding: 0; background: transparent; display: inline-flex; align-items: center; text-decoration: none; }
.link:hover, a:hover { text-decoration: underline; }
.quality-empty { display: flex; justify-content: center; gap: 8px; padding: 32px 16px; }
.workspace { display: grid; align-items: start; gap: var(--business-section-gap); grid-template-columns: 216px minmax(0,1fr); }
.directory { position: sticky; top: 0; max-height: calc(100dvh - 136px); overflow: auto; padding: 8px; scrollbar-width: thin; }
.directory-item { display: grid; grid-template-columns: minmax(0,1fr) auto; width: 100%; align-items: center; gap: 4px; padding: 8px; border: 0; text-align: left; }
.all { font-size: 15px; font-weight: 600; }
.gateway { margin-top: 4px; }
.gateway > small:nth-child(n+3) { grid-column: 1/-1; }
.status { display: inline-block; width: 6px; height: 6px; border-radius: 50%; background: var(--theme-success); margin-right: 8px; vertical-align: middle; }
.status.down { background: var(--theme-warning); }
.device-title { margin-top: 8px; padding: 8px; border-top: 1px solid var(--line); justify-content: space-between; }
.compact-selects { display: none; }
.metrics { display: grid; grid-template-columns: repeat(4,minmax(0,1fr)); row-gap: 16px; margin: 0; padding: 16px 0; }
.metrics div { padding: 0 var(--pad); border-inline-start: 1px solid var(--line); }
.metrics div:first-child { border: 0; }
.metrics dd { margin: 4px 0 0; font-size: clamp(18px,2cqi,24px); font-weight: 630; line-height: 1.25; }
header { border-bottom: 1px solid var(--line); }
.find { margin-left: auto; width: 196px; }
.find input { width: 100%; min-width: 0; outline: 0; background: transparent; border: 0; padding: 0; }
.find svg { color: var(--muted); }
.legend { gap: 8px 16px; padding: 8px var(--pad); }
.legend span { gap: 4px; }
.legend i { height: 10px; width: 14px; }
details { margin-left: auto; }
summary { cursor: pointer; }
details[open] { flex-basis: 100%; }
details p { margin: 4px 0; }
.row {
  display: grid; align-items: center; column-gap: 8px; text-align: right;
  grid-template-columns: minmax(148px,19%) minmax(0,1fr) repeat(3,76px);
  padding: 0 var(--pad);
}
.columns { background: var(--theme-row); min-height: 32px; }
.columns > :first-child { text-align: left; }
.record + .record, footer { border-top: 1px solid var(--line); }
.record > .row { min-height: 52px; }
.record .row > :is(strong,span) small { display: none; }
.identity {
  display: grid; grid-template-columns: 16px minmax(0,1fr); align-items:center; text-align: left;
  gap: 0 4px; padding: 8px 0; background: none; border: 0;
}
.identity > span, .identity > small { display: block; white-space: nowrap; text-overflow: ellipsis; overflow: hidden; }
.identity span small { margin-left: 4px; }
.identity .title-line, .interval-flag, .sampling-title { display: flex; align-items: center; }
.identity .title-line b { overflow: hidden; text-overflow: ellipsis; }
.identity .title-line small { flex: none; }
.interval-flag { gap: 2px; }
.interval-flag, .legend svg, .sampling svg:first-child { color: var(--theme-warning); }
.interval-flag svg, .legend svg { width: 14px; height: 14px; }
.minute-track .after-interval { border-top: 5px solid var(--theme-warning); }
.minute-track .located { outline: 2px solid var(--theme-text); z-index: 1; }
.sampling { margin-top: 8px; padding-block: 8px; border-block: 1px solid var(--line); }
.sampling-title { flex-wrap: wrap; gap: 4px; }
.sampling-title span { font-size: 12px; margin-left: 4px; }
.sampling-list { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%,310px),1fr)); gap: 4px 12px; margin-top: 4px; }
.sampling-list button { display: flex; align-items: center; gap: 4px; flex-wrap: wrap; padding: 6px 4px; color: var(--accent); background: none; border: 0; text-align:left; }
.sampling-list button:hover, .sampling-list button:focus-visible, .sampling-list .in-hour { background: var(--business-hover); }
.sampling-list button[aria-pressed=true] { box-shadow: inset 2px 0 var(--accent); }
.sampling-list strong { margin-left: auto; color: var(--theme-text); font-weight: 550; }
.identity .disclose { grid-row: 1/3; color: var(--muted); transform: rotate(-90deg); }
.expanded .disclose { transform: none; }
.expanded .identity, .identity:hover { color: var(--accent); }
.hours, .minute-track { display: grid; grid-template-columns: repeat(24,minmax(0,1fr)); text-align: center; }
.hours button { background: none; padding: 8px 1px; border: 0; opacity: 1; position: relative; min-width: 0; }
.hours button small { display: none; }
.hours i { display: block; height: 20px; }
.hours button.selected i, .hours button:not(:disabled):hover i { outline: 2px solid var(--theme-text); outline-offset: -2px; }
.covered { background: color-mix(in srgb,var(--accent) 58%,var(--theme-surface)); }
.outside { background: color-mix(in srgb, var(--muted) 12%, transparent); }
.partial { background: repeating-linear-gradient(135deg, color-mix(in srgb,var(--theme-warning) 65%,transparent) 0 2px, transparent 2px 5px); }
.missing { background: color-mix(in srgb,var(--theme-warning) 77%,var(--theme-surface)); }
.replay { box-shadow: inset 0 -3px var(--theme-success); }
.detail { margin: 0 var(--pad) 8px; padding: 8px 16px; background: var(--theme-row); }
.detail b { color: var(--theme-text); }
.detail-info a, .hour-bar a { margin-left:auto; }
.hour-bar { margin: 8px 0; }
.minute-track { grid-template-columns: repeat(60,minmax(0,1fr)); gap: 1px; height: 18px; }
.ticks { display: flex; justify-content: space-between; margin-top: 4px; }
.exceptions { margin-top: 8px; overflow: auto; max-height: 116px; scrollbar-width: thin; }
.exceptions button { display: inline-flex; padding: 4px 8px; text-align: left; background: var(--theme-surface); border: 1px solid var(--line); color: var(--accent); }
.exceptions button:hover { text-decoration: underline; }
.quality .warning, .exceptions button.warning { color: var(--theme-warning); }
footer { justify-content: flex-end; }
footer span { margin-right: auto; }
@media (hover:hover) {
  .record:hover, .expanded { background: var(--business-hover); }
}
@media (min-width: 851px) {
  .quality { flex: 1 0 auto; grid-template-rows: auto 1fr; }
}
@container (min-width:1161px) {
  .workspace { align-items: stretch; }
  .directory { position: static; max-height: none; contain: size; }
  .content { grid-template-rows: auto 1fr; }
  .matrix { display: flex; flex-direction: column; }
  .quality-rows { flex: 1 0 260px; height: 0; overflow: auto; scrollbar-width: thin; scroll-padding-top: 32px; }
  .columns { position: sticky; top: 0; z-index: 1; }
}
@container (max-width:1160px) {
  .workspace { grid-template-columns: minmax(0,1fr); }
  .directory { display: none; }
  .compact-selects { display: grid; grid-template-columns: repeat(2,minmax(0,1fr)); gap: 8px; }
  .compact-selects small { grid-column: 1/-1; }
  .compact-selects small span { float: right; white-space: nowrap; margin-left: 4px; }
}
@container (max-width:900px) {
  .workspace, .quality-top { --pad: 8px; }
  .row { grid-template-columns: minmax(132px,1fr) repeat(3, minmax(auto, 18%)); }
  .columns { display: none; }
  .record .row > :is(strong,span) small { display: block; }
  .hours { grid-area: 2/1/3/-1; }
  .hours button { padding-top: 0; }
  .hours button small { display: block; margin-top: 4px; }
  .hours i { height: 14px; }
  .legend { border-bottom: 1px solid var(--line); }
  .record .row { padding-bottom: 4px; }
  .find { flex: 1; min-width: 140px; }
  header, .quality-top { column-gap: 8px; }
}
@container (max-width:640px) {
  .metrics { grid-template-columns: repeat(2,minmax(0,1fr)); row-gap: 8px; padding-block: 8px; }
  .metrics div:nth-child(3) { border: 0; }
  .top-actions { margin-left: auto; justify-content: flex-end; }
  .time > span { display: none; }
  .quality-top { justify-content: space-between; }
  .date-tools { flex: 1 0 100%; }
  .date-tools input { flex: 1; }
  .quality-top .top-actions:has(.warning) { flex-basis: 100%; }
  header .business-segments { flex: 1 0 100%; display: grid; grid-auto-flow: column; grid-auto-columns: minmax(0,1fr); }
  header .business-segments button { display: flex; flex-direction: column; align-items: center; gap: 0; padding: 3px 1px; min-height: 40px; }
  .hours { grid-template-columns: repeat(12,minmax(0,1fr)); }
  .hours button { padding: 4px 1px; }
  .row { grid-template-columns: repeat(3,minmax(0,1fr)); gap: 8px; }
  .identity { grid-column: 1/-1; padding-bottom: 0; }
  .hours { grid-row: 3; }
  .record .row > :is(strong,span) { text-align: left; }
  .record .row > :is(strong,span) small { display: inline; }
  .detail { padding: 8px; }
  .hour-bar a, .detail-info a { margin-left: 0; }
  .detail-info button { margin-left: auto; }
  .icon-control, .control, .find, select, input[type=date] { min-height: 36px; }
  .icon-control { width: 36px; }
}
@container (max-width:400px) {
  .record .row > :is(strong,span) small { display: block; }
  .date-tools { width: 100%; gap: 4px; }
  .top-actions { gap: 4px; }
  .control { padding-inline: 4px; }
  .compact-selects small span { float:none; }
  .top-actions .control:first-of-type svg { display: none; }
  .time { font-size: 11px; }
  .detail-info { display: grid; grid-template-columns: minmax(0,1fr) auto auto; gap: 0 8px; }
  .detail-info span { grid-column: 1; grid-row: 2; font-size: 12px; }
  .detail-info a { grid-column: 2; grid-row: 1/3; }
  .detail-info button { grid-column: 3; grid-row: 1/3; }
  .hour-bar span { flex-basis: 56%; font-size: 12px; }
  .hour-bar a { margin-left: auto; }
  .legend { font-size: 11px; }
  .legend { gap: 8px; }
  .find { min-width: 112px; }
}
</style>
