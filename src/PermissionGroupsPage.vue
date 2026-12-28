<script setup lang="ts">
import SearchHit from './SearchHit.vue'
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { Plus, Search } from 'lucide-vue-next'
import OpsDialog from './OpsDialog.vue'
import CustomerAccessMatrix from './CustomerAccessMatrix.vue'
import { routeHref } from './navigation'
import CustomerAccessNav from './CustomerAccessNav.vue'
import CustomerPermissionSummary from './CustomerPermissionSummary.vue'
import { customerError, customerRequest, customerWrite, effectivePermissions, permissionSections, type PermissionDirectory, type PermissionGroup } from './customerAccess'
import { deleteDemoGroup, demoSnapshot, saveDemoGroup } from './customerDemo'
import { platformPermissionAvailable } from './platformAuthorization'
import { session } from './session'
import './customer-access.css'

defineOptions({ inheritAttrs: false })

const demo = computed(() => session.value?.mode === 'demo')
const liveDirectory = ref<PermissionDirectory>()
const directory = computed(() => demo.value ? demoSnapshot().directory : liveDirectory.value)
const query = ref('')
const filtered = computed(() => {
  const term = query.value.trim().toLowerCase()
  return directory.value?.groups.filter(group => !term || group.name.toLowerCase().includes(term)) ?? []
})
const loadError = ref('')
const error = ref('')
const feedback = ref('')
const loading = ref(false)
const busy = ref(false)
const controller = new AbortController()
const mode = ref<'create' | 'edit' | 'view' | 'delete'>()
const selected = ref<PermissionGroup>()
const name = ref('')
const checked = ref<string[]>([])
const titles = { create: '新增权限组', edit: '编辑权限组', view: '查看权限组', delete: '删除权限组' }
const sections = computed(() => permissionSections(directory.value?.permissions ?? []))
const effective = computed(() => effectivePermissions(new Set(checked.value)))

async function load() {
  if (demo.value || session.value?.user?.administrator !== true || loading.value) return
  loading.value = true
  loadError.value = ''
  try {
    liveDirectory.value = await customerRequest<PermissionDirectory>('/api/permission-groups', { signal: controller.signal })
  } catch (cause) {
    if (!controller.signal.aborted) loadError.value = customerError(cause)
  } finally {
    loading.value = false
  }
}

function open(next: NonNullable<typeof mode.value>, group?: PermissionGroup) {
  mode.value = next
  selected.value = group
  name.value = group?.name ?? ''
  checked.value = group ? [...group.permissions] : []
  feedback.value = ''
  error.value = ''
}

function close() {
  mode.value = undefined
  error.value = ''
}

function setSection(entries: string[], enabled: boolean) {
  checked.value = enabled
    ? [...new Set([...checked.value, ...entries])]
    : checked.value.filter(permission => !entries.includes(permission))
}

async function submit() {
  if (busy.value || !directory.value || (!demo.value && session.value?.user?.administrator !== true)) return
  busy.value = true
  error.value = ''
  try {
    const current = selected.value
    if (mode.value === 'delete' && current) {
      if (demo.value) deleteDemoGroup(current.id)
      else {
        await customerRequest('/api/permission-groups?id=' + encodeURIComponent(current.id), { method: 'DELETE' })
        if (liveDirectory.value) liveDirectory.value.groups = liveDirectory.value.groups.filter(group => group.id !== current.id)
      }
      feedback.value = '权限组已删除。'
    } else if (mode.value === 'create' || mode.value === 'edit') {
      const fields = { name: name.value.trim(), permissions: checked.value }
      if (demo.value) saveDemoGroup(fields, current?.id)
      else {
        const group = await customerWrite<PermissionGroup>('/api/permission-groups', current ? 'PUT' : 'POST', { id: current?.id, ...fields })
        if (liveDirectory.value) liveDirectory.value.groups = current
          ? liveDirectory.value.groups.map(item => item.id === group.id ? group : item)
          : [...liveDirectory.value.groups, group]
      }
      feedback.value = '权限组已保存。'
    }
    close()
  } catch (cause) {
    if (mode.value) error.value = customerError(cause)
    else loadError.value = customerError(cause)
  } finally {
    busy.value = false
  }
}

onMounted(load)
onBeforeUnmount(() => controller.abort())
</script>

<template>
  <main class="business-page customer-access" aria-labelledby="customer-groups-title">
    <header class="customer-access-head">
      <h1 id="customer-groups-title">账号管理</h1>
      <button class="button primary" type="button" :disabled="!directory || busy" @click="open('create')"><Plus :size="16" :stroke-width="1.5" aria-hidden="true" />新增权限组</button>
    </header>
    <section class="business-surface customer-access-surface" aria-label="客户权限组">
      <CustomerAccessNav current="permission-groups" />
      <div class="customer-access-toolbar">
        <label class="customer-access-search"><Search :size="16" :stroke-width="1.5" aria-hidden="true" /><input v-model="query" type="search" aria-label="搜索权限组" placeholder="搜索权限组名称" /></label>
        <span class="customer-access-count">{{ filtered.length }} 个权限组</span>
      </div>

      <p v-if="loadError" class="customer-access-message is-error" role="alert">{{ loadError }} <button class="customer-access-link" type="button" :disabled="loading" @click="load">重新加载</button></p>
      <p v-if="feedback" class="customer-access-message" role="status">{{ feedback }}</p>
      <div v-if="filtered.length" class="customer-access-scroll" tabindex="0" role="region" aria-label="权限组列表">
        <table class="customer-access-table customer-groups-table">
          <thead><tr><th scope="col">权限组</th><th scope="col">配置权限</th><th scope="col">成员</th><th scope="col">操作</th></tr></thead>
          <tbody>
            <tr v-for="group in filtered" :key="group.id" :data-customer-group="group.id">
              <td><strong><SearchHit :text="group.name" :query="query" /></strong><span class="customer-access-secondary">{{ group.builtin ? '系统内置' : '客户自定义' }}</span></td>
              <td><span class="customer-access-cell-label">权限</span>{{ group.permissions.length }} 项</td>
              <td><a class="customer-access-link" :href="routeHref('accounts',{group:group.id})">{{ group.memberCount }} 个账号</a></td>
              <td>
                <div class="customer-access-row-actions">
                  <a class="customer-access-link" :href="routeHref('audit-records',{type:'operation',q:group.name})">审计</a>
                  <button v-if="group.builtin" class="customer-access-link" type="button" :disabled="busy" @click="open('view', group)">查看权限</button>
                  <template v-else>
                    <button class="customer-access-link" type="button" :disabled="busy" @click="open('edit', group)">编辑权限</button>
                    <button class="customer-access-link" type="button" :disabled="group.memberCount > 0 || busy" :title="group.memberCount ? '仍有账号使用此权限组' : undefined" @click="open('delete', group)">删除</button>
                  </template>
                </div>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <p v-else-if="!loadError" class="customer-access-message" role="status">{{ loading ? '正在读取权限组…' : query.trim() ? '没有符合条件的权限组' : '尚未创建权限组' }}</p>
      <CustomerAccessMatrix v-if="directory" :groups="filtered" :permissions="directory.permissions" />
    </section>

    <OpsDialog v-if="mode" :title="titles[mode]" :subtitle="selected?.name" v-slot="{ close: dismissDialog }" @close="close">
      <form class="ops-form customer-access-form" @submit.prevent="submit">
        <label v-if="mode === 'create' || mode === 'edit'" class="ops-field ops-full"><span>权限组名称</span><input v-model="name" required maxlength="48" autocomplete="off" /></label>
        <CustomerPermissionSummary v-if="mode === 'view'" class="ops-full" :permissions="directory?.permissions ?? []" :configured="effective" />
        <section v-else-if="mode !== 'delete'" class="customer-permissions ops-full" aria-label="权限列表">
          <h3>配置权限 <span>{{ checked.length }} 项已选 · {{ [...effective].filter(platformPermissionAvailable).length }} 项生效</span></h3>
          <div class="customer-permissions-controls">
            <button class="customer-access-link" type="button" @click="checked = directory?.permissions.map(permission => permission.id) ?? []">全选</button>
            <button class="customer-access-link" type="button" @click="checked = []">清空</button>
            <p v-if="effective.size !== checked.length" role="status">操作权限需要同时勾选同模块的查看权限。</p>
          </div>
          <div class="customer-permissions-sections">
            <fieldset v-for="section in sections" :key="section.category">
              <legend>{{ section.category }}</legend>
              <div class="customer-permissions-controls">
                <button class="customer-access-link" type="button" :aria-label="'全选' + section.category" @click="setSection(section.entries.map(item => item.id), true)">全选本组</button>
                <button class="customer-access-link" type="button" :aria-label="'清空' + section.category" @click="setSection(section.entries.map(item => item.id), false)">清空本组</button>
              </div>
              <label v-for="item in section.entries" :key="item.id" class="customer-permissions-checkbox">
                <input v-model="checked" type="checkbox" :value="item.id" />
                <span>{{ item.label }}</span>
                <small v-if="checked.includes(item.id) && !effective.has(item.id)">缺少查看权限</small>
                <small v-else-if="checked.includes(item.id) && !platformPermissionAvailable(item.id)" class="customer-permissions-unavailable">平台暂不可用</small>
              </label>
            </fieldset>
          </div>
        </section>
        <p v-else class="customer-access-confirm ops-full">删除后，该权限组将从可分配列表移除。</p>

        <p v-if="error" class="ops-error ops-full" role="alert">{{ error }}</p>
        <div class="ops-form-actions ops-full">
          <button class="ops-button" type="button" :disabled="busy" @click="dismissDialog">{{ mode === 'view' ? '关闭' : '取消' }}</button>
          <button v-if="mode !== 'view'" class="ops-button" :class="mode === 'delete' ? 'customer-access-danger' : 'ops-primary'" type="submit" :disabled="busy">
            {{ busy ? '正在处理…' : mode === 'delete' ? '确认删除' : '保存权限组' }}
          </button>
        </div>
      </form>
    </OpsDialog>
  </main>
</template>
