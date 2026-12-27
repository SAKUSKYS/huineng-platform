import { DAY, siteDate, siteDayStart } from './energyCalendar'
import type { Span } from './energy'

export const meterMedia = {
  electricity: { label: '电', unit: 'kWh', sku: 'E', rate: 0.785, seedUsage: 32500 },
  water: { label: '水', unit: 'm³', sku: 'W', rate: 4.35, seedUsage: 680 },
  gas: { label: '气', unit: 'm³', sku: 'G', rate: 3.7, seedUsage: 490 },
  steam: { label: '蒸汽', unit: 't', sku: 'S', rate: 210, seedUsage: 115 },
  cooling: { label: '冷量', unit: 'kWh', sku: 'C', rate: 0.28, seedUsage: 25300 },
  compressedAir: { label: '压缩空气', unit: 'Nm³', sku: 'A', rate: 0.16, seedUsage: 18300 },
} as const
export type Medium = keyof typeof meterMedia
export type Meter = { id: string; code: string; name: string; medium: Medium; role: 'supply' | 'branch'; multiplier: number; serial: string; dailyLimit: number }
export type Reading = { meterId: string; at: number; bottom: number; note: string; actorName?: string; flagged?: boolean; replacement?: { closing: number; serial: string; multiplier: number } }
export type ArchivedBill = { id: string; meterId: string; medium: Medium; period: string; usage: string; rate: number; amount: string; archivedAt: number; actorName?: string }
export type MeterBook = { version: 1; readings: Reading[]; bills: ArchivedBill[] }
export type WindowResult = { used: bigint; startReading: number; endReading: number; changes: number }

const scale3 = 1000
const micro = 1_000_000n
const number = new Intl.NumberFormat('zh-CN')

export function parseFixed(value: string, digits: 3 | 4) {
  const match = /^(\d{1,10})(?:\.(\d{1,4}))?$/.exec(value.trim())
  if (!match || (match[2]?.length ?? 0) > digits) return null
  return Number(match[1]) * 10 ** digits + Number((match[2] ?? '').padEnd(digits, '0'))
}

export function fixedText(value: number | bigint | string, digits: number, formatted = true) {
  const scaled = BigInt(value)
  const denominator = 10n ** BigInt(digits)
  const absolute = scaled < 0n ? -scaled : scaled
  const whole = absolute / denominator
  const fraction = String(absolute % denominator).padStart(digits, '0').replace(/0+$/, '')
  return (scaled < 0n ? formatted ? '−' : '-' : '') + (formatted ? number.format(whole) : String(whole)) + (fraction ? '.' + fraction : '')
}

export function monthStart(label: string) {
  return /^[2-9]\d{3}-(0[1-9]|1[0-2])$/.test(label) ? siteDayStart(label + '-01') : null
}

export function moveMonth(label: string, offset: number) {
  const start = monthStart(label)
  if (start === null) return ''
  const [year, month] = label.split('-').map(Number)
  return new Date(Date.UTC(year, month - 1 + offset, 1)).toISOString().slice(0, 7)
}

export function monthWindow(label: string): Span | undefined {
  const start = monthStart(label)
  const end = monthStart(moveMonth(label, 1))
  if (start === null || end === null || end <= start) return
  return { start, end }
}

export const recentClosedMonth = (now: number) => moveMonth(siteDate(now).slice(0, 7), -1)

export function metersFor(medium: Medium) {
  const configuration = meterMedia[medium]
  const names = {
    electricity: ['配电总表', '生产用电', '公共用电'],
    water: ['进水总表', '生产用水', '生活用水'],
    gas: ['燃气总表', '工艺用气', '食堂用气'],
    steam: ['蒸汽总表', '烘干用汽', '热处理用汽'],
    cooling: ['供冷总表', '生产供冷', '办公供冷'],
    compressedAir: ['压缩空气总表', '装配供气', '包装供气'],
  }[medium]
  return names.map((name, index): Meter => {
    const code = `${configuration.sku}-${index + 1}`
    return { id: code, code, name, role: index ? 'branch' : 'supply', medium, serial: `${configuration.sku}0${index + 1}-2401`,
      multiplier: medium === 'electricity' && !index ? 10_000 : scale3, dailyLimit: index ? 2_000 : 5_000 }
  })
}

export function forMeter(book: Readonly<MeterBook>, meterId: string) {
  return book.readings.filter(row => row.meterId === meterId).sort((a, b) => a.at - b.at)
}

export function meterIntervals(meter: Meter, readings: readonly Reading[]) {
  let previous: Reading | undefined
  let multiplier = meter.multiplier
  let serial = meter.serial
  const intervals: { start: number; end: number; used: bigint; multiplier: number; serial: string; opening: number; closing: number }[] = []
  for (const row of readings) {
    if (previous) {
      const closing = row.replacement?.closing ?? row.bottom
      intervals.push({ start: previous.at, end: row.at, used: BigInt(closing - previous.bottom) * BigInt(multiplier), multiplier,
        serial, opening: previous.bottom, closing })
    }
    if (row.replacement) { multiplier = row.replacement.multiplier; serial = row.replacement.serial }
    previous = row
  }
  return intervals
}

export function activeMeter(meter: Meter, readings: readonly Reading[]) {
  const replaced = readings.filter(row => row.replacement).at(-1)?.replacement
  return { serial: replaced?.serial ?? meter.serial, multiplier: replaced?.multiplier ?? meter.multiplier }
}

export function appendMeterReading(book: MeterBook, meter: Meter, reading: Reading, now: number, confirmed = false) {
  const failed = (error: string, warning?: boolean) => ({ error, warning, book: undefined })
  const earlier = forMeter(book, meter.id)
  if (reading.meterId !== meter.id || !Number.isSafeInteger(reading.at) || reading.at <= 0 || reading.at > now || !validBottom(reading.bottom)) return failed('请填写正确的北京时间和非负表底。')
  if (earlier.some(row => row.at === reading.at)) return failed('该表的这一时刻已有记录。')
  if (book.bills.some(invoice => invoice.meterId === meter.id && insideClosedPeriod(invoice.period, reading.at))) return failed('该时刻所在账期已归档。')
  const changes = reading.replacement
  if (changes && (!validBottom(changes.closing) || !Number.isSafeInteger(changes.multiplier) || changes.multiplier <= 0 || changes.multiplier > 10_000_000 ||
    !/^[\p{L}\p{N}][\p{L}\p{N} ._-]{0,31}$/u.test(changes.serial) || !reading.note.trim())) return failed('换表须填写旧表终值、新表编号、有效倍率及说明。')
  if (changes && (!earlier.some(row => row.at < reading.at) || [
    ...(Object.keys(meterMedia) as Medium[]).flatMap(medium => metersFor(medium).map(item => item.serial)),
    ...book.readings.map(row => row.replacement?.serial),
  ].includes(changes.serial))) {
    return failed('换表需有旧表记录，且新表编号在本站只能使用一次。')
  }
  const candidate = [...earlier, reading].sort((a, b) => a.at - b.at)
  const affected = meterIntervals(meter, candidate).filter(interval => interval.start === reading.at || interval.end === reading.at)
  if (affected.some(interval => interval.used < 0n)) return failed('表底须按时序递增。归零或倍率变更请登记换表。')
  const flagged = affected.some(interval => interval.used * BigInt(DAY) > BigInt(meter.dailyLimit) * micro * BigInt(interval.end - interval.start))
  if (flagged && (!confirmed || !reading.note.trim())) return failed('增量高于预设用量上限，请复核并填写异常说明。', true)
  return { book: { ...book, readings: [...book.readings, { ...reading, flagged }] }, error: '', warning: false }
}

function validBottom(value: number) { return Number.isSafeInteger(value) && value >= 0 && value <= 9_999_999_999_999 }

function insideClosedPeriod(period: string, time: number) {
  const window = monthWindow(period)
  return Boolean(window && time >= window.start && time <= window.end)
}

export function calculateWindow(meter: Meter, readings: readonly Reading[], window: Span): WindowResult | undefined {
  if (window.start >= window.end) return
  const start = readings.find(row => row.at === window.start)
  const end = readings.find(row => row.at === window.end)
  if (!start || !end) return
  const intervals = meterIntervals(meter, readings).filter(interval => interval.start >= window.start && interval.end <= window.end)
  if (!intervals.length || intervals.some(interval => interval.used < 0n) || intervals[0].start !== window.start || intervals.at(-1)?.end !== window.end) return
  return { used: intervals.reduce((sum, interval) => sum + interval.used, 0n), startReading: start.bottom,
    endReading: end.replacement?.closing ?? end.bottom, changes: readings.filter(row => row.replacement && row.at > window.start && row.at < window.end).length }
}

export function billAmount(usage: bigint, rate: number) {
  return (usage * BigInt(rate) + 50_000_000n) / 100_000_000n
}

export function createMeterBill(book: MeterBook, meter: Meter, period: string, rate: number, now: number) {
  const window = monthWindow(period)
  if (meter.role !== 'supply' || !window || window.end > now || !Number.isInteger(rate) || rate < 0 || rate > 10_000_000) return
  const existing = book.bills.find(invoice => invoice.meterId === meter.id && invoice.period === period)
  if (existing) return existing
  const result = calculateWindow(meter, forMeter(book, meter.id), window)
  if (!result) return
  return { id: `JL-${period.replace('-', '')}-${meter.id}`, meterId: meter.id, medium: meter.medium, period,
    usage: String(result.used), rate, amount: String(billAmount(result.used, rate)), archivedAt: now }
}

export function meterBalance(meters: Meter[], book: MeterBook, window: Span) {
  const supply = meters.find(meter => meter.role === 'supply')
  const branches = meters.filter(meter => meter.role === 'branch')
  if (!supply || !branches.length || branches.some(meter => meter.medium !== supply.medium)) return
  const all = [supply, ...branches].map(meter => calculateWindow(meter, forMeter(book, meter.id), window))
  if (all.some(result => !result)) return
  const input = all[0]!.used
  const output = all.slice(1).reduce((sum, result) => sum + result!.used, 0n)
  return { input, output, difference: input - output, rate: input > 0n ? Number((input - output) * 10000n / input) / 10000 : null }
}

export function seedMeterBook(site: string, now: number): MeterBook {
  const current = siteDate(now).slice(0, 7)
  const dates = [-2, -1, 0].map(offset => monthStart(moveMonth(current, offset))!)
  const seed = [...site].reduce((value, char) => (value * 31 + char.charCodeAt(0)) % 163, 0)
  const readings = (Object.keys(meterMedia) as Medium[]).flatMap(medium => metersFor(medium).flatMap((meter, index) => {
    const usage = Math.round(meterMedia[medium].seedUsage * (1 + seed / 350) * [1, .61, .33][index])
    const initial = (6000 + seed * 8 + index * 350) * scale3
    const next = initial + Math.round(usage * microAsNumber / meter.multiplier)
    const final = next + Math.round(usage * 1.07 * microAsNumber / meter.multiplier)
    const rows: Reading[] = [initial, next, final].map((bottom, dateIndex) => ({ meterId: meter.id, at: dates[dateIndex], bottom, note: '期末抄表' }))
    if (medium === 'electricity' && index === 2) {
      const delta = final - next
      const oldPart = Math.round(delta / 2)
      const newBottom = 800 * scale3
      const effective = dates[1] + 14 * DAY
      rows[2].bottom = newBottom + Math.round((delta - oldPart) / 2)
      rows.splice(2, 0, { meterId: meter.id, at: effective, bottom: newBottom, note: '更换表计，倍率 1 → 2',
        replacement: { closing: next + oldPart, serial: 'E03-2402', multiplier: 2000 } })
    }
    return rows
  }))
  const book: MeterBook = { version: 1, readings, bills: [] }
  for (const medium of Object.keys(meterMedia) as Medium[]) {
    const invoice = createMeterBill(book, metersFor(medium)[0], moveMonth(current, -2), Math.round(meterMedia[medium].rate * 10_000), dates[1] + DAY)
    if (invoice) book.bills.push(invoice)
  }
  return book
}

export function decodeMeterBook(value: unknown, catalog?: readonly Meter[]): MeterBook | undefined {
  const candidate = value as Partial<MeterBook> | null
  if (!candidate || candidate.version !== 1 || !Array.isArray(candidate.readings) || !Array.isArray(candidate.bills)) return
  const ids = new Set((catalog ?? (Object.keys(meterMedia) as Medium[]).flatMap(metersFor)).map(meter => meter.id))
  if (!candidate.readings.every(row => row && ids.has(row.meterId) && Number.isSafeInteger(row.at) && row.at > 0 && row.at < 8.64e15 && validBottom(row.bottom) &&
      typeof row.note === 'string' && (!row.replacement || (validBottom(row.replacement.closing) && Number.isInteger(row.replacement.multiplier) &&
      row.replacement.multiplier > 0 && row.replacement.multiplier <= 10_000_000 && typeof row.replacement.serial === 'string')))) return
  if (new Set(candidate.readings.map(row => `${row.meterId}|${row.at}`)).size !== candidate.readings.length) return
  if (!candidate.bills.every(bill => bill && ids.has(bill.meterId) && monthStart(bill.period) !== null && Number.isFinite(bill.archivedAt) &&
      /^\d{1,25}$/.test(bill.amount) && /^\d{1,25}$/.test(bill.usage) && Number.isInteger(bill.rate) && bill.rate >= 0 && typeof bill.id === 'string' &&
      Object.hasOwn(meterMedia, bill.medium))) return
  return { version: 1, readings: candidate.readings, bills: candidate.bills }
}

const microAsNumber = Number(micro)
