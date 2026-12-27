<script setup lang="ts">
import { computed, inject, type Ref } from 'vue'
import { ChartNoAxesCombined, ListFilter } from 'lucide-vue-next'
import OpsDialog from './OpsDialog.vue'
import { siteDateTime } from './energyCalendar'
import type { Point, Telemetry } from './model'
import { routeHref } from './navigation'
import { canOpen } from './permissions'
import { isAnalog } from './pointDisplay'
import { lastReading, pointDelivery, readingReason, reasonLabel } from './readingEvidence'
import { formatValue } from './useWorkbench'

const props = defineProps<{ point?: Point; pointId: string; failed: boolean; hours: number }>()
defineEmits<{ close: [] }>()
const frame = inject<Readonly<Ref<Telemetry | undefined>>>('receivedTelemetry')
const channel = computed(() => pointDelivery(props.point, frame?.value?.delivery))
const gateway = computed(() => props.point?.gatewayId ?? channel.value?.gatewayId)
const reason = computed(() => props.point ? readingReason(props.point, frame?.value?.delivery, props.failed) : null)
const sample = computed(() => lastReading(props.point))
const seen = computed(() => channel.value?.lastReceivedAt)
const status = computed(() => !props.point ? '测点不可用' : reason.value ? reasonLabel(reason.value)
  : props.point.quality === 'alarm' ? '越限' : '正常')
const quality = computed(() => !props.point || reason.value ? 'stale' : props.point.quality)
const value = computed(() => props.point && sample.value
  ? formatValue({ ...props.point, ...sample.value, quality: 'good' }) : '—')
const stamp = (ms?: number | null) => ms && Number.isSafeInteger(ms) && ms > 0 && ms <= 8.64e15 ? siteDateTime(ms, true) : '—'
</script>

<template>
  <OpsDialog :title="point ? point.device + ' · ' + point.name : '测点详情'" :subtitle="pointId" @close="$emit('close')">
    <div class="reading-detail" :data-state="quality">
      <div class="reading-detail-head"><span>{{ reason ? '最后有效值' : '当前值' }}</span>
        <strong>{{ value }}</strong><b>{{ status }}</b>
      </div>
      <dl v-if="point">
        <dt>有效采样</dt><dd>{{ stamp(sample?.time) }}</dd>
        <dt>采集网关</dt><dd>{{ gateway || '—' }}</dd>
        <dt>网关最近接收</dt><dd>{{ stamp(seen) }}</dd>
        <dt>上报周期</dt><dd>{{ channel?.intervalMs ? channel.intervalMs / 1000 + ' 秒' : '—' }}</dd>
      </dl>
      <footer v-if="point">
        <a v-if="canOpen('points')" class="ops-button" :href="routeHref('points', { point: point.id, gateway: frame?.delivery?.channels?.length ? gateway : undefined })"><ListFilter :size="15" />实时测点</a>
        <a v-if="canOpen('history') && isAnalog(point)" class="ops-button ops-primary" :href="routeHref('history', { point: point.id, hours })"><ChartNoAxesCombined :size="15" />历史趋势</a>
      </footer>
    </div>
  </OpsDialog>
</template>

<style scoped>
.reading-detail { font-size: 14px; font-variant-numeric: tabular-nums; }
.reading-detail-head { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 12px; }
.reading-detail-head strong { font-size: 24px; }
.reading-detail-head b { margin-inline-start: auto; color: var(--theme-success); }
[data-state="alarm"] b, [data-state="stale"] b { color: var(--theme-warning); }
[data-state="stale"] strong, .reading-detail dt, .reading-detail-head span { color: var(--theme-text-muted); }
.reading-detail dl { display: grid; grid-template-columns: auto minmax(0, 1fr); border-top: 1px solid var(--ops-rule); margin: 12px 0; }
.reading-detail dd, .reading-detail dt { margin: 0; padding: 10px 0; border-bottom: 1px solid var(--ops-rule); }
.reading-detail dd { text-align: end; overflow-wrap: anywhere; padding-inline-start: 8px; }
.reading-detail footer { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 8px; }
.reading-detail a { text-decoration: none; }
@media (max-width: 380px) { .reading-detail { font-size: 12px; } }
</style>
