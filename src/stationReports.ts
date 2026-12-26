import { coverageText, HOUR } from './energy'
import { DAY, siteDate, siteDateTime, siteDayStart } from './energyCalendar'
import type { PdfReport } from './reportPdf'
import { apiFetch } from './session'

export type Reading = {
  energyKwh: number | null
  chargeKwh?: number | null
  dischargeKwh?: number | null
  coveredMs: number
  sampleCount: number
  averageKw: number | null
  peakKw: number | null
  peakAt: number | null
}
export type Entry = Reading & {
  id: number
  date: string
  pointId: string
  pointName: string
  stationName: string
  generatedAt: number
  trigger: 'scheduled' | 'manual' | 'preview'
  status: 'ready' | 'empty' | 'failed'
  source: 'simulation' | 'ingest'
  message: string
}
export type Detail = Entry & { hours: (Reading & { hour: number })[] }
export type Plan = { enabled: boolean; time: string; pointId: string; revision: number; nextRunAt: number | null; firstRunAt?: number | null }
export type Catalogue = {
  canManage: boolean
  source?: Entry['source']
  stationName?: string
  today: string
  minDate: string
  maxDate: string
  points: { id: string; name: string }[]
  schedule: Plan
  items: Entry[]
}
export type Choice = { date: string; item?: Entry }

const numeric = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 })
export const show = (v?: number | null) => v != null && Number.isFinite(v) ? numeric.format(v) : '—'
export const hourLabel = (h: number) => String(h).padStart(2, '0') + ':00'
export const period = (h: number) => hourLabel(h) + ' – ' + hourLabel(h + 1)
export const clock = (t?: number | null) => t == null ? '—' : siteDateTime(t, true).slice(11)
export const coverage = (row: Reading, ms = HOUR) => coverageText(Math.min(1, row.coveredMs / ms))
export const origin = (entry: { source?: Entry['source'] }) =>
  entry.source === 'simulation' ? '仿真历史' : entry.source === 'ingest' ? '设备上报' : '来源未标明'
export const generation = { scheduled: '定时归档', manual: '手工归档', preview: '待归档' }
export const status = (entry?: Entry) => !entry ? '可预览' : entry.status === 'empty' ? '无数据' :
  entry.status === 'failed' ? '生成失败' : entry.trigger === 'preview' ? '预览' : '已归档'
export const metric = (id: string) => id === 'ess1.p' ? '净放电量' : /^pv\d+\.p$/.test(id) ? '发电量' : '电量'
export function choices(index: Catalogue, id: string, month: string): Choice[] {
  const byDate = new Map<string, Entry>()
  for (const row of index.items) if (row.pointId === id && row.date.startsWith(month)) byDate.set(row.date, row)
  const dates = new Set(byDate.keys())
  const start = siteDayStart(index.minDate), end = siteDayStart(index.maxDate)
  if (start !== null && end !== null) {
    for (let t = start; t <= end; t += DAY) if (siteDate(t).startsWith(month)) dates.add(siteDate(t))
  }
  return Array.from(dates).sort().reverse().map(date => ({ date, item: byDate.get(date) }))
}
export function monthQuery(month: string) {
  const start = siteDayStart(month + '-01')
  if (!start || !/^\d{4}-\d{2}$/.test(month)) return ''
  const next = siteDate(start + 32 * DAY).slice(0, 7)
  return '?from=' + siteDate(start - 6 * DAY) + '&to=' + siteDate(siteDayStart(next + '-01')! + 5 * DAY)
}

export class ReportRequestError extends Error {
  constructor(message: string, readonly status: number) { super(message) }
}
export function reportError(e: unknown) {
  return e instanceof Error && !(e instanceof DOMException) && !(e instanceof TypeError) ? e.message : '请求未完成，请刷新核对结果'
}
export function scheduleState(choice: Choice, schedule: Plan, pointId: string) {
  if (choice.item) return status(choice.item)
  if (!schedule.enabled || !schedule.firstRunAt || !schedule.nextRunAt || pointId !== schedule.pointId) return '可补报'
  // A daily run covers the preceding Beijing day. Never call dates before opt-in missing.
  const date = choice.date
  if (date < siteDate(schedule.firstRunAt - DAY)) return '可补报'
  return date < siteDate(schedule.nextRunAt - DAY) ? '到期缺报' : '待执行'
}
export async function request<T>(path: string, signal: AbortSignal, method = 'GET', payload?: object): Promise<T> {
  const response = await apiFetch('/api/report-archive' + path, {
    method, cache: 'no-store', signal: AbortSignal.any([signal, AbortSignal.timeout(20000)]),
    headers: { 'X-Role': 'operator', ...(payload ? { 'Content-Type': 'application/json' } : {}) },
    body: payload ? JSON.stringify(payload) : undefined,
  })
  const body = await response.json().catch(() => null)
  if (!response.ok || !body) throw new ReportRequestError(body?.error || '本站日报服务暂不可用', response.status)
  return body
}
export function loadDay(choice: Choice, pointId: string, signal: AbortSignal) {
  const path = choice.item ? '?id=' + choice.item.id : '?preview=' + choice.date + '&pointId=' + encodeURIComponent(pointId)
  return request<{ report: Detail }>(path, signal).then(({ report }) => {
    if (report.pointId !== pointId || report.date !== choice.date) throw new Error('返回的测点或日期不一致')
    return report
  })
}

export function snapshotReport(day: Detail, baseline?: Detail): PdfReport {
  const battery = day.pointId === 'ess1.p'
  const title = day.id ? '站级日报' : '站级日报 · 预览'
  const name = day.pointName + ' · ' + day.pointId
  const compare = baseline?.status === 'ready' ? baseline : undefined
  const paired = comparableHours(day, compare)
  return {
    title: [title, day.date, name].join('　'),
    subtitle: [day.stationName, origin(day), generation[day.trigger], siteDateTime(day.generatedAt, true),
      day.id ? '归档编号 ' + day.id : '未归档',
      compare && '对比 ' + compare.date + ' ' + status(compare) + (compare.id ? ' #' + compare.id : '')].filter(Boolean).join('   /   '),
    filename: ['汇能智能', title, day.date, day.pointId, compare && '对比' + compare.date].filter(Boolean).join('-'),
    metrics: [{ label: metric(day.pointId) + ' (kWh)', value: show(day.energyKwh) },
      { label: '平均功率 (kW)', value: show(day.averageKw) },
      { label: '峰值 (kW)', value: show(day.peakKw) + '   ' + clock(day.peakAt) },
      { label: '有效覆盖', value: coverage(day, DAY) }],
    columns: ['时段', metric(day.pointId) + ' (kWh)', ...(battery ? ['充入 (kWh)', '放出 (kWh)'] : []),
      ...(compare ? ['对比日 (kWh)', '差值 (kWh)'] : []), '均值 (kW)', '峰值 (kW)', '峰值时间', '样本数', '有效覆盖'],
    rows: day.hours.map(row => {
      const other = compare?.hours.find(h => h.hour === row.hour)
      return [period(row.hour), row.energyKwh, ...(battery ? [row.chargeKwh, row.dischargeKwh] : []),
        ...(compare ? [other?.energyKwh, difference(row, other)] : []),
        row.averageKw, row.peakKw, clock(row.peakAt), row.sampleCount, coverage(row)].map(v => typeof v === 'number' ? Number(v.toFixed(3)) : v)
    }),
    note: ['北京时间，按有效时长估算。超过 5 分钟的采样间隔不计入电量。缺测不计入合计。',
      battery ? '功率正放负充，净放电量 = 放出 − 充入。' : '',
      paired ? '两天同一时段的覆盖均达 90% 时计算差值。' + paired.label : ''].join(''),
  }
}
export function difference(current: Reading, other?: Reading) {
  if (current.energyKwh == null || other?.energyKwh == null || Math.min(current.coveredMs, other.coveredMs) < HOUR * .9) return null
  return Math.round((current.energyKwh - other.energyKwh) * 1000) / 1000
}

export function comparableHours(day: Detail, baseline?: Detail) {
  if (!baseline) return
  let count = 0, current = 0, prior = 0
  for (const hour of day.hours) {
    const other = baseline.hours.find(row => row.hour === hour.hour)
    if (difference(hour, other) === null) continue
    current += hour.energyKwh!
    prior += other!.energyKwh!
    count++
  }
  const delta = current - prior
  const label = !count ? '无满足覆盖要求的可比时段。' :
    `可比 ${count} / 24 时段 · 本日 ${show(current)} kWh · 对比日 ${show(prior)} kWh · 差值 ${show(delta)} kWh`
  return { count, label }
}
