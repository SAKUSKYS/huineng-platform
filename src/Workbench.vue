<script setup lang="ts">
import { computed, defineAsyncComponent, nextTick, onBeforeUnmount, onMounted, provide, ref, shallowRef, watch } from 'vue'
import { Activity, AlignCenterHorizontal, AlignCenterVertical, ArrowLeft, Bell, Building2, Check, ChevronRight, CircleAlert, Copy, Eye, Focus, Hand, Maximize, Menu, Minimize, Minus, Network, PanelLeftClose, PanelLeftOpen, PencilRuler, MousePointer2, Plus, Redo2, RefreshCw, Save, Send, SquareDashedMousePointer, ToggleRight, Trash2, Undo2, X } from 'lucide-vue-next'
import AccountAccess from './AccountAccess.vue'
import SimulationSwitchHost from './SimulationSwitchHost.vue'
import { provideSimulationSwitch } from './simulationSwitch'
import AssetPanel from './AssetPanel.vue'
import Canvas from './Canvas.vue'
import ComparePage from './ComparePage.vue'
import DailyPage from './DailyPage.vue'
import DevicesPage from './DevicesPage.vue'
import EnergyPage from './EnergyPage.vue'
import EventNotices from './EventNotices.vue'
import HistoryPage from './HistoryPage.vue'
import Inspector from './Inspector.vue'
import IndustrialReadings from './IndustrialReadings.vue'
import InspectionRecordsPage from './InspectionRecordsPage.vue'
import InspectionsPage from './InspectionsPage.vue'
import MessageInbox from './MessageInbox.vue'
import LoadAnalysisPage from './LoadAnalysisPage.vue'
import Overview from './Overview.vue'
import PlatformNav from './PlatformNav.vue'
import PointsPage from './PointsPage.vue'
import { isLivePoint, sourceLabel } from './readingEvidence'
import ReportPage from './ReportPage.vue'
import TariffsPage from './TariffsPage.vue'
import WorkOrdersPage from './WorkOrdersPage.vue'
import { useEventNotices, type EventNotice } from './eventFeed'
import { useDashboardSamples } from './dashboardSamples'
import { popupSettingsKey, readPopupPreferences, type PopupDisplay } from './popupPreferences'
import { allows, canOpen, canReadTelemetry, hasRoutePermission } from './permissions'
import { authorizationBridgeEnabled, authorizationBridgeUrl, platformAuthorization, platformRouteRestriction, usePlatformAuthorizationBridge } from './platformAuthorization'
import { defaultStart, preferredStartRoute } from './startupPreference'
import { isSolarProject, isStorageProject, platformTitle, projectName, stationName } from './projectProfile'
import { isEnterpriseHome, projectRouteEnabled } from './platformMenu'
import { menuVisible } from './menuPreferences'
import { session, updateSession } from './session'
import { hasCurrentStationAccess, routeNeedsCurrentStation } from './siteScope'
import { useNoticeSound } from './useNoticeSound'
import { useAutomationRuntime } from './useAutomationRuntime'
import { provideOperationFeeds } from './useOperationFeeds'
import type { AlarmLevel } from './useMonitoringFeed'
import { findPointItem, formatTime, formatValue, useWorkbench } from './useWorkbench'
import { followReturn, navigateTo, readNavPreference, returnHref, routeHref, saveNavPreference } from './navigation'
import type { Kind, Scenario } from './model'

const AutomationPage = defineAsyncComponent(() => import('./AutomationPage.vue'))
const AlarmsPage = defineAsyncComponent(() => import('./AlarmsPage.vue'))
const DevicePage = defineAsyncComponent(() => import('./DevicePage.vue'))
const DeviceGroupsPage = defineAsyncComponent(() => import('./DeviceGroupsPage.vue'))
const ModelLibraryPage = defineAsyncComponent(() => import('./ModelLibraryPage.vue'))
const TwinPage = defineAsyncComponent(() => import('./TwinPage.vue'))
const MyDashboardPage = defineAsyncComponent(() => import('./MyDashboardPage.vue'))
const SitesPage = defineAsyncComponent(() => import('./SitesPage.vue'))
const ProductModelsPage = defineAsyncComponent(() => import('./ProductModelsPage.vue'))
const PowerQualityPage = defineAsyncComponent(() => import('./PowerQualityPage.vue'))
const PlatformAuthorizationPage = defineAsyncComponent(() => import('./PlatformAuthorizationPage.vue'))
const AccountsPage = defineAsyncComponent(() => import('./AccountsPage.vue'))
const PermissionGroupsPage = defineAsyncComponent(() => import('./PermissionGroupsPage.vue'))
const OrganizationPage = defineAsyncComponent(() => import('./OrganizationPage.vue'))
const AuditRecordsPage = defineAsyncComponent(() => import('./AuditRecordsPage.vue'))
const AssetManagementPage = defineAsyncComponent(() => import('./AssetManagementPage.vue'))
const EnterpriseOverview = defineAsyncComponent(() => import('./EnterpriseOverview.vue'))
const ProjectHub = defineAsyncComponent(() => import('./ProjectHub.vue'))
const RenewableDisplay = defineAsyncComponent(() => import('./RenewableDisplay.vue'))
const SolarMonitoringPage = defineAsyncComponent(() => import('./SolarMonitoringPage.vue'))
const SolarAnalysisPage = defineAsyncComponent(() => import('./SolarAnalysisPage.vue'))
const StoragePage = defineAsyncComponent(() => import('./StoragePage.vue'))
const MicrogridPage = defineAsyncComponent(() => import('./MicrogridPage.vue'))
const DataQueryPage = defineAsyncComponent(() => import('./DataQueryPage.vue'))
const CarbonAnalysisPage = defineAsyncComponent(() => import('./CarbonAnalysisPage.vue'))
const DemandAnalysisPage = defineAsyncComponent(() => import('./DemandAnalysisPage.vue'))
const OperationsHandoverPage = defineAsyncComponent(() => import('./OperationsHandoverPage.vue'))
const SparePartsPage = defineAsyncComponent(() => import('./SparePartsPage.vue'))
const DeviceTopologyPage = defineAsyncComponent(() => import('./DeviceTopologyPage.vue'))
const StationMonitoringPage = defineAsyncComponent(() => import('./StationMonitoringPage.vue'))
const MeteringPage = defineAsyncComponent(() => import('./MeteringPage.vue'))
const SettingsPage = defineAsyncComponent(() => import('./SettingsPage.vue'))

const { frame: authorizationBridge, bridgeKey: authorizationBridgeKey, request: requestAuthorization, retry: retryAuthorization } = usePlatformAuthorizationBridge()

const { location, route, editor, live, example, pointsPage, requestedPoint, useExample, preview, doc, selected, selectedItems, past, future, revision, publishedRevision, version, loaded, loadError, saveError, failedPublish, conflict, busy, feedback, telemetry, telemetryError, telemetryCheck, scenarioPending, dirty, readonly, locked, points, pointById, alarms, alarmFeed, issues, notify, select, apply, undo, redo, addItem, updateItem, bindPoint, dropPoint, remove, duplicate, align, reload, save, setScenario, refreshTelemetry } = useWorkbench()
const industrial = ref(document.documentElement.dataset.ui === 'industrial')
const switchControls = provideSimulationSwitch()
const diagramSwitches = computed(() => live.value ? doc.value.items.flatMap(item =>
  (item.kind === 'breaker' || item.kind === 'switch') && item.pointId ? [item.pointId] : []) : undefined)
function syncAppearance() {
  industrial.value = document.documentElement.dataset.ui === 'industrial'
}
const dashboardSamples = useDashboardSamples(telemetry, telemetryError)
provide('receivedTelemetry', telemetry)
const atRoot = () => !window.location.hash || window.location.hash === '#/'
const startupPending = ref(atRoot())
watch(location, () => { if (!atRoot()) startupPending.value = false }, { flush: 'sync' })
watch(platformAuthorization.source, authorizationSource => {
  if (!startupPending.value || authorizationSource === 'checking') return
  startupPending.value = false
  const start = preferredStartRoute.value ?? defaultStart.value?.route
  if (atRoot() && start) navigateTo(routeHref(start), { replace: true })
}, { immediate: true })
provideOperationFeeds()
const noticeScope = session.value?.user?.id ?? 'demo'
const eventNotices = useEventNotices({ alarmFeed, telemetryCheck, pointById, noticeScope })
const { notices: automationNotices } = useAutomationRuntime({ points, timestamp: computed(() => telemetry.value?.timestamp), telemetryError, session })
const popupPreferences = ref(readPopupPreferences())
const popupUpdates = shallowRef<EventNotice[]>([])
const { play: playNoticeSound, preview: previewNoticeSound } = useNoticeSound()
watch([eventNotices, automationNotices], (updates, previous) => {
  if (!allows('alarms.view')) return
  const batch = updates.flatMap((notices, index) => notices === previous[index] ? [] : notices)
  const { enabled, soundEnabled, levels, includeRecovery } = popupPreferences.value
  const eligible = batch.filter(notice => levels.includes(notice.level) && (includeRecovery ||
    (notice.kind !== 'recovery' && notice.kind !== 'communication-restored')))
  if (enabled && eligible.length) popupUpdates.value = eligible
  if (soundEnabled) playNoticeSound(eligible, popupPreferences.value.volume)
})

function previewPopup(level: AlarmLevel, display: PopupDisplay = popupPreferences.value) {
  popupUpdates.value = [{
    id: `preview:${level}`, kind: 'alarm', level, preview: true, previewDisplay: { duration: display.duration, position: display.position }, time: Date.now(),
    title: '告警通知预览', message: '仅在此浏览器显示。',
  }]
}
provide(popupSettingsKey, { preferences: popupPreferences, previewPopup, previewSound: previewNoticeSound })
const canvas = ref<InstanceType<typeof Canvas>>()
const pan = ref(false)
const zoom = ref(100)
const modal = ref<'issues' | 'reload' | 'example' | ''>('')
const alarmOpen = ref(false)
const panel = ref<HTMLElement>()
const fullscreenMode = ref<'native' | 'expanded' | null>(null)
const fullscreen = computed(() => fullscreenMode.value !== null)
let fullscreenAttempt = 0
let requestingFullscreen = false
const media = window.matchMedia('(max-width: 760px)')
const drawer = ref(media.matches)
const desktopNav = ref(readNavPreference('huineng.sidebar') !== 'closed')
const drawerOpen = ref(false)
const navButton = ref<HTMLButtonElement>()
const signingOut = ref(false)
const viewPages = {
  history: HistoryPage, compare: ComparePage, energy: EnergyPage, reports: ReportPage, daily: DailyPage, tariffs: TariffsPage,
  'load-analysis': LoadAnalysisPage,
  'data-query': DataQueryPage,
  alarms: AlarmsPage, automation: AutomationPage, workorders: WorkOrdersPage, inspections: InspectionsPage, 'inspection-records': InspectionRecordsPage,
  sites: SitesPage, devices: DevicesPage, 'device-groups': DeviceGroupsPage, 'asset-management': AssetManagementPage, 'power-quality': PowerQualityPage,
} as const
const overviewPage = computed(() => route.value === 'overview' || route.value === 'screen')
const screen = computed(() => route.value === 'screen' && canOpen('screen'))
const screenReturn = computed(() => returnHref(location.value.query.get('from')) ?? '#/overview')
const pointsReturn = computed(() => returnHref(location.value.query.get('from'), 'points'))
const drawingPage = computed(() => editor.value || live.value || example.value)
const businessPage = computed(() => !screen.value && !drawingPage.value)
const drawerActive = computed(() => drawer.value && drawerOpen.value)
const routeAllowed = computed(() => hasRoutePermission(route.value))
const siteRestricted = computed(() => routeNeedsCurrentStation(route.value, location.value.query) && !hasCurrentStationAccess())
const routeRestriction = computed(() => platformRouteRestriction(route.value))
const display = computed(() => location.value.display && screen.value && !routeRestriction.value)
const navOpen = computed(() => !display.value && !fullscreen.value && (drawer.value ? drawerOpen.value : desktopNav.value))
const viewPage = computed(() => route.value in viewPages ? viewPages[route.value as keyof typeof viewPages] : undefined)
const showInspector = computed(() => !example.value && (!live.value || selected.value.length > 0))
const scenarios: { id: Scenario; name: string }[] = [{ id: 'normal', name: '正常' }, { id: 'overload', name: '越限' }, { id: 'offline', name: '离线' }]
const saveState = computed(() => {
  if (busy.value === 'save') return '保存中…'
  if (busy.value === 'publish') return '发布中…'
  if (conflict.value) return '版本冲突'
  if (saveError.value) return failedPublish.value ? '发布失败' : '保存失败'
  if (!loaded.value) return '草稿'
  if (dirty.value) return '有未保存修改'
  return '草稿已保存'
})
const unavailablePoints = computed(() => points.value.reduce((n,p) => n + Number(!isLivePoint(p)),0))
const acquisitionSource = computed(() => sourceLabel(telemetry.value?.delivery, telemetry.value?.source))
const telemetryState = computed(() => {
  if (telemetryError.value) return '连接中断'
  if (!telemetry.value) return '连接中'
  if (telemetry.value.delivery && !telemetry.value.delivery.connected) {
    if (points.value.some(p => p.staleReason === 'clockSkew')) return '时钟异常'
    return telemetry.value.delivery.sentAt ? '网关断联' : '等待上报'
  }
  if (!points.value.length) return '等待上报'
  if (telemetry.value.scenario === 'offline' || unavailablePoints.value === points.value.length) return '数据失效'
  if (alarms.value.length) return '存在越限'
  return unavailablePoints.value ? '部分失效' : '采集正常'
})
const telemetryClass = computed(() => {
  if (telemetryError.value || !telemetry.value || telemetry.value.delivery?.connected === false ||
      telemetry.value.scenario === 'offline' || unavailablePoints.value === points.value.length) return 'stale'
  return alarms.value.length || unavailablePoints.value ? 'alarm' : 'good'
})

async function toggleNavigation() {
  if (drawer.value) {
    drawerOpen.value = !drawerOpen.value
    if (drawerOpen.value) {
      await nextTick()
      const menu = document.getElementById('platform-sidebar')
      const current = menu?.querySelector<HTMLElement>('[aria-current]')
      const visibleCurrent = current?.closest('[inert]') ? menu?.querySelector<HTMLElement>('.nav-group-toggle.has-current') : current
      const target = visibleCurrent ?? menu?.querySelector<HTMLElement>('.nav-home, .nav-group-toggle')
      target?.focus()
    }
    return
  }
  desktopNav.value = !desktopNav.value
  saveNavPreference('huineng.sidebar', desktopNav.value ? 'open' : 'closed')
}

function closeDrawer(restoreFocus = false) {
  if (!drawerOpen.value) return
  drawerOpen.value = false
  if (restoreFocus) navButton.value?.focus()
}

function syncDrawerLayout() {
  drawer.value = media.matches
  closeDrawer()
}

async function signOut() {
  if (signingOut.value || (dirty.value && !window.confirm('组态有未保存修改，仍要退出登录吗？'))) return
  signingOut.value = true
  try { await updateSession('/logout', {}) }
  catch { notify('退出失败，请重试。', true) }
  finally { signingOut.value = false }
}

function setTool(value: boolean) {
  pan.value = value
  canvas.value?.setPanMode(value)
}

function focus(id: string) {
  select([id])
  const wire = doc.value.wires.find(entry => entry.id === id)
  canvas.value?.focusItem(wire?.from.id ?? id)
}

function locate(pointId: string) {
  const item = findPointItem(doc.value, pointId)
  if (!item) return notify('该测点在当前画面中没有绑定图元。', true)
  focus(item.id)
  alarmOpen.value = false
}

function openNotifiedAlarm(id: string) {
  const { href, query, route } = location.value
  const params = new URLSearchParams(route === 'alarms' ? query : undefined)
  params.set('alarm', id)
  navigateTo(routeHref('alarms', params), { returnTo: href })
}

function openAlarmCenter() {
  navigateTo(routeHref('alarms'))
}

function openAutomation(execution?: string) {
  if (!allows('alarms.view')) return
  navigateTo(routeHref('automation', execution ? { execution } : { tab: 'history' }), { returnTo: location.value.href })
}

async function add(kind: Kind) {
  setTool(false)
  const item = addItem(kind)
  await nextTick()
  if (item) canvas.value?.focusItem(item.id)
}

function usePoint(pointId: string) {
  if (selectedItems.value.length === 1 && selected.value.length === 1) return bindPoint(selectedItems.value[0].id, pointId)
  if (selected.value.length) return notify('请选择一个可绑定图元，或拖到画布空白处。', true)
  if (!pointById.value.has(pointId)) return
  const offset = (doc.value.items.length % 5) * 18
  dropPoint(pointId, 920 + offset, 160 + offset)
}

function askReload() {
  if (editor.value && dirty.value) modal.value = 'reload'
  else void reload()
}

function reloadConfirmed() {
  modal.value = ''
  void reload()
}

function publish() {
  if (!allows('drawings.publish')) return
  if (!telemetry.value && doc.value.items.some(item => item.pointId)) return notify('测点列表暂不可用，请稍候再发布。', true)
  if (issues.value.length) modal.value = 'issues'
  else void save(true)
}

function showIssue(id: string) {
  modal.value = ''
  focus(id)
}

async function exitFullscreen() {
  fullscreenAttempt += 1
  if (panel.value && document.fullscreenElement === panel.value) {
    try { await document.exitFullscreen() } catch { return }
  }
  fullscreenMode.value = null
}

async function toggleFullscreen() {
  if (fullscreen.value) return exitFullscreen()
  const target = panel.value
  const twin = route.value === 'twin' && canOpen('twin')
  if (requestingFullscreen || !target || (!drawingPage.value && !screen.value && !twin)) return
  closeDrawer()
  const attempt = ++fullscreenAttempt
  if (document.fullscreenEnabled && target.requestFullscreen) {
    requestingFullscreen = true
    try {
      await target.requestFullscreen()
      if (document.fullscreenElement === target) {
        if (attempt === fullscreenAttempt) fullscreenMode.value = 'native'
        else await document.exitFullscreen()
      }
      return
    } catch { /* A blocked native request still allows the expanded layout. */ }
    finally { requestingFullscreen = false }
  }
  if (attempt === fullscreenAttempt) fullscreenMode.value = 'expanded'
}

function onFullscreenChange() {
  if (fullscreenMode.value === 'native' && document.fullscreenElement !== panel.value) fullscreenMode.value = null
}

async function confirmExample() {
  modal.value = ''
  await useExample()
}

function keydown(event: KeyboardEvent) {
  if ((event.target as HTMLElement | null)?.closest('dialog[open]') || event.defaultPrevented) return
  if (event.key === 'Escape') {
    if (modal.value) modal.value = ''
    else if (drawerOpen.value) closeDrawer(true)
    else if (alarmOpen.value) alarmOpen.value = false
    else if (fullscreen.value || requestingFullscreen) void exitFullscreen()
    else if (preview.value) preview.value = false
    else if (pan.value) setTool(false)
    else select([])
    return
  }
  if (modal.value || readonly.value) return
  const target = event.target as HTMLElement | null
  if (target?.closest('input, select, textarea, [contenteditable="true"]')) return
  const modifier = event.ctrlKey || event.metaKey
  const key = event.key.toLowerCase()
  if (modifier && key === 's') { event.preventDefault(); void save(); return }
  if (modifier && key === 'z') { event.preventDefault(); event.shiftKey ? redo() : undo(); return }
  if (modifier && key === 'y') { event.preventDefault(); redo(); return }
  if (modifier && key === 'd') { event.preventDefault(); duplicate(); return }
  if (event.key === 'Delete' || event.key === 'Backspace') { event.preventDefault(); remove(); return }
  if (modifier || event.altKey) return
  if (key === 'v') setTool(false)
  if (key === 'h') setTool(true)
}

watch(readonly, () => setTool(false))
watch(display, () => {
  closeDrawer()
  if (route.value === 'screen' && (fullscreen.value || requestingFullscreen)) void exitFullscreen()
})
let editorZoomWhileInSettings: number | undefined
const isSettingsRoute = (value: typeof route.value) => value === 'settings' || value === 'notifications'
watch(route, (next, previous) => {
  if (previous === 'editor' && isSettingsRoute(next)) editorZoomWhileInSettings = zoom.value
  closeDrawer()
  alarmOpen.value = false
  modal.value = ''
  setTool(false)
  zoom.value = next === 'editor' && isSettingsRoute(previous) ? (editorZoomWhileInSettings ?? 100) : 100
  if (!isSettingsRoute(next)) editorZoomWhileInSettings = undefined
  if (fullscreen.value || requestingFullscreen) void exitFullscreen()
})
watch([live, loaded, requestedPoint], ([active, ready, point], [, , previousPoint]) => {
  if (active && ready && point) locate(point)
  else if (active && previousPoint) select([])
}, { flush: 'post' })

function disableLeavingPanel(element: Element) {
  if (element instanceof HTMLElement) element.inert = true
}

onMounted(() => {
  media.addEventListener('change', syncDrawerLayout)
  window.addEventListener('huineng-appearance', syncAppearance)
  window.addEventListener('keydown', keydown)
  document.addEventListener('fullscreenchange', onFullscreenChange)
})
onBeforeUnmount(() => {
  media.removeEventListener('change', syncDrawerLayout)
  window.removeEventListener('huineng-appearance', syncAppearance)
  window.removeEventListener('keydown', keydown)
  document.removeEventListener('fullscreenchange', onFullscreenChange)
  if (fullscreen.value || requestingFullscreen) void exitFullscreen()
})
</script>

<template>
  <div ref="panel" class="workbench" :class="{ 'is-live': live, 'is-preview': preview, 'is-example': example, 'is-editor': editor, 'is-monitor-page': !drawingPage, 'is-business': businessPage, 'has-sidebar': navOpen && !drawer, 'is-screen': screen, 'is-display': display, 'is-fullscreen': fullscreen }">
    <iframe v-if="authorizationBridgeEnabled" :key="authorizationBridgeKey" ref="authorizationBridge" :src="authorizationBridgeUrl" title="本机平台授权同步"
      sandbox="allow-scripts allow-same-origin" referrerpolicy="no-referrer" tabindex="-1" aria-hidden="true" hidden @load="requestAuthorization" />
    <header v-show="!fullscreen && !display" class="topbar">
      <div class="identity" :class="{ 'station-identity': isSolarProject || isStorageProject }">
        <div class="brand">
          <span class="brand-titles"><strong :title="projectName">{{ projectName }}</strong><small>{{ platformTitle }}</small></span>
        </div>
        <button ref="navButton" type="button" class="topbar-toggle" :aria-label="navOpen ? '收起导航' : '展开导航'" :title="navOpen ? '收起导航' : '展开导航'" :aria-expanded="navOpen" aria-controls="platform-sidebar" @click="toggleNavigation">
          <X v-if="drawer && navOpen" :size="20" aria-hidden="true" />
          <Menu v-else-if="drawer" :size="20" aria-hidden="true" />
          <PanelLeftClose v-else-if="navOpen" :size="20" aria-hidden="true" />
          <PanelLeftOpen v-else :size="20" aria-hidden="true" />
        </button>
      </div>
      <IndustrialReadings v-if="industrial && route !== 'project-hub' && canReadTelemetry() && points.length"
        :points="points" :interrupted="telemetryClass === 'stale'" :at="telemetry?.timestamp" />
      <div class="site-context">
        <a v-if="canOpen('project-hub') && menuVisible('project-hub') && !platformRouteRestriction('project-hub')" class="project-hub-switch" :href="isEnterpriseHome ? '#/project-hub?view=projects' : '#/project-hub'" :aria-current="route === 'project-hub' && (!isEnterpriseHome || location.query.get('view') === 'projects') ? 'page' : undefined"><Building2 :size="16" aria-hidden="true" />项目中心</a>
        <div v-if="route !== 'project-hub'" class="topbar-site" :title="telemetry?.delivery ? '网关 ' + telemetry.delivery.gatewayId : stationName + ' · ' + acquisitionSource">
          <Building2 :size="18" aria-hidden="true" />
          <span class="site-name">{{ stationName }}</span><span class="site-simulation">{{ acquisitionSource }}</span>
        </div>
        <span v-if="route !== 'project-hub' && canReadTelemetry()" class="topbar-health" :class="telemetryClass" :title="unavailablePoints ? telemetryState + ' · ' + unavailablePoints + ' 个测点失效' : telemetryState" role="status"><i aria-hidden="true" /><span>{{ telemetryState }}</span></span>
        <MessageInbox v-if="route !== 'project-hub' && hasCurrentStationAccess() && allows('alarms.view', 'workorders.view', 'inspections.view')" />
        <div v-if="session?.user" class="session-tools">
          <a :href="routeHref('settings', { tab: 'security' })" :title="session.user.name" aria-label="个人账号">{{ session.user.name }}</a>
          <button type="button" :disabled="signingOut" @click="signOut">退出</button>
        </div>
        <a v-else-if="session?.mode === 'demo'" class="login-entry" href="#/login" :target="dirty ? '_blank' : undefined" rel="noopener">登录</a>
      </div>
    </header>
    <Transition name="navigation-scrim">
      <div v-if="drawer && navOpen" class="navigation-scrim" @click="closeDrawer(true)" />
    </Transition>
    <Transition name="sidebar">
      <PlatformNav v-show="navOpen" :class="{ 'navigation-drawer': drawer }" :inert="!navOpen" :route="route" :current-href="location.href" @navigate="closeDrawer(true)" />
    </Transition>

    <div v-if="!drawingPage" v-motion-page="route" class="platform-content" :inert="drawerActive">
      <main v-if="startupPending" class="route-missing" aria-busy="true" aria-label="正在打开首页" />
      <main v-else-if="!projectRouteEnabled(route)" class="route-missing">
        <h1>没有此页面的访问权限</h1>
        <p>本站未启用此页面。</p>
        <a v-if="defaultStart" class="button outline" :href="routeHref(defaultStart.route)"><ArrowLeft :size="15" />返回{{ defaultStart.label }}</a>
        <a v-else class="button outline" href="#/settings">打开设置</a>
      </main>
      <main v-else-if="!routeAllowed" class="route-missing"><h1>没有此页面的访问权限</h1><p>请从左侧导航打开已授权的页面。</p></main>
      <main v-else-if="siteRestricted" class="route-missing">
        <h1>当前账号没有可访问的站点</h1>
        <p>请联系本站管理员分配站点范围。</p>
        <a v-if="route === 'power-quality'" class="button outline" href="#/power-quality">返回样例回放</a>
        <a v-else-if="canOpen('sites')" class="button outline" href="#/sites">查看站点总览</a>
        <a v-else class="button outline" href="#/account">查看个人账号</a>
      </main>
      <main v-else-if="routeRestriction" class="route-missing">
        <h1>{{ routeRestriction.checking ? '正在检查平台授权' : routeRestriction.module.label + '暂不可用' }}</h1>
        <p v-if="routeRestriction.checking" role="status">正在读取本站的模块授权。</p>
        <template v-else>
          <p>{{ routeRestriction.reason }}</p>
          <a class="button outline" href="#/platform-authorization">查看平台授权</a>
        </template>
      </main>
      <EnterpriseOverview v-else-if="isEnterpriseHome && route === 'project-hub' && location.query.get('view') !== 'projects'" />
      <ProjectHub v-else-if="route === 'project-hub'" />
      <RenewableDisplay v-else-if="screen && (isSolarProject || isStorageProject)" :display="display" :fullscreen="fullscreen" @toggle-fullscreen="toggleFullscreen">
        <SolarMonitoringPage v-if="isSolarProject" display />
        <StoragePage v-else :analysis="false" display />
      </RenewableDisplay>
      <Overview v-else-if="overviewPage" :delivery="telemetry?.delivery" :points="points" :timestamp="telemetry?.timestamp" :telemetry-error="telemetryError" :screen="screen" :display="display" :screen-return="screenReturn" :fullscreen="fullscreen" @refresh="refreshTelemetry" @toggle-fullscreen="toggleFullscreen" />
      <SolarMonitoringPage v-else-if="route === 'solar-monitoring'" />
      <SolarAnalysisPage v-else-if="route === 'solar-analysis'" />
      <StoragePage v-else-if="route === 'storage' || route === 'storage-analysis'" :key="route" :analysis="route === 'storage-analysis'" />
      <MicrogridPage v-else-if="route === 'microgrid' || route === 'microgrid-analysis'" :key="route" :analysis="route === 'microgrid-analysis'" />
      <CarbonAnalysisPage v-else-if="route === 'carbon-analysis'" />
      <DemandAnalysisPage v-else-if="route === 'load-analysis' && location.query.get('tab') === 'demand'" :points="points" :timestamp="telemetry?.timestamp" :telemetry-error="telemetryError" />
      <OperationsHandoverPage v-else-if="route === 'defects' || route === 'shift-handover' || route === 'workload'" :key="route" :mode="route" />
      <SparePartsPage v-else-if="route === 'spare-parts'" />
      <DeviceTopologyPage v-else-if="route === 'device-topology'" :points="points" />
      <StationMonitoringPage v-else-if="route === 'station-monitoring'" />
      <MeteringPage v-else-if="route === 'metering'" />
      <AccountAccess v-else-if="route === 'account-setup'" mode="setup" />
      <AccountAccess v-else-if="route === 'account'" mode="password" />
      <AccountsPage v-else-if="route === 'accounts'" />
      <PermissionGroupsPage v-else-if="route === 'permission-groups'" />
      <OrganizationPage v-else-if="route === 'organization'" />
      <AuditRecordsPage v-else-if="route === 'audit-records'" />
      <PlatformAuthorizationPage v-else-if="route === 'platform-authorization'" @refresh="retryAuthorization" />
      <SettingsPage v-else-if="route === 'settings' || route === 'notifications'" :legacy-notifications="route === 'notifications'" :telemetry="telemetry" :telemetry-error="telemetryError" />
      <TwinPage v-else-if="route === 'twin'" :points="points" :telemetry="telemetry" :telemetry-error="telemetryError" :fullscreen="fullscreen" @toggle-fullscreen="toggleFullscreen" />
      <MyDashboardPage v-else-if="route === 'my-dashboard'" :points="points" :timestamp="telemetry?.timestamp" :telemetry-error="telemetryError" :samples="dashboardSamples" />
      <ModelLibraryPage v-else-if="route === 'model-library'" :points="points" :telemetry="telemetry" :telemetry-error="telemetryError" />
      <ProductModelsPage v-else-if="route === 'product-models'" />
      <DevicePage v-else-if="route === 'device'" :source="telemetry?.source" :points="points" :timestamp="telemetry?.timestamp" :telemetry-error="telemetryError" :delivery="telemetry?.delivery" />
      <component v-else-if="viewPage" :is="viewPage" v-bind="route === 'devices' || route === 'automation' ? { delivery: telemetry?.delivery, source: telemetry?.source } : {}" :points="points" :timestamp="telemetry?.timestamp" :telemetry-error="telemetryError" />
      <PointsPage v-else-if="pointsPage" :delivery="telemetry?.delivery" :source="telemetry?.source" :pushed="!!telemetry?.delivery" :points="points" :timestamp="telemetry?.timestamp" :telemetry-error="telemetryError" :doc="loaded ? doc : undefined" />
      <main v-else class="route-missing">
        <h1>找不到页面</h1>
        <p>此链接指向的页面不存在，请从左侧导航选择页面。</p>
        <a class="button outline" href="#/overview"><ArrowLeft :size="15" />返回总览</a>
      </main>
    </div>
    <div v-else class="drawing-shell" :inert="drawerActive">
      <div class="toolbar" role="toolbar" aria-label="画布工具">
        <div v-if="!readonly" class="tool-groups">
          <div class="tool-group">
            <button type="button" class="icon-button" title="选择（V）" aria-label="选择" :aria-pressed="!pan" @click="setTool(false)"><MousePointer2 :size="17" /></button>
            <button type="button" class="icon-button" title="平移（H）" aria-label="平移" :aria-pressed="pan" @click="setTool(true)"><Hand :size="17" /></button>
          </div>
          <div class="tool-group">
            <button type="button" class="icon-button" title="撤销（Ctrl+Z）" aria-label="撤销" :disabled="locked || !past.length" @click="undo"><Undo2 :size="17" /></button>
            <button type="button" class="icon-button" title="重做（Ctrl+Shift+Z）" aria-label="重做" :disabled="locked || !future.length" @click="redo"><Redo2 :size="17" /></button>
          </div>
          <div class="tool-group">
            <button type="button" class="icon-button" title="复制（Ctrl+D）" aria-label="复制" :disabled="locked || !selectedItems.length" @click="duplicate"><Copy :size="16" /></button>
            <button type="button" class="icon-button" title="删除（Delete）" aria-label="删除" :disabled="locked || !selected.length" @click="remove"><Trash2 :size="16" /></button>
          </div>
          <div class="tool-group">
            <button type="button" class="icon-button" title="沿垂直中心线对齐" aria-label="沿垂直中心线对齐" :disabled="locked || selectedItems.length < 2" @click="align('x')"><AlignCenterVertical :size="17" /></button>
            <button type="button" class="icon-button" title="沿水平中心线对齐" aria-label="沿水平中心线对齐" :disabled="locked || selectedItems.length < 2" @click="align('y')"><AlignCenterHorizontal :size="17" /></button>
          </div>
          <div class="tool-group reload-tool"><button type="button" class="icon-button" title="重新加载草稿" aria-label="重新加载草稿" :disabled="Boolean(busy)" @click="askReload"><RefreshCw :size="15" /></button></div>
        </div>
        <div v-else-if="!live" class="tool-groups readonly-tools">
          <button type="button" class="icon-button" title="选择" aria-label="选择" :aria-pressed="!pan" @click="setTool(false)"><MousePointer2 :size="17" /></button>
          <button type="button" class="icon-button" title="平移" aria-label="平移" :aria-pressed="pan" @click="setTool(true)"><Hand :size="17" /></button>
          <span>{{ example ? '示例图纸' : '草稿预览' }}</span>
        </div>

        <div v-else class="monitor-title"><Network :size="17" /><h1>{{ doc.name }}</h1><span v-if="version" class="version-pill">运行版 V{{ version }}</span></div>

        <div class="tool-groups right-tools">
          <button v-if="live && switchControls.available.value.size" type="button" class="button outline diagram-switches"
            aria-label="仿真开关" title="仿真开关" aria-haspopup="dialog" @click="switchControls.list()">
            <ToggleRight :size="16" /><span>仿真开关</span>
          </button>
          <a v-if="live && pointsReturn" class="button outline point-return" aria-label="返回实时测点" title="返回实时测点" :href="pointsReturn" @click="followReturn($event, pointsReturn)"><ArrowLeft :size="15" /><span>返回实时测点</span></a>
          <div class="tool-group zoom-tools" aria-label="缩放">
            <button type="button" class="icon-button" title="缩小" aria-label="缩小" @click="canvas?.zoomOut()"><Minus :size="17" /></button>
            <button type="button" class="zoom-number" title="恢复适配视图" aria-label="恢复适配视图" @click="canvas?.fit()">{{ zoom }}%</button>
            <button type="button" class="icon-button" title="放大" aria-label="放大" @click="canvas?.zoomIn()"><Plus :size="17" /></button>
          </div>
          <button type="button" class="icon-button fit-tool" title="适配画布" aria-label="适配画布" @click="canvas?.fit()"><Focus :size="16" /></button>
          <div v-if="editor || example" class="design-actions">
            <button v-if="example && allows('drawings.edit')" type="button" class="button primary" :disabled="!loaded || Boolean(busy)" @click="modal = 'example'"><PencilRuler :size="16" />用示例编辑</button>
            <button v-else-if="preview" type="button" class="button outline" @click="preview = false"><ArrowLeft :size="15" />返回编辑</button>
            <template v-else-if="editor">
              <span class="draft-state" :class="{ error: saveError, dirty }" role="status"><i></i>{{ saveState }}</span>
              <button v-if="allows('drawings.edit')" type="button" class="button outline" title="保存草稿（Ctrl+S）" :disabled="Boolean(busy) || !loaded" @click="save()"><Save :size="16" />保存</button>
              <button type="button" class="button outline" :disabled="!loaded || Boolean(busy)" @click="preview = true"><Eye :size="16" />预览</button>
              <button v-if="allows('drawings.publish')" type="button" class="button primary" :disabled="Boolean(busy) || !loaded" @click="publish"><Send :size="15" />发布</button>
            </template>
          </div>
          <button type="button" class="button outline drawing-fullscreen" :class="{ 'monitor-fullscreen': live }" :aria-label="fullscreen ? '退出全屏' : '全屏'" :title="fullscreen ? '退出全屏（Esc）' : '全屏'" @click="toggleFullscreen">
            <Minimize v-if="fullscreen" :size="16" aria-hidden="true" /><Maximize v-else :size="16" aria-hidden="true" /><span>{{ fullscreen ? '退出全屏' : '全屏' }}</span>
          </button>
        </div>
      </div>

      <main class="work-area" :class="{ 'without-library': readonly, 'without-inspector': !showInspector }">
        <AssetPanel v-if="!readonly" :doc="doc" :points="points" :selected="selected" :disabled="locked" @add="add" @focus="focus" @point="usePoint" />

        <section class="diagram-panel" aria-label="图纸画布">
          <div v-if="!live" class="diagram-head">
            <div><SquareDashedMousePointer :size="15" :stroke-width="1.75" /><h1>{{ doc.name }}</h1></div>
            <span>{{ example ? '示例预览' : preview ? '预览' : '编辑视图' }} <span v-if="version" class="diagram-version">V{{ version }}</span></span>
          </div>
          <div class="canvas-host">
            <Canvas :key="route" ref="canvas" :doc="doc" :points="points" :selected="selected" :readonly="locked" @select="select" @change="apply" @zoom="zoom = $event" @drop-item="addItem" @drop-point="dropPoint" />
            <div v-if="!loaded" class="canvas-overlay"><div><CircleAlert v-if="loadError" :size="21" /><RefreshCw v-else class="spin" :size="19" /><p>{{ loadError || '正在载入图纸…' }}</p><button v-if="loadError" type="button" class="button outline" @click="reload">重新加载</button></div></div>
            <div v-else-if="loadError || (!readonly && saveError)" class="canvas-banner" role="alert"><CircleAlert :size="16" /><span>{{ loadError || saveError }}</span><button v-if="loadError || conflict" type="button" @click="askReload">重新加载</button><button v-else type="button" @click="failedPublish ? publish() : save()">{{ failedPublish ? '重试发布' : '重试保存' }}</button></div>
          </div>
        </section>

        <Inspector v-if="showInspector" :dismissible="live" :doc="doc" :points="points" :selected="selected" :items="selectedItems" :readonly="readonly" :locked="locked" :timestamp="telemetry?.timestamp" @update="updateItem" @bind="bindPoint" @locate="locate" @dismiss="select([])" />
      </main>

      <footer class="statusbar">
        <div class="status-left">
          <span class="simulation"><Activity :size="14" />{{ acquisitionSource }}</span>
          <span class="status-divider"></span>
          <span class="data-health" :class="telemetryClass"><i class="quality-dot" :class="telemetryClass" />{{ telemetryState }}</span>
          <div v-if="editor && allows('drawings.edit') && telemetry?.delivery?.mode !== 'ingest'" class="scenario-chooser" aria-label="仿真情景">
            <button v-for="scenario in scenarios" :key="scenario.id" type="button" :aria-pressed="telemetry?.scenario === scenario.id" :disabled="scenarioPending" @click="setScenario(scenario.id)">{{ scenario.name }}</button>
          </div>
        </div>
        <div class="status-right">
          <span v-if="!readonly && revision" class="draft-revision">草稿 r{{ revision }} <span v-if="revision !== publishedRevision">· 待发布</span></span>
          <span v-if="!editor" class="runtime-time">更新于 <strong>{{ formatTime(telemetry?.timestamp) }}</strong></span>
          <button v-if="allows('alarms.view')" type="button" class="alarm-toggle" :class="{ hasAlarms: alarms.length }" :aria-expanded="alarmOpen" @click="alarmOpen = !alarmOpen"><Bell :size="14" />告警 <strong>{{ alarms.length }}</strong></button>
        </div>
        <Transition name="alarm-popover" @before-leave="disableLeavingPanel">
          <div v-if="alarmOpen" class="alarm-popover" aria-label="实时告警">
            <div class="alarm-header"><strong>实时告警</strong><button type="button" class="icon-button" title="关闭告警" aria-label="关闭告警" @click="alarmOpen = false"><X :size="15" /></button></div>
            <p v-if="!alarms.length" class="empty-panel">{{ telemetryError || telemetry?.scenario === 'offline' ? '数据失效，暂无法判断告警。' : '当前无越限告警' }}</p>
            <button v-for="point in alarms" :key="point.id" class="alarm-row" type="button" @click="locate(point.id)"><CircleAlert :size="16" /><span><strong>{{ point.device }} · {{ point.name }}</strong><small>{{ formatValue(point) }} · 越限</small></span><ChevronRight :size="15" /></button>
          </div>
        </Transition>
      </footer>
    </div>

    <SimulationSwitchHost :route="route" :diagram-switches="diagramSwitches" :enabled="routeAllowed && !routeRestriction && !siteRestricted"
      :points="points" :telemetry="telemetry" :telemetry-error="telemetryError" @refresh="refreshTelemetry" />
    <EventNotices :updates="popupUpdates" :duration="popupPreferences.duration" :position="popupPreferences.position" :inert="drawerActive || Boolean(modal)" @open-alarm="openNotifiedAlarm" @open-alarms="openAlarmCenter" @open-automation="openAutomation" />

    <Transition name="toast"><div v-if="feedback" class="toast" :class="{ error: feedback.error }" :role="feedback.error ? 'alert' : 'status'"><CircleAlert v-if="feedback.error" :size="17" /><Check v-else :size="17" /><span>{{ feedback.text }}</span></div></Transition>

    <Transition name="panel-dialog" @before-leave="disableLeavingPanel">
      <div v-if="modal" class="dialog-backdrop" @click.self="modal = ''">
        <section class="dialog" role="dialog" aria-modal="true" aria-labelledby="dialog-title">
          <div class="dialog-title"><CircleAlert :size="20" /><h2 id="dialog-title">{{ modal === 'issues' ? '发布前检查测点绑定' : modal === 'example' ? '用示例开始编辑？' : '重新加载草稿？' }}</h2><button type="button" class="icon-button" title="关闭" aria-label="关闭" @click="modal = ''"><X :size="17" /></button></div>
          <template v-if="modal === 'issues'"><p>还有 {{ issues.length }} 个图元需要处理。选择一项可在画布中定位。</p><div class="issue-list"><button v-for="issue in issues" :key="issue.id" type="button" @click="showIssue(issue.id)"><strong>{{ issue.label }}</strong><small>{{ issue.reason }}</small><ChevronRight :size="15" /></button></div></template>
          <p v-else-if="modal === 'example'">示例将替换当前编辑区，可以撤销。草稿和运行版仅在手动保存或发布后更新。</p>
          <p v-else>重新加载会用服务端草稿替换当前画面，当前未保存的修改将丢失。</p>
          <div class="dialog-actions"><button type="button" class="button outline" @click="modal = ''">{{ modal === 'issues' ? '关闭' : modal === 'example' ? '取消' : '继续编辑' }}</button><button v-if="modal === 'reload'" type="button" class="button primary" @click="reloadConfirmed">重新加载</button><button v-if="modal === 'example'" type="button" class="button primary" @click="confirmExample">载入示例</button></div>
        </section>
      </div>
    </Transition>
  </div>
</template>

<style scoped>
.station-identity { flex: 0 1 auto; max-width: min(38vw, 380px); gap: 12px; }
@media (max-width: 840px) {
  .station-identity { max-width: none; gap: 8px; }
  .station-identity + .site-context .topbar-site { display: none; }
}
.project-hub-switch { display:inline-flex;flex:none;align-items:center;gap:6px;border:1px solid var(--theme-accent-border);color:var(--theme-link);font-size:14px;font-weight:600;min-height:32px;padding:0 10px;text-decoration:none;border-radius:var(--business-control-radius,3px) }
.project-hub-switch:hover,.project-hub-switch[aria-current]{background:var(--theme-accent-soft)}
@media(max-width:840px) { .project-hub-switch {padding-inline:6px;font-size:12px}.site-context:has(.project-hub-switch) .topbar-site{display:none} }
@media(max-width:550px){.project-hub-switch{display:none}}
.session-tools { display: flex; align-items: center; gap: 8px; min-width: 0; }
.login-entry { flex: none; padding: 8px 4px; white-space: nowrap; color: var(--theme-topbar-text); text-decoration: none; }
.login-entry:hover, .login-entry:focus-visible { color: var(--theme-accent); text-decoration: underline; }
.session-tools a { max-width: 112px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.session-tools button { min-height: 30px; padding-inline: 8px; border: 1px solid var(--theme-topbar-border); border-radius: var(--shape-component-radius, 6px); background: transparent; color: var(--theme-topbar-text); white-space: nowrap; }
.session-tools button:hover { background: var(--theme-topbar-hover); }
@media (min-width: 761px) and (max-width: 960px) {
  .site-context:has(.session-tools) { gap: 10px; }
  .session-tools a { max-width: 80px; }
}
@media (max-width: 560px) {
  .site-context:has(.session-tools) .topbar-site { display: none; }
  .diagram-switches span { display:none }
  .session-tools a { max-width: clamp(56px, 100vw - 280px, 72px); display: block; line-height: 36px; }
  .session-tools button { min-height: 36px; }
}
</style>


