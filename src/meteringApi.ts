import { apiFetch } from './session'
import { currentStation } from './projectProfile'
import { decodeMeterBook, meterMedia, type Meter, type MeterBook } from './metering'

export type StationBook = MeterBook & { meters: Meter[]; revision: number }

export class LedgerError extends Error {
  constructor(message: string, readonly status: number) { super(message) }
}

async function request(suffix: string, signal: AbortSignal, input?: object) {
  const response = await apiFetch('/api/metering' + suffix, input ? {
    signal, method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...input, siteId: currentStation }),
  } : { signal, cache: 'no-store' })
  const body = await response.json().catch(() => undefined)
  if (!response.ok) throw new LedgerError(typeof body?.error === 'string' ? body.error : '计量请求失败。', response.status)
  return body
}

function validMeter(meter: Meter) {
  return meter && typeof meter.name === 'string' && !!meter.name && typeof meter.serial === 'string' &&
    typeof meter.id === 'string' && meter.id === meter.code && Object.hasOwn(meterMedia, meter.medium) &&
    /^[A-Z]-[1-9]\d*$/.test(meter.id) && meter.id[0] === meterMedia[meter.medium].sku &&
    meter.role === (meter.id.endsWith('-1') ? 'supply' : 'branch') &&
    Number.isSafeInteger(meter.multiplier) && meter.multiplier > 0 && meter.multiplier <= 10_000_000 &&
    Number.isSafeInteger(meter.dailyLimit) && meter.dailyLimit > 0
}

export async function readStationBook(signal: AbortSignal): Promise<StationBook> {
  const result = await request('', signal)
  if (result?.siteId === currentStation && Number.isSafeInteger(result.revision) && result.revision >= 0 &&
    Array.isArray(result.meters) && result.meters.every(validMeter)) {
    const meters: Meter[] = result.meters
    const book = decodeMeterBook(result, meters)
    if (book && new Set(meters.map(m => m.id)).size === meters.length) {
      return { ...book, revision: result.revision, meters }
    }
  }
  throw new LedgerError('本站台账格式异常，请刷新后核对。', 200)
}

export async function appendEntry(action: 'meters' | 'readings' | 'bills', revision: number, fields: object, signal: AbortSignal) {
  const receipt = await request('/' + action, signal, { ...fields, revision })
  if (receipt?.revision !== revision + 1 || typeof receipt.meterId !== 'string') {
    throw new LedgerError('未收到对应版本的保存回执，请刷新后核对。', 409)
  }
  return receipt.meterId as string
}
