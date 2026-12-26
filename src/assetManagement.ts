import { ref } from 'vue'
import { customerRequest, customerWrite, type AuditEvent } from './customerAccess'
import { demoStation, isSpecialist, isEnergyProject, isSolarProject, project } from './projectProfile'

export const assetCategories = ['变压器', '配电柜', '开关设备', '测控仪表', '无功补偿',
  '光伏组件', '光伏逆变器', '储能电池', '储能变流器', '充电设施', '其他'] as const
export const assetScenarios = { distribution: '配电', solar: '光伏', storage: '储能', charging: '充电', other: '其他' } as const
export type AssetScenario = keyof typeof assetScenarios
const distributionCategories = new Set<string>(assetCategories.slice(0, 5))
export function assetScenario(category: string): AssetScenario {
  if (category.startsWith('光伏')) return 'solar'
  if (category.startsWith('储能')) return 'storage'
  if (category.startsWith('充电')) return 'charging'
  return distributionCategories.has(category) ? 'distribution' : 'other'
}

export function projectAssetCategory(category: string) {
  if (!isSpecialist) return true
  if (isEnergyProject) return ['other', isSolarProject ? 'solar' : 'storage'].includes(assetScenario(category)) || category === '测控仪表'
  const scenario = assetScenario(category)
  return scenario === 'distribution' || scenario === 'other'
}
export const assetStatuses = { active: '在用', maintenance: '检修', spare: '备用', retired: '已退役' } as const
export type AssetStatus = keyof typeof assetStatuses
export type Asset = {
  id: string; code: string; name: string; category: string; siteId: string; areaId: string | null; deviceId: string | null
  owner: string; commissionedOn: string | null; warrantyUntil: string | null; status: AssetStatus; notes: string
  revision: number; updatedAt: string
}
export type AssetInput = Omit<Asset, 'id' | 'revision' | 'updatedAt'>
export type AssetArea = { id: string; name: string }
export type AssetDevice = AssetArea & { areaId: string }
export type AssetSite = AssetArea & { areas: AssetArea[]; devices: AssetDevice[] }
export type CoordinateSystem = 'WGS84' | 'GCJ02'
export type SitePosition = {
  siteId: string; latitude: number | null; longitude: number | null; coordinateSystem: CoordinateSystem; revision: number; updatedAt: string
}
export type SitePositionInput = Pick<SitePosition, 'siteId' | 'latitude' | 'longitude' | 'coordinateSystem'>
export type AssetMapSite = AssetArea & {
  latitude?: number | null; longitude?: number | null; coordinateSystem?: CoordinateSystem; example?: boolean; assetCount: number; attentionCount: number
}
export type AssetDirectory = { assets: Asset[]; positions: SitePosition[]; areas: AssetArea[]; devices: AssetDevice[] }
type LocalDirectory = Pick<AssetDirectory, 'assets' | 'positions'> & { events: AuditEvent[] }

const localKey = 'huineng.asset-management.demo.v1' + (isSpecialist ? '.' + project.profile : '')
const revision = ref(0)
window.addEventListener('storage', event => { if (event.key === localKey || event.key === null) revision.value++ })
const referenceTime = new Date().toISOString()
const chargingSample: Asset = {
  id: 'demo-asset-ev01', code: 'PARK-EV-001', name: '园区停车场充电桩', category: '充电设施', siteId: 'LOCAL-PARK-01',
  areaId: null, deviceId: null, owner: '园区能源组', commissionedOn: null, warrantyUntil: null,
  status: 'active', notes: '演示充电档案，未关联采集设备。', revision: 1, updatedAt: referenceTime,
}

function samples(): LocalDirectory {
  const directory: LocalDirectory = {
    events: [],
    assets: [
      { id: 'demo-asset-tr01', code: 'PARK-TR-001', name: '1 号配电变压器', category: '变压器', siteId: demoStation,
        areaId: null, deviceId: null, owner: '运行值班组', commissionedOn: '2024-03-15', warrantyUntil: '2028-03-14',
        status: 'active', notes: '低压配电主变。', revision: 1, updatedAt: referenceTime },
      { id: 'demo-asset-meter01', code: 'PARK-MT-001', name: '主进线测控装置', category: '测控仪表', siteId: demoStation,
        areaId: null, deviceId: 'in1', owner: '设备维护组', commissionedOn: '2024-06-03', warrantyUntil: null,
        status: 'active', notes: '', revision: 1, updatedAt: referenceTime },
      { id: 'demo-asset-switch02', code: 'WEST-SW-003', name: '西区出线开关柜', category: '开关设备', siteId: 'LOCAL-PARK-02',
        areaId: null, deviceId: null, owner: '西区运维组', commissionedOn: '2022-08-12', warrantyUntil: null,
        status: 'maintenance', notes: '例行检修中。', revision: 1, updatedAt: referenceTime },
      { id: 'demo-asset-cap01', code: 'WEST-CAP-002', name: '低压补偿柜', category: '无功补偿', siteId: 'LOCAL-PARK-02',
        areaId: null, deviceId: null, owner: '西区运维组', commissionedOn: null, warrantyUntil: null,
        status: 'spare', notes: '实物已入库，未关联监测设备。', revision: 1, updatedAt: referenceTime },
      { id: 'demo-asset-pv01', code: 'PARK-PV-001', name: '园区屋顶光伏阵列', category: '光伏组件', siteId: 'LOCAL-PARK-01',
        areaId: null, deviceId: null, owner: '园区能源组', commissionedOn: null, warrantyUntil: null,
        status: 'active', notes: '演示光伏档案，未关联采集设备。', revision: 1, updatedAt: referenceTime },
      { id: 'demo-asset-bess01', code: 'PARK-BESS-001', name: '园区储能电池柜', category: '储能电池', siteId: 'LOCAL-PARK-01',
        areaId: null, deviceId: null, owner: '园区能源组', commissionedOn: null, warrantyUntil: null,
        status: 'spare', notes: '演示储能档案，未关联采集设备。', revision: 1, updatedAt: referenceTime },
      chargingSample,
    ],
    positions: [
      { siteId: demoStation, longitude: 121.511, latitude: 31.227, coordinateSystem: 'WGS84', revision: 1, updatedAt: referenceTime },
      { siteId: 'LOCAL-PARK-02', longitude: 121.474, latitude: 31.218, coordinateSystem: 'WGS84', revision: 1, updatedAt: referenceTime },
    ],
  }
  if (!isSpecialist) return directory
  if (isEnergyProject) {
    const category = isSolarProject ? '光伏' : '储能'
    directory.assets = directory.assets.filter(a => a.category.startsWith(category)).map(a => ({
      ...a, siteId: demoStation, name: isSolarProject ? '屋顶光伏阵列' : '储能电池柜',
      code: isSolarProject ? 'PV-001' : 'ESS-001', owner: '场站运维组', status: 'active' as const, notes: '',
    }))
  }
  return { events: [], assets: directory.assets.filter(asset => asset.siteId === demoStation),
    positions: directory.positions.filter(position => position.siteId === demoStation) }
}

export function demoAssetDirectory(): LocalDirectory {
  void revision.value
  try {
    const saved: LocalDirectory | null = JSON.parse(localStorage.getItem(localKey) ?? 'null')
    if (saved && Array.isArray(saved.assets) && Array.isArray(saved.positions)) {
      const existingParkSample = saved.assets.some(asset => asset.id === 'demo-asset-pv01')
      const existingCharging = saved.assets.some(asset => asset.id === chargingSample.id || asset.siteId === chargingSample.siteId &&
        (assetScenario(asset.category) === 'charging' || asset.code.normalize('NFKC').toLowerCase() === chargingSample.code.toLowerCase()))
      const assets = isSpecialist ? saved.assets.filter(asset => asset.siteId === demoStation && projectAssetCategory(asset.category))
        : existingParkSample && !existingCharging ? [...saved.assets, chargingSample] : saved.assets
      return { ...saved, events: Array.isArray(saved.events) ? saved.events : [], assets,
        positions: saved.positions.map(item => ({ ...item, coordinateSystem: item.coordinateSystem ?? 'WGS84' })) }
    }
  } catch { /* The sample is available when browser storage is restricted. */ }
  return samples()
}

function storeDemo(directory: LocalDirectory) {
  try { localStorage.setItem(localKey, JSON.stringify(directory)) }
  catch { throw new Error('浏览器无法保存演示资产。') }
  revision.value++
}

export function demoAssetAuditRows() { return demoAssetDirectory().events }

function recordAudit(directory: LocalDirectory, action: string, targetId: string, targetLabel: string, detail: string) {
  directory.events = [{ id: (directory.events[0]?.id ?? 0) + 1, type: 'operation', action, result: 'success',
    occurredAt: new Date().toISOString(), actorId: null, actorUsername: '演示管理员', targetId, targetLabel, detail,
  }, ...directory.events.slice(0, 299)]
}

export function saveDemoAsset(fields: AssetInput, previous?: Asset) {
  const directory = demoAssetDirectory()
  const current = previous && directory.assets.find(item => item.id === previous.id)
  if (previous && (!current || current.revision !== previous.revision)) throw new Error('资产已在其他页面更新，请重新读取。')
  const normalized = fields.code.normalize('NFKC').toLowerCase()
  if (directory.assets.some(item => item.siteId === fields.siteId && item.id !== previous?.id && item.code.normalize('NFKC').toLowerCase() === normalized)) {
    throw new Error('该资产编号已存在。')
  }
  const updated: Asset = {
    ...fields, id: previous?.id ?? Array.from(crypto.getRandomValues(new Uint32Array(4)), part => part.toString(16).padStart(8, '0')).join(''),
    revision: (current?.revision ?? 0) + 1, updatedAt: new Date().toISOString(),
  }
  directory.assets = current ? directory.assets.map(item => item.id === current.id ? updated : item) : [...directory.assets, updated]
  recordAudit(directory, current ? 'asset.update' : 'asset.create', updated.id, updated.code, current ? '更新资产档案。' : '新增资产档案。')
  storeDemo(directory)
  return updated
}

export function saveDemoAssetPosition(fields: SitePositionInput & { revision: number }, siteLabel: string) {
  const directory = demoAssetDirectory()
  const previous = directory.positions.find(item => item.siteId === fields.siteId)
  if ((previous?.revision ?? 0) !== fields.revision) throw new Error('站点位置已更新，请重新读取。')
  if (fields.latitude !== null && fields.coordinateSystem !== 'GCJ02') throw new Error('请使用高德地图坐标系 GCJ-02 保存新的站点位置。')
  const position: SitePosition = { ...fields,
    coordinateSystem: fields.latitude === null ? previous?.coordinateSystem ?? 'GCJ02' : fields.coordinateSystem,
    revision: fields.revision + 1, updatedAt: new Date().toISOString() }
  directory.positions = [...directory.positions.filter(item => item.siteId !== fields.siteId), position]
  recordAudit(directory, 'asset.site-position.update', fields.siteId, siteLabel, fields.latitude === null ? '清除站点定位。' : '保存站点定位。')
  storeDemo(directory)
  return position
}

export async function loadAssets(signal: AbortSignal) {
  const directory = await customerRequest<AssetDirectory>('/api/assets', { signal })
  return isSpecialist
    ? { ...directory, assets: directory.assets.filter(asset => projectAssetCategory(asset.category)) }
    : directory
}

export function writeAsset(input: AssetInput, previous?: Asset) {
  return customerWrite<Asset>('/api/assets', previous ? 'PUT' : 'POST',
    { ...input, ...(previous && { id: previous.id, revision: previous.revision }) })
}

export function writeAssetPosition(fields: SitePositionInput & { revision: number }) {
  return customerWrite<SitePosition>('/api/asset-site-positions', 'PUT', fields)
}

const beijingDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' })
const msPerDay = 86_400_000

export function assetWarranty(asset: Asset, now = Date.now()) {
  if (!asset.warrantyUntil || asset.status === 'retired') return ''
  // The date on the warranty expires at the end of the Beijing calendar day.
  const days = (Date.parse(asset.warrantyUntil) - Date.parse(beijingDate.format(now))) / msPerDay
  if (days < 0) return '质保已到期'
  if (days <= 30) return '质保 30 天内到期'
  return ''
}
