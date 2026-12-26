import { alarmLevelNames } from './alarmLevels'
import { apiFetch } from './session'

export const channelNames = { email: '邮件', sms: '短信', wecom: '企业微信', dingtalk: '钉钉' } as const
export type Channel = keyof typeof channelNames
const channels = Object.keys(channelNames) as Channel[]
const levels = [1, 2, 3] as const
export type NotificationSettings = {
  channels: Record<Channel, boolean>
  levels: number[]
  includeRecovery: boolean
}
export const stationStatus = {
  online: '可配置', saved: '已保存', protected: '仅本站管理员可改', offline: '站点离线',
  conflict: '版本冲突', unknown: '未能确认',
}
export type StationRow = {
  id: string; name: string; profile?: string; status: keyof typeof stationStatus; revision: number | null
  updatedAt: number | null; updatedBy: 'station' | 'enterprise' | null; settings: NotificationSettings | null
}
type Field = Channel | typeof levels[number] | 'includeRecovery'
export type Proposal = Partial<Record<Field, boolean>>
export const settingFields: { field: Field; label: string }[] = [
  ...channels.map(field => ({ field, label: channelNames[field] })),
  ...[...levels].reverse().map(field => ({ field, label: alarmLevelNames[field] + '告警' })),
  { field: 'includeRecovery', label: '恢复事件' },
]

export function readSetting(s: NotificationSettings, field: Field) {
  if (typeof field === 'number') return s.levels.includes(field)
  return field === 'includeRecovery' ? s.includeRecovery : s.channels[field]
}
export const enabledChannels = (s: NotificationSettings) => channels.filter(key => s.channels[key]).map(key => channelNames[key]).join('、')
export const enabledLevels = (s: NotificationSettings) => levels.filter(id => s.levels.includes(id)).map(id => alarmLevelNames[id]).join('、')
export function summarizeSettings(s: NotificationSettings) {
  return [enabledChannels(s) || '未选渠道', enabledLevels(s) || '未选等级', s.includeRecovery ? '含恢复' : '不含恢复'].join(' · ')
}

function settingsOnly(input: NotificationSettings | null): NotificationSettings | null {
  if (!input || typeof input.includeRecovery !== 'boolean' || !Array.isArray(input.levels)
    || new Set(input.levels).size !== input.levels.length || !input.levels.every(n => n === 1 || n === 2 || n === 3)
    || !channels.every(k => typeof input.channels?.[k] === 'boolean')) return null
  const { email, sms, wecom, dingtalk } = input.channels
  return { channels: { email, sms, wecom, dingtalk }, levels: levels.filter(n => input.levels.includes(n)), includeRecovery: input.includeRecovery }
}

export function editable(row: StationRow) {
  return ['online', 'conflict', 'saved'].includes(row.status) && row.settings !== null && row.revision !== null
}

export function propose(row: StationRow, patch: Proposal) {
  if (!editable(row)) return
  const settings = settingsOnly(row.settings)!
  const changes: string[] = []
  for (const { field, label } of settingFields) {
    const value = patch[field]
    if (value === undefined || value === readSetting(settings, field)) continue
    changes.push(label + (value ? '　关闭 → 开启' : '　开启 → 关闭'))
    if (typeof field === 'number') {
      settings.levels = value ? [...settings.levels, field].sort() : settings.levels.filter(n => n !== field)
    } else if (field === 'includeRecovery') settings.includeRecovery = value
    else settings.channels[field] = value
  }
  if (changes.length) return { row, settings, changes }
}
export type Change = NonNullable<ReturnType<typeof propose>>

// Only the site policy is transferred. Do not forward contact fields, arbitrary server messages or extra response keys.
export async function stationRequest(enterprise: boolean, signal: AbortSignal, group?: Change[]) {
  const url = enterprise ? '/api/enterprise-notifications' : '/api/station-notifications'
  const headers = new Headers({ 'X-Role': 'operator' })
  let body
  if (group) {
    headers.set('Content-Type', 'application/json')
    const targets = group.map(({ row }) => ({ id: row.id, revision: row.revision }))
    body = JSON.stringify({ ...(enterprise ? { targets } : { revision: targets[0].revision }), settings: group[0].settings })
  }
  const response = await apiFetch(url, { method: group ? 'PUT' : 'GET', headers, body,
    cache: 'no-store', signal: AbortSignal.any([signal, AbortSignal.timeout(20000)]) })
  if (!response.ok && !(group && response.status === 409)) throw new Error('读取站级通知策略失败')
  const data = await response.json() as { sites: StationRow[] }
  if (!Array.isArray(data?.sites) || (!enterprise && data.sites.length !== 1)) throw new Error('站点响应格式错误')
  const seen = new Set<string>()
  return data.sites.map((row): StationRow => {
    if (!row || typeof row.id !== 'string' || !row.id || seen.has(row.id) || typeof row.name !== 'string') {
      throw new Error('站点标识无效')
    }
    seen.add(row.id)
    const profile = typeof row.profile === 'string' ? row.profile : undefined
    const settings = settingsOnly(row.settings)
    const revision = Number.isSafeInteger(row.revision) && row.revision! >= 0 ? row.revision : null
    if (!settings || revision === null || !Object.hasOwn(stationStatus, row.status) || !['online', 'saved', 'conflict'].includes(row.status)) {
      return { id: row.id, name: row.name, profile, status: row.status === 'protected' || row.status === 'offline' ? row.status : 'unknown',
        settings: null, revision: null, updatedAt: null, updatedBy: null }
    }
    const updatedAt = Number.isSafeInteger(row.updatedAt) && row.updatedAt! > 0 && row.updatedAt! < 8640000000000000 ? row.updatedAt : null
    const updatedBy = row.updatedBy === 'station' || row.updatedBy === 'enterprise' ? row.updatedBy : null
    return { id: row.id, name: row.name, profile, revision, settings, updatedAt, updatedBy, status: row.status }
  })
}

export async function saveStations(enterprise: boolean, changes: Change[], signal: AbortSignal) {
  // Group only identical resulting settings. Preserving a field can produce different payloads per site.
  const groups = new Map<string, Change[]>()
  for (const change of changes) {
    const key = JSON.stringify(change.settings)
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key)!.push(change)
  }
  const results = new Map<string, StationRow>()
  for (const group of groups.values()) {
    if (signal.aborted) break
    let rows: StationRow[] = []
    try { rows = await stationRequest(enterprise, signal, group) } catch { /* A timeout leaves the write outcome unknown. */ }
    for (const { row, settings } of group) {
      const next = rows.find(r => r.id === row.id)
      const verified = next?.status === 'saved' && next.revision === row.revision! + 1 &&
        next.updatedBy === (enterprise ? 'enterprise' : 'station') && JSON.stringify(next.settings) === JSON.stringify(settings)
      results.set(row.id, next && (verified || ['conflict', 'protected', 'offline'].includes(next.status)) ? next :
        { id: row.id, name: row.name, status: 'unknown', revision: null, settings: null, updatedBy: null, updatedAt: null })
    }
  }
  return results
}
export const stationPolicyEvents = new EventTarget()
