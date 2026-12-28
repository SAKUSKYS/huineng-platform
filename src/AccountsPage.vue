<script setup lang="ts">
import SearchHit from './SearchHit.vue'
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { ArrowRight, KeyRound, Plus, Search } from 'lucide-vue-next'
import OpsDialog from './OpsDialog.vue'
import CustomerAccessMatrix from './CustomerAccessMatrix.vue'
import { accountAccess } from './accessReview'
import { routeHref, useMonitorQuery, updateRouteQuery } from './navigation'
import CustomerAccessNav from './CustomerAccessNav.vue'
import CustomerPermissionSummary from './CustomerPermissionSummary.vue'
import { customerError, customerRequest, customerWrite, departmentHierarchy, effectivePermissions, permissionSections, siteScopeLabel,
  type CustomerAccount, type Organization, type PermissionDirectory, type SiteScope } from './customerAccess'
import { demoSnapshot, saveDemoAccount, toggleDemoAccount } from './customerDemo'
import { accountDisplayName, session } from './session'
import { currentInventory } from './siteInventory'
import { inventoryBridgeUrl, useInventoryBridge } from './useInventoryBridge'
import './customer-access.css'

defineOptions({ inheritAttrs: false })

const demo = computed(() => session.value?.mode === 'demo')
const liveAccounts = ref<CustomerAccount[]>([])
const liveDirectory = ref<PermissionDirectory>()
const liveOrganization = ref<Organization>()
const samples = computed(() => demo.value ? demoSnapshot() : undefined)
const accounts = computed(() => samples.value?.accounts ?? liveAccounts.value)
const directory = computed(() => samples.value?.directory ?? liveDirectory.value)
const organization = computed(() => samples.value?.organization ?? liveOrganization.value)
const { frame, snapshot: inventory, enabled: bridgeEnabled, bridgeKey, request: requestInventory } = useInventoryBridge()
const params = useMonitorQuery()
const field = (key: string) => computed({
  get: () => params.value.get(key) ?? '',
  set: (value: string) => updateRouteQuery({ [key]: value || null }),
})
const query = field('q')
const statusFilter = field('state')
const groupFilter = field('group')
const departmentFilter = field('department')
const positionFilter = field('position')
const scopeFilter = field('scope')
const permissionFilter = field('permission')
const userFilter = field('user')
const adjusted = field('adjusted')
const hasFilters = computed(() => !![query,statusFilter,groupFilter,departmentFilter,positionFilter,scopeFilter,permissionFilter,userFilter,adjusted].find(field => field.value))
function clear() {
  updateRouteQuery({q:null,state:null,group:null,department:null,position:null,scope:null,permission:null,user:null,adjusted:null})
}
const loading = ref(false)
const loadError = ref('')
const feedback = ref('')
const error = ref('')
const busy = ref(false)
const controller = new AbortController()
const action = ref<'create' | 'edit' | 'inspect' | 'reset' | 'toggle'>()
const selected = ref<CustomerAccount>()
const username = ref('')
const name = ref('')
const groupId = ref('')
const departmentId = ref('')
const positionId = ref('')
const scopeMode = ref<'all' | 'selected'>('all')
const siteIds = ref<string[]>([])
const password = ref('')
const adjustments = ref<Record<string, 'grant' | 'deny' | 'inherit'>>({})

const groups = computed(() => directory.value?.groups ?? [])
const assignableGroups = computed(() => groups.value.filter(group => group.id !== 'customer-admin'))
const groupsById = computed(() => new Map(groups.value.map(group => [group.id, group])))
const sections = computed(() => permissionSections(directory.value?.permissions ?? []))
const departments = computed(() => departmentHierarchy(organization.value?.departments ?? []))
const positions = computed(() => organization.value?.positions.filter(position => position.departmentId === departmentId.value) ?? [])
const sites = computed(() => demo.value ? currentInventory(true, inventory.value, []).sites : organization.value?.sites ?? [])
const draftSiteChoices = computed(() => [
  ...sites.value,
  ...siteIds.value.flatMap(id => sites.value.some(site => site.id === id) ? [] : [{ id, name: siteName(id) }]),
])
const filterSites = computed(() => [...new Set([...sites.value.map(s => s.id), ...accounts.value.flatMap(a => Array.isArray(a.siteScope) ? a.siteScope : [])])])
const filterPositions = computed(() => organization.value?.positions.filter(p => !departmentFilter.value || p.departmentId === departmentFilter.value) ?? [])
const filtered = computed(() => {
  const keyword = query.value.trim().toLowerCase()
  return accounts.value.filter(account => {
    if (userFilter.value && account.id !== userFilter.value) return false
    if (departmentFilter.value && (account.departmentId || 'none') !== departmentFilter.value) return false
    if (positionFilter.value && (account.positionId || 'none') !== positionFilter.value) return false
    if (groupFilter.value && account.groupId !== groupFilter.value) return false
    if (adjusted.value && !account.grants.length && !account.denials.length) return false
    if (permissionFilter.value && !accountAccess(account, permissionFilter.value)) return false
    const scope = account.siteScope
    if (scopeFilter.value === 'none' && (!Array.isArray(scope) || scope.length)) return false
    if (scopeFilter.value === 'all' && Array.isArray(scope)) return false
    if (scopeFilter.value.startsWith('site:') && Array.isArray(scope) && !scope.includes(scopeFilter.value.slice(5))) return false
    if (statusFilter.value && (account.enabled ? 'enabled' : 'disabled') !== statusFilter.value) return false
    return !keyword || [accountDisplayName(account), account.username, groupName(account), organizationName(account)].some(value => value.toLowerCase().includes(keyword))
  })
})
function countAccess(account: CustomerAccount) {
  return account.permissions.filter(id => accountAccess(account,id)).length
}
function names(ids: string[]) {
  return ids.map(id => directory.value?.permissions.find(p => p.id === id)?.label ?? id).join('、')
}
const inherited = computed(() => new Set(groupsById.value.get(groupId.value)?.permissions ?? []))
const effective = computed(() => {
  if (action.value === 'inspect') return new Set(selected.value?.permissions)
  const values = new Set(inherited.value)
  for (const [permission, override] of Object.entries(adjustments.value)) {
    if (override === 'grant') values.add(permission)
    else if (override === 'deny') values.delete(permission)
  }
  return effectivePermissions(values)
})

const titles = { create: '新增子账号', edit: '编辑子账号', inspect: '查看生效权限', reset: '重置子账号密码', toggle: '管理子账号状态' }

function groupName(account: CustomerAccount) {
  if (account.administrator) return '客户管理员'
  return account.groupId ? groupsById.value.get(account.groupId)?.name ?? '权限组' : '未分配'
}

function organizationName(account: CustomerAccount) {
  const department = organization.value?.departments.find(item => item.id === account.departmentId)?.name
  const position = organization.value?.positions.find(item => item.id === account.positionId)?.name
  return [department, position].filter(Boolean).join(' / ') || '未分配部门'
}

function siteName(id: string) { return sites.value.find(site => site.id === id)?.name ?? `未同步 · ${id}` }

async function load() {
  if (demo.value || session.value?.user?.administrator !== true || loading.value) return
  loading.value = true
  loadError.value = ''
  try {
    const [users, permissions, structure] = await Promise.all([
      customerRequest<{ accounts: CustomerAccount[] }>('/api/accounts', { signal: controller.signal }),
      customerRequest<PermissionDirectory>('/api/permission-groups', { signal: controller.signal }),
      customerRequest<Organization>('/api/organization', { signal: controller.signal }),
    ])
    liveAccounts.value = users.accounts
    liveDirectory.value = permissions
    liveOrganization.value = structure
  } catch (cause) {
    if (!controller.signal.aborted) loadError.value = customerError(cause)
  } finally {
    loading.value = false
  }
}

function open(mode: NonNullable<typeof action.value>, account?: CustomerAccount) {
  selected.value = account
  username.value = account?.username ?? ''
  name.value = account?.name ?? ''
  const defaultGroup = assignableGroups.value.find(group => group.id === 'viewer') ?? assignableGroups.value[0]
  groupId.value = account?.groupId ?? defaultGroup?.id ?? ''
  departmentId.value = account?.departmentId ?? ''
  positionId.value = account?.positionId ?? ''
  scopeMode.value = Array.isArray(account?.siteScope) ? 'selected' : 'all'
  siteIds.value = Array.isArray(account?.siteScope) ? [...account.siteScope] : []
  password.value = ''
  adjustments.value = {}
  for (const permission of account?.grants ?? []) adjustments.value[permission] = 'grant'
  for (const permission of account?.denials ?? []) adjustments.value[permission] = 'deny'
  error.value = ''
  feedback.value = ''
  action.value = mode
}

function close() {
  password.value = ''
  error.value = ''
  action.value = undefined
}

async function submit() {
  if (busy.value) return
  const mode = action.value
  const account = selected.value
  if (!demo.value && session.value?.user?.administrator !== true) return
  const accountFields = {
    username: username.value.trim(), name: name.value.trim(), groupId: groupId.value,
    departmentId: departmentId.value || null, positionId: positionId.value || null,
    siteScope: (scopeMode.value === 'all' ? 'all' : siteIds.value) as SiteScope,
    grants: Object.keys(adjustments.value).filter(permission => adjustments.value[permission] === 'grant'),
    denials: Object.keys(adjustments.value).filter(permission => adjustments.value[permission] === 'deny'),
  }
  busy.value = true
  error.value = ''
  try {
    if (demo.value) {
      if (mode === 'create' || (mode === 'edit' && account)) {
        saveDemoAccount(accountFields, mode === 'edit' ? account?.id : undefined)
        feedback.value = '本机账号已保存。'
      } else if (account && mode === 'toggle') {
        feedback.value = toggleDemoAccount(account.id) ? '本机账号已启用。' : '本机账号已停用。'
      } else return
      close()
      return
    }
    let updated: CustomerAccount
    if (mode === 'create') {
      updated = await customerWrite('/api/accounts', 'POST', { ...accountFields, password: password.value })
    } else if (account && mode === 'edit') {
      updated = await customerWrite('/api/accounts', 'PUT', { ...accountFields, id: account.id, enabled: account.enabled })
    } else if (account && mode === 'toggle') {
      updated = await customerWrite('/api/accounts', 'PUT', {
        id: account.id, username: account.username, name: account.name, groupId: account.groupId,
        enabled: !account.enabled, grants: account.grants, denials: account.denials,
      })
    } else if (account && mode === 'reset') {
      updated = await customerWrite('/api/accounts/reset-password', 'POST', { id: account.id, password: password.value })
    } else return

    liveAccounts.value = mode === 'create'
      ? [...liveAccounts.value, updated]
      : liveAccounts.value.map(current => current.id === updated.id ? updated : current)
    feedback.value = mode === 'reset' ? '密码已重置，子账号下次登录时需修改。'
      : mode === 'toggle' ? (updated.enabled ? '子账号已启用。' : '子账号已停用。') : '子账号已保存。'
    close()
  } catch (cause) {
    if (action.value) error.value = customerError(cause)
    else loadError.value = customerError(cause)
  } finally {
    busy.value = false
  }
}

onMounted(load)
onBeforeUnmount(() => controller.abort())
</script>

<template>
  <main class="business-page customer-access" aria-labelledby="customer-accounts-title">
    <header class="customer-access-head">
      <h1 id="customer-accounts-title">账号管理</h1>
      <button class="button primary" type="button" :disabled="!directory || !organization || busy" @click="open('create')"><Plus :size="16" :stroke-width="1.5" aria-hidden="true" />新增子账号</button>
    </header>
    <iframe v-if="bridgeEnabled" :key="bridgeKey" ref="frame" :src="inventoryBridgeUrl" title="站点档案同步"
      hidden tabindex="-1" aria-hidden="true" sandbox="allow-scripts allow-same-origin" referrerpolicy="no-referrer" @load="requestInventory" />

    <section class="business-surface customer-access-surface roster" aria-label="客户子账号">
      <CustomerAccessNav current="accounts" />
      <div class="customer-access-toolbar">
        <label class="customer-access-search"><Search :size="16" :stroke-width="1.5" aria-hidden="true" /><input v-model="query" type="search" aria-label="按姓名、账号、权限组或部门岗位搜索子账号" placeholder="姓名、账号、组名" /></label>
        <select v-model="statusFilter" aria-label="按账号状态筛选">
          <option value="">全部状态</option><option value="enabled">已启用</option><option value="disabled">已停用</option>
        </select>
        <select v-model="departmentFilter" aria-label="筛选部门" @change="positionFilter = ''">
          <option value="">全部部门</option><option value="none">未分配部门</option>
          <option v-for="{department,depth} in departments" :key="department.id" :value="department.id">{{ '　'.repeat(depth) + department.name }}</option>
        </select>
        <select v-model="positionFilter" aria-label="筛选岗位">
          <option value="">全部岗位</option><option value="none">未分配岗位</option>
          <option v-for="p in filterPositions" :key="p.id" :value="p.id">{{ p.name }}</option>
        </select>
        <select v-model="groupFilter" aria-label="筛选权限组">
          <option value="">全部权限组</option><option v-for="g in groups" :key="g.id" :value="g.id">{{ g.name }}</option>
        </select>
        <select v-model="scopeFilter" aria-label="筛选站点范围">
          <option value="">全部范围</option><option value="all">全站授权</option><option value="none">未授权站点</option>
          <option v-for="id in filterSites" :key="id" :value="'site:' + id">{{ siteName(id) }}</option>
        </select>
        <select v-model="permissionFilter" aria-label="筛选生效权限">
          <option value="">全部生效权限</option><option v-for="p in directory?.permissions" :key="p.id" :value="p.id">{{ p.label }}</option>
        </select>
        <button type="button" class="customer-access-link" :aria-pressed="!!adjusted" @click="adjusted = adjusted ? '' : '1'">仅单独调整</button>
        <span v-if="userFilter">{{ accounts.find(a=>a.id === userFilter)?.username ?? '指定账号' }}</span>
        <button v-if="hasFilters" type="button" class="customer-access-link" @click="clear">清除筛选</button>
        <span class="customer-access-count">{{ filtered.length }} / {{ accounts.length }} 个账号</span>
      </div>

      <p v-if="loadError" class="customer-access-message is-error" role="alert">{{ loadError }} <button class="customer-access-link" type="button" :disabled="loading" @click="load">重新加载</button></p>
      <p v-if="feedback" class="customer-access-message" role="status">{{ feedback }}</p>
      <div v-if="filtered.length" class="customer-access-scroll" tabindex="0" role="region" aria-label="子账号列表">
        <table class="customer-access-table customer-accounts-table">
          <thead><tr><th scope="col">姓名 / 登录账号</th><th scope="col">组织 / 权限组</th><th scope="col">状态</th><th scope="col">站点范围</th><th scope="col">生效 / 配置</th><th scope="col">操作</th></tr></thead>
          <tbody>
            <tr v-for="account in filtered" :key="account.id" :data-customer-account="account.username">
              <td><strong><SearchHit :text="accountDisplayName(account)" :query="query" /></strong><span class="customer-access-secondary"><SearchHit :text="account.username" :query="query" /></span></td>
              <td><span><SearchHit :text="organizationName(account)" :query="query" /></span><span class="customer-access-secondary"><span><SearchHit :text="groupName(account)" :query="query" /></span></span></td>
              <td><span class="customer-access-state" :class="{ enabled: account.enabled }">{{ account.enabled ? '已启用' : '已停用' }}</span><span v-if="account.mustChangePassword" class="customer-access-secondary">待修改密码</span></td>
              <td class="roster-scope">{{ siteScopeLabel(account.siteScope) }}<span class="customer-access-secondary" v-if="Array.isArray(account.siteScope) && account.siteScope.length">{{ account.siteScope.map(siteName).join('、') }}</span></td>
              <td><span class="customer-access-cell-label">生效 / 配置</span>{{ countAccess(account) }} / {{ account.permissions.length }}
                <span class="customer-access-secondary" v-if="account.grants.length || account.denials.length">增 {{ account.grants.length }} · 禁 {{ account.denials.length }}</span></td>
              <td>
                <div class="customer-access-row-actions">
                  <a class="customer-access-link" :href="routeHref('audit-records',{q: account.username,type:'operation'})">审计</a>
                  <button class="customer-access-link" type="button" :disabled="busy" @click="open('inspect', account)">查看权限</button>
                  <template v-if="!account.administrator">
                    <button class="customer-access-link" type="button" :disabled="busy" @click="open('edit', account)">编辑</button>
                    <button class="customer-access-link" type="button" :disabled="busy" @click="open('toggle', account)">{{ account.enabled ? '停用' : '启用' }}</button>
                  </template>
                </div>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <p v-else-if="!loadError" class="customer-access-message" role="status">{{ loading ? '正在读取子账号…' : accounts.length ? '没有符合条件的账号' : '尚未创建子账号' }}</p>
      <CustomerAccessMatrix v-if="directory && accounts.length" :accounts="filtered" :permissions="directory.permissions" :groups="groups" :current="permissionFilter"
        @select="permissionFilter = $event" @inspect="open('inspect', $event)" />
    </section>

    <OpsDialog v-if="action" :key="action" :title="titles[action]" :subtitle="selected ? accountDisplayName(selected) + ' · ' + selected.username : (demo ? '本机账号' : undefined)" v-slot="{ close: dismissDialog }" @close="close">
      <form class="ops-form customer-access-form" @submit.prevent="submit">
        <template v-if="action === 'create' || action === 'edit'">
          <label class="ops-field"><span>姓名</span><input v-model="name" required maxlength="48" autocomplete="off" /></label>
          <label class="ops-field"><span>登录账号</span><input v-model="username" required minlength="3" maxlength="40" pattern="[A-Za-z0-9][A-Za-z0-9._\-]{2,39}" title="以英文字母或数字开头，允许点、下划线和连字符" autocapitalize="none" spellcheck="false" /></label>
          <label class="ops-field">
            <span>部门</span>
            <select v-model="departmentId" aria-label="部门" @change="positionId = ''">
              <option value="">未分配部门</option>
              <option v-for="{ department, depth } in departments" :key="department.id" :value="department.id">{{ '　'.repeat(depth) + department.name }}</option>
            </select>
          </label>
          <label class="ops-field">
            <span>岗位</span>
            <select v-model="positionId" aria-label="岗位" :disabled="!positions.length">
              <option value="">未分配岗位</option>
              <option v-for="position in positions" :key="position.id" :value="position.id">{{ position.name }}</option>
            </select>
          </label>
          <label class="ops-field"><span>权限组</span><select v-model="groupId" aria-label="权限组" required><option value="" disabled>选择权限组</option><option v-for="group in assignableGroups" :key="group.id" :value="group.id">{{ group.name }}</option></select></label>
        </template>
        <label v-if="!demo && (action === 'create' || action === 'reset')" class="ops-field" :class="{ 'ops-full': action === 'reset' }">
          <span>临时密码</span><input v-model="password" type="password" required minlength="12" maxlength="128" autocomplete="new-password" placeholder="至少 12 个字符" />
          <small>子账号下次登录时需修改密码。</small>
        </label>

        <section v-if="action === 'create' || action === 'edit'" class="customer-account-scope ops-full" aria-labelledby="customer-account-scope-title">
          <h3 id="customer-account-scope-title">站点数据范围</h3>
          <label class="ops-field">
            <span class="sr-only">站点数据范围</span>
            <select v-model="scopeMode" aria-label="站点数据范围">
              <option value="all">全部站点</option><option value="selected">仅指定站点</option>
            </select>
          </label>
          <div v-if="scopeMode === 'selected'" class="customer-site-choices" role="group" aria-label="可授权站点">
            <label v-for="site in draftSiteChoices" :key="site.id" class="customer-permissions-checkbox">
              <input v-model="siteIds" type="checkbox" :value="site.id" /><span>{{ site.name }}</span>
            </label>
            <p v-if="!siteIds.length" class="customer-permissions-message">当前未授权任何站点。</p>
          </div>
        </section>

        <section v-if="action === 'create' || action === 'edit' || action === 'inspect'" class="customer-permissions ops-full" aria-label="生效权限">
          <div v-if="action === 'inspect' && selected" class="customer-account-context">
            <div><span>组织</span><strong>{{ organizationName(selected) }}</strong></div>
            <div><span>权限组</span><strong>{{ groupName(selected) }}</strong></div>
            <div><span>站点数据范围</span><strong>{{ Array.isArray(selected.siteScope) && selected.siteScope.length ? selected.siteScope.map(siteName).join('、') : siteScopeLabel(selected.siteScope) }}</strong></div>
          </div>
          <template v-if="action === 'inspect' && selected">
            <p class="customer-permissions-message" v-if="selected.grants.length">单独授予 · {{ names(selected.grants) }}</p>
            <p class="customer-permissions-message" v-if="selected.denials.length">单独禁用 · {{ names(selected.denials) }}</p>
          </template>
          <CustomerPermissionSummary :permissions="directory?.permissions ?? []" :configured="effective" :enabled="selected?.enabled ?? true" :has-scope="scopeMode === 'all' || siteIds.length > 0" />
          <details v-if="action !== 'inspect'">
            <summary>按账号增减权限</summary>
            <div class="customer-permissions-controls"><button class="customer-access-link" type="button" @click="adjustments = {}">全部随组</button></div>
            <div class="customer-permissions-sections">
              <fieldset v-for="section in sections" :key="section.category">
                <legend>{{ section.category }}</legend>
                <label v-for="item in section.entries" :key="item.id" class="customer-permissions-override">
                  <span>{{ item.label }}</span>
                  <select :value="adjustments[item.id] ?? 'inherit'" :aria-label="item.label + '的账号权限'"
                    @change="adjustments[item.id] = ($event.target as HTMLSelectElement).value as 'inherit' | 'grant' | 'deny'">
                    <option value="inherit">随组 · {{ inherited.has(item.id) ? '允许' : '未授予' }}</option>
                    <option value="grant">单独授予</option><option value="deny">单独禁用</option>
                  </select>
                </label>
              </fieldset>
            </div>
          </details>
        </section>

        <p v-if="action === 'toggle'" class="customer-access-confirm ops-full">
          {{ demo ? (selected?.enabled ? '停用后，本机账号的生效权限清零，配置保留。' : '启用后，本机账号恢复原有权限配置。')
            : (selected?.enabled ? '停用后，该账号会退出本站，权限配置保留。' : '启用后，该账号可按现有权限登录本站。') }}
        </p>
        <p v-if="error" class="ops-error ops-full" role="alert">{{ error }}</p>

        <div class="ops-form-actions ops-full">
          <a v-if="action === 'inspect' && selected" class="ops-button" :href="routeHref('audit-records',{q:selected.username})">登录日志</a>
          <a v-if="action === 'inspect' && selected && demo" class="ops-button customer-preview-link" :href="'#/sites?demoAccount=' + encodeURIComponent(selected.id)">
            预览站点范围<ArrowRight :size="14" :stroke-width="1.5" aria-hidden="true" />
          </a>
          <button v-if="action === 'inspect' && selected && !selected.administrator && !demo" class="ops-button" type="button" @click="open('reset', selected)">重置密码</button>
          <button class="ops-button" type="button" :disabled="busy" @click="dismissDialog">{{ action === 'inspect' ? '关闭' : '取消' }}</button>
          <button v-if="action !== 'inspect'" class="ops-button" :class="selected?.enabled && action === 'toggle' ? 'customer-access-danger' : 'ops-primary'" type="submit" :disabled="busy">
            <KeyRound v-if="action === 'reset'" :size="15" />
            {{ busy ? '正在处理…' : action === 'toggle' ? (selected?.enabled ? '确认停用' : '确认启用') : action === 'reset' ? '确认重置' : '保存账号' }}
          </button>
        </div>
      </form>
    </OpsDialog>
  </main>
</template>

<style scoped>
.roster .customer-access-search { flex:1 1 160px; max-width:240px; }
.roster .customer-access-toolbar :deep(select),.roster .customer-access-toolbar :deep([data-search-select-trigger]) { max-width:210px; }
.roster .customer-access-toolbar button[aria-pressed="true"] { background:var(--theme-accent-soft); padding-inline:8px; }
.roster .customer-accounts-table th { width:auto; }
.roster-scope { overflow-wrap:anywhere; max-width:250px; }
.roster .customer-access-row-actions a { white-space:nowrap; }
@media(max-width:500px) {
  .roster .customer-accounts-table td:nth-child(4) { grid-column:1/-1; }
  .roster .customer-accounts-table td:nth-child(6) { grid-column:1/-1; }
  .roster .customer-access-search { max-width:none; }
}
</style>
