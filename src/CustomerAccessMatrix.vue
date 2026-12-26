<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { groupSource, permissionSource } from './accessReview'
import type { CustomerAccount, Permission, PermissionGroup } from './customerAccess'
import { routeHref } from './navigation'

const props = defineProps<{ groups: PermissionGroup[]; accounts?: CustomerAccount[]; permissions: Permission[]; current?: string }>()
const emit = defineEmits<{ select: [permission: string]; inspect: [account: CustomerAccount] }>()
const category = ref('')
const page = ref(0)
const perPage = 5
const categories = computed(() => [...new Set(props.permissions.map(p => p.category))])
const total = computed(() => props.accounts?.length ?? props.groups.length)
const start = computed(() => page.value * perPage)
const columns = computed(() => {
  const groups = new Map(props.groups.map(g => [g.id, g]))
  if (props.accounts) return props.accounts.slice(start.value, start.value + perPage).map(a => ({
    id: a.id, label: a.username, account: a, source: (id: string) => permissionSource(a, groups.get(a.groupId ?? ''), id),
  }))
  return props.groups.slice(start.value, start.value + perPage).map(g => ({
    id: g.id, label: g.name, account: undefined, source: (id: string) => groupSource(g, id),
  }))
})
const rows = computed(() => props.permissions.filter(p => !category.value || p.category === category.value).map(p => ({
  ...p, states: columns.value.map(col => col.source(p.id)),
})))
watch(() => [props.accounts?.map(a=>a.id).join(','), props.groups.map(g=>g.id).join(',')].join('/'), () => { page.value = 0 })
</script>

<template>
  <section v-if="total" class="access-matrix" :aria-label="accounts ? '账号权限核查' : '权限组对照'">
    <header>
      <h2>{{ accounts ? '账号权限核查' : '权限组对照' }}</h2>
      <div class="business-segments">
        <button v-for="item in ['', ...categories]" :key="item" type="button" :aria-pressed="category === item" @click="category = item">{{ item || '全部' }}</button>
      </div>
      <div v-if="total > perPage" class="matrix-pages">
        <button class="customer-access-link" :disabled="!page" @click="page--">上一组</button>
        {{ start + 1 }}–{{ Math.min(start + perPage,total) }} / {{ total }}
        <button class="customer-access-link" :disabled="start + perPage >= total" @click="page++">下一组</button>
      </div>
    </header>
    <div class="customer-access-scroll" tabindex="0">
      <table>
        <thead><tr>
          <th>权限项</th>
          <th v-for="col in columns" :key="col.id">
            <button v-if="col.account" class="customer-access-link" type="button" @click="emit('inspect', col.account)">{{ col.label }}</button>
            <a v-else :href="routeHref('accounts',{ group: col.id })" class="customer-access-link">{{ col.label }}</a>
          </th>
        </tr></thead>
        <tbody>
          <tr v-for="row in rows" :key="row.id" :class="{ chosen: current === row.id }">
            <th scope="row">
              <button v-if="accounts" type="button" :aria-pressed="current === row.id" title="筛选拥有此权限的启用账号" @click="emit('select', current === row.id ? '' : row.id)">{{ row.label }}</button>
              <a v-else :href="routeHref('accounts',{ permission: row.id })" title="核查持有此权限的账号">{{ row.label }}</a>
            </th>
            <td v-for="(state,i) in row.states" :key="i" :class="{ ok: ['管理员','随组','已配置','单独授予'].includes(state), warn: ['单独禁用','缺查看权','平台受限','未授权站点'].includes(state) }">{{ state }}</td>
          </tr>
        </tbody>
      </table>
    </div>
  </section>
</template>
<style scoped>
.access-matrix { border-top: 1px solid var(--business-rule); }
header,.matrix-pages { display:flex; flex-wrap:wrap; align-items:center; gap:8px; }
header { padding: 8px 16px; }
h2 { margin:0 8px 0 0; font-size:15px; }
.business-segments { flex-wrap:wrap; }
.matrix-pages { margin-left:auto; }
table { width:100%; border-spacing:0; }
th,td { padding:4px 12px; height:32px; border-bottom:1px solid var(--business-rule); text-align:center; font-weight:400; font-size:13px; color:var(--theme-text-muted); }
th:first-child { position:sticky; left:0; background:var(--theme-surface); width:208px; min-width:164px; text-align:left; }
thead th { position:sticky; top:0; z-index:1; background:var(--theme-surface-muted); max-width:240px; overflow-wrap:anywhere; }
thead th:first-child { z-index:2; background:var(--theme-surface-muted); }
td { min-width:108px; }
.ok { color:var(--theme-text); }
.warn { color:var(--theme-warning); }
tbody :is(button,a) { color:var(--theme-link); font:inherit; padding:0; background:none; border:none; text-align:left; }
tbody :is(button,a):hover { text-decoration:underline; }
.chosen, tbody tr:hover { background:var(--theme-accent-soft); }
.customer-access-scroll { max-height: min(500px, 52dvh); }
@media(max-width:640px) { header { padding-inline:8px; } th,td { padding-inline:8px; } }
</style>
