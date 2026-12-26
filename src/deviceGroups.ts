import { deviceCode, deviceStatus } from './deviceData'
import type { Point } from './model'

export type GroupKind = 'area' | 'purpose'
export type DeviceGroup = { id: string; name: string; kind: GroupKind; members: string[] }
export type GroupChange =
  | { type: 'create'; id: string; name: string; kind: GroupKind }
  | { type: 'edit'; id: string; name: string; kind: GroupKind }
  | { type: 'delete'; id: string }
  | { type: 'membership'; members: string[]; addTo?: string; removeFrom?: string }

export const groupKinds = { area: '按区域', purpose: '按用途' }
const lookup = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' })
const nameKey = (value: string) => value.normalize('NFKC').trim().toLocaleLowerCase('zh-CN')

function named(groupName: string) {
  const name = groupName.trim().replace(/\s+/g, ' ')
  if (!name || name.length > 32) throw new Error('分组名称须为 1 至 32 个字符。')
  return name
}

export function changeDeviceGroups(groups: DeviceGroup[], change: GroupChange): DeviceGroup[] {
  if (change.type === 'membership') {
    if (!change.members.length || (!change.addTo && !change.removeFrom)) throw new Error('请选择设备和目标分组。')
    if (change.addTo === change.removeFrom) throw new Error('目标分组与当前分组相同。')
    if ([change.addTo, change.removeFrom].some(id => id && !groups.some(group => group.id === id))) {
      throw new Error('分组已变更，请重新选择。')
    }
    const affected = new Set(change.members)
    return groups.map(group => group.id === change.addTo ? { ...group, members: [...new Set([...group.members, ...affected])] } :
      group.id === change.removeFrom ? { ...group, members: group.members.filter(code => !affected.has(code)) } : group)
  }
  const exists = groups.some(group => group.id === change.id)
  if (change.type === 'delete') {
    if (!exists) throw new Error('该分组已删除。')
    return groups.filter(group => group.id !== change.id)
  }
  if ((change.type === 'create') === exists) throw new Error('分组已变更，请重新打开。')
  const name = named(change.name)
  if (groups.some(group => group.id !== change.id && nameKey(group.name) === nameKey(name))) throw new Error('已有同名分组。')
  const properties = { id: change.id, name, kind: change.kind }
  return change.type === 'create' ? [...groups, { ...properties, members: [] }] :
    groups.map(group => group.id === change.id ? { ...group, ...properties } : group)
}

export function isReadable(point: Point | undefined): point is Point & { value: number } {
  return Boolean(point && point.quality !== 'stale' && point.value !== null && Number.isFinite(point.value))
}

export function monitorDevices(points: Point[], telemetryError: boolean) {
  const devices = new Map<string, Point[]>()
  for (const point of points) {
    const code = deviceCode(point)
    const current = devices.get(code)
    if (current) current.push(point)
    else devices.set(code, [point])
  }
  return [...devices].map(([code, entries]) => {
    const byMeasure = new Map(entries.map(point => [point.id.split('.').at(-1), point]))
    const live = telemetryError ? [] : entries.filter(isReadable)
    return {
      code, name: entries[0]!.device, points: entries, status: deviceStatus(entries, telemetryError),
      alarms: live.filter(point => point.quality === 'alarm'),
      current: byMeasure.get('i') ?? byMeasure.get('ia'),
      voltage: byMeasure.get('u') ?? byMeasure.get('uab'),
      power: byMeasure.get('p'),
      switchPoint: byMeasure.get('s'),
      lastValid: Math.max(0, ...live.map(point => point.time)),
    }
  }).sort((left, right) => lookup.compare(left.code, right.code))
}

export type MonitoredDevice = ReturnType<typeof monitorDevices>[number]

export function unresolvedDevice(code: string): MonitoredDevice {
  return {
    code, name: code, points: [], status: 'unknown', alarms: [],
    current: undefined, voltage: undefined, power: undefined, switchPoint: undefined, lastValid: 0,
  }
}

export function summarizeGroup(devices: MonitoredDevice[], telemetryError: boolean, converter?: string) {
  const branches = devices.filter(device => (converter === 'solar' ? /^pv\d+$/.test(device.code) : converter ? device.code === converter : /^out\d+$/.test(device.code)) && device.power?.unit === 'kW')
  const powers = telemetryError ? [] : branches.map(device => device.power).filter(isReadable)
  return {
    online: devices.filter(device => device.status === 'online').length,
    offline: devices.filter(device => device.status === 'offline').length,
    unknown: devices.filter(device => device.status === 'unknown').length,
    alarms: devices.filter(device => device.alarms.length > 0).length,
    branches: branches.length, branchesRead: powers.length,
    branchPower: powers.length ? powers.reduce((total, point) => total + point.value, 0) : null,
  }
}
