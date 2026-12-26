import { apiFetch } from './session'

export type Permission = { id: string; label: string; category: string }
export type PermissionGroup = {
  id: string; name: string; builtin: boolean; permissions: string[]; memberCount: number
}
export type CustomerAccount = {
  id: string; username: string; name: string; enabled: boolean; administrator: boolean
  mustChangePassword: boolean; groupId: string | null; grants: string[]; denials: string[]; permissions: string[]
  departmentId?: string | null; positionId?: string | null; siteScope?: SiteScope
}
export type PermissionDirectory = { groups: PermissionGroup[]; permissions: Permission[] }
export type SiteScope = 'all' | string[]
export type Department = { id: string; name: string; parentId: string | null }
export type Position = { id: string; name: string; departmentId: string }
export type Organization = { departments: Department[]; positions: Position[]; sites: { id: string; name: string }[] }
export type AuditType = 'login' | 'operation'
export type AuditResult = 'success' | 'failure'
export type AuditEvent = {
  id: number; type: AuditType; action: string; result: AuditResult; occurredAt: string
  actorId: string | null; actorUsername: string | null; targetId: string | null; targetLabel: string | null; detail: string
}
export type AuditHistory = { events: AuditEvent[]; nextCursor: number | null }

export function siteScopeLabel(scope: SiteScope | undefined) {
  if (!scope || scope === 'all') return '全部站点'
  return scope.length ? `${scope.length} 个指定站点` : '未授权站点'
}

export function departmentHierarchy(departments: Department[]) {
  const result: { department: Department; depth: number }[] = []
  const visited = new Set<string>()
  function add(parentId: string | null, depth: number) {
    for (const department of departments) {
      if (department.parentId !== parentId || visited.has(department.id)) continue
      visited.add(department.id)
      result.push({ department, depth })
      add(department.id, depth + 1)
    }
  }
  add(null, 0)
  return result
}

export async function customerRequest<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await apiFetch(url, init)
  if (response.status === 204) return undefined as T
  const result = await response.json().catch(() => null)
  if (!response.ok || result === null) {
    throw new Error(result?.error ?? result?.message ?? '操作失败，请重试。')
  }
  return result as T
}

export function customerWrite<T>(url: string, method: 'POST' | 'PUT', body: object) {
  return customerRequest<T>(url, {
    method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  })
}

export function permissionSections(permissions: Permission[]) {
  const sections = new Map<string, Permission[]>()
  for (const permission of permissions) {
    const group = sections.get(permission.category) ?? []
    group.push(permission)
    sections.set(permission.category, group)
  }
  return [...sections].map(([category, entries]) => ({ category, entries }))
}

export function effectivePermissions(values: Set<string>) {
  return new Set([...values].filter(permission => {
    const [category, action] = permission.split('.')
    return category === 'notifications' || !['manage', 'edit', 'publish'].includes(action) || values.has(`${category}.view`)
  }))
}

export function customerError(error: unknown) {
  return error instanceof Error ? error.message : '操作失败，请重试。'
}
