<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { Download, RefreshCw, Search } from 'lucide-vue-next'
import CompareChart from './CompareChart.vue'
import SearchHit from './SearchHit.vue'
import { asDetail, CalcError, request, type Detail } from './calculatedPoints'
import { calculatedHref, clock, date, fmt, sourceName, useCalculatedReadings } from './useCalculatedReadings'
import { downloadReportCsv } from './energy'
import type { Point } from './model'
import { updateRouteQuery, useMonitorQuery } from './navigation'
import './calculatedRead.css'

const props = defineProps<{ points: Point[]; telemetryError: boolean }>()
const { catalog, pending, failure, query, visible, items, reason, history, refresh } = useCalculatedReadings(props)
const params = useMonitorQuery('history')
const selected = computed(() => params.value.get('calc'))
const current = computed(() => visible.value.find(p => p.id === selected.value)
  ?? (!selected.value || query.value.trim() ? visible.value[0] : undefined))
const trend = shallowRef<Detail>()
const error = ref('')
const cursor = ref<number>()
const active = computed(() => trend.value?.samples.find(s => s.time === cursor.value))
const rows = computed(() => trend.value?.samples ?? [])
const summary = computed(() => {
  const series = rows.value
  if (!series.length) return []
  const min = series.reduce((a,b) => a.value <= b.value ? a : b)
  const max = series.reduce((a,b) => a.value >= b.value ? a : b)
  return [
    { label:'最小值', value:fmt(min.value), time:min.time },
    { label:'最大值', value:fmt(max.value), time:max.time },
    { label:'样本均值', value:fmt(series.reduce((total,r) => total + r.value, 0) / series.length) },
    { label:'中断次数', value:String(series.filter((s,i) => i > 0 && s.breakBefore).length) },
  ]
})
const chart = computed(() => trend.value ? [{ id:trend.value.item.id, name:trend.value.item.name,
  samples:rows.value, color:'var(--theme-chart-primary)', dash:'' }] : [])
let controller: AbortController | undefined
function clear() {
  controller?.abort()
  controller = undefined
  trend.value = undefined
  cursor.value = undefined
  error.value = ''
}
async function read() {
  const item = current.value
  if (!item || !history.value || failure.value || controller) return
  const read = controller = new AbortController()
  try {
    const result = asDetail(await request<Detail>(read.signal, { id:item.id }), item.id)
    if (read.signal.aborted) return
    if (result.item.version !== item.version) {
      trend.value = undefined
      error.value = '公式已更新，请刷新'
      return
    }
    trend.value = result
    error.value = ''
  } catch (e) {
    if (read.signal.aborted) return
    if (e instanceof CalcError && [401,403,404].includes(e.status)) trend.value = undefined
    error.value = trend.value ? '刷新失败 · 保留上次曲线' : '无法获取虚拟测点曲线'
  } finally {
    if (!read.signal.aborted) controller = undefined
  }
}
watch(() => [current.value?.id,current.value?.version,history.value].join('/'), clear, { flush:'sync' })
watch([current, history, catalog], read)
onBeforeUnmount(clear)
function download() {
  if (!trend.value || !rows.value.length) return
  const p = trend.value.item
  downloadReportCsv([
    ['虚拟测点','版本','来源','公式','时间（北京时间）','毫秒时间戳','数值','单位','采样段'],
    ...rows.value.map((row,i) => [p.name,p.version,sourceName(p),p.formula,date(row.time),row.time,row.value,p.unit,
      !i ? '起点' : row.breakBefore ? '中断后首值' : '连续']),
  ], '虚拟测点趋势-' + p.id + '-' + trend.value.generatedAt + '.csv')
}
</script>

<template>
  <div class="calc-read calc-history">
    <aside class="business-surface">
      <div class="cr-tools">
        <label class="cr-search"><Search :size="15" />
          <input v-model="query" type="search" aria-label="查找虚拟测点" placeholder="名称、来源或公式" />
        </label>
        <button type="button" class="button outline" title="刷新虚拟测点" aria-label="刷新虚拟测点" :disabled="pending" @click="refresh"><RefreshCw :size="15" /></button>
      </div>
      <div class="cr-index">
        <button v-for="p in visible" :key="p.id" type="button" class="business-option" :aria-pressed="current?.id === p.id"
          @click="updateRouteQuery({calc:p.id})">
          <span><SearchHit :text="p.name" :query="query" /></span><small :class="{ 'cr-bad':reason(p) }">{{ reason(p) ? '失效' : p.unit || '无量纲' }}</small>
        </button>
      </div>
      <p v-if="!visible.length" class="cr-empty">{{ !catalog && pending ? '读取中…' : items.length ? '无匹配项' : '暂无虚拟测点' }}</p>
      <a class="cr-more" :href="calculatedHref(current?.id)">虚拟测点目录</a>
    </aside>
    <section class="business-surface cr-detail">
      <p v-if="failure" class="cr-bad" role="alert">{{ failure }}</p>
      <p v-if="catalog && !history" class="cr-empty">无虚拟测点历史权限</p>
      <p v-else-if="!current && catalog" class="cr-empty">{{ selected && !query ? '该测点已删除或不可见' : '请选择虚拟测点' }}</p>
      <template v-else-if="current">
        <div class="cr-tools">
          <div class="cr-title"><h2>{{ current.name }}</h2><small>V{{ current.version }} · 近 5 分钟</small></div>
          <button type="button" class="button outline" :disabled="!rows.length || !!failure || !!error" @click="download"><Download :size="15" />导出 CSV</button>
        </div>
        <div class="cr-info">
          <strong :class="{ 'cr-bad':reason(current) }">{{ reason(current) || fmt(current.value) + ' ' + current.unit }}</strong>
          <code>{{ current.formula }}</code>
          <small>{{ sourceName(current) }} · 最近接收 {{ date(current.lastReceivedAt) }}</small>
        </div>
        <div v-if="summary.length" class="cr-stats">
          <component v-for="m in summary" :key="m.label" :is="m.time ? 'button' : 'div'" :type="m.time ? 'button' : undefined"
            :aria-pressed="m.time ? active?.time === m.time : undefined" @click="cursor=m.time">
            <small>{{ m.label }} {{ m.time ? clock(m.time) : '' }}</small><b>{{ m.value }}</b>
          </component>
        </div>
        <p v-if="error" role="alert" class="cr-bad">{{ error }}</p>
        <template v-if="trend">
          <CompareChart class="cr-plot" :series="chart" :hours="5 / 60" :precision="5" :unit="current.unit"
            :window="{start:trend.generatedAt-300000,end:trend.generatedAt}" time-zone="Asia/Shanghai"
            label="虚拟测点近五分钟趋势" :zero-floor="false" review selectable :cursor="active?.time"
            :format-time="clock" empty="本时段无有效样本" @select="cursor=$event" />
          <div class="cr-tools">
            <small>{{ date(trend.generatedAt) }} · {{ rows.length }} 条样本</small>
            <strong v-if="active">{{ clock(active.time) }} · {{ fmt(active.value) }} {{ current.unit }}</strong>
          </div>
        </template>
        <p v-else-if="!error && !failure" class="cr-empty">正在读取曲线…</p>
      </template>
    </section>
  </div>
</template>
