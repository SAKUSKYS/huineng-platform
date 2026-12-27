import { billModes, calculateBill, decimal, decodeBill } from './electricityBill'

export const methods = ['capacity','actual','contract'] as const
export function decodeYear(raw:unknown, year:string) {
  if (!Array.isArray(raw) || raw.length > 12 || !/^20\d{2}$/.test(year)) throw new Error('年度记录无效')
  let previous = ''
  return raw.map((record) => {
    const {date,revision,value} = record
    if (typeof date !== 'string' || date.slice(0,4) !== year || !/^20\d{2}-(0[1-9]|1[0-2])$/.test(date)
      || date <= previous || !Number.isSafeInteger(revision) || revision < 1) throw new Error('月份或版本无效')
    previous = date
    const bill = decodeBill(value)
    return { date,revision: Number(revision),bill,result:calculateBill(bill)! }
  })
}
type Month = ReturnType<typeof decodeYear>[number]
export function annualReview(rows:Month[]) {
  const sum = (list:Month[],fn:(row:Month)=>bigint) => list.reduce((v,row) => v+fn(row),0n)
  const energy = sum(rows,row=>row.result.energy)
  const total = sum(rows,row=>row.result.total)
  const reconciled = rows.filter(m=>m.result.delta != null)
  const differences = reconciled.filter(m=>m.result.delta !== 0n)
  const abs = (n:bigint) => n<0n ? -n : n
  // Never compare totals across different month sets or against a single-part tariff.
  const comparable = rows.filter(m=>m.bill.mode !== 'none' && methods.every(key=>m.result.basic.fees[key] != null))
  const applied = sum(comparable,m=>m.result.base)
  const choices = comparable.length ? methods.map(key=>{
    const cost = sum(comparable,m=>m.result.basic.fees[key]!)
    return { key,cost,delta:cost-applied }
  }) : []
  const mean = energy === 0n ? null : (total < 0n ? -1n : 1n) * ((abs(total)*100_000n+energy/2n)/energy)
  return {
    energy,total,mean,comparable,applied,choices,differences,reconciled,
    absDelta:sum(differences,m=>abs(m.result.delta!)),
    max: rows.reduce((max,r) => abs(r.result.total)>max ? abs(r.result.total) : max,0n),
  }
}
export function annualCsv(rows:Month[],name:string,year:string) {
  const s = annualReview(rows)
  const amount = (n:bigint|null) => n == null ? null : decimal(n)
  return [
    ['年度电费台账',year,name,'已录月份',rows.length,'个人底稿，未录月份不折算'],
    ['累计用电 kWh',decimal(s.energy,3),'核算合计 元',amount(s.total),'按电量加权单价 元/kWh',s.mean == null ? null : decimal(s.mean,4)],
    ['已核对月份',s.reconciled.length,'差异月份',s.differences.length,'绝对差额合计 元',s.reconciled.length ? amount(s.absDelta) : null],
    [],['账期','版本','计费方式','电量 kWh','电量费','按量附加','基本费','力调','其他调整','核算合计','应付','差额','按容量','按实际需量','按合同需量','三项可比'],
    ...rows.map(({date,revision,bill,result:r})=>[
      date,revision,billModes[bill.mode],decimal(r.energy,3),amount(r.power),amount(r.extra),amount(r.base),
      amount(r.adjustment),bill.other,amount(r.total),bill.invoice,amount(r.delta),
      ...methods.map(key=>amount(r.basic.fees[key])),s.comparable.some(m=>m.date===date)?'是':'否',
    ]),
    [],['可比月份',s.comparable.map(m=>m.date).join(' / ')],
    ['基本费方式','可比月合计 元','较选用方式 元'],
    ...(s.comparable.length ? [['各月选用方式',amount(s.applied),null]] : []),
    ...s.choices.map(c=>[billModes[c.key],amount(c.cost),amount(c.delta)]),
  ]
}
