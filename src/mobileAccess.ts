import { encode } from 'uqr'
import { apiFetch, session } from './session'

export interface MobileAccess {
  name: string
  origin: string
  configured: boolean
  revision: number
  canManage: boolean
  mobile: { apiVersion: number; configured: boolean; lastSeenAt: number | null; version: string | null }
  capabilities: { workorders: boolean; inspections: boolean; photos: boolean; notifications: boolean }
  qr: string | null
}
type Update = Pick<MobileAccess, 'name' | 'origin' | 'revision'>

export function validStationName(name: string) {
  return name.length <= 80 && /^[\p{L}\p{N}][\p{L}\p{M}\p{N} ._()#·–—（）-]{0,79}$/u.test(name)
}

// Only an origin can be bound. Never forward credentials, query text or a deep link.
export function stationOrigin(input: string) {
  if (input.length > 320) return ''
  const raw = /^https:\/\/(\[[0-9a-f:.]+\]|[a-z0-9.-]+)(?::[1-9][0-9]{0,4})?\/?$/i.exec(input)
  if (!raw) return ''
  try {
    const url = new URL(input)
    const host = url.hostname
    // Browser URL parsers expand hexadecimal, octal and shortened IPv4 spellings.
    // Require the literal hostname for DNS and IPv4 before suggesting an address.
    if (!host.startsWith('[') && (raw[1].toLowerCase() !== host || host.length > 253 ||
        host.split('.').some(label => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)))) return ''
    if (['localhost','appassets.androidplatform.net','0.0.0.0','[::]','[::1]','[::ffff:0:0]'].includes(host)
        || host.endsWith('.localhost') || /^(?:127|22[4-9]|23[0-9])\./.test(host)
        || /^\[(?:ff[0-9a-f]{2}:|::ffff:(?:7f[0-9a-f]{2}|e[0-9a-f]{3}):)/.test(host)) return ''
    return url.origin
  } catch { return '' }
}

export class AccessError extends Error {
  constructor(message: string, readonly status: number) { super(message) }
}
export async function requestAccess(signal: AbortSignal, input?: Update): Promise<MobileAccess> {
  const headers = new Headers()
  if (session.value?.mode === 'demo') headers.set('X-Role','operator')
  if (input) headers.set('Content-Type','application/json')
  const result = await apiFetch('/api/mobile-access', {
    method: input ? 'POST' : 'GET', headers, body: input && JSON.stringify(input), signal,
    cache: 'no-store', redirect: 'error',
  })
  const data = await result.json().catch(() => null)
  if (!result.ok) {
    const message = result.status === 409 ? '接入设置已变更，请重新读取。'
      : result.status === 404 ? '当前项目版本未提供移动端接入设置。'
      : typeof data?.error === 'string' ? data.error : '暂时无法访问移动端设置。'
    throw new AccessError(message, result.status)
  }
  if (!data || !Number.isSafeInteger(data.revision) || typeof data.configured !== 'boolean'
      || typeof data.name !== 'string' || typeof data.origin !== 'string' || typeof data.canManage !== 'boolean'
      || !Number.isSafeInteger(data.mobile?.apiVersion) || data.mobile.configured !== data.configured
      || (data.mobile.lastSeenAt !== null && (!Number.isSafeInteger(data.mobile.lastSeenAt)
        || !Number.isFinite(new Date(data.mobile.lastSeenAt).getTime())))
      || (data.mobile.version !== null && typeof data.mobile.version !== 'string')
      || !['inspections','workorders','photos','notifications'].every(key => typeof data.capabilities?.[key] === 'boolean')
      || data.configured !== Boolean(data.origin)
      || (data.configured && (stationOrigin(data.origin) !== data.origin || !validStationName(data.name)))) {
    throw new AccessError('移动端设置不完整，请重新读取。', 0)
  }
  return data
}

// Match the Android station payload. Reject any unrecognised field instead of
// rendering a QR for an unrelated site or a code that could contain a token.
export function bindingImage(access: MobileAccess) {
  if (!access.configured || !access.qr) return ''
  try {
    const parsed = JSON.parse(access.qr)
    if (parsed?.type !== 'huineng-station' || parsed.version !== 1 || parsed.origin !== access.origin ||
        parsed.name !== access.name || Object.keys(parsed).length !== 4) return ''
    const payload = JSON.stringify({ type: parsed.type, version: 1, origin: access.origin, name: access.name })
    const matrix = encode(payload, { ecc:'M', border:4 })
    const canvas = document.createElement('canvas')
    const scale = Math.ceil(800 / matrix.size)
    canvas.width = canvas.height = matrix.size * scale
    const ctx = canvas.getContext('2d')
    if (!ctx) return ''
    ctx.fillStyle = '#fff'
    ctx.fillRect(0,0,canvas.width,canvas.height)
    ctx.fillStyle = '#000'
    matrix.data.forEach((row,y) => row.forEach((dot,x) => {
      if (dot) ctx.fillRect(x*scale,y*scale,scale,scale)
    }))
    return canvas.toDataURL('image/png')
  } catch { return '' }
}
