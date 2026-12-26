export type Kind = 'breaker' | 'transformer' | 'bus' | 'load' | 'meter' | 'lamp' | 'text' | 'switch' | 'ct' | 'vt' | 'earth' | 'fuse'
export type Port = 'top' | 'right' | 'bottom' | 'left'
export type Voltage = 10 | 0.4
export type Item = {
  id: string; kind: Kind; x: number; y: number; w: number; h: number; label: string; pointId?: string
  voltage?: Voltage
  labelPosition?: 'left' | 'right' | 'above' | 'below'
  annotation?: 'title' | 'cabinet' | 'note'
  orientation?: 'up' | 'down'
}
export type Wire = { id: string; from: { id: string; port: Port }; to: { id: string; port: Port } }
export type Doc = { name: string; items: Item[]; wires: Wire[] }
export type Scenario = 'normal' | 'overload' | 'offline'
export type StaleReason = 'waiting' | 'gatewayTimeout' | 'clockSkew' | 'deviceOffline' | 'neverReported' | 'sampleExpired' | 'missing' | 'requestFailed' | 'unknown'
export type Reading = { time: number; value: number }
export type Point = {
  id: string; name: string; device: string; unit: string; value: number | null
  quality: 'good' | 'stale' | 'alarm'; time: number
  gatewayId?: string
  lastValid?: Reading | null; staleReason?: StaleReason | null
}
export type DeviceBinding = {
  deviceId: string; model: string; gatewayId: string; address: string; name: string; ratedKw?: number; dcKwp?: number
}
export type Delivery = {
  channels?: (Delivery & { devices: string[] })[]
  pointTableVersion?: number
  gatewayId: string; mode: 'simulation' | 'ingest'; intervalMs: number; staleMs: number; freshMs?: number
  connected: boolean; sentAt: number | null; frames: number
  lastReceivedAt: number | null; firstSampleAt: number | null
}
export type EnergyFrame = {
  timestamp: number; solarKw: number; loadKw: number; batteryKw: number; gridKw: number; soc: number
  gapBefore?: boolean
}
export type Telemetry = {
  scenario: Scenario; timestamp: number; points: Point[]; delivery?: Delivery; source?: string
  site?: { id: string | null; name: string | null; instanceId: string; projectId: string; release: string; bindings?: DeviceBinding[] }
  energy?: EnergyFrame | null
}

export const kinds: Kind[] = ['breaker', 'switch', 'transformer', 'ct', 'vt', 'fuse', 'earth', 'bus', 'load', 'meter', 'lamp', 'text']
export const labels: Record<Kind, string> = {
  breaker: '断路器',
  switch: '负荷开关',
  transformer: '变压器',
  ct: '电流互感器',
  vt: '电压互感器',
  fuse: '熔断器',
  earth: '接地',
  bus: '母线',
  load: '负荷',
  meter: '数值表',
  lamp: '状态灯',
  text: '文字',
}

const sizes: Record<Kind, { w: number; h: number }> = {
  breaker: { w: 44, h: 56 },
  switch: { w: 44, h: 52 },
  transformer: { w: 64, h: 80 },
  ct: { w: 44, h: 36 },
  vt: { w: 44, h: 48 },
  fuse: { w: 32, h: 48 },
  earth: { w: 36, h: 32 },
  bus: { w: 240, h: 18 },
  load: { w: 46, h: 48 },
  meter: { w: 168, h: 28 },
  lamp: { w: 44, h: 44 },
  text: { w: 150, h: 30 },
}

export function makeItem(kind: Kind, x: number, y: number): Item {
  return { id: crypto.randomUUID(), kind, x, y, ...sizes[kind], label: labels[kind] }
}

export function accepts(kind: Kind, point: Point): boolean {
  if (kind === 'meter') return !point.id.endsWith('.s')
  return (kind === 'breaker' || kind === 'switch' || kind === 'lamp') && point.id.endsWith('.s')
}
