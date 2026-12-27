import { apiFetch, session } from './session'
import { currentStation } from './projectProfile'
import { parsePlan, type LoadPlan } from './loadPlanning'
import { readCases, type ResponseCase } from './demandResponse'
import { decodeReportTemplates, type ReportTemplate } from './customReport'

export class AnalysisRecordError extends Error {
  constructor(message: string, readonly status: number) { super(message) }
}

type Write = { revision: number; value: unknown; knownIds?: string[] }

export async function request<T>(resource: string, scope: Record<string, string>, signal: AbortSignal,
  decode: (value: unknown) => T, write?: Write) {
  const user = session.value?.user?.id
  if (!user) throw new AnalysisRecordError('请先登录本站账号', 401)
  const query = write ? '' : new URLSearchParams(scope).toString()
  const headers = new Headers({ 'X-Analysis-Account': encodeURIComponent(user) })
  if (write) headers.set('Content-Type', 'application/json')
  if (signal.aborted) throw new DOMException('读取已取消', 'AbortError')
  const task = new AbortController()
  const abort = () => task.abort()
  const timer = setTimeout(abort, 15000)
  signal.addEventListener('abort', abort, { once: true })
  try {
    const response = await apiFetch('/api/analysis/' + resource + (query ? '?' + query : ''), {
      signal: task.signal, headers, cache: 'no-store',
      ...(write && { method: 'POST', body: JSON.stringify({ siteId: currentStation, ...scope, ...write }) }),
    })
    const data = await response.json().catch(() => null)
    if (signal.aborted || session.value?.user?.id !== user) throw new DOMException('账号已变更', 'AbortError')
    if (!response.ok) throw new AnalysisRecordError(typeof data?.error === 'string' ? data.error : '站点服务暂不可用', response.status)
    try {
      if (data?.siteId !== currentStation || !Number.isSafeInteger(data.revision) || data.revision < 0 ||
        (write && data.revision !== write.revision + 1)) throw new Error()
      return { revision: data.revision as number, value: decode(data.value) }
    } catch {
      throw new AnalysisRecordError('站点记录校验失败，请重新加载', 502)
    }
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', abort)
  }
}

function plan(value: unknown) {
  if (value === null) return null
  const parsed = parsePlan(JSON.stringify(value))
  if (!parsed) throw new Error()
  return parsed
}

function responses(value: unknown) {
  if (!Array.isArray(value)) throw new Error()
  return readCases(JSON.stringify(value))
}

export function validatedTemplates(value: unknown) {
  const rows = decodeReportTemplates(value)
  if (!Array.isArray(value) || rows.length !== value.length || rows.some(({ config }, i) =>
    !config.circuits.length || !config.fields.length || config.fields.length !== value[i].config.fields.length ||
    config.circuits.length !== value[i].config.circuits.length)) throw new Error('报表模板数据不完整')
  return rows
}

export const readPlan = (point: string, date: string, signal: AbortSignal) =>
  request('plan', { point, date }, signal, plan)
export const writePlan = (point: string, date: string, revision: number, value: LoadPlan, signal: AbortSignal) =>
  request('plan', { point, date }, signal, data => {
    const result = plan(data)
    if (!result) throw new Error()
    return result
  }, { revision, value })
export const readResponses = (point: string, signal: AbortSignal) =>
  request('responses', { point }, signal, responses)
export const appendResponse = (point: string, revision: number, value: ResponseCase, signal: AbortSignal) =>
  request('responses', { point }, signal, responses, { revision, value })
export const readTemplates = (signal: AbortSignal) =>
  request('report-templates', {}, signal, validatedTemplates)
export const writeTemplates = (revision: number, value: ReportTemplate[], knownIds: string[], signal: AbortSignal) =>
  request('report-templates', {}, signal, validatedTemplates, { revision, value, knownIds })
