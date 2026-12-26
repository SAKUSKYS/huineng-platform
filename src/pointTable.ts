export type Calibration = { pointId: string; scale: number; offset: number }
export type SchemaPoint = { pointId: string; name: string; unit: string; editable: boolean }
export type Model = { deviceId: string; name: string; schema: string; points: SchemaPoint[] }
export type Revision = {
  version: number; at: number; actor: string; action: 'publish' | 'rollback'
  schemas: Record<string, string>; restoredFrom: number | null; requestId: string; entries: Calibration[]; note: string
}
export type PointTable = {
  gatewayId: string; version: number; entries: Calibration[]; conflict: string | null
  models: Model[]; history: Revision[]
}

export function calibration(rows: Calibration[], pointId: string) {
  return rows.find(row => row.pointId === pointId) ?? { pointId, scale: 1, offset: 0 }
}

export function compareTables(current: Calibration[], next: Calibration[]) {
  return [...new Set([...current, ...next].map(item => item.pointId))].sort().flatMap(pointId => {
    const from = calibration(current, pointId)
    const to = calibration(next, pointId)
    return from.scale === to.scale && from.offset === to.offset ? [] : [{ pointId, from, to }]
  })
}

export function validParameter(value: unknown, min: number) {
  return typeof value === 'number' && value >= min && value <= 2 && Number(value.toFixed(6)) === value
}

export function operationId() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), n => n.toString(16).padStart(2, '0')).join('')
}
