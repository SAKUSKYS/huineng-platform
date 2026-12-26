import { projectName } from './projectProfile'
import { session } from './session'
import type { Point } from './model'

export const defaults = {
  patrol: {
    first: ['order', 'issues', 'distribution', 'solar', 'storage'],
    cycle: [0, 12, 30, 60], refresh: [20, 30, 60, 120],
    hours: [24, 6, 168], panel: ['stations', 'alarms'],
  },
  monitoring: {
    tree: ['open', 'closed', 'hidden'], order: ['original', 'device', 'name', 'recent'],
    priority: ['normal', 'abnormal', 'pinned'],
  },
  distribution: {
    range: ['auto', '1', '6', '24', '168'], details: ['auto', 'open', 'closed'], group: ['low', 'high'],
  },
} as const
export type Scope = keyof typeof defaults
type Values<K extends Scope> = { -readonly [P in keyof typeof defaults[K]]: typeof defaults[K][P] extends readonly (infer T)[] ? T : never }
export type Observing = Values<'patrol'> & Values<'monitoring'> & Values<'distribution'> & { pins: string[]; circuit: string }

export function ownerKey(scope: Scope) {
  const user = session.value
  return 'huineng.observing.v1/' + JSON.stringify([projectName, user?.mode, user?.user?.id, scope])
}

function normalized(scope: Scope, input: Record<string, unknown> = {}) {
  const result: Record<string,unknown> = {}
  for (const [key, values] of Object.entries(defaults[scope])) {
    result[key] = (values as readonly unknown[]).includes(input?.[key]) ? input[key] : values[0]
  }
  if (scope === 'monitoring') {
    result.pins = Array.isArray(input?.pins)
      ? [...new Set(input.pins.filter((id: unknown) => typeof id === 'string' && id.length <= 128))].slice(0,12) : []
  }
  if (scope === 'distribution') result.circuit = typeof input?.circuit === 'string' && /^(?:in1|out\d+)\.p$/.test(input.circuit) ? input.circuit : 'in1.p'
  return result
}
export function readPreferences(reset = false): Observing {
  const config = (Object.keys(defaults) as Scope[]).map(scope => {
    try {
      return normalized(scope, reset ? {} : JSON.parse(localStorage.getItem(ownerKey(scope)) || '{}'))
    } catch { return normalized(scope) }
  })
  return Object.assign({}, ...config)
}
export const serialize = (scope: Scope, options: Observing) => JSON.stringify(normalized(scope, options))
export function savePreferences(scope: Scope, options: Observing, starting: string) {
  const key = ownerKey(scope)
  const output = serialize(scope, options)
  const latest = serialize(scope, readPreferences())
  if (latest !== starting && latest !== output) return '另一窗口已修改本项设置，请重新读取后核对。'
  try {
    if (output === serialize(scope, readPreferences(true))) localStorage.removeItem(key)
    else localStorage.setItem(key, output)
    return ''
  } catch {
    return '浏览器存储不可用，尚未保存。'
  }
}
export function pointOrder(a: Point, b: Point, options: Observing) {
  if (options.priority === 'abnormal') {
    const order = { alarm:0, stale:1, good:2 }
    const delta = order[a.quality] - order[b.quality]
    if (delta) return delta
  }
  if (options.priority === 'pinned') {
    const rank = (point: Point) => options.pins.includes(point.id) ? options.pins.indexOf(point.id) : 99
    const delta = rank(a) - rank(b)
    if (delta) return delta
  }
  switch (options.order) {
    case 'device': case 'name': return a[options.order].localeCompare(b[options.order], 'zh-CN', { numeric:true })
    case 'recent': return b.time - a.time
    default: return 0
  }
}
