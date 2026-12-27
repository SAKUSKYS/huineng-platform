<script setup lang="ts">
import { computed, inject, ref, type Ref } from 'vue'
import DashboardReading from './DashboardReading.vue'
import { lastReading, readingReason } from './readingEvidence'
import { ArrowDown, ArrowUp, ChevronRight, Pencil, X } from 'lucide-vue-next'
import DashboardHistoryWidget from './DashboardHistoryWidget.vue'
import { dashboardTrend, type DashboardSample } from './dashboardSamples'
import { widgetLabels, type DashboardWidget } from './dashboardWidgets'
import { formatTime, formatValue } from './useWorkbench'
import { createWorkspaceReveal, dashboardReveal } from './useWorkspaceReveal'
import type { Point, Telemetry } from './model'

const props = defineProps<{
  widget: DashboardWidget; points: ReadonlyMap<string, Point>; samples: ReadonlyMap<string, readonly DashboardSample[]>;
  editing: boolean; index: number; count: number; telemetryError: boolean; timestamp?: number; revealEntry?: boolean
}>()
const emit = defineEmits<{ edit: []; move: [direction: -1 | 1]; remove: [] }>()
const vReveal = inject(dashboardReveal, createWorkspaceReveal, true)
const animationKey = (name: string) => props.widget.id + ':' + name
const pointId = computed(() => props.widget.points[0] ?? '')
const point = computed(() => props.points.get(pointId.value))
const label = computed(() => props.widget.title || point.value?.name || pointId.value || widgetLabels[props.widget.kind])
const trend = computed(() => dashboardTrend(props.samples.get(pointId.value)))
const selected = ref('')
const telemetry = inject<Readonly<Ref<Telemetry | undefined>>>('receivedTelemetry')
const recordedTime = computed(() => lastReading(point.value)?.time)
const state = computed(() => point.value ? invalid(point.value) ? 'stale' : point.value.quality : 'unknown')
const gaugeValue = computed(() => reading(point.value))
const gaugePosition = computed(() => gaugeValue.value === null ? undefined : percentage(gaugeValue.value, props.widget.min, props.widget.max))
const gaugeOutside = computed(() => gaugeValue.value !== null && (gaugeValue.value < props.widget.min || gaugeValue.value > props.widget.max))
const ranking = computed(() => {
  const rows = props.widget.points.map(id => ({ id, point: props.points.get(id) }))
    .map(row => ({ ...row, value: reading(row.point) }))
    .sort((left, right) => (right.value ?? -Infinity) - (left.value ?? -Infinity))
  const unit = rows.find(row => row.point)?.point?.unit
  const valid = rows.filter(row => row.point?.unit === unit && row.value !== null).map(row => row.value!)
  const low = Math.min(0, ...valid)
  const high = Math.max(0, ...valid)
  const zero = percentage(0, low, high)
  return rows.map(row => {
    const value = row.point?.unit === unit ? row.value : null
    const end = value === null ? zero : percentage(value, low, high)
    return { ...row, value, zero, left: Math.min(zero, end), width: Math.abs(zero - end) }
  })
})

function invalid(point: Point) {
  return readingReason(point, telemetry?.value?.delivery, props.telemetryError)
}

function reading(point?: Point) {
  return point && !invalid(point) ? point.value : null
}

function percentage(value: number, min: number, max: number) {
  return max > min ? Math.min(100, Math.max(0, (value - min) / (max - min) * 100)) : 0
}

function health(point?: Point) {
  if (props.telemetryError || (point && invalid(point))) return '离线'
  if (point) return point.quality === 'alarm' ? '越限' : '正常'
  return props.timestamp ? '测点不可用' : '等待采集'
}
</script>

<template>
  <article class="business-surface board-card" :data-widget="widget.kind" :data-width="widget.width" :data-board-point="pointId">
    <header>
      <div><h2>
        <button v-if="!editing && widget.kind !== 'ranking' && point" type="button" class="board-inspect"
          :aria-label="`查看 ${label} 测点详情`" @click="selected = pointId"><span>{{ label }}</span><ChevronRight :size="14" /></button>
        <template v-else>{{ label }}</template>
      </h2><small>{{ widget.kind === 'ranking' ? `${widget.points.length} 个测点` : `${point?.device ?? '测点'} · ${pointId}` }}</small></div>
      <span v-if="widget.kind === 'value' || widget.kind === 'gauge'" class="board-quality" :data-quality="state"><i />{{ health(point) }}</span>
      <span v-else class="board-kind">{{ widget.kind === 'history' ? `近 ${widget.hours} 小时` : '实时排行' }}</span>
    </header>

    <template v-if="widget.kind === 'value' || widget.kind === 'gauge'">
      <div class="board-reading" :data-quality="state"><span
        v-reveal="{ kind: 'number', key: animationKey('reading'), ready: !!revealEntry && gaugeValue !== null, order: index }"
      >{{ point && gaugeValue !== null ? formatValue(point) : '—' }}</span></div>
      <div class="board-time">{{ state === 'stale' ? '最后有效' : '采样时间' }}
        <time v-if="recordedTime" :datetime="new Date(recordedTime).toISOString()">{{ formatTime(recordedTime) }}</time><span v-else>—</span>
        <small v-if="point?.gatewayId && telemetry?.delivery?.channels?.length">{{ point.gatewayId }}</small>
      </div>
      <div v-if="widget.kind === 'value'" class="board-trend" :data-quality="state" :data-trend-count="trend.count">
        <span>近期波动</span>
        <svg v-if="trend.path" v-reveal="{ kind: 'spark', key: animationKey('spark'), ready: !!revealEntry, order: index }"
          viewBox="0 0 160 28" preserveAspectRatio="none" role="img" :aria-label="`实际采样趋势，${trend.count} 个有效值`">
          <path :d="trend.path" vector-effect="non-scaling-stroke" />
          <circle v-if="trend.last" :cx="trend.last.x" :cy="trend.last.y" r="1.5" />
        </svg>
        <span v-else>{{ telemetryError ? '采集不可用' : timestamp ? '暂无有效样本' : '等待采集' }}</span>
      </div>
      <div v-else class="widget-gauge" :data-outside="gaugeOutside || undefined">
        <div class="widget-gauge-track" aria-hidden="true"
          v-reveal="{ kind: 'gauge', key: animationKey('gauge'), ready: !!revealEntry && gaugePosition !== undefined, order: index }">
          <i v-if="gaugePosition !== undefined" :style="{ left: `${gaugePosition}%` }"
            v-reveal="{ kind: 'marker', key: animationKey('marker'), ready: !!revealEntry, transition: 'position', transitionReady: true, order: index }" />
        </div>
        <div class="widget-gauge-labels"><span>{{ widget.min }} {{ point?.unit }}</span><span v-if="gaugeOutside">读数超出量程</span><span>{{ widget.max }} {{ point?.unit }}</span></div>
      </div>
    </template>

    <DashboardHistoryWidget v-else-if="widget.kind === 'history'" :widget="widget" :title="label" :unit="point?.unit" />
    <ol v-else class="widget-ranking" aria-label="实时数值排行">
      <li v-for="(row, rowIndex) in ranking" :key="row.id">
        <button v-if="row.point && !editing" class="board-inspect" type="button" :title="row.id"
          :aria-label="`查看 ${row.point.device} ${row.point.name} 测点详情`" @click="selected = row.id"
        >{{ row.point.device }}<small> · {{ row.point.name }}</small></button>
        <span v-else :title="row.id">{{ row.point?.device ?? row.id }}<small v-if="row.point"> · {{ row.point.name }}</small></span>
        <strong v-reveal="{ kind: 'number', key: animationKey('rank-reading-' + row.id), ready: !!revealEntry && row.value !== null, order: rowIndex }"
        >{{ row.point && row.value !== null ? formatValue(row.point) : '—' }}</strong>
        <div class="widget-ranking-track" aria-hidden="true" v-if="row.value !== null">
          <i class="widget-ranking-zero" :style="{ left: `${row.zero}%` }" />
          <i class="widget-ranking-fill" v-reveal="{ kind: 'bar', key: animationKey('rank-bar-' + row.id), ready: !!revealEntry, quiet: row.width === 0,
            transition: 'span', transitionReady: true, transitionTarget: row.left + ':' + row.width, order: rowIndex }"
            :style="{ left: `${row.left}%`, width: `${row.width}%`, '--workspace-reveal-origin': (row.value ?? 0) < 0 ? 'right center' : undefined }" />
        </div>
        <span v-else class="widget-ranking-empty">{{ health(row.point) === '离线' ? '离线' : timestamp ? '暂无有效值' : '等待采集' }}</span>
      </li>
    </ol>

    <footer v-if="editing" class="board-card-actions">
      <button type="button" :aria-label="`编辑组件 ${label}`" title="编辑组件" @click="emit('edit')"><Pencil :size="15" /></button>
      <button type="button" :disabled="index === 0" :aria-label="`上移 ${widget.kind === 'value' ? pointId : label}`" title="上移" @click="emit('move', -1)"><ArrowUp :size="15" /></button>
      <button type="button" :disabled="index === count - 1" :aria-label="`下移 ${widget.kind === 'value' ? pointId : label}`" title="下移" @click="emit('move', 1)"><ArrowDown :size="15" /></button>
      <button type="button" :aria-label="`移除 ${widget.kind === 'value' ? pointId : label}`" title="移除组件" @click="emit('remove')"><X :size="15" /></button>
    </footer>
    <DashboardReading v-if="selected" :point-id="selected" :point="points.get(selected)" :failed="telemetryError"
      :hours="widget.kind === 'history' ? widget.hours : 24" @close="selected = ''" />
  </article>
</template>

<style scoped src="./dashboard-widget.css"></style>
