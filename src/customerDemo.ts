import { ref } from 'vue'
import { demoStation, isSpecialist, stationName } from './projectProfile'
import { effectivePermissions, siteScopeLabel, type AuditEvent, type CustomerAccount, type Department,
  type Permission, type PermissionGroup, type Position, type SiteScope } from './customerAccess'

const storageKey = 'huineng.customer-access.demo.v1'
const revision = ref(0)
window.addEventListener('storage', event => {
  if (event.key === storageKey || event.key === null) revision.value++
})

const permissions: Permission[] = [
  { id: 'monitor.view', label: '查看运行总览和大屏', category: '运行监测' },
  { id: 'devices.view', label: '查看设备和实时测点', category: '运行监测' },
  { id: 'analysis.view', label: '查看历史和用能分析', category: '运行监测' },
  { id: 'alarms.view', label: '查看告警', category: '告警处置' },
  { id: 'alarms.manage', label: '确认告警和添加备注', category: '告警处置' },
  { id: 'devices.control', label: '仿真出线分合闸', category: '设备管理' },
  { id: 'alarms.configure', label: '配置和停用站端值守规则', category: '告警处置' },
  { id: 'workorders.view', label: '查看工单', category: '工单与巡检' },
  { id: 'workorders.manage', label: '创建和处理工单', category: '工单与巡检' },
  { id: 'inspections.view', label: '查看巡检计划和记录', category: '工单与巡检' },
  { id: 'inspections.manage', label: '维护计划和提交巡检', category: '工单与巡检' },
  { id: 'drawings.view', label: '查看一次图和示例图', category: '图形组态' },
  { id: 'drawings.edit', label: '编辑画面和切换仿真', category: '图形组态' },
  { id: 'drawings.publish', label: '发布画面', category: '图形组态' },
  { id: 'notifications.manage', label: '保存个人通知偏好', category: '通知' },
]
const ids = permissions.map(permission => permission.id)
const view = ids.filter(id => id.endsWith('.view'))
type DemoGroup = Omit<PermissionGroup, 'memberCount'>
const builtinGroups: DemoGroup[] = [
  { id: 'viewer', name: '查看人员', builtin: true, permissions: [...view, 'notifications.manage'] },
  { id: 'operator', name: '运维人员', builtin: true, permissions: ids.filter(id => id !== 'drawings.edit' && id !== 'drawings.publish' && id !== 'alarms.configure' && id !== 'devices.control') },
  { id: 'editor', name: '组态人员', builtin: true, permissions: [...view, 'drawings.edit', 'drawings.publish', 'notifications.manage'] },
]

type DemoAccount = Pick<CustomerAccount, 'id' | 'username' | 'name' | 'enabled' | 'grants' | 'denials'> & {
  groupId: string; departmentId?: string | null; positionId?: string | null; siteScope?: SiteScope
}
type DemoDirectory = { accounts: DemoAccount[]; groups: DemoGroup[]; departments: Department[]; positions: Position[]; events: AuditEvent[] }
type AccountFields = Omit<DemoAccount, 'id' | 'enabled'>
type GroupFields = Pick<DemoGroup, 'name' | 'permissions'>

const sites = [{ id: demoStation, name: stationName }]
if (!isSpecialist) sites.push({ id: 'LOCAL-PARK-02', name: '西区配电站' })
const sampleTime = Date.now()

function sampleEvents(): AuditEvent[] {
  return [
    { id: 3, action: 'account.update', type: 'operation', result: 'success', occurredAt: new Date(sampleTime - 22 * 60_000).toISOString(),
      actorId: null, actorUsername: '示例管理员', targetId: 'demo-viewer', targetLabel: 'demo.viewer', detail: '将站点授权调整为' + stationName },
    { id: 2, action: 'login', type: 'login', result: 'success', occurredAt: new Date(sampleTime - 35 * 60_000).toISOString(),
      actorId: 'demo-operator', actorUsername: 'demo.operator', targetId: null, targetLabel: null, detail: '登录成功 · 样例' },
    { id: 1, action: 'login', type: 'login', result: 'failure', occurredAt: new Date(sampleTime - 40 * 60_000).toISOString(),
      actorId: null, actorUsername: null, targetId: null, targetLabel: null, detail: '验证未通过 · 样例' },
  ]
}

function examples(): DemoDirectory {
  return { groups: [], events: sampleEvents(), departments: [
    { id: 'demo-department-ops', name: '运行部', parentId: null },
    { id: 'demo-department-inspections', name: '巡检组', parentId: 'demo-department-ops' },
    { id: 'demo-department-engineering', name: '工程部', parentId: null },
  ], positions: [
    { id: 'demo-position-duty', name: '值班员', departmentId: 'demo-department-ops' },
    { id: 'demo-position-inspect', name: '巡检员', departmentId: 'demo-department-inspections' },
    { id: 'demo-position-engineer', name: '组态工程师', departmentId: 'demo-department-engineering' },
  ], accounts: [
    { id: 'demo-viewer', username: 'demo.viewer', name: '示例 · 值班查看', groupId: 'viewer', enabled: true, grants: [], denials: [],
      departmentId: 'demo-department-ops', positionId: 'demo-position-duty', siteScope: [sites[0]!.id] },
    { id: 'demo-operator', username: 'demo.operator', name: '示例 · 巡检运维', groupId: 'operator', enabled: true, grants: [], denials: [],
      departmentId: 'demo-department-inspections', positionId: 'demo-position-inspect', siteScope: 'all' },
    { id: 'demo-editor', username: 'demo.editor', name: '示例 · 画面组态', groupId: 'editor', enabled: false, grants: [], denials: [],
      departmentId: 'demo-department-engineering', positionId: 'demo-position-engineer', siteScope: [] },
  ] }
}

function read(): DemoDirectory {
  void revision.value
  try {
    const stored: Partial<DemoDirectory> | null = JSON.parse(localStorage.getItem(storageKey) ?? 'null')
    if (stored && Array.isArray(stored.accounts) && Array.isArray(stored.groups)) {
      const initial = examples()
      return {
        accounts: stored.accounts, groups: stored.groups,
        departments: Array.isArray(stored.departments) ? stored.departments : initial.departments,
        positions: Array.isArray(stored.positions) ? stored.positions : initial.positions,
        events: Array.isArray(stored.events) ? stored.events : initial.events,
      }
    }
  } catch {
    // Browsers can restrict local storage. The sample remains readable.
  }
  return examples()
}

function write(directory: DemoDirectory) {
  try {
    localStorage.setItem(storageKey, JSON.stringify(directory))
  } catch {
    throw new Error('当前浏览器无法保存演示账号。')
  }
  revision.value++
}

export function demoAccountCount() { return read().accounts.filter(account => account.enabled).length }
export function demoAuditRows() { return read().events }
export function demoSiteScope(id: string): string[] | null | undefined {
  const account = read().accounts.find(item => item.id === id)
  if (!account) return undefined
  if (!account.enabled) return []
  return !account.siteScope || account.siteScope === 'all' ? null : account.siteScope
}

function audit(state: DemoDirectory, action: string, target: { id: string; name: string }, detail = '') {
  state.events = [{ id: (state.events[0]?.id ?? 0) + 1, type: 'operation', action, result: 'success',
    occurredAt: new Date().toISOString(), actorId: null, actorUsername: '演示管理员', targetId: target.id, targetLabel: target.name, detail,
  }, ...state.events.slice(0, 299)]
}

export function demoSnapshot() {
  const { accounts, groups: custom, departments, positions } = read()
  const groups = [...builtinGroups, ...custom].map(group => ({
    ...group, memberCount: accounts.filter(account => account.groupId === group.id).length,
  }))
  return {
    accounts: accounts.map(account => asAccount(account, groups)),
    directory: { groups, permissions },
    organization: { departments, positions, sites },
  }
}

function asAccount(account: DemoAccount, groups: DemoGroup[]): CustomerAccount {
  const group = groups.find(item => item.id === account.groupId)
  const allowed = new Set([...group?.permissions ?? [], ...account.grants])
  for (const id of account.denials) allowed.delete(id)
  return { ...account, administrator: false, mustChangePassword: false, permissions: [...effectivePermissions(allowed)] }
}

function newId() {
  return Array.from(crypto.getRandomValues(new Uint32Array(4)), part => part.toString(16).padStart(8, '0')).join('')
}

export function saveDemoAccount(fields: AccountFields, id?: string, enabled?: boolean) {
  const state = read()
  const groups = [...builtinGroups, ...state.groups]
  const previous = state.accounts.find(account => account.id === id)
  if (id && !previous) throw new Error('找不到该演示账号。')
  if (!groups.some(group => group.id === fields.groupId)) throw new Error('请选择有效的权限组。')
  if (!fields.name || fields.name.length > 48) throw new Error('请输入 1 至 48 个字符的姓名。')
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{2,39}$/.test(fields.username)) throw new Error('登录账号须以英文字母或数字开头，共 3 至 40 位。')
  if (state.accounts.some(account => account.id !== id && account.username.toLowerCase() === fields.username.toLowerCase())) {
    throw new Error('该登录账号已被使用。')
  }
  if (fields.departmentId && !state.departments.some(item => item.id === fields.departmentId)) throw new Error('请选择有效的部门。')
  if (fields.positionId && !state.positions.some(item => item.id === fields.positionId && item.departmentId === fields.departmentId)) {
    throw new Error('岗位须属于所选部门。')
  }
  if (Array.isArray(fields.siteScope) && fields.siteScope.some(id => !/^[\w.@-]{1,128}$/.test(id))) throw new Error('请选择有效的站点。')
  const account = { ...fields, id: previous?.id ?? newId(), enabled: enabled ?? previous?.enabled ?? true }
  state.accounts = previous ? state.accounts.map(item => item.id === id ? account : item) : [...state.accounts, account]
  const department = state.departments.find(item => item.id === account.departmentId)
  audit(state, previous ? 'account.update' : 'account.create', { id: account.id, name: account.username },
    `${department?.name ?? '未分配部门'} · ${siteScopeLabel(account.siteScope)}`)
  write(state)
}

export function toggleDemoAccount(id: string) {
  const state = read()
  const selected = state.accounts.find(account => account.id === id)
  if (!selected) throw new Error('找不到该演示账号。')
  selected.enabled = !selected.enabled
  audit(state, selected.enabled ? 'account.enable' : 'account.disable', { id, name: selected.username }, selected.enabled ? '启用子账号' : '停用子账号')
  write(state)
  return selected.enabled
}

export function saveDemoGroup(fields: GroupFields, id?: string) {
  const state = read()
  if (id && !state.groups.some(group => group.id === id)) throw new Error('找不到该自定义权限组。')
  if (!fields.name || fields.name.length > 48) throw new Error('请输入 1 至 48 个字符的权限组名称。')
  if ([...builtinGroups, ...state.groups].some(group => group.id !== id && group.name.toLowerCase() === fields.name.toLowerCase())) {
    throw new Error('该权限组名称已被使用。')
  }
  const group = { ...fields, id: id ?? newId(), builtin: false }
  state.groups = id ? state.groups.map(item => item.id === id ? group : item) : [...state.groups, group]
  audit(state, id ? 'permission-group.update' : 'permission-group.create', group)
  write(state)
}

export function deleteDemoGroup(id: string) {
  const state = read()
  if (state.accounts.some(account => account.groupId === id)) throw new Error('仍有账号使用该权限组。')
  const group = state.groups.find(group => group.id === id)
  if (!group) throw new Error('找不到该自定义权限组。')
  state.groups = state.groups.filter(group => group.id !== id)
  audit(state, 'permission-group.delete', group)
  write(state)
}

export function saveDemoDepartment(fields: Omit<Department, 'id'>, id?: string) {
  const state = read()
  if (id && !state.departments.some(item => item.id === id)) throw new Error('找不到该部门。')
  if (!fields.name || fields.name.length > 48) throw new Error('请输入 1 至 48 个字符的部门名称。')
  if (state.departments.some(item => item.id !== id && item.parentId === fields.parentId && item.name === fields.name)) throw new Error('同级部门的名称已存在。')
  let parentId = fields.parentId
  while (parentId) {
    if (parentId === id) throw new Error('上级部门不能是本部门或其下级。')
    const parent = state.departments.find(item => item.id === parentId)
    if (!parent) throw new Error('请选择有效的上级部门。')
    parentId = parent.parentId
  }
  const department = { ...fields, id: id ?? newId() }
  state.departments = id ? state.departments.map(item => item.id === id ? department : item) : [...state.departments, department]
  audit(state, id ? 'department.update' : 'department.create', department)
  write(state)
  return department
}

export function saveDemoPosition(fields: Omit<Position, 'id'>, id?: string) {
  const state = read()
  const previous = state.positions.find(item => item.id === id)
  if (id && !previous) throw new Error('找不到该岗位。')
  if (!fields.name || fields.name.length > 48) throw new Error('请输入 1 至 48 个字符的岗位名称。')
  if (!state.departments.some(item => item.id === fields.departmentId)) throw new Error('请选择有效的部门。')
  if (state.positions.some(item => item.id !== id && item.departmentId === fields.departmentId && item.name === fields.name)) throw new Error('该部门已有同名岗位。')
  if (previous && previous.departmentId !== fields.departmentId && state.accounts.some(item => item.positionId === id)) throw new Error('该岗位仍有成员。')
  const position = { ...fields, id: id ?? newId() }
  state.positions = id ? state.positions.map(item => item.id === id ? position : item) : [...state.positions, position]
  audit(state, id ? 'position.update' : 'position.create', position)
  write(state)
  return position
}

export function deleteDemoOrganizationItem(kind: 'department' | 'position', id: string) {
  const state = read()
  if (kind === 'department') {
    const item = state.departments.find(item => item.id === id)
    if (!item) throw new Error('找不到该部门。')
    if (state.departments.some(row => row.parentId === id) || state.positions.some(row => row.departmentId === id) ||
      state.accounts.some(row => row.departmentId === id)) throw new Error('该部门仍有下级部门、岗位或成员。')
    state.departments = state.departments.filter(row => row.id !== id)
    audit(state, 'department.delete', item)
  } else {
    const item = state.positions.find(item => item.id === id)
    if (!item) throw new Error('找不到该岗位。')
    if (state.accounts.some(row => row.positionId === id)) throw new Error('该岗位仍有成员。')
    state.positions = state.positions.filter(row => row.id !== id)
    audit(state, 'position.delete', item)
  }
  write(state)
}
