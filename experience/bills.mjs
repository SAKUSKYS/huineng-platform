// Illustrative billing worksheets only. No telemetry is generated or changed.
// The client bills in Beijing time and rounds each charge separately to fen.
import { calculateBill, decimal, newBill } from '../src/electricityBill.ts'

const hour = 3600000
const offset = 8 * hour
// Index into the client's five time-of-use bands, by Beijing hour.
const band = [4,4,4,4,3,3,3,2,2,1,0,1,2,2,1,1,2,1,0,1,1,2,2,3]

// Integrate only complete, contiguous simulation months. Each segment is
// half-open. The following segment can supply the preceding closing sample.
function measuredBands(history, point, start, end) {
  if (history?.source !== 'simulation' || !Array.isArray(history.segments)) return
  const kwh = [0, 0, 0, 0, 0]
  let next = start, peak = 0
  let previous
  for (const segment of history.segments) {
    if (segment.end <= next) continue
    const { stepMs, points } = segment
    const readings = points?.[point]
    if (!Array.isArray(readings) || !Number.isSafeInteger(stepMs) || stepMs <= 0 || hour % stepMs ||
        segment.start > next || (next - segment.start) % stepMs ||
        segment.start + readings.length * stepMs !== segment.end) return
    for (let i = (next - segment.start) / stepMs; i < readings.length; i++, next += stepMs) {
      const value = readings[i]
      if (!Number.isFinite(value) || value < 0) return
      if (previous) {
        const index = band[Math.floor((previous.time + offset) / hour) % 24]
        kwh[index] += (previous.value + value) * (next - previous.time) / (2 * hour)
      }
      if (next === end) return { quantities: kwh.map(v => v.toFixed(3)), peak }
      peak = Math.max(peak, value)
      previous = { time: next, value }
    }
  }
}

// Independent sample invoices cover months outside the gateway archive.
// These numbers are financial examples, not a backfill of missing samples.
const examples = [
  [56850, 101.3], [43650, 88.2], [52480, 95.6], [51630, 93.5],
  [54880, 98.4], [55620, 102.9], [60780, 111.4], [61420, 113.7],
  [55320, 99.3], [50640, 96.2], [51930, 93.8], [57310, 104.5],
]
const circuits = {
  'in1.p': [1, 160, 100], 'out1.p': [0.41, 80, 41],
  'out2.p': [0.25, 50, 25], 'out3.p': [0.34, 63, 34], 'out4.p': [0, 0, 0],
}

function worksheet(point, month, measured) {
  const [share, capacity, contract] = circuits[point]
  const [volume, peak] = examples[month]
  const quantities = measured?.quantities ?? [10, 31, 32, 16, 11].map(percent => (volume * share * percent / 100).toFixed(3))
  const prices = month >= 5 && month <= 8
    ? ['1.086', '0.846', '0.526', '0.295', '0.186']
    : ['1.034', '0.812', '0.508', '0.276', '0.179']
  const bill = newBill()
  quantities.forEach((kwh, i) => { bill.bands[i] = { kwh, price: prices[i] } })
  if (capacity) {
    Object.assign(bill, {
      mode: 'contract', capacity: String(capacity), capacityPrice: '26.00',
      // The recorded maximum is a proxy for billed demand in these examples.
      peak: (measured?.peak ?? peak * share).toFixed(2),
      demandPrice: '39.00', contract: String(contract), allowance: '5', multiplier: '2',
      loss: '0.0065', transmission: '0.1192', system: '0.0181', fund: '0.0286',
    })
    const result = calculateBill(bill)
    bill.adjustBase = decimal(result.power + result.base)
    bill.adjustPercent = ['-0.25', '-0.40', '-0.35', '-0.20'][month % 4]
    // Two reconciliation examples with an adjustment on the vendor side.
    const difference = month === 3 ? 1860n : month === 8 ? -3250n : 0n
    bill.invoice = decimal(calculateBill(bill).total + difference)
  } else {
    bill.invoice = decimal(calculateBill(bill).total)
  }
  return bill
}

/** Twelve closed months in ascending order. history is the optional, already
 * loaded station-specific *-history.json. Return fresh drafts for every call. */
export function prepareBills(point, clock = Date.now(), history) {
  if (!Object.hasOwn(circuits, point)) return []
  const now = new Date(clock + offset)
  const startOfMonth = delta => Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + delta, 1) - offset
  return Array.from({ length: 12 }, (_, index) => {
    const start = startOfMonth(index - 12), end = startOfMonth(index - 11)
    const local = new Date(start + offset)
    const date = local.toISOString().slice(0, 7)
    const value = worksheet(point, local.getUTCMonth(), measuredBands(history, point, start, end))
    return { date, revision: 1, value }
  })
}
