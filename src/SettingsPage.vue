<script setup lang="ts">
import './business-page.css'
import { computed, reactive, ref, watch } from 'vue'
import {
  SettingsAppearance as Appearance, SettingsAlerts as Alerts, SettingsDelivery as Delivery,
  SettingsReports, StationNotifications, SettingsInventory, SettingsApi, SettingsRuntime,
  SettingsPointTable, SettingsEdge, SettingsCommissioning, SettingsSolar as Solar,
  SettingsStorage as Storage, SettingsMonitoring as Monitoring, SettingsMobile,
} from './asyncPages'
import SettingsDirectory from './SettingsDirectory.vue'
import SettingsOperationSecurity from './SettingsOperationSecurity.vue'
import type { Telemetry } from './model'
import { compositionIncludes } from './projectScenes'
import { currentStation, hasCurrentStationAccess } from './siteScope'
import type { PageRoute } from './navigation'
import AccountAccess from './AccountAccess.vue'
import SessionDevices from './SessionDevices.vue'
import MenuSettings from './MenuSettings.vue'
import { routeHref, useMonitorQuery } from './navigation'
import { isSpecialist, project } from './projectProfile'
import { platformAuthorization, platformRouteRestriction } from './platformAuthorization'
import { allows, canOpen, canReadTelemetry } from './permissions'
import { session } from './session'

const props = defineProps<{ legacyNotifications?: boolean; telemetry?: Telemetry; telemetryError?: boolean }>()
const tabs = [
  { id: 'appearance', label: '外观' },
  { id: 'menu', label: '菜单' },
  { id: 'operation-security', label: '操作验证' },
  { id: 'patrol', label: '企业巡视' },
  { id: 'monitoring', label: '实时测点' },
  { id: 'distribution', label: '配电监测' },
  { id: 'solar', label: '光伏测算' },
  { id: 'storage', label: '储能测算' },
  { id: 'alerts', label: '告警提醒' },
  { id: 'delivery', label: '站外通知' },
  { id: 'station-notifications', label: isSpecialist ? '本站告警策略' : '子站告警策略' },
  { id: 'reports', label: '报表管理' },
  { id: 'runtime', label: '项目运行状态' },
  { id: 'mobile', label: '移动端' },
  { id: 'edge', label: '现场采集' },
  { id: 'point-table', label: '采集模型与点表' },
  { id: 'api', label: 'API 调用' },
  { id: 'station', label: '站点档案' },
  { id: 'commissioning', label: '接入调试' },
  { id: 'checks', label: '配置检查' },
  { id: 'security', label: '账号与安全' },
] as const
type Section = typeof tabs[number]['id']
const query = useMonitorQuery('settings', 'notifications')
const maySubscribe = computed(() => allows('notifications.manage'))
const signedIn = computed(() => session.value?.mode === 'authenticated' && !session.value?.user?.mustChangePassword)
const active = computed<Section>(() => tabs.find(tab => tab.id === query.value.get('tab'))?.id ??
  (props.legacyNotifications ? (maySubscribe.value ? 'delivery' : 'alerts') : 'appearance'))
const canManageSites = computed(() => (isSpecialist || (project.modules.includes('project-hub') && canOpen('project-hub') && !platformRouteRestriction('project-hub'))) &&
  (session.value?.mode === 'demo' || session.value?.user?.administrator === true) &&
  maySubscribe.value && allows('alarms.view'))
const enabled = (route: PageRoute) => canOpen(route) && compositionIncludes(route) && !platformRouteRestriction(route)
const canInspect = computed(() => enabled('points'))
const canConfigure = (id: Section): boolean => {
  switch (id) {
    case 'mobile': return canReadTelemetry()
    case 'operation-security': return hasCurrentStationAccess() && allows('devices.view', 'notifications.manage')
    case 'point-table': return canConfigure('edge') && allows('devices.view') && project.modules.includes('devices') && props.telemetry?.delivery?.mode === 'simulation' && !props.telemetry.delivery.channels?.length
    case 'api':
    case 'edge':
    case 'runtime': {
      const scope = session.value?.user?.siteScope
      return session.value?.mode === 'demo' || (signedIn.value && session.value?.user?.administrator === true &&
        hasCurrentStationAccess() && (scope === undefined || scope === 'all' || scope.includes(currentStation)))
    }
    case 'patrol': return enabled('project-hub')
    case 'monitoring': return canInspect.value
    case 'distribution': return enabled('overview') || enabled('load-analysis') || enabled('energy') || enabled('tariffs')
    case 'solar': return enabled('solar-analysis') && hasCurrentStationAccess()
    case 'storage': return hasCurrentStationAccess() && (enabled('storage') || enabled('storage-analysis'))
    default: return true
  }
}
const technical = computed(() => active.value === 'commissioning' || active.value === 'checks')
const available = computed(() => tabs.filter(tab => canConfigure(tab.id) &&
  (tab.id !== 'station-notifications' || canManageSites.value) &&
  (!['station', 'commissioning', 'checks'].includes(tab.id) || canInspect.value) &&
  (tab.id !== 'delivery' || maySubscribe.value) && (tab.id !== 'security' || signedIn.value)))
const links = computed(() => available.value.map(tab => ({ ...tab, href:tabHref(tab.id) })))
const userKey = computed(() => session.value?.user?.id ?? session.value?.mode)
const body = ref<HTMLElement>()
watch(active, () => body.value?.scrollTo(0, 0), { flush: 'post' })
const visited = reactive(new Set<Section>())
watch(active, value => { visited.add(value) }, { immediate: true })

function tabHref(tab: Section) {
  return routeHref('settings', tab === 'appearance' ? undefined : { tab })
}
</script>

<template>
  <main class="business-page settings-page" aria-labelledby="settings-title">
    <header class="settings-heading"><h1 id="settings-title">设置</h1></header>
    <SettingsDirectory :links="links" :active="active" />
    <div ref="body" class="settings-body" :key="userKey">
      <template v-if="canConfigure(active)">
        <SettingsRuntime v-if="active === 'runtime'" :component="query.get('component')" />
        <SettingsMobile v-else-if="active === 'mobile'" />
        <SettingsOperationSecurity v-else-if="active === 'operation-security'" />
        <SettingsEdge v-else-if="active === 'edge'" />
        <SettingsPointTable v-else-if="active === 'point-table'" :telemetry="telemetry" :telemetry-error="telemetryError" />
        <SettingsApi v-else-if="active === 'api'" />
        <Solar v-else-if="active === 'solar'" />
        <Storage v-else-if="active === 'storage'" />
        <Monitoring v-else-if="active === 'patrol' || active === 'monitoring' || active === 'distribution'"
          :key="active" :scope="active" />
      </template>
      <Appearance v-if="visited.has('appearance')" v-show="active === 'appearance'" />
      <MenuSettings v-if="visited.has('menu')" v-show="active === 'menu'" />
      <Alerts v-if="visited.has('alerts')" v-show="active === 'alerts'" />
      <Delivery v-if="maySubscribe && visited.has('delivery')" v-show="active === 'delivery'" />
      <SettingsReports v-if="active === 'reports'" :key="session?.user?.id ?? session?.mode" />
      <StationNotifications v-if="canManageSites && visited.has('station-notifications')" v-show="active === 'station-notifications'" :key="session?.user?.id ?? session?.mode" />
      <SettingsInventory v-if="canInspect && active === 'station'" :key="session?.user?.id ?? session?.mode" />
      <SettingsCommissioning v-if="canInspect && technical" :view="active === 'checks' ? 'checks' : 'commissioning'" />
      <p v-if="!canConfigure(active) || ((technical || active === 'station') && !canInspect) || (active === 'station-notifications' && !canManageSites)" class="business-surface settings-status" role="status">{{ platformAuthorization.source.value === 'checking' ? '正在核对站点授权…' : '当前账号或站点未开放此项设置。' }}</p>
      <template v-if="signedIn && active === 'security'">
        <p v-if="session?.user?.sso" class="business-surface settings-status" role="status">统一登录账号请在控制中心管理。</p>
        <div v-else class="security-settings">
          <AccountAccess mode="password" section-only />
          <SessionDevices v-if="session?.user?.mustChangePassword === false" :key="session.csrfToken" />
        </div>
      </template>
      <p v-if="!maySubscribe && (active === 'delivery' || (legacyNotifications && active === 'alerts'))"
        class="business-surface settings-status" role="status">当前账号没有管理站外通知的权限。</p>
      <p v-if="active === 'security' && !signedIn" class="business-surface settings-status" role="status">登录后可管理账号与密码。</p>
    </div>
  </main>
</template>

<style scoped>
.settings-page { display:grid; grid-template-columns:clamp(176px,13vw,222px) minmax(0,1fr); grid-template-rows:max-content max-content; align-items:start; align-content:start; gap:var(--business-section-gap); min-width:0; overflow:auto }
.settings-heading { grid-column:1/-1; display:flex; align-items:center; min-height:36px }
.settings-page > .settings-body { min-width:0; margin:0 }
@media screen and (min-width:1151px) {
  .settings-page { grid-template-rows:max-content minmax(0,1fr); overflow:clip; align-items:stretch }
  .settings-page > .settings-sections { min-height:0; max-height:none }
  .settings-page > .settings-body { min-height:0; overflow:auto; overscroll-behavior:contain }
}
@media(max-width:1150px) { .settings-page { grid-template-columns:minmax(0,1fr); grid-template-rows:max-content max-content max-content; } }
.settings-status { margin: 0; padding: 12px; }
.security-settings { display:grid; grid-template-columns:minmax(0,1fr); gap:var(--business-section-gap); align-items:start }
@media(min-width:960px) { .security-settings { grid-template-columns:346px minmax(0,1fr) } }

</style>
