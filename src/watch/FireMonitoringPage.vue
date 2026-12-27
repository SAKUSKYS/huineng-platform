<script setup lang="ts">
import '../business-page.css'
import './watch.css'
import './fire.css'
import { computed, nextTick, ref, watch } from 'vue'
import { ArrowLeft, ArrowRight, ChevronRight, CircleAlert, ClipboardList, Download, Flame, FolderOpen, Radio, Search, ShieldCheck, Unplug, Video } from 'lucide-vue-next'
import SearchHit from '../SearchHit.vue'
import { routeHref, updateRouteQuery, useMonitorQuery } from '../navigation'
import { canOpen } from '../permissions'
import { downloadReportCsv } from '../energy'
import { siteDateTime } from '../energyCalendar'
import { clock, matches, stamp, states, useWatchFeed, valueText, type FireEvent, type FireReport, type Sensor, type Status } from './watch'
import FireCamera from './FireCamera.vue'
import FirePlant from './FirePlant.vue'
import FireTrend from './FireTrend.vue'
import WatchHeading from './WatchHeading.vue'

const query = useMonitorQuery()
const selectedId = computed(() => query.value.get('point'))
const minutes = computed(() => [360, 1440].includes(Number(query.value.get('minutes'))) ? Number(query.value.get('minutes')) : 30)
const zone = computed(() => query.value.get('zone') || '')
const logs = computed(() => query.value.get('tab') === 'events')
const condition = computed(() => {
  const state = query.value.get('state')
  return state && Object.hasOwn(states,state) ? state as Status : ''
})
const statusFilter = ref('')
const logFilter = ref('')
const search = ref('')
const logSearch = ref('')
const table = ref<HTMLElement>()
const detail = ref<HTMLElement>()
const focus = ref('')
const url = computed(() => '/api/fire-monitoring' + (focus.value ? '?point=' + encodeURIComponent(focus.value) + '&minutes=' + minutes.value : ''))
const { data, loading, error, refresh, stale } = useWatchFeed<FireReport>(url)
const sensors = computed(() => (data.value?.sensors ?? []).map((s): Sensor =>
  stale.value && s.state !== 'offline' ? { ...s, state: 'offline', lastValue: s.value, lastState: s.state, value: null } : s))
const available = computed(() => sensors.value.filter(s => s.state !== 'offline'))
const zoneList = computed(() => [...new Set(sensors.value.map(s => s.zone))].map(name => {
  const rows = sensors.value.filter(s => s.zone === name)
  const state = (['alarm','fault','attention','offline','normal'] as const).find(v => rows.some(s => s.state === v))!
  return { name, state, count:rows.length }
}))
const stats = computed(() => [
  { label: '监测点位', value: sensors.value.length, key:'', icon:Radio },
  ...(['alarm','fault','attention','offline'] as const).map((key,i) => ({
    key, label: states[key], value: sensors.value.filter(s => s.state === key).length,
    icon: [Flame, CircleAlert, ClipboardList, Unplug][i],
  })),
])
const currentZone = computed(() => zone.value && zoneList.value.some(s => s.name === zone.value) ? zone.value : '')
const filtered = computed(() => sensors.value.filter(s => (!condition.value || condition.value === s.state) &&
  (!currentZone.value || s.zone === currentZone.value) && matches(search.value, s.name,s.id,s.zone,s.gatewayId)))
const selected = computed(() => filtered.value.find(s => s.id === selectedId.value) ??
  filtered.value.find(s => s.kind === 'pressure') ?? filtered.value[0])
watch([selected, stale], ([s, expired]) => { if (!expired) focus.value = s?.id ?? '' }, { immediate:true })
const events = computed(() => (data.value?.events ?? []).filter(e => !currentZone.value || e.zone === currentZone.value))
const records = computed(() => events.value.filter(e => (!statusFilter.value || e.level === statusFilter.value) &&
  (!logFilter.value || logFilter.value === (e.endedAt ? 'ended' : 'active')) &&
  matches(logSearch.value, e.zone, e.title, e.point)))
const levels = { alarm: '火警', fault: '故障', attention: '预警', offline: '离线', record: '运行', normal: '正常' }
const destination = computed(() => canOpen('vision-monitoring') ? 'vision-monitoring' : canOpen('equipment-monitoring') ? 'equipment-monitoring' : null)
const preview = computed(() => currentZone.value && destination.value && selected.value?.camera &&
  !sensors.value.some(s => s.zone === currentZone.value && ['pressure','source','lead','mainA','backupA'].includes(s.kind))
    ? selected.value.camera : '')
function cameraHref(camera: string, at?: number) {
  return destination.value && camera ? routeHref(destination.value, { camera, at, layout:1, from:routeHref('fire-monitoring',query.value) }) : ''
}
function eventLink(event: FireEvent) {
  const at = data.value?.mode === 'ingest' ? event.imageAt : event.time
  return at ? cameraHref(event.camera, at) : ''
}
function changeZone(name: string) {
  search.value = ''
  updateRouteQuery({ zone:name || null, point:null, state:null })
}
function filterState(state: string) {
  search.value = ''
  updateRouteQuery({ state:condition.value === state ? null : state || null, tab:null, point:null, zone:null })
}
function selectPoint(sensor: Sensor, clear = false) {
  if (clear) search.value = ''
  updateRouteQuery({ point:sensor.id, tab:null, ...(clear ? {zone:currentZone.value===sensor.zone ? sensor.zone : null, state:null} : {}) })
  if (clear) void nextTick(() => table.value?.querySelector('[aria-selected="true"]')?.scrollIntoView({block:'nearest'}))
  else if (window.innerWidth < 900) void nextTick(() => detail.value?.scrollIntoView({ block:'nearest' }))
}
function inspect(event: FireEvent) {
  const row = sensors.value.find(s => s.id === event.point)
  if (!row) return
  search.value = ''
  const age = (data.value?.generatedAt ?? event.time) - event.time
  updateRouteQuery({ point:row.id, tab:null, state:null, minutes: age > 21_600_000 ? 1440 : age > 1_800_000 ? 360 : 30 })
  void nextTick(() => {
    table.value?.querySelector('[aria-selected="true"]')?.scrollIntoView({block:'nearest'})
    detail.value?.scrollIntoView({block:'nearest'})
  })
}
function showEvents(view: boolean) {
  logFilter.value = statusFilter.value = logSearch.value = ''
  updateRouteQuery({ tab:view ? 'events' : null }, { replace:false })
}
function download() {
  if (!data.value) return
  const date = siteDateTime(data.value.generatedAt).slice(0,10)
  const rows = logs.value ? [
    ['发生时间','区域','事件','测点','类型','结束时间'],
    ...records.value.map(e => [siteDateTime(e.time,true), e.zone, e.title, e.point, levels[e.level], e.endedAt ? siteDateTime(e.endedAt,true) : '未结束']),
  ] : [
    ['区域','测点','编码','状态','读数','采集时间','网关','数据源'],
    ...filtered.value.map(s => [s.zone, s.name, s.id, states[s.state], valueText(s), siteDateTime(s.time,true), s.gatewayId, data.value?.mode === 'ingest' ? '现场上报' : '数字孪生']),
  ]
  downloadReportCsv(rows, (logs.value ? '消防事件-' : '消防测点-') + date + '.csv')
}
watch([search, currentZone, condition], () => { if (table.value) table.value.scrollTop = 0 })
</script>

<template>
  <main class="business-page watch-page fire-page">
    <WatchHeading title="消防监测" :report="data" :loading="loading" :error="error" :stale="stale" @refresh="refresh">
      <button class="watch-button" @click="showEvents(!logs)">
        <ArrowLeft v-if="logs" :size="15" /><ClipboardList v-else :size="15" />{{ logs ? '返回监测' : '事件记录' }}
      </button>
      <button class="watch-button" :disabled="!(logs ? records : filtered).length" @click="download"><Download :size="15" />导出 CSV</button>
    </WatchHeading>
    <div v-if="!data && loading" class="watch-empty">读取消防测点中…</div>
    <div v-else-if="!sensors.length && !error" class="watch-empty">尚未收到消防测点</div>
    <template v-if="data && sensors.length">
      <div class="business-surface watch-metrics">
        <button v-for="tile in stats" :key="tile.key" :class="tile.value && tile.key ? tile.key : ''"
          :aria-pressed="condition === tile.key && !logs" @click="filterState(tile.key)">
          <component :is="tile.icon" :size="24" :stroke-width="1.65" />
          <span>{{ tile.label }}<strong>{{ tile.key && tile.key !== 'offline' && !available.length ? '—' : tile.value }}</strong></span>
        </button>
        <div class="fire-coverage"><ShieldCheck :size="23"/><span>上报点位<strong>{{ available.length }} <small>/ {{ sensors.length }}</small></strong></span></div>
      </div>
      <div class="fire-grid">
        <aside class="business-surface watch-panel watch-directory fire-directory">
          <div class="watch-head"><h2><FolderOpen :size="16"/>监测区域</h2><span>{{ zoneList.length }}</span></div>
          <div class="watch-scroll">
            <button :aria-pressed="!currentZone" @click="changeZone('')">全部区域<span>{{ sensors.length }}</span></button>
            <button v-for="item in zoneList" :key="item.name" :aria-pressed="currentZone === item.name" @click="changeZone(item.name)">
              <i class="watch-dot" :class="item.state"/>{{ item.name }}<span>{{ item.count }}</span>
            </button>
          </div>
        </aside>
        <section v-if="logs" class="business-surface watch-panel fire-records">
          <div class="watch-head">
            <h2>事件记录 <small>近 24 小时 · {{ records.length }}</small></h2>
            <div class="watch-actions">
              <label class="watch-search"><Search :size="15"/><input v-model.trim="logSearch" type="search" placeholder="查找事件或编号" aria-label="查找消防事件"/></label>
              <select v-model="statusFilter" aria-label="事件类型"><option value="">全部类型</option>
                <option v-for="level in ['alarm','fault','attention','record','offline'] as const" :key="level" :value="level">{{ levels[level] }}</option>
              </select>
              <select v-model="logFilter" aria-label="事件状态"><option value="">全部状态</option><option value="active">未结束</option><option value="ended">已结束</option></select>
            </div>
          </div>
          <div class="watch-scroll">
            <table class="watch-table">
              <thead><tr><th>类型</th><th>事件 / 测点</th><th>区域</th><th>发生时间</th><th>结束时间</th><th>关联画面</th></tr></thead>
              <tbody><tr v-for="event in records" :key="event.id">
                <td :class="event.level">{{ levels[event.level] }}</td>
                <td><button class="watch-link" @click="inspect(event)"><SearchHit :text="event.title" :query="logSearch"/></button><small><SearchHit :text="event.point" :query="logSearch"/></small></td>
                <td><SearchHit :text="event.zone" :query="logSearch"/></td>
                <td>{{ stamp(event.time) }}</td><td>{{ event.endedAt ? stamp(event.endedAt) : '未结束' }}</td>
                <td><a v-if="eventLink(event)" class="watch-link" :href="eventLink(event)" :title="event.imageAt ? '画面时间 ' + stamp(event.imageAt) : '关联画面'"><Video :size="14"/>回看</a><span v-else>—</span></td>
              </tr></tbody>
            </table>
            <div v-if="!records.length" class="watch-empty">没有符合条件的记录</div>
          </div>
        </section>
        <div v-else class="fire-work">
          <div ref="detail" class="fire-diagrams">
            <FireCamera v-if="preview" :id="preview" :href="cameraHref(preview)" :vision="!canOpen('equipment-monitoring')" />
            <FirePlant v-else :sensors="sensors" :selected="selected" @select="selectPoint($event,true)" />
            <FireTrend :end="data.generatedAt" :sensor="selected" :trend="data.trend" :minutes="minutes" :loading="loading" @range="updateRouteQuery({minutes:$event})" />
          </div>
          <div class="fire-bottom">
            <section class="business-surface watch-panel fire-list">
              <div class="watch-head">
                <h2>{{ currentZone || '消防测点' }} <small>{{ filtered.length }} 项</small></h2>
                <div class="watch-actions">
                  <label class="watch-search"><Search :size="15"/><input v-model="search" type="search" aria-label="搜索消防测点" placeholder="测点、区域或编码"/></label>
                  <select aria-label="测点状态" :value="condition" @change="updateRouteQuery({ state:($event.target as HTMLSelectElement).value || null, point:null })">
                    <option value="">全部状态</option>
                    <option v-for="(name, id) in states" :key="id" :value="id">{{ name }}</option>
                  </select>
                </div>
              </div>
              <div ref="table" class="watch-scroll">
                <table class="watch-table fire-points"><thead><tr><th>测点 / 区域</th><th>实时值</th><th>状态</th><th>采集时间</th><th v-if="destination">监控</th></tr></thead>
                  <tbody><tr v-for="row in filtered" :key="row.id" :aria-selected="row.id === selected?.id" @click="selectPoint(row)">
                    <td><button class="watch-link" @click.stop="selectPoint(row)"><SearchHit :text="row.name" :query="search"/></button>
                      <small><SearchHit :text="row.zone + ' · ' + row.id" :query="search"/></small></td>
                    <td><b>{{ valueText(row) }}</b><small v-if="row.lastValue != null">上次 {{ valueText(row,row.lastValue) }}</small></td>
                    <td><span class="watch-state" :class="row.state"><i class="watch-dot"/>{{ states[row.state] }}</span></td>
                    <td class="watch-muted" :title="row.gatewayId + ' · ' + stamp(row.time)">{{ clock(row.time) }}</td>
                    <td v-if="destination"><a v-if="row.camera" class="watch-link" :href="cameraHref(row.camera)" :aria-label="row.zone+'画面'" @click.stop><Video :size="16"/></a><span v-else>—</span></td>
                  </tr></tbody>
                </table>
                <div v-if="!filtered.length" class="watch-empty">没有符合条件的测点</div>
              </div>
            </section>
            <section class="business-surface watch-panel fire-events">
              <div class="watch-head"><h2>最近事件</h2><button class="watch-link" @click="showEvents(true)">全部记录<ArrowRight :size="14"/></button></div>
              <div class="watch-scroll">
                <article v-for="event in events.slice(0,12)" :key="event.id" class="fire-event">
                  <i class="watch-dot" :class="event.level"/>
                  <button @click="inspect(event)"><b>{{ event.title }}</b><span class="watch-muted">{{ event.zone }} · {{ clock(event.time) }}</span></button>
                  <span :class="event.endedAt ? 'watch-muted' : event.level">{{ event.endedAt ? '已结束' : levels[event.level] }}</span>
                  <a v-if="eventLink(event)" class="watch-link" :href="eventLink(event)" title="回看画面" :aria-label="event.title+'回看'"><Video :size="16"/></a>
                  <button v-else class="watch-link inspect-fire-event" @click="inspect(event)" aria-label="查看测点"><ChevronRight :size="14"/></button>
                </article>
                <div v-if="!events.length" class="watch-empty">近 24 小时无事件</div>
              </div>
            </section>
          </div>
        </div>
      </div>
    </template>
  </main>
</template>
