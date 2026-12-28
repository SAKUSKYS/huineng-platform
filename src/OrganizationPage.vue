<script setup lang="ts">
import SearchHit from './SearchHit.vue'
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { Building2, Plus, Search } from 'lucide-vue-next'
import { routeHref, updateRouteQuery, useMonitorQuery } from './navigation'
import { siteScopeLabel } from './customerAccess'
import { accountAccess } from './accessReview'
import CustomerAccessNav from './CustomerAccessNav.vue'
import OpsDialog from './OpsDialog.vue'
import { customerError, customerRequest, customerWrite, departmentHierarchy,
  type CustomerAccount, type Department, type Organization, type Position } from './customerAccess'
import { deleteDemoOrganizationItem, demoSnapshot, saveDemoDepartment, saveDemoPosition } from './customerDemo'
import { session } from './session'
import './customer-access.css'

defineOptions({ inheritAttrs: false })

const demo = computed(() => session.value?.mode === 'demo')
const liveOrganization = ref<Organization>()
const liveAccounts = ref<CustomerAccount[]>([])
const examples = computed(() => demo.value ? demoSnapshot() : undefined)
const organization = computed(() => examples.value?.organization ?? liveOrganization.value)
const accounts = computed(() => examples.value?.accounts ?? liveAccounts.value)
const departments = computed(() => organization.value?.departments ?? [])
const hierarchy = computed(() => departmentHierarchy(departments.value))
const positions = computed(() => organization.value?.positions ?? [])
const params = useMonitorQuery()
const selectedId = computed({ get: () => params.value.get('department') || '', set: id => updateRouteQuery({ department: id || null }) })
const selected = computed(() => departments.value.find(item => item.id === selectedId.value) ?? hierarchy.value[0]?.department)
const selectedPositions = computed(() => positions.value.filter(item => item.departmentId === selected.value?.id))
const query = ref('')
const visible = computed(() => {
  const term = query.value.trim().toLowerCase()
  return hierarchy.value.filter(item => !term || item.department.name.toLowerCase().includes(term))
})
const parent = computed(() => departments.value.find(item => item.id === selected.value?.parentId))
const members = computed(() => accounts.value.filter(account => account.departmentId === selected.value?.id))
const loading = ref(false)
const loadError = ref('')
const feedback = ref('')
const controller = new AbortController()

type EditAction = { kind: 'department' | 'position'; mode: 'save' | 'delete'; item?: Department | Position }
const action = ref<EditAction>()
const name = ref('')
const relation = ref('')
const error = ref('')
const busy = ref(false)
const kindLabel = computed(() => action.value?.kind === 'department' ? '部门' : '岗位')
const title = computed(() => (action.value?.mode === 'delete' ? '删除' : action.value?.item ? '编辑' : '新增') + kindLabel.value)
const parentChoices = computed(() => {
  const edited = action.value?.kind === 'department' ? action.value.item?.id : undefined
  if (!edited) return hierarchy.value
  return hierarchy.value.filter(({ department }) => {
    let current: Department | undefined = department
    while (current) {
      if (current.id === edited) return false
      current = departments.value.find(item => item.id === current?.parentId)
    }
    return true
  })
})

function memberCount(positionId: string) {
  return accounts.value.filter(account => account.positionId === positionId).length
}

async function load() {
  if (demo.value || session.value?.user?.administrator !== true || loading.value) return
  loading.value = true
  loadError.value = ''
  try {
    const [directory, roster] = await Promise.all([
      customerRequest<Organization>('/api/organization', { signal: controller.signal }),
      customerRequest<{ accounts: CustomerAccount[] }>('/api/accounts', { signal: controller.signal }),
    ])
    liveOrganization.value = directory
    liveAccounts.value = roster.accounts
  } catch (cause) {
    if (!controller.signal.aborted) loadError.value = customerError(cause)
  } finally {
    loading.value = false
  }
}

function open(next: EditAction) {
  name.value = next.item?.name ?? ''
  relation.value = next.kind === 'department'
    ? ((next.item as Department | undefined)?.parentId ?? '')
    : ((next.item as Position | undefined)?.departmentId ?? selected.value?.id ?? '')
  error.value = ''
  feedback.value = ''
  action.value = next
}

async function submit() {
  const current = action.value
  if (!current || busy.value || (!demo.value && session.value?.user?.administrator !== true)) return
  const endpoint = current.kind === 'department' ? '/api/departments' : '/api/positions'
  const collection = current.kind === 'department' ? 'departments' : 'positions'
  const id = current.item?.id
  const requestMethod = id ? 'PUT' : 'POST'
  busy.value = true
  error.value = ''
  try {
    if (current.mode === 'delete' && id) {
      if (demo.value) deleteDemoOrganizationItem(current.kind, id)
      else {
        await customerRequest(endpoint + '?id=' + encodeURIComponent(id), { method: 'DELETE' })
        if (liveOrganization.value) {
          if (collection === 'departments') liveOrganization.value.departments = departments.value.filter(item => item.id !== id)
          else liveOrganization.value.positions = positions.value.filter(item => item.id !== id)
        }
      }
      if (current.kind === 'department' && selectedId.value === id) selectedId.value = ''
      feedback.value = kindLabel.value + '已删除。'
    } else if (current.kind === 'department') {
      const fields = { name: name.value.trim(), parentId: relation.value || null }
      const saved = demo.value ? saveDemoDepartment(fields, id) : await customerWrite<Department>(endpoint, requestMethod, { ...fields, id })
      if (!demo.value && liveOrganization.value) liveOrganization.value.departments = id
        ? departments.value.map(item => item.id === id ? saved : item) : [...departments.value, saved]
      selectedId.value = saved.id
      query.value = ''
      feedback.value = '部门已保存。'
    } else {
      const fields = { name: name.value.trim(), departmentId: relation.value }
      const saved = demo.value ? saveDemoPosition(fields, id) : await customerWrite<Position>(endpoint, requestMethod, { ...fields, id })
      if (!demo.value && liveOrganization.value) liveOrganization.value.positions = id
        ? positions.value.map(item => item.id === id ? saved : item) : [...positions.value, saved]
      selectedId.value = saved.departmentId
      feedback.value = '岗位已保存。'
    }
    action.value = undefined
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
  <main class="business-page customer-access" aria-labelledby="organization-title">
    <header class="customer-access-head">
      <h1 id="organization-title">账号管理</h1>
      <button class="button primary" type="button" :disabled="!organization || busy" @click="open({ kind: 'department', mode: 'save' })">
        <Plus :size="16" :stroke-width="1.5" aria-hidden="true" />新增部门
      </button>
    </header>
    <section class="business-surface customer-access-surface" aria-label="组织架构">
      <CustomerAccessNav current="organization" />
      <p v-if="loadError" class="customer-access-message is-error" role="alert">{{ loadError }} <button class="customer-access-link" type="button" @click="load">重新加载</button></p>
      <p v-if="feedback" class="customer-access-message" role="status">{{ feedback }}</p>
      <div class="customer-organization">
        <section class="customer-organization-departments" aria-labelledby="organization-departments">
          <header>
            <h2 id="organization-departments">部门</h2>
            <span>{{ departments.length }} 个</span>
          </header>
          <label class="customer-access-search">
            <Search :size="15" :stroke-width="1.5" aria-hidden="true" />
            <input v-model="query" type="search" aria-label="搜索部门" placeholder="部门名称" />
          </label>
          <ul v-if="visible.length">
            <li v-for="{ department, depth } in visible" :key="department.id">
              <button type="button" :data-department="department.id" :aria-pressed="selected?.id === department.id"
                :style="{ '--organization-indent': Math.min(depth, 5) * 12 + 'px' }" @click="selectedId = department.id">
                <Building2 :size="15" :stroke-width="1.5" aria-hidden="true" /><span><SearchHit :text="department.name" :query="query" /></span>
              </button>
            </li>
          </ul>
          <p v-else-if="!loadError">{{ loading ? '正在读取部门…' : query.trim() ? '没有匹配的部门。' : '尚未创建部门。' }}</p>
        </section>
        <section v-if="selected" class="customer-organization-detail" aria-labelledby="organization-department-name">
          <header class="customer-organization-heading">
            <div>
              <h2 id="organization-department-name">{{ selected.name }}</h2>
              <p>{{ parent ? '上级部门 · ' + parent.name : '顶级部门' }} · {{ members.length }} 个账号</p>
            </div>
            <div class="customer-access-row-actions">
              <button type="button" class="customer-access-link" @click="open({ kind: 'department', mode: 'save', item: selected })">编辑部门</button>
              <button type="button" class="customer-access-link" @click="open({ kind: 'department', mode: 'delete', item: selected })">删除部门</button>
            </div>
          </header>
          <div class="customer-organization-positions">
            <h3>岗位 <span>{{ selectedPositions.length }} 个</span></h3>
            <button type="button" class="button outline" @click="open({ kind: 'position', mode: 'save' })">
              <Plus :size="15" :stroke-width="1.5" aria-hidden="true" />新增岗位
            </button>
          </div>
          <div v-if="selectedPositions.length" class="customer-access-scroll" role="region" aria-label="岗位列表" tabindex="0">
            <table class="customer-access-table customer-positions-table">
              <thead><tr><th scope="col">岗位名称</th><th scope="col">成员</th><th scope="col">操作</th></tr></thead>
              <tbody>
                <tr v-for="position in selectedPositions" :key="position.id" :data-position="position.id">
                  <td>{{ position.name }}</td><td><a class="customer-access-link" :href="routeHref('accounts',{department:selected.id,position:position.id})">{{ memberCount(position.id) }} 个账号</a></td>
                  <td><div class="customer-access-row-actions">
                    <button type="button" class="customer-access-link" @click="open({ kind: 'position', mode: 'save', item: position })">编辑岗位</button>
                    <button type="button" class="customer-access-link" @click="open({ kind: 'position', mode: 'delete', item: position })">删除岗位</button>
                  </div></td>
                </tr>
              </tbody>
            </table>
          </div>
          <p v-else class="customer-access-message">该部门暂无岗位。</p>
          <div class="customer-organization-positions">
            <h3>直属成员 <span>{{ members.length }} 人</span></h3>
            <a class="customer-access-link" :href="routeHref('accounts',{department:selected.id})">核查部门权限</a>
          </div>
          <div v-if="members.length" class="customer-access-scroll">
            <table class="customer-access-table">
              <thead><tr><th>成员 / 岗位</th><th>站点范围</th><th>生效权限</th><th>操作</th></tr></thead>
              <tbody><tr v-for="member in members" :key="member.id">
                <td>{{ member.name }}<span class="customer-access-secondary">{{ positions.find(p=>p.id===member.positionId)?.name ?? '未分配岗位' }}</span></td>
                <td>{{ siteScopeLabel(member.siteScope) }}</td>
                <td>{{ member.enabled ? member.permissions.filter(id=>accountAccess(member,id)).length + ' 项' : '已停用' }}</td>
                <td><div class="customer-access-row-actions">
                  <a class="customer-access-link" :href="routeHref('accounts',{user:member.id})">核查账号</a>
                  <a class="customer-access-link" :href="routeHref('audit-records',{type:'operation',q:member.username})">操作审计</a>
                </div></td>
              </tr></tbody>
            </table>
          </div>
        </section>
        <p v-else-if="!loading && !loadError" class="customer-access-message">新增部门后可设置岗位，并在子账号中分配组织归属。</p>
      </div>
    </section>

    <OpsDialog v-if="action" :title="title" :subtitle="action.item?.name ?? (action.kind === 'position' ? selected?.name : undefined)" v-slot="{ close: dismissDialog }" @close="action = undefined">
      <form class="ops-form customer-access-form" @submit.prevent="submit">
        <template v-if="action.mode === 'save'">
          <label class="ops-field ops-full"><span>{{ kindLabel }}名称</span><input v-model="name" required maxlength="48" /></label>
          <label class="ops-field ops-full">
            <span>{{ action.kind === 'department' ? '上级部门' : '所属部门' }}</span>
            <select v-model="relation" :required="action.kind === 'position'">
              <option v-if="action.kind === 'department'" value="">顶级部门</option>
              <option v-for="{ department, depth } in parentChoices" :key="department.id" :value="department.id">{{ '　'.repeat(depth) + department.name }}</option>
            </select>
          </label>
        </template>
        <p v-else class="customer-access-confirm ops-full">确认删除{{ kindLabel }}「{{ action.item?.name }}」？</p>
        <p v-if="error" role="alert" class="ops-error ops-full">{{ error }}</p>
        <div class="ops-form-actions ops-full">
          <button class="ops-button" type="button" @click="dismissDialog">取消</button>
          <button class="ops-button" :class="action.mode === 'delete' ? 'customer-access-danger' : 'ops-primary'" type="submit" :disabled="busy">
            {{ busy ? '正在处理…' : action.mode === 'delete' ? '确认删除' : '保存' + kindLabel }}
          </button>
        </div>
      </form>
    </OpsDialog>
  </main>
</template>
