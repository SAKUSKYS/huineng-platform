import { billAmount, calculateWindow, forMeter, monthWindow, parseFixed, type Medium, type Meter, type MeterBook } from './metering'

export type Method = 'usage' | 'equal' | 'weight'
export type AllocationDraft = {
  method: Method
  includeDifference: boolean
  price: string
  members: Record<string, { name: string; shared: boolean }>
  weights: Map<string,string>
}

export function newAllocation(meters: Meter[]): AllocationDraft {
  const branches = meters.filter(m => m.role === 'branch')
  return {
    method: 'usage', includeDifference: false, price: '', weights: new Map(),
    members: Object.fromEntries(branches.map(m => [m.id, { name: m.name, shared: false }])),
  }
}

// Split integral micro-units or cents with largest remainders. Stable meter
// order breaks a tie, keeping every subtotal equal to the original total.
export function apportion(total: bigint, weights: bigint[]) {
  if (total < 0n || weights.some(w => w < 0n)) return
  if (total === 0n) return weights.map(() => 0n)
  const sum = weights.reduce((n,w) => n+w, 0n)
  if (sum <= 0n) return
  const pieces = weights.map((w,i) => ({ i, share: total*w/sum, remainder: total*w%sum }))
  const numbers = pieces.map(p => p.share)
  let left = total - numbers.reduce((n,v) => n+v, 0n)
  for (const p of pieces.sort((a,b) => a.remainder === b.remainder ? a.i-b.i : a.remainder > b.remainder ? -1 : 1)) {
    if (left === 0n) break
    numbers[p.i]++
    left--
  }
  return numbers
}

export function reconcileMeter(book: MeterBook, all: Meter[], medium: Medium, period: string, draft: AllocationDraft, now: number) {
  const span = monthWindow(period)
  const meters = all.filter(m => m.medium === medium).sort((a,b) => a.code.localeCompare(b.code, 'en', { numeric: true }))
  const rows = meters.map(meter => {
    const readings = forMeter(book, meter.id)
    const result = span && calculateWindow(meter, readings, span)
    const flagged = span && readings.some(r => r.at >= span.start && r.at <= span.end && r.flagged)
    return { meter, used: result?.used ?? null, changes: result?.changes ?? 0, flagged }
  })
  const supply = rows.find(r => r.meter.role === 'supply')
  const branches = rows.filter(r => r.meter.role === 'branch')
  const bills = book.bills.filter(b => b.medium === medium && b.period === period)
  const invoice = bills[0]
  const target = supply?.used ?? null
  const input = !invoice && draft.price.trim() ? parseFixed(draft.price, 4) : null
  const rate = invoice?.rate ?? input
  const missing = rows.filter(r => r.used === null)
  const billed = branches.reduce((n,r) => n + (r.used ?? 0n), 0n)
  const difference = target === null || !branches.length || missing.length ? null : target - billed
  let shared = 0n
  const groups = new Map<string, { name: string; self: bigint; meters: string[] }>()
  let unnamed = false
  for (const { meter, used } of branches) {
    const member = draft.members[meter.id]
    if (member?.shared) { shared += used ?? 0n; continue }
    const name = (member?.name ?? meter.name).normalize('NFKC').trim()
    if (!name) { unnamed = true; continue }
    const row = groups.get(name) ?? { name, self: 0n, meters: [] }
    row.meters.push(meter.code)
    row.self += used ?? 0n
    groups.set(name,row)
  }
  const pool = difference === null || difference < 0n ? null : shared + (draft.includeDifference ? difference : 0n)
  const retained = difference === null || difference < 0n ? null : draft.includeDifference ? 0n : difference
  const households = [...groups.values()]
  const weights = households.map(h => draft.method === 'usage' ? h.self : draft.method === 'equal' ? 1n
    : BigInt(parseFixed(draft.weights.get(h.name) ?? '',3) ?? 0))
  const invalidWeight = draft.method === 'weight' && weights.some(w => w <= 0n)
  const quantityIssue = !supply ? '未登记总表' : !branches.length ? '未登记分表' : !span || span.end > now ? '账期未结束' :
    missing.length ? '缺少账期边界读数' : difference !== null && difference < 0n ? '分表用量超过总表' :
      unnamed ? '请填写分户名称' : !households.length ? '至少保留一个分户' :
        invalidWeight ? '请填写各户正权重，最多三位小数' :
          pool && weights.every(w => w === 0n) ? '分户用量为零，请改用均摊或权重' : ''
  const amounts = pool !== null && !quantityIssue ? apportion(pool, weights) : undefined
  const quantities = amounts && households.map((h,i) => h.self + amounts[i])
  const priceIssue = bills.length > 1 || (invoice && (invoice.meterId !== supply?.meter.id ||
    target === null || BigInt(invoice.usage) !== target || BigInt(invoice.amount) !== billAmount(target, invoice.rate)))
    ? '归档账单与总表不一致' : !invoice && draft.price.trim() && (rate === null || rate > 10_000_000)
      ? '单价范围 0 至 1000，最多四位小数' : ''
  const total = !priceIssue && rate !== null && target !== null ? billAmount(target,rate) : null
  const cents = total !== null && quantities && retained !== null ? apportion(total, [...quantities, retained]) : undefined
  const recipients = households.map((h,i) => ({
    ...h, share: amounts?.[i] ?? null, usage: quantities?.[i] ?? null, amount: cents?.[i] ?? null,
  }))
  return {
    medium, invoice, rate, total, target, difference, shared: missing.length ? null : shared,
    pool, retained, retainedCents: cents?.at(-1) ?? null, recipients, branches, supply, missing,
    quantityIssue, priceIssue, issue: quantityIssue || priceIssue, valid: !!quantities && !priceIssue,
    flagged: rows.filter(r => r.flagged).length,
  }
}

export type Allocation = ReturnType<typeof reconcileMeter>
export function summarizeAllocations(reviews: Allocation[]) {
  const available = reviews.filter(r => r.supply)
  const complete = available.length > 0 && available.every(r => r.valid && r.total !== null)
  const groups = [...new Set(available.flatMap(r => r.recipients.map(h => h.name)))]
  const lines = groups.map(name => {
    const parts = available.map(r => r.recipients.find(h => h.name === name))
    return { name, parts, amount: complete ? parts.reduce((n,h) => n + (h?.amount ?? 0n),0n) : null }
  })
  const total = complete ? available.reduce((n,r) => n + r.total!, 0n) : null
  const retained = complete ? available.reduce((n,r) => n + r.retainedCents!, 0n) : null
  return { complete, available, lines, total, retained }
}
