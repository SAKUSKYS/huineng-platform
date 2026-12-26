<script setup lang="ts">
import './business-page.css'
import { computed } from 'vue'
import { RefreshCw } from 'lucide-vue-next'
import { demoAccountCount } from './customerDemo'
import { stationName } from './projectProfile'
import { authorizationBridgeEnabled, authorizationCustomer, authorizationModules, authorizationStatusLabels, platformAuthorization } from './platformAuthorization'

defineEmits<{ refresh: [] }>()

const { authorization, source, status, lastSync } = platformAuthorization
const sessionSource = computed(() => ({
  connected: '已连接服务方', checking: '正在同步', unavailable: '服务方连接中断', independent: '单站独立运行',
}[source.value]))
const statusValue = computed(() => status.value ? authorizationStatusLabels[status.value] : source.value === 'checking' ? '同步中' : '本机独立运行')
const stateTone = computed(() => status.value === 'active' || status.value === 'expiring' ? status.value : 'neutral')
const sourceNote = computed(() => {
  if (source.value === 'connected') return '服务方维护 · 同一浏览器同步'
  if (source.value === 'checking') return authorization.value ? '正在同步服务方，当前显示最近收到的授权。' : '正在读取本站授权。'
  if (source.value === 'unavailable') return authorization.value
    ? '连接中断期间继续按最近收到的授权运行，日期仍按本站时钟判定。'
    : '暂未取得服务方授权，本站按独立模式运行。'
  return '本站账号权限由本机管理。当前会话未接入平台授权同步。'
})
const clock = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
const modules = computed(() => authorizationModules.map(module => {
  const configured = authorization.value?.modules.includes(module.id)
  const linked = module.behavior === 'linked'
  const granted = configured === undefined ? source.value === 'independent' ? '本机管理' : '待同步'
    : configured ? linked ? '已开通' : '已登记' : '未开通'
  const base = module.behavior === 'base'
  const enabled = (status.value === 'active' || status.value === 'expiring') && Boolean(configured)
  const usage = base ? '基础功能 · 始终可用' : !linked ? '仅登记 · 本机功能照常'
    : authorization.value ? enabled ? '本站可用' : '本站暂不可用' : '按本机权限运行'
  return { id: module.id, label: module.label, scope: module.scope, granted, usage, available: base || (linked && enabled) }
}))
const quotaRows = computed(() => [
  { label: '示例站点', used: authorization.value?.usage?.sites ?? '未同步', limit: authorization.value?.quotas.sites },
  { label: '启用的示例子账号', used: authorizationBridgeEnabled.value ? String(demoAccountCount()) : '独立管理', limit: authorization.value?.quotas.users },
])
</script>

<template>
  <main class="business-page platform-authorization" aria-labelledby="authorization-title">
    <header class="authorization-header"><h1 id="authorization-title">平台授权</h1></header>

    <section class="business-surface authorization-overview" aria-labelledby="authorization-summary">
      <div class="authorization-section-head">
        <div><h2 id="authorization-summary">本站授权</h2><p>{{ stationName }} <span v-if="authorizationBridgeEnabled">· {{ authorizationCustomer }}</span></p></div>
        <span class="authorization-state" :data-tone="stateTone">{{ statusValue }}</span>
      </div>
      <dl class="authorization-facts">
        <div><dt>授权开始</dt><dd>{{ authorization?.startsAt ?? '—' }}</dd></div>
        <div><dt>有效期至</dt><dd>{{ authorization?.endsAt ?? '—' }}<small v-if="authorization?.endsAt">含当天</small></dd></div>
        <div><dt>同步状态</dt><dd>{{ sessionSource }}</dd></div>
        <div><dt>最近载入</dt><dd>{{ lastSync ? clock.format(lastSync) : '—' }}</dd></div>
      </dl>
      <div class="authorization-source">
        <p role="status">{{ sourceNote }}</p>
        <button v-if="authorizationBridgeEnabled" type="button" class="button outline" :disabled="source === 'checking'" @click="$emit('refresh')">
          <RefreshCw :size="14" aria-hidden="true" />重新同步
        </button>
      </div>
    </section>

    <section class="business-surface authorization-modules" aria-labelledby="authorization-modules-heading">
      <div class="authorization-section-head authorization-module-heading">
        <h2 id="authorization-modules-heading">授权模块</h2><span>授权记录</span><span>本站状态</span>
      </div>
      <ul>
        <li v-for="module in modules" :key="module.id" :data-authorization-module="module.id">
          <div><strong>{{ module.label }}</strong><p>{{ module.scope }}</p></div>
          <span class="authorization-module-grant">{{ module.granted }}</span>
          <span class="authorization-module-status" :data-enabled="module.available">{{ module.usage }}</span>
        </li>
      </ul>
    </section>

    <section class="business-surface authorization-quotas" aria-labelledby="authorization-quotas-heading">
      <div class="authorization-section-head"><div><h2 id="authorization-quotas-heading">授权配额</h2><p>登记配额 · 站点取自示例台账，子账号统计本机示例</p></div></div>
      <dl class="authorization-facts">
        <div v-for="quota in quotaRows" :key="quota.label">
          <dt>{{ quota.label }}</dt><dd>{{ quota.used }} / {{ quota.limit === null ? '未设上限' : quota.limit ?? '待同步' }}</dd>
        </div>
      </dl>
    </section>
  </main>
</template>

<style scoped>
.platform-authorization { display: grid; align-content: start; gap: var(--business-section-gap); }
.authorization-header, .authorization-section-head, .authorization-source { display: flex; align-items: center; justify-content: space-between; gap: 8px 12px; min-width: 0; }
.authorization-header { min-height: 36px; }
.authorization-source .button { display: inline-flex; gap: 6px; align-items: center; min-height: 32px; padding: 4px 9px; font-size: 12px; white-space: nowrap; }
.authorization-section-head { min-height: 43px; padding: 10px 14px; border-bottom: 1px solid var(--business-rule); }
.authorization-section-head h2 { margin: 0; font-size: 15px; font-weight: 650; }
.authorization-section-head p, .authorization-source p, .authorization-modules li p { margin: 3px 0 0; color: var(--theme-text-muted); font-size: 12px; }
.authorization-state { padding: 3px 8px; border: 1px solid var(--theme-border); color: var(--theme-text-muted); font-size: 12px; white-space: nowrap; }
.authorization-state[data-tone="active"] { color: var(--theme-success); background: var(--theme-success-soft); }
.authorization-state[data-tone="expiring"] { color: var(--theme-warning); background: color-mix(in srgb, var(--theme-warning) 10%, var(--theme-surface)); }
.authorization-facts { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); margin: 0; }
.authorization-facts > div { padding: 10px 14px; min-width: 0; }
.authorization-facts > div + div { border-inline-start: 1px solid var(--business-rule); }
.authorization-facts dt { color: var(--theme-text-muted); font-size: 12px; }
.authorization-facts dd { margin: 4px 0 0; color: var(--theme-text); font-size: 14px; font-weight: 600; overflow-wrap: anywhere; }
.authorization-facts dd small { margin-inline-start: 6px; color: var(--theme-text-muted); font-size: 11px; font-weight: 400; }
.authorization-source { flex-wrap: wrap; min-height: 42px; padding: 5px 14px; border-top: 1px solid var(--business-rule); }
.authorization-source p { margin: 0; }
.authorization-modules ul { margin: 0; padding: 0; list-style: none; }
.authorization-modules li, .authorization-module-heading { display: grid; grid-template-columns: minmax(0, 1fr) minmax(78px, .18fr) minmax(160px, .32fr); align-items: center; gap: 8px 10px; }
.authorization-modules li { padding: 8px 14px; }
.authorization-modules li + li { border-block-start: 1px solid var(--business-rule); }
.authorization-modules li strong { font-size: 13px; color: var(--theme-text); font-weight: 650; }
.authorization-module-grant, .authorization-module-status, .authorization-module-heading span { color: var(--theme-text-muted); font-size: 12px; }
.authorization-module-status[data-enabled="true"] { color: var(--theme-success); }
.authorization-quotas .authorization-facts { grid-template-columns: repeat(2, minmax(0, 1fr)); }
@media (max-width: 650px) {
  .authorization-facts { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .authorization-overview .authorization-facts > div:nth-child(n+3) { border-top: 1px solid var(--business-rule); }
  .authorization-overview .authorization-facts > div:nth-child(3) { border-inline-start: 0; }
  .authorization-modules li, .authorization-module-heading { grid-template-columns: minmax(0, 1fr) auto; }
  .authorization-module-heading span:last-child { display: none; }
  .authorization-module-status { grid-column: 1 / -1; }
}
</style>
