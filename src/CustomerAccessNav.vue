<script setup lang="ts">
import { ArrowRight } from 'lucide-vue-next'
import { session } from './session'

defineProps<{ current: 'accounts' | 'permission-groups' | 'organization' }>()
</script>

<template>
  <div class="customer-access-nav">
    <nav aria-label="账号与权限">
      <a href="#/accounts" :aria-current="current === 'accounts' ? 'page' : undefined">子账号</a>
      <a href="#/permission-groups" :aria-current="current === 'permission-groups' ? 'page' : undefined">权限组</a>
      <a href="#/organization" :aria-current="current === 'organization' ? 'page' : undefined">组织架构</a>
    </nav>
    <div v-if="session?.mode === 'demo'" class="customer-access-demo">
      <p><strong>本机账号</strong><span>仅保存在此浏览器，尚未启用登录</span></p>
      <a v-if="session.canSetup" href="#/account-setup">启用本站账号<ArrowRight :size="14" :stroke-width="1.5" aria-hidden="true" /></a>
    </div>
  </div>
</template>
