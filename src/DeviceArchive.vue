<script setup lang="ts">
import { computed } from 'vue'
import { assetStatuses, assetWarranty } from './assetManagement'
import { linkedAssets } from './deviceTopology'
import type { Point } from './model'
import { routeHref } from './navigation'
import { canOpen } from './permissions'
import { currentInventory, currentStation, modelById, parkSite } from './siteInventory'
import { inventoryBridgeUrl, useInventoryBridge } from './useInventoryBridge'
import { useRenewableAssets } from './useRenewableAssets'

const props = defineProps<{ code: string; points: Point[]; expanded?: boolean }>()
const { assets, demo, pending, error } = useRenewableAssets()
const { frame, bridgeKey, snapshot, enabled, request } = useInventoryBridge()
const site = computed(() => currentInventory(demo.value, snapshot.value, props.points).sites.find(item =>
  item.id === (demo.value ? parkSite : currentStation)))
const device = computed(() => site.value?.devices.find(item => item.telemetryDeviceCode === props.code))
const area = computed(() => site.value?.areas.find(item => item.id === device.value?.areaId))
const model = computed(() => device.value?.modelId ? modelById.get(device.value.modelId) : undefined)
const gateway = computed(() => site.value?.devices.find(item => item.id === device.value?.gatewayId))
const records = computed(() => site.value && device.value ? linkedAssets(assets.value, site.value, device.value) : [])
</script>

<template>
  <section v-if="site" class="business-surface device-archive" aria-labelledby="device-archive-title">
    <iframe v-if="enabled" :key="bridgeKey" ref="frame" hidden tabindex="-1" aria-hidden="true" title="本机演示站点同步"
      :src="inventoryBridgeUrl" sandbox="allow-scripts allow-same-origin" referrerpolicy="no-referrer" @load="request" />
    <header>
      <h2 id="device-archive-title">设备档案</h2>
      <a v-if="canOpen('device-topology')" class="button outline" :href="routeHref('device-topology', { site: site.id, q: code })">设备拓扑</a>
    </header>
    <dl>
      <div><dt>设备编码</dt><dd>{{ code }}</dd></div>
      <div><dt>所属站点</dt><dd>{{ site.name }}</dd></div>
      <div><dt>所在区域</dt><dd>{{ area?.name || '未登记' }}</dd></div>
      <div><dt>产品型号</dt><dd><a v-if="model && canOpen('product-models')" class="detail-link" :href="routeHref('product-models', { model: model.id })">{{ model.id }}</a>
        <template v-else>{{ model?.id || '未登记' }}</template></dd></div>
      <div><dt>采集网关</dt><dd>{{ gateway?.name || '未登记' }}</dd></div>
      <template v-if="expanded">
        <div><dt>型号名称</dt><dd>{{ model?.name || '未登记' }}</dd></div>
        <div><dt>产品类别</dt><dd>{{ model?.category || '未登记' }}</dd></div>
        <div><dt>支持协议</dt><dd>{{ model?.protocols.join('、') || '未登记' }}</dd></div>
        <div><dt>通讯接口</dt><dd>{{ model?.interfaces.join('、') || '未登记' }}</dd></div>
        <div><dt>实际接入测点</dt><dd>{{ points.filter(point => point.id.startsWith(code + '.')).length }} 项</dd></div>
      </template>
    </dl>
    <header v-if="expanded"><h2>关联资产与质保</h2></header>
    <ul v-if="records.length"><li v-for="record in records" :key="record.id">
      <a v-if="canOpen('asset-management')" class="detail-link"  :href="routeHref('asset-management', { site: site.id, asset: record.id })">{{ record.name }}</a>
      <b v-else>{{ record.name }}</b>
      <span>{{ record.code }} · {{ assetStatuses[record.status] }}</span>
      <dl v-if="expanded" class="archive-life">
        <div><dt>类别</dt><dd>{{ record.category }}</dd></div>
        <div><dt>责任人</dt><dd>{{ record.owner || '未登记' }}</dd></div>
        <div><dt>投运日期</dt><dd>{{ record.commissionedOn || '未登记' }}</dd></div>
        <div><dt>质保截止</dt><dd>{{ record.warrantyUntil || '未登记' }} {{ assetWarranty(record) }}</dd></div>
        <div><dt>档案备注</dt><dd>{{ record.notes || '—' }}</dd></div>
      </dl>
    </li></ul>
    <p v-else class="device-archive-note">{{ error || (pending ? '正在读取资产关联' : '暂无关联资产') }}</p>
  </section>
</template>

<style scoped>
.device-archive { min-width: 0; }
.device-archive header { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: var(--business-header-space); border-block-end: 1px solid var(--business-rule); }
.device-archive h2 { margin: 0; font-size: 15px; }
.device-archive dl { display: flex; flex-wrap: wrap; gap: 8px 24px; padding: 8px 16px; margin: 0; }
.device-archive .archive-life { width: 100%; padding-inline: 0; }
.device-archive dt, .device-archive span, .device-archive-note { color: var(--theme-text-muted); font-size: 12px; }
.device-archive dd { margin: 4px 0 0; overflow-wrap: anywhere; }
.device-archive ul { list-style: none; margin: 0; padding: 0 16px 8px; }
.device-archive li { display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 8px; padding: 8px 0; border-block-start: 1px solid var(--business-rule); }
.device-archive-note { padding: 0 16px 8px; margin: 0; }
</style>
