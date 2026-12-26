<script setup lang="ts">
import { computed } from 'vue'
import { permissionSections, type Permission } from './customerAccess'
import { platformPermissionAvailable } from './platformAuthorization'

const props = withDefaults(defineProps<{
  permissions: Permission[]
  configured: ReadonlySet<string>
  enabled?: boolean
  hasScope?: boolean
}>(), { enabled: true, hasScope: true })

const sections = computed(() => permissionSections(props.permissions.filter(permission => props.configured.has(permission.id))))
const inScope = (id: string) => props.hasScope || id === 'notifications.manage'
const active = computed(() => props.enabled ? [...props.configured].filter(id => platformPermissionAvailable(id) && inScope(id)).length : 0)
</script>

<template>
  <div class="customer-permissions-report">
    <h3>生效权限 <span>{{ active }} / {{ configured.size }} 项</span></h3>
    <p v-if="!enabled" class="customer-permissions-message">账号已停用，恢复启用后沿用当前配置。</p>
    <p v-else-if="!configured.size" class="customer-permissions-message">当前没有配置可生效的权限。</p>
    <div v-if="sections.length" class="customer-permissions-sections">
      <section v-for="section in sections" :key="section.category" class="customer-permissions-category">
        <h4>{{ section.category }}</h4>
        <ul>
          <li v-for="item in section.entries" :key="item.id">
            {{ item.label }}
            <small v-if="!platformPermissionAvailable(item.id)" class="customer-permissions-unavailable">平台暂不可用</small>
            <small v-else-if="!enabled">账号已停用</small>
            <small v-else-if="!inScope(item.id)" class="customer-permissions-unavailable">未授权站点</small>
          </li>
        </ul>
      </section>
    </div>
  </div>
</template>
