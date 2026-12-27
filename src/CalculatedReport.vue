<script setup lang="ts">
import { computed } from 'vue'
import { Download, RefreshCw, Search } from 'lucide-vue-next'
import type { Point } from './model'
import { downloadReportCsv } from './energy'
import { calculatedHref, date, fmt, sourceName, trendHref, useCalculatedReadings } from './useCalculatedReadings'
import ReportPdfButton from './ReportPdfButton.vue'
import SearchHit from './SearchHit.vue'
import './calculatedRead.css'

const props = defineProps<{ points: Point[]; telemetryError: boolean }>()
const { catalog, pending, failure, query, onlyInvalid, items, visible, history, reason, refresh } = useCalculatedReadings(props, () => true, false)
const at = computed(() => catalog.value?.generatedAt)
const counts = computed(() => visible.value.filter(p => reason(p)).length)
const name = computed(() => '虚拟测点快照-' + (at.value ?? ''))
const disabled = computed(() => pending.value || !!failure.value || !visible.value.length)
const report = computed(() => ({
  title:'虚拟测点快照', subtitle:date(at.value) + '（北京时间）', filename:name.value,
  columns:['测点 / 版本','数值','单位','状态','数据来源','采样时间','最近接收'],
  metrics:[{label:'筛选结果',value:String(visible.value.length)},{label:'有效',value:String(visible.value.length-counts.value)},
    {label:'失效',value:String(counts.value)}],
  rows:visible.value.map(p => [p.name + ' / V' + p.version,reason(p) ? '—' : fmt(p.value),p.unit,reason(p) || '有效',
    sourceName(p),date(p.sampleTime),date(p.lastReceivedAt)]),
}))
function download() {
  if (disabled.value) return
  downloadReportCsv([
    ['快照时间（北京时间）','虚拟测点','编号','版本','计算值','单位','状态','来源','采样时间','最近接收','公式','来源测点'],
    ...visible.value.map(p => [date(at.value),p.name,p.id,p.version,reason(p) ? null : p.value,p.unit,reason(p) || '有效',
      sourceName(p),date(p.sampleTime),date(p.lastReceivedAt),p.formula,p.inputs.map(i => i.pointId).join('、')]),
  ],name.value + '.csv')
}
</script>

<template>
  <section class="calc-read calc-report business-surface">
    <div class="cr-tools">
      <div class="cr-title">
        <h2>虚拟测点快照</h2>
        <small v-if="at">{{ date(at) }} · 北京时间</small>
      </div>
      <button class="button outline" type="button" :disabled="pending" @click="refresh"><RefreshCw :size="15" />更新快照</button>
      <ReportPdfButton :report="report" :disabled="disabled" />
      <button type="button" class="button primary" :disabled="disabled" @click="download"><Download :size="15" />导出 CSV</button>
    </div>
    <div class="cr-tools">
      <label class="cr-search"><Search :size="15" />
        <input v-model="query" type="search" aria-label="查找虚拟测点" placeholder="名称、来源或公式" />
      </label>
      <label><input type="checkbox" v-model="onlyInvalid" />仅失效</label>
      <small>已选 {{ visible.length }} / {{ items.length }} · 有效 {{ visible.length - counts }} · 失效 {{ counts }}</small>
      <a :href="calculatedHref()">虚拟测点目录</a>
    </div>
    <p v-if="failure" class="cr-bad" role="alert">{{ failure }}</p>
    <div v-if="visible.length" class="cr-list">
      <table>
        <thead><tr><th>虚拟测点 / 版本</th><th>计算值</th><th>状态</th><th>数据来源</th><th>采样时间 / 最近接收</th><th>计算公式</th></tr></thead>
        <tbody>
          <tr v-for="p in visible" :key="p.id">
            <th scope="row"><a :href="calculatedHref(p.id)"><SearchHit :text="p.name" :query="query" /></a> <small>V{{ p.version }}</small></th>
            <td><strong>{{ reason(p) ? '—' : fmt(p.value) }}</strong> {{ p.unit }}</td>
            <td :class="{ 'cr-bad':reason(p) }">{{ reason(p) || '有效' }}</td>
            <td>{{ sourceName(p) }}<small>{{ p.inputs.length }} 个来源点</small></td>
            <td>{{ date(p.sampleTime) }}<small>{{ date(p.lastReceivedAt) }}</small></td>
            <td><code><SearchHit :text="p.formula" :query="query" /></code><a v-if="history" :href="trendHref(p.id)">近 5 分钟</a></td>
          </tr>
        </tbody>
      </table>
    </div>
    <p v-else-if="!failure" class="cr-empty">{{ pending ? '正在读取快照…' : items.length ? '无匹配测点' : '暂无虚拟测点' }}</p>
  </section>
</template>
