// Inputs are decimal text. Carry integer scales until a bill line is rounded to fen.
export const billKinds = ['尖峰','峰','平','谷','深谷','单一'] as const
export const billModes = { none:'无基本费', capacity:'按容量', actual:'实际需量', contract:'合同需量' } as const
export const unitCharges = { loss:'线损', transmission:'输配', system:'系统运行', fund:'基金及附加' }
export const unitKeys = Object.keys(unitCharges) as (keyof typeof unitCharges)[]
export const billFields = {
  capacity: '计费容量', capacityPrice: '容量单价', peak: '月最大需量', demandPrice: '需量单价',
  contract: '合同需量', allowance: '宽限比例', multiplier: '超限倍率',
  ...unitCharges, adjustBase:'力调基数', adjustPercent:'力调比例', other:'其他调整', invoice:'账单应付',
}
type Key = keyof typeof billFields
export type Mode = keyof typeof billModes
export type Bill = Record<Key,string> & { bands: {kwh:string;price:string}[]; mode: Mode }
export const newBill = (): Bill => ({
  bands: billKinds.map(() => ({ kwh:'', price:'' })), mode:'none',
  capacity:'', capacityPrice:'', peak:'', demandPrice:'', contract:'', allowance:'', multiplier:'',
  loss:'', transmission:'', system:'', fund:'', adjustBase:'', adjustPercent:'', other:'', invoice:'',
})
const keys = Object.keys(billFields) as Key[]
const units = 1_000_000n
const demandScale = 100_000n // percent with three decimal places
const fixed = (s:string, places:number) => {
  const [whole, fraction = ''] = s.split('.')
  return BigInt(whole + fraction.padEnd(places,'0'))
}
const round = (n:bigint, d:bigint) => (n < 0n ? -1n : 1n) * (((n < 0n ? -n : n) + d / 2n) / d)
export function decimal(n:bigint, places=2, group=false) {
  const digits = (n < 0n ? -n : n).toString().padStart(places+1,'0')
  const whole = digits.slice(0,-places)
  return (n < 0n ? '-' : '') + (group ? whole.replace(/\B(?=(\d{3})+(?!\d))/g,',') : whole) + '.' + digits.slice(-places)
}
export const money = (n:bigint | null | undefined) => n == null ? '—' : decimal(n,2,true)
export const difference = (n:bigint | null | undefined) => (n != null && n > 0n ? '+' : '') + money(n)
const milli = (s:string) => fixed(s,3)
const micro = (s:string) => fixed(s,6)
const cents = (s:string) => fixed(s,2)
const line = (milliQuantity:bigint, price:string) => round(milliQuantity * micro(price), 10_000_000n)
type Limits = [places:number, max:number, min?:number]
const price: Limits = [6,1000], demand: Limits = [3,1e7], rate: Limits = [6,1e4], signed: Limits = [2,1e13,-1e13]
const limits: Record<Key,Limits> = {
  capacity:demand, capacityPrice:rate, peak:demand, demandPrice:rate, contract:demand,
  allowance:[3,100], multiplier:[3,100,1], loss:price, transmission:price, system:price, fund:price,
  adjustBase:[2,1e13], adjustPercent:[4,100,-100], other:signed, invoice:signed,
}
function invalid(s:string, [places,max,min=0]:Limits) {
  if (s === '') return false
  if (typeof s !== 'string' || s.length > 32 || !(min < 0 ? /^-?\d+(\.\d+)?$/ : /^\d+(\.\d+)?$/).test(s)
    || (s.split('.')[1]?.length ?? 0) > places) return true
  const n = fixed(s,places), scale = 10n ** BigInt(places)
  return n < BigInt(min) * scale || n > BigInt(max) * scale
}
export const requiredBasic: Record<Mode,Key[]> = {
  none:[], capacity:['capacity','capacityPrice'], actual:['peak','demandPrice'],
  contract:['peak','demandPrice','contract','allowance','multiplier'],
}
export function errorsForBill(b: Bill) {
  const errors: string[] = []
  for (const key of keys) {
    const [places,max,min=0] = limits[key]
    if (invalid(b[key], limits[key])) errors.push(billFields[key]+'须在 '+min+' 至 '+max+' 之间，最多 '+places+' 位小数')
    else if (!b[key] && requiredBasic[b.mode].includes(key)) errors.push('请填写'+billFields[key])
    else if ((key === 'capacity' || key === 'contract') && b[key] && !milli(b[key])) errors.push(billFields[key]+'须大于零')
  }
  if (!!b.adjustBase !== !!b.adjustPercent) errors.push('请同时填写力调基数与比例')
  let count = 0
  b.bands.forEach(({kwh,price:p},i) => {
    if (invalid(kwh,[3,1e9])) errors.push(billKinds[i]+'电量范围为 0 至 10 亿，最多 3 位小数')
    else if (invalid(p,price)) errors.push(billKinds[i]+'单价范围为 0 至 1000，最多 6 位小数')
    else if (!!kwh !== !!p) errors.push('请补齐'+billKinds[i]+(kwh ? '单价' : '电量'))
    if (kwh || p) count++
  })
  if (count > 1 && (b.bands[5].kwh || b.bands[5].price)) errors.push('单一价与分时价不可重复计费')
  if (!count) errors.push('请录入电量与单价')
  return errors
}
export function decodeBill(value: unknown): Bill {
  const b = value as Bill
  if (!b || typeof b.mode !== 'string' || !Object.hasOwn(billModes,b.mode) || Object.keys(b).length !== keys.length+2 ||
    !Array.isArray(b.bands) || b.bands.length !== 6 || b.bands.some(row => !row || Object.keys(row).length !== 2) ||
    errorsForBill(b).length) throw new Error('月度电费记录不完整')
  return b
}
export const bandAmount = ({kwh,price:p}:Bill['bands'][number]) =>
  kwh && p && !invalid(kwh,[3,1e9]) && !invalid(p,price) ? line(milli(kwh),p) : null

// Compare monthly basic charges only. No automatic discounts, eligibility decisions or proration.
export function basicCharges(b:Bill, peak=milli(b.peak)) {
  const capacity = b.capacity && b.capacityPrice ? line(milli(b.capacity),b.capacityPrice) : null
  const actual = b.peak && b.demandPrice ? line(peak,b.demandPrice) : null
  const signedBase = b.contract && b.demandPrice ? line(milli(b.contract),b.demandPrice) : null
  const ceiling = b.contract && b.allowance ? milli(b.contract) * (demandScale + milli(b.allowance)) : null
  const over = ceiling == null || !b.peak ? null : peak*demandScale > ceiling ? peak*demandScale - ceiling : 0n
  const excess = over == null || !b.multiplier || !b.demandPrice ? null
    : round(over * milli(b.multiplier) * micro(b.demandPrice), demandScale * 1000n * 10_000_000n)
  const contract = signedBase == null || excess == null ? null : signedBase + excess
  const crossover = capacity != null && micro(b.demandPrice) > 0n ? round(capacity * 10_000_000n, micro(b.demandPrice)) : null
  return { fees: { none:0n, capacity, actual, contract }, signedBase, excess, over, ceiling, crossover }
}
export function calculateBill(b:Bill) {
  if (errorsForBill(b).length) return null
  const bands = b.bands.map(bandAmount)
  const energy = b.bands.reduce((a,v) => a + milli(v.kwh),0n)
  const power = bands.reduce<bigint>((a,v) => a+(v ?? 0n),0n)
  const unitsByType = unitKeys.map(key => ({key, title:unitCharges[key], amount:b[key] ? line(energy,b[key]) : null}))
  const extra = unitsByType.reduce((a,v) => a+(v.amount ?? 0n),0n)
  const basic = basicCharges(b)
  const base = basic.fees[b.mode]!
  const adjustment = b.adjustBase ? round(cents(b.adjustBase)*fixed(b.adjustPercent,4), units) : null
  const other = cents(b.other)
  const total = power+extra+base+(adjustment ?? 0n)+other
  const delta = b.invoice ? total-cents(b.invoice) : null
  const mean = energy > 0n ? round(total*100_000n,energy) : null // 4 decimal places
  return { energy,bands,power,unitsByType,extra,basic,base,adjustment,other,total,delta,mean }
}
export type BillResult = NonNullable<ReturnType<typeof calculateBill>>

// Reprice this month's quantities at last month's rates. Keep the two deltas additive to the cent.
export function compareMonths(b:Bill, now:BillResult, last:Bill) {
  const before = calculateBill(last)
  if (!before) return null
  const comparable = b.bands.every((row,i) => !!row.price === !!last.bands[i].price)
  const reference = b.bands.reduce((sum,row,i) => sum+line(milli(row.kwh),last.bands[i].price),0n)
  return {
    total:now.total-before.total, energy:now.energy-before.energy,
    items: [
      ...(comparable ? [['电量及分时结构', reference-before.power],['分时单价',now.power-reference]] as const :
        [['电量费（档位有变）',now.power-before.power]] as const),
      ['按量附加',now.extra-before.extra],['基本电费',now.base-before.base],
      ['力调及其他',(now.adjustment ?? 0n)+now.other-(before.adjustment ?? 0n)-before.other],
    ] as const,
  }
}
export function billCsv(b:Bill, r:BillResult, point:string, month:string, label:string, last?:Bill|null) {
  const change = last && compareMonths(b,r,last)
  const amount = (n:bigint|null) => n == null ? null : decimal(n)
  return [
    ['月度电费复核',month,point,label,'分项四舍五入到分，空项不计费'],
    ['档位','电量 kWh','单价 元/kWh','金额 元'],
    ...b.bands.map((v,i) => [billKinds[i],v.kwh,v.price,amount(r.bands[i])]),
    ['电量费',decimal(r.energy,3),null,amount(r.power)],
    ...r.unitsByType.map(v => [v.title,b[v.key] ? decimal(r.energy,3) : null,b[v.key],amount(v.amount)]),
    ['力调',b.adjustBase,b.adjustPercent ? b.adjustPercent+'%' : null,amount(r.adjustment)],
    ['其他调整',null,null,b.other],
    ['基本电费',billModes[b.mode],null,amount(r.base)],
    ['核算合计',amount(r.total)],['综合单价 元/kWh',r.mean == null ? null : decimal(r.mean,4)],
    ['账单应付',b.invoice],['差额（核算减账单）',amount(r.delta)],
    [], ['基本费对比','数量','单价','元'],
    ['计费容量 kVA',b.capacity,b.capacityPrice,amount(r.basic.fees.capacity)],
    ['最大需量 kW',b.peak,b.demandPrice,amount(r.basic.fees.actual)],
    ['合同需量 kW',b.contract,b.demandPrice,amount(r.basic.signedBase)],
    ['宽限比例 %',b.allowance],['超限倍率',b.multiplier],['超限费用',amount(r.basic.excess)],
    ['合同基本费合计',amount(r.basic.fees.contract)],
    ...(change ? [[],['比上月','差额 元'],...change.items.map(([title,v]) => [title,amount(v)]),['总差额',amount(change.total)]] : []),
  ]
}
