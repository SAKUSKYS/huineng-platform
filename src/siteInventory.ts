import productCatalog from '../provider/site/yq-catalog.json'
import { deviceCode } from './deviceData'
import type { Point } from './model'
import { currentStation, demoStation, isSpecialist, isSolarProject, isStorageProject, isEnergyProject, liveStationName, stationName } from './projectProfile'

export type ProductModel = {
  id: string; name: string; category: string; description: string; protocols: string[]; interfaces: string[]
  points: { key: string; name: string; unit: string; kind: 'number' | 'state'; source: string }[]
  events: string[]; sources: { file: string; section: string }[]; notes: string[]
}
type InventoryItem = { id: string; name: string }
export type InventoryDevice = InventoryItem & {
  areaId: string; modelId: string | null; role: 'device' | 'gateway'; gatewayId: string | null; telemetryDeviceCode?: string
}
export type InventorySite = InventoryItem & { projectId: string | null; areas: InventoryItem[]; devices: InventoryDevice[] }
export type Inventory = { projects: InventoryItem[]; sites: InventorySite[] }
export type InventorySnapshot = Inventory & { revision: number; catalogVersion: number | null }

export const catalog = productCatalog as { version: number; models: ProductModel[] }
export const modelById = new Map(catalog.models.map(model => [model.id, model]))
export const parkSite = demoStation
export { currentStation }

function field(value: unknown, size = 128): value is string {
  return typeof value === 'string' && value.length <= size && Boolean(value.trim())
}

function identifier(value: unknown): value is string {
  return field(value) && /^[\w.-]+$/.test(value)
}

function item(value: unknown): value is InventoryItem {
  if (!value || typeof value !== 'object') return false
  const row = value as Record<string, unknown>
  return identifier(row.id) && field(row.name)
}

function items(value: unknown): value is InventoryItem[] {
  return Array.isArray(value) && value.every(item) && new Set(value.map(row => row.id)).size === value.length
}

function inventoryDevice(candidate: InventoryItem, areas: Set<string>, devices: Set<string>): candidate is InventoryDevice {
  const row = candidate as Partial<InventoryDevice>
  return identifier(row.areaId) && areas.has(row.areaId) && (row.role === 'device' || row.role === 'gateway') &&
    (row.modelId === null || identifier(row.modelId)) &&
    (row.gatewayId === null || (identifier(row.gatewayId) && row.gatewayId !== row.id && devices.has(row.gatewayId))) &&
    (row.telemetryDeviceCode === undefined || identifier(row.telemetryDeviceCode))
}

export function readInventorySnapshot(value: unknown): InventorySnapshot | undefined {
  if (!value || typeof value !== 'object') return
  const message = value as Record<string, unknown>
  if (message.type !== 'huineng:inventory-snapshot' || message.version !== 1 || message.customerId !== 'LOCAL-PARK' ||
    typeof message.revision !== 'number' || !Number.isSafeInteger(message.revision) || message.revision < 0 ||
    (message.catalogVersion !== null && (typeof message.catalogVersion !== 'number' || !Number.isSafeInteger(message.catalogVersion))) ||
    !items(message.projects) || !items(message.sites)) return
  const projects = new Set(message.projects.map(row => row.id))
  for (const candidate of message.sites) {
    const site = candidate as Partial<InventorySite>
    if ((site.projectId !== null && (!identifier(site.projectId) || !projects.has(site.projectId))) ||
      !items(site.areas) || !items(site.devices)) return
    const areaIds = new Set(site.areas.map(area => area.id))
    const deviceIds = new Set(site.devices.map(device => device.id))
    if (!site.devices.every(row => inventoryDevice(row, areaIds, deviceIds))) return
  }
  return { revision: message.revision, catalogVersion: message.catalogVersion, projects: message.projects, sites: message.sites as InventorySite[] }
}

const localProject = '@local-project'
const unassignedProject = '@unassigned-project'
const energyArea = { id: '@local-energy', name: isSolarProject ? '光伏发电区' : isStorageProject ? '储能设备区' : '本机光储区' }
const lowArea = { id: '@local-low', name: '本机低压配电区' }
const highArea = { id: '@local-high', name: '本机高压配电区' }

export function currentInventory(demo: boolean, snapshot: InventorySnapshot | undefined, points: Point[]): Inventory {
  const referenceId = demo ? parkSite : currentStation
  const referenceName = demo ? stationName : liveStationName
  const local: InventorySite = { id: referenceId, name: referenceName, projectId: localProject, areas: [], devices: [] }
  const archive = demo && !isSpecialist ? snapshot : undefined
  const projects = [...(archive?.projects ?? [])]
  const remoteSites = archive?.sites.map(site => site.projectId === null ? { ...site, projectId: unassignedProject } : site) ?? []
  if (remoteSites.some(site => site.projectId === unassignedProject)) projects.push({ id: unassignedProject, name: '未分配项目' })
  const syncedSite = remoteSites.find(site => site.id === referenceId)
  if (!syncedSite) projects.unshift({ id: localProject, name: isEnergyProject ? stationName : demo && !isSpecialist ? '本机演示项目' : '本机配电项目' })
  const stored = syncedSite ?? local
  const areas = [...stored.areas]
  const devices: InventoryDevice[] = []
  const mapped = new Set<string>()
  for (const device of stored.devices) {
    const code = device.telemetryDeviceCode
    if (device.role === 'device' && device.id === 'LOCAL-PARK-DEV-IN1' && code === 'in1') {
      mapped.add(code)
      devices.push(device)
    } else devices.push({ ...device, telemetryDeviceCode: undefined })
  }
  for (const point of points) {
    const code = deviceCode(point)
    if (mapped.has(code)) continue
    mapped.add(code)
    const area = code.startsWith('hv-') ? highArea : /^pv\d+$/.test(code) || code === 'ess1' ? energyArea : lowArea
    if (!areas.some(row => row.id === area.id)) areas.push(area)
    const gatewayId = point.gatewayId ? '@gateway:' + point.gatewayId : null
    if (gatewayId && point.gatewayId && !devices.some(d => d.id === gatewayId)) {
      devices.push({ id: gatewayId, name: point.gatewayId, areaId: area.id, modelId: null, role: 'gateway', gatewayId: null })
    }
    devices.push({ id: `@${code}`, name: point.device, areaId: area.id, modelId: null, role: 'device', gatewayId, telemetryDeviceCode: code })
  }
  const sites = [{ ...stored, devices, areas }, ...remoteSites.filter(site => site.id !== referenceId)]
  if (demo && !isSpecialist && !archive) sites.push({ id: 'LOCAL-PARK-02', name: '西区配电站', projectId: localProject, areas: [], devices: [] })
  return { projects, sites }
}
