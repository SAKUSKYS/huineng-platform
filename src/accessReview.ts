import type { CustomerAccount, PermissionGroup } from './customerAccess'
import { effectivePermissions } from './customerAccess'
import { platformPermissionAvailable } from './platformAuthorization'

export function accountAccess(account: CustomerAccount, permission: string) {
  if (!account.enabled || !account.permissions.includes(permission) || !platformPermissionAvailable(permission)) return false
  return permission === 'notifications.manage' || !Array.isArray(account.siteScope) || account.siteScope.length > 0
}

export function permissionSource(account: CustomerAccount, group: PermissionGroup | undefined, id: string) {
  if (account.denials.includes(id)) return '单独禁用'
  const own = account.grants.includes(id)
  if (!account.permissions.includes(id)) return own || group?.permissions.includes(id) ? '缺查看权' : '—'
  if (!account.enabled) return '已停用'
  if (!platformPermissionAvailable(id)) return '平台受限'
  if (!accountAccess(account, id)) return '未授权站点'
  return own ? '单独授予' : account.administrator ? '管理员' : '随组'
}

export function groupSource(group: PermissionGroup, id: string) {
  if (!group.permissions.includes(id)) return '—'
  if (!effectivePermissions(new Set(group.permissions)).has(id)) return '缺查看权'
  return platformPermissionAvailable(id) ? '已配置' : '平台受限'
}
