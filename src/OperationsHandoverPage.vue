<script setup lang="ts">
import './business-page.css'
import './operations.css'
import './operations-handover.css'
import { computed } from 'vue'
import OperationsDefects from './OperationsDefects.vue'
import OperationsShift from './OperationsShift.vue'
import OperationsWorkload from './OperationsWorkload.vue'
import { useMonitorQuery } from './navigation'
import { demoOperations, defectStates, workloadEntries, type OpenItem, type OpsWorkspaceMode, type WorkloadSource } from './operationsHandover'
import { allows } from './permissions'
import { session } from './session'
import { liveStationName, stationName } from './projectProfile'
import { parkSite, currentStation } from './siteInventory'
import { useAlarmFeed } from './useMonitoringFeed'
import { useInspectionRecordsFeed, useWorkOrdersFeed } from './useOperationFeeds'
import { workStates } from './useOperations'

const props = defineProps<{ mode: OpsWorkspaceMode }>()
const query = useMonitorQuery()
const demo = computed(() => session.value?.mode === 'demo')
const siteId = computed(() => demo.value ? parkSite : currentStation)
const available = computed(() => !query.value.get('site') || query.value.get('site') === siteId.value)
const editable = computed(() => available.value && demo.value && allows('workorders.manage'))
const title = computed(() => ({ defects: '缺陷管理', 'shift-handover': '交接班管理', workload: '工作量统计' })[props.mode])
const local = computed(() => available.value && demo.value ? demoOperations(siteId.value) : undefined)
const defects = computed(() => local.value?.defects ?? [])
const handovers = computed(() => local.value?.handovers ?? [])

const canReadOrders = computed(() => available.value && allows('workorders.view') && (demo.value || props.mode === 'workload'))
const canReadInspections = computed(() => available.value && allows('inspections.view') && props.mode === 'workload')
const canReadAlarms = computed(() => available.value && demo.value && allows('alarms.view') && props.mode === 'shift-handover')
const work = useWorkOrdersFeed(canReadOrders)
const visits = useInspectionRecordsFeed(canReadInspections)
const alarms = useAlarmFeed()
const workOrders = computed(() => canReadOrders.value ? work.data.value?.orders ?? [] : [])
const devices = computed(() => canReadOrders.value ? work.data.value?.devices ?? [] : [])
const openItems = computed<OpenItem[]>(() => [
  ...defects.value.filter(item => item.status !== 'closed').map(item => ({ type: 'defect' as const, id: item.id, title: item.title,
    device: item.device, status: defectStates[item.status] })),
  ...workOrders.value.filter(item => item.status !== 'completed').map(item => ({ type: 'order' as const, id: item.id, title: item.title,
    device: item.device, status: workStates[item.status] })),
  ...(canReadAlarms.value ? alarms.data.value?.events ?? [] : []).filter(item => item.end === null)
    .map(item => ({ type: 'alarm' as const, id: item.id, title: item.message, device: item.device, status: '告警中' })),
])
const sources = computed<WorkloadSource[]>(() => [
  ...(canReadOrders.value ? ['order' as const] : []), ...(canReadInspections.value ? ['inspection' as const] : []),
  ...(demo.value ? ['defect' as const, 'handover' as const] : []),
])
const entries = computed(() => workloadEntries(workOrders.value, canReadInspections.value ? visits.data.value?.records ?? [] : [],
  defects.value, handovers.value))
</script>

<template>
  <main class="business-page ops-list-page ops-transfer-page" aria-labelledby="ops-transfer-title">
    <header class="ops-transfer-heading">
      <h1 id="ops-transfer-title">{{ title }}</h1>
      <div v-if="available" class="ops-transfer-context">
        <span>{{ demo ? stationName : liveStationName }}</span>
        <span v-if="demo && mode !== 'workload'">演示 · 本浏览器保存</span>
        <span v-else>北京时间</span>
      </div>
    </header>
    <p v-if="!available" class="business-surface ops-transfer-empty" role="status">所选站点暂无可显示的{{ title }}数据。</p>
    <OperationsDefects v-else-if="mode === 'defects'" :demo="demo" :editable="editable" :site-id="siteId"
      :defects="defects" :devices="devices" :orders="workOrders" :pending="work.pending.value" :error="work.error.value" @refresh-orders="work.refresh" />
    <OperationsShift v-else-if="mode === 'shift-handover'" :demo="demo" :editable="editable" :site-id="siteId" :handovers="handovers"
      :items="openItems" :pending="work.pending.value || alarms.pending.value" :error="work.error.value || (canReadAlarms && alarms.error.value)" />
    <OperationsWorkload v-else :demo="demo" :entries="entries" :sources="sources" :orders="workOrders"
      :pending="work.pending.value || visits.pending.value" :error="work.error.value || visits.error.value" />
  </main>
</template>
