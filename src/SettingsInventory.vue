<script setup lang="ts">
import SearchHit from './SearchHit.vue'
import { computed, inject, ref, watch, type Ref } from 'vue'
import { decodeMappings } from './commissioning'
import { deviceCode, deviceStatus, deviceStatusLabel } from './deviceData'
import { linkedAssets } from './deviceTopology'
import { roomCabinet, transformerKva } from './distributionRoom'
import { siteDateTime } from './energyCalendar'
import type { Point, Telemetry } from './model'
import { routeHref } from './navigation'
import { canOpen } from './permissions'
import { platformRouteRestriction } from './platformAuthorization'
import { isAnalog, isValidPoint, pointNumber } from './pointDisplay'
import { currentStation, demoStation, isDistributionProject, liveStationName, platformTitle, projectName, stationName } from './projectProfile'
import { session } from './session'
import { currentInventory, modelById } from './siteInventory'
import { primaryPower } from './stationDefaults'
import { loadPreview, newStationDraft, readStationDraft } from './stationInventory'
import { useRenewableAssets } from './useRenewableAssets'
import { inventoryBridgeUrl, useInventoryBridge } from './useInventoryBridge'

const telemetry = inject<Readonly<Ref<Telemetry | undefined>>>('receivedTelemetry')
const frame = computed(() => canOpen('points') && !platformRouteRestriction('points') ? telemetry?.value : undefined)
const delivery = computed(() => frame.value?.delivery)
const site = computed(() => frame.value?.site)
const points = computed(() => frame.value?.points ?? [])
const unavailable = computed(() => frame.value?.scenario === 'offline' || delivery.value?.connected === false)
const canReadAssets = computed(() => canOpen('asset-management') && !platformRouteRestriction('asset-management'))
const { demo, positions, assets } = useRenewableAssets(canReadAssets.value)
const localSite = computed(() => demo.value ? demoStation : currentStation)
const { frame: bridge, bridgeKey, snapshot, enabled, request } = useInventoryBridge()
const archive = computed(() => currentInventory(demo.value, snapshot.value, points.value).sites.find(s => s.id === localSite.value))
const position = computed(() => canReadAssets.value && positions.value.find(p => p.siteId === localSite.value))
const stationId = computed(() => site.value?.id || (localSite.value !== currentStation ? localSite.value : ''))
const source = computed(() => delivery.value?.mode === 'simulation' ? '网关仿真' : delivery.value?.mode === 'ingest' ? '设备上报' : '站点快照')
const byDevice = computed(() => {
  const groups = new Map<string, Point[]>()
  for (const p of points.value) {
    const code = deviceCode(p)
    if (!groups.has(code)) groups.set(code, [])
    groups.get(code)!.push(p)
  }
  return groups
})

const identity = computed(() => JSON.stringify([site.value?.projectId || projectName, site.value?.instanceId, stationId.value, delivery.value?.gatewayId]))
const owner = computed(() => [session.value?.mode, session.value?.user?.id])
const key = computed(() => points.value.length ? 'huineng.station.v1/' + JSON.stringify([...owner.value, identity.value]) : '')
const template = computed(() => newStationDraft(identity.value, [...byDevice.value.keys()], points.value.map(p => p.id)))
const draft = ref(newStationDraft('', [], []))
const message = ref('')
const saved = ref('')
const changed = computed(() => saved.value !== JSON.stringify(draft.value))
const file = ref<HTMLInputElement>()
const mappings = computed(() => {
  const mappingKey = ['huineng.mqtt.v1', projectName, ...owner.value].map(value => encodeURIComponent(value ?? '')).join('/')
  try { return decodeMappings(JSON.parse(localStorage.getItem(mappingKey) ?? '[]')) }
  catch { return [] }
})
function mapping(p: Point) {
  const item = mappings.value.find(m => m.point === p.id && m.gateway === (p.gatewayId ?? delivery.value?.gatewayId) && m.unit === p.unit)
  return item ? item.field + ' × ' + item.factor + ' + (' + item.offset + ')' : '无匹配的本机映射'
}
function errorText(error: unknown) {
  if (error instanceof SyntaxError) return 'JSON 文件格式错误'
  if (error instanceof DOMException) return '本机存储或文件读写失败'
  return error instanceof Error ? error.message : '草案读取失败'
}
function restore() {
  message.value = ''
  draft.value = newStationDraft(identity.value, [...byDevice.value.keys()], points.value.map(p => p.id))
  try {
    const value = key.value && localStorage.getItem(key.value)
    if (value) draft.value = readStationDraft(JSON.parse(value), template.value)
  } catch (error) { message.value = errorText(error) + '，已显示空白草案。' }
  saved.value = JSON.stringify(draft.value)
}
watch([key, () => JSON.stringify(points.value.map(p => p.id).sort())], restore, { immediate: true, flush: 'pre' })
function save(download = false) {
  if (!key.value) return
  try {
    const value = readStationDraft(draft.value, template.value)
    if (!download) {
      localStorage.setItem(key.value, JSON.stringify(value))
      saved.value = JSON.stringify(draft.value)
      message.value = '已在本机保存'
      return
    }
    const a = document.createElement('a')
    a.href = URL.createObjectURL(new Blob([JSON.stringify(value, null, 2)], { type: 'application/json' }))
    a.download = (site.value?.name || projectName) + '-站点调试草案.json'
    a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 3000)
    message.value = '已导出当前草案'
  } catch (error) { message.value = errorText(error) }
}
async function importFile() {
  const upload = file.value?.files?.[0]
  const current = key.value
  if (!upload || !current) return
  file.value!.value = ''
  try {
    if (upload.size > 512 * 1024) throw Error('请选择 512 KB 以内的 JSON 草案')
    const value = JSON.parse(await upload.text())
    if (key.value !== current) return
    draft.value = readStationDraft(value, template.value)
    message.value = '已载入草案，核对后请保存'
  } catch (error) { message.value = errorText(error) }
}
watch(draft, () => { message.value = '' }, { deep: true, flush: 'sync' })

const view = ref<'devices' | 'points'>('devices')
const search = ref('')
const chosen = ref('')
const status = ref('')
const kind = ref('')
const expanded = ref('')
const sort = ref('code')
const scroll = ref<HTMLElement>()
const quality = { good: '正常', stale: '失效', alarm: '告警' }
function show(next: typeof view.value, code = '') {
  view.value = next
  chosen.value = code
  expanded.value = next === 'devices' ? code : ''
  search.value = status.value = kind.value = ''
  if (scroll.value) scroll.value.scrollTop = 0
}
function toggle(code: string) { expanded.value = expanded.value === code ? '' : code }
function matches(...values: string[]) { return values.join(' ').toLowerCase().includes(search.value.trim().toLowerCase()) }
function order(first: string, second: string) { return first.localeCompare(second, 'zh-CN', { numeric: true }) }
const devices = computed(() => [...byDevice.value].map(([code, rows]) => {
  const location = archive.value
  const device = location?.devices.find(d => d.telemetryDeviceCode === code)
  const area = location?.areas.find(a => a.id === device?.areaId)
  const cabinet = roomCabinet(code)
  const model = device?.modelId && modelById.get(device.modelId)
  const category = cabinet?.model || (model && model.category) || (/^pv\d+$/.test(code) ? '光伏逆变器' : code === 'ess1' ? '储能系统' : '未登记')
  return {
    code, rows, name: rows[0].device, state: deviceStatus(rows, unavailable.value),
    preview: loadPreview(rows, draft.value.devices[code], unavailable.value),
    area: area?.name, category, cabinet: cabinet?.code, model: site.value?.bindings?.find(b => b.deviceId === code)?.model ?? device?.modelId,
    assets: canReadAssets.value && location && device ? linkedAssets(assets.value, location, device) : [],
  }
}))
const filteredDevices = computed(() => devices.value.filter(d => (!chosen.value || d.code === chosen.value) &&
  (!status.value || status.value === d.state) && matches(d.code, d.name, d.cabinet || '', d.model || '', d.category, ...d.assets.map(a => a.code)))
  .sort((a, b) => sort.value === 'code' ? order(a.code, b.code) : order(a.name, b.name)))
const filteredPoints = computed(() => points.value.filter(p => (!chosen.value || chosen.value === deviceCode(p)) &&
  (!kind.value || isAnalog(p) === (kind.value === 'analog')) && (!status.value || status.value === p.quality) &&
  matches(p.id, p.device, p.name, p.unit)).sort((a, b) => sort.value === 'code' ? order(a.id, b.id) : order(a.name, b.name)))
function reading(p: Point) {
  if (unavailable.value || !isValidPoint(p)) return '—'
  if (!isAnalog(p)) return p.value === 1 ? '合位' : p.value === 0 ? '分位' : '未知'
  return pointNumber(p.id, p.value!) + ' ' + p.unit
}
const power = computed(() => points.value.find(p => p.id === primaryPower))
const stamp = (time?: number | null) => time ? siteDateTime(time, true) : '—'
</script>

<template>
  <div class="commission inventory">
    <iframe v-if="enabled" :key="bridgeKey" ref="bridge" hidden tabindex="-1" aria-hidden="true" title="本机演示站点同步"
      :src="inventoryBridgeUrl" sandbox="allow-scripts allow-same-origin" referrerpolicy="no-referrer" @load="request" />
    <section class="business-surface">
      <header>
        <h2>{{ site?.name || archive?.name || (demo ? stationName : liveStationName) }} · 基本信息</h2>
        <span>{{ platformTitle }} · {{ projectName }}</span>
      </header>
      <p v-if="!frame" class="notice">暂无本站遥测快照，无法读取设备及变量。</p>
      <dl v-else class="channel-data">
        <div><dt>站点编号</dt><dd>{{ stationId || '未声明' }}</dd></div>
        <div><dt>项目 / 实例</dt><dd>{{ site?.projectId || '未声明' }} / {{ site?.instanceId || '未声明' }}</dd></div>
        <div><dt>发布版本</dt><dd>{{ site?.release || '未声明' }}</dd></div>
        <div><dt>点表来源 · {{ source }}</dt><dd>{{ delivery?.channels?.map(c => c.gatewayId).join('、') || delivery?.gatewayId || '未声明网关' }}</dd></div>
        <div><dt>网关状态</dt><dd>{{ delivery?.channels?.length ? delivery.channels.filter(c => c.connected).length + ' / ' + delivery.channels.length + ' 在线' : !delivery ? '未声明' : unavailable ? '未连接或失效' : '在线' }}</dd></div>
        <div><dt>快照时间（北京时间）</dt><dd>{{ stamp(frame.timestamp) }}</dd></div>
        <div><dt>采样间隔 / 失效时限</dt><dd>{{ delivery?.intervalMs || '—' }} / {{ delivery?.staleMs || '—' }} ms</dd></div>
        <div><dt>在线设备 / 总数</dt><dd>{{ devices.filter(d => d.state === 'online').length }} / {{ devices.length }}</dd></div>
        <div><dt>模拟量 / 开关量</dt><dd>{{ points.filter(isAnalog).length }} / {{ points.filter(p => !isAnalog(p)).length }}</dd></div>
        <div v-if="power"><dt>{{ power.device }} · {{ power.name }}</dt><dd>{{ reading(power) }}</dd></div>
        <div v-if="isDistributionProject"><dt>项目配置 · 主变容量</dt><dd>{{ transformerKva }} kVA</dd></div>
        <div v-if="position && position.latitude != null && position.longitude != null">
          <dt>{{ demo ? '演示台账' : '资产台账' }} · {{ position.coordinateSystem }}</dt><dd>{{ position.latitude }}, {{ position.longitude }}</dd>
        </div>
      </dl>
    </section>
    <template v-if="key">
      <section class="business-surface">
        <header>
          <h2>本机调试草案 <span v-if="changed" class="warning">未保存</span></h2>
          <div class="actions">
            <button class="link" :disabled="!changed" @click="restore">还原草案</button>
            <input ref="file" hidden type="file" accept=".json,application/json" @change="importFile">
            <button class="button outline" @click="file?.click()">导入 JSON</button>
            <button class="button outline" @click="save(true)">导出 JSON</button>
            <button class="button primary" @click="save()">保存草案</button>
          </div>
        </header>
        <div class="edit">
          <label>站点额定功率 (kW)<input v-model.number="draft.site.power" type="number" min="0" step="any" placeholder="未设置"></label>
          <label>默认存盘周期 (秒)<input v-model.number="draft.site.seconds" type="number" min="1" max="86400" placeholder="未设置"></label>
          <label>默认保留天数<input v-model.number="draft.site.days" type="number" min="1" max="36500" placeholder="未设置"></label>
          <p class="foot wide">本机草案 · 仅当前账号可见，不更改现场采集、存盘及告警</p>
          <p v-if="message" class="wide result" role="status">{{ message }}</p>
        </div>
      </section>
      <section class="business-surface">
        <header>
          <div class="actions">
            <button class="button" :class="view === 'devices' ? 'primary' : 'outline'" :aria-pressed="view === 'devices'" @click="show('devices')">监控设备 ({{ devices.length }})</button>
            <button class="button" :class="view === 'points' ? 'primary' : 'outline'" :aria-pressed="view === 'points'" @click="show('points')">变量列表 ({{ points.length }})</button>
          </div>
          <span>共 {{ view === 'devices' ? filteredDevices.length : filteredPoints.length }} 条 · 点击编号展开</span>
        </header>
        <div class="actions filters">
          <input v-model="search" type="search" aria-label="搜索档案" :placeholder="view === 'devices' ? '设备编号、名称或资产编码' : '变量编号、名称、设备或单位'">
          <select v-model="chosen" aria-label="所属设备">
            <option value="">全部设备</option>
            <option v-for="d in devices" :key="d.code" :value="d.code">{{ d.code }} · {{ d.name }}</option>
          </select>
          <select v-if="view === 'points'" v-model="kind" aria-label="变量类型"><option value="">全部类型</option><option value="analog">模拟量</option><option value="switch">开关量</option></select>
          <select :key="view" v-model="status" aria-label="档案状态">
            <option value="">全部状态</option>
            <option v-for="(label, value) in (view === 'devices' ? deviceStatusLabel : quality)" :key="value" :value="value">{{ label }}</option>
          </select>
          <select v-model="sort" aria-label="排序"><option value="code">按编号排序</option><option value="name">按名称排序</option></select>
          <button class="link" @click="show(view)">重置筛选</button>
        </div>
        <div ref="scroll" class="scroll">
          <table v-if="view === 'devices'" class="technical-table" aria-label="监控设备">
            <thead><tr><th>设备编号</th><th>设备名称</th><th>设备类型</th><th>状态</th><th>有效变量</th><th>电流负载率预览</th><th>关联变量</th></tr></thead>
            <tbody>
              <template v-for="d in filteredDevices" :key="d.code">
                <tr>
                  <td><button class="link" :aria-expanded="expanded === d.code" @click="toggle(d.code)">{{ expanded === d.code ? '−' : '+' }} <SearchHit :text="d.code" :query="search" /></button></td>
                  <td data-label="设备名称"><SearchHit :text="d.name" :query="search" /></td><td data-label="设备类型"><SearchHit :text="d.category" :query="search" /></td><td data-label="状态">{{ deviceStatusLabel[d.state] }}</td>
                  <td data-label="有效变量">{{ unavailable ? '—' : d.rows.filter(isValidPoint).length }} / {{ d.rows.length }}</td>
                  <td data-label="电流负载率" :class="{ warning: d.preview.warning }">{{ d.preview.percent === null ? '—' : d.preview.percent.toFixed(1) + '%' }} {{ d.preview.warning ? '达到门限' : '' }}</td>
                  <td><button class="link" @click="show('points', d.code)">查看 {{ d.rows.length }} 个变量</button></td>
                </tr>
                <tr v-if="expanded === d.code" class="detail"><td colspan="7">
                  <div class="edit">
                    <p class="wide">所在区域 {{ d.area || '未登记' }} · 产品型号 <SearchHit :text="d.model || '未登记'" :query="search" /> · 通信网关 {{ d.rows[0].gatewayId || delivery?.gatewayId || '未声明' }}<template v-if="d.cabinet"> · 柜号 <SearchHit :text="d.cabinet" :query="search" /></template></p>
                    <p v-for="a in d.assets" :key="a.id" class="wide">{{ demo ? '演示台账' : '资产台账' }} · <SearchHit :text="a.code" :query="search" /> · {{ a.category }} · {{ a.name }} · 投运 {{ a.commissionedOn || '未声明' }}</p>
                    <label>额定电压 (V)<input v-model.number="draft.devices[d.code].voltage" type="number" min="0" step="any" placeholder="未设置"></label>
                    <label>额定电流 (A)<input v-model.number="draft.devices[d.code].current" type="number" min="0" step="any" placeholder="未设置"></label>
                    <label>负载率门限 (%)<input v-model.number="draft.devices[d.code].threshold" type="number" min="0" max="200" step="any" placeholder="未设置"></label>
                    <p class="wide foot">本机预览取三相最大电流或单路电流（{{ d.preview.amps === null ? '暂无完整数据' : d.preview.amps + ' A' }}）除以草案额定电流，门限上限为 200%。</p>
                  </div>
                </td></tr>
              </template>
            </tbody>
          </table>
          <table v-else class="technical-table" aria-label="变量列表">
            <thead><tr><th>变量编号</th><th>名称</th><th>所属设备</th><th>类型</th><th>当前值</th><th>质量</th><th>存盘周期 / 保留</th></tr></thead>
            <tbody>
              <template v-for="p in filteredPoints" :key="p.id">
                <tr>
                  <td><button class="link" :aria-expanded="expanded === p.id" @click="toggle(p.id)">{{ expanded === p.id ? '−' : '+' }} <SearchHit :text="p.id" :query="search" /></button></td>
                  <td data-label="名称"><SearchHit :text="p.name" :query="search" /></td>
                  <td data-label="所属设备"><button class="link" @click="show('devices', deviceCode(p))"><SearchHit :text="p.device" :query="search" /></button></td>
                  <td data-label="类型">{{ isAnalog(p) ? '模拟量' : '开关量' }}</td><td data-label="当前值"><SearchHit :text="reading(p)" :query="search" /></td>
                  <td data-label="质量">{{ unavailable ? '不可用' : quality[p.quality] }}</td>
                  <td data-label="存盘 / 保留">{{ draft.variables[p.id].seconds || draft.site.seconds || '—' }} 秒 / {{ draft.variables[p.id].days || draft.site.days || '—' }} 天</td>
                </tr>
                <tr v-if="expanded === p.id" class="detail"><td colspan="7">
                  <div class="edit">
                    <div class="actions wide">
                      <span>采样时间 {{ stamp(p.time) }} · 单位 {{ p.unit || '无' }} · 通信网关 {{ p.gatewayId || delivery?.gatewayId || '未声明' }} · 本机调试映射 {{ mapping(p) }}</span>
                      <a class="link" :href="routeHref('points', { point: p.id })">查看测点</a>
                      <a v-if="canOpen('history') && !platformRouteRestriction('history')" class="link" :href="routeHref('history', { point: p.id })">历史曲线</a>
                    </div>
                    <label>变量存盘周期 (秒)<input v-model.number="draft.variables[p.id].seconds" type="number" min="1" max="86400" placeholder="沿用站点"></label>
                    <label>变量保留天数<input v-model.number="draft.variables[p.id].days" type="number" min="1" max="36500" placeholder="沿用站点"></label>
                    <p class="foot">留空沿用站点草案 · 周期 1–86400 秒 · 保留 1–36500 天</p>
                  </div>
                </td></tr>
              </template>
            </tbody>
          </table>
          <p v-if="!(view === 'devices' ? filteredDevices.length : filteredPoints.length)" class="notice">没有符合条件的记录。</p>
        </div>
      </section>
    </template>
    <p v-else-if="frame" class="notice">当前快照没有可用点表。</p>
  </div>
</template>

<style scoped src="./settings-commissioning.css"></style>
<style scoped>
.inventory { font-variant-numeric: tabular-nums; }
.inventory .edit { grid-template-columns: repeat(3,minmax(0,1fr)); gap: 8px 16px; }
.inventory .filters { padding: 12px 16px; }
.inventory .filters input { width: 228px; }
.inventory .detail { background: var(--theme-surface-muted); }
.inventory .detail .edit { padding: 4px 0; }
.inventory .scroll { max-height: max(360px, 52dvh); }
.inventory .detail .foot { align-self: end; }
@media (max-width: 760px) {
  .inventory .edit { grid-template-columns: minmax(0,1fr); }
  .inventory .detail .edit { max-width: calc(100vw - 96px); }
  .inventory .filters { padding: 8px; }
  .inventory .filters input { width: 100%; }
}
</style>
