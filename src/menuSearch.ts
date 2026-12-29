import { routeHref, type PageRoute } from './navigation'
import { allows, canOpen, canReadTelemetry } from './permissions'
import { platformRouteRestriction } from './platformAuthorization'
import { hasCurrentStationAccess } from './siteScope'
import { menuVisible } from './menuPreferences'
import { onScopeDispose, ref } from 'vue'

// The displayed language is independent of route IDs and saved menu names.
export function useMenuTerms() {
  const api = (window as Window & { HNI18n?: { t(value: string): string; getLanguage(): string } }).HNI18n
  const language = ref(api?.getLanguage())
  const update = () => { language.value = api?.getLanguage() }
  window.addEventListener('hn-language-change', update)
  onScopeDispose(() => window.removeEventListener('hn-language-change', update))
  return (...values: string[]) => {
    const terms = values.join(' ')
    return language.value && language.value !== 'zh-CN' && api
      ? terms + ' ' + values.map(value => api.t(value)).join(' ') : terms
  }
}

type Target = [PageRoute, string, string, string, string?]
// Subviews are searchable without duplicating them in the persistent sidebar.
const targets: Target[] = [
  ['project-hub', 'view', 'projects', '项目中心', '子站 组合 独立站'],
  ['energy', 'view', 'shifts', '班组能耗', '排班 交班'],
  ['energy', 'view', 'benchmark', '能效对标', '用能强度'],
  ['energy', 'view', 'deviation', '偏差分析', '能耗'],
  ['energy', 'view', 'diagnosis', '用能诊断', '历史诊断 诊断配置'],
  ['carbon-analysis', 'tab', 'review', '碳排核查', '排放源 整改'],
  ['carbon-analysis', 'tab', 'projects', '减碳考核', '减碳项目 目标'],
  ['carbon-analysis', 'tab', 'reports', '碳排报表', 'PDF'],
  ['solar-analysis', 'view', 'performance', '光伏发电绩效', '辐照 太阳辐射'],
  ['solar-analysis', 'view', 'scheme', '光伏方案测算'],
  ['solar-analysis', 'view', 'revenue', '光伏收益报表', 'PDF'],
  ['storage', 'tab', 'health', '电池与变流器', '储能'],
  ['storage-analysis', 'tab', 'returns', '储能峰谷收益', 'PDF'],
  ['storage-analysis', 'tab', 'cycles', '储能循环分析'],
  ['microgrid-analysis', 'tab', 'report', '微网分析报告', 'PDF'],
  ['reports', 'view', 'calendar', '日月报表', '历史报表 日报 月报 PDF'],
  ['reports', 'view', 'custom', '自定义报表', 'PDF 报表模板'],
  ['alarms', 'view', 'statistics', '告警统计'],
  ['alarms', 'view', 'replay', '事故追忆'],
  ['alarms', 'view', 'faults', '故障分析'],
  ['settings', 'tab', 'mobile', '移动端', '安卓 Android App 手机 平板 二维码 站点码 扫码绑定 接入地址'],
  ['settings', 'tab', 'operation-security', '操作验证', '分合闸 操作密码 短信验证 二次验证'],
  ['settings', 'tab', 'appearance', '外观设置', '主题 首页'],
  ['settings', 'tab', 'alerts', '告警提醒', '弹窗 停留时间 提示音'],
  ['settings', 'tab', 'delivery', '站外通知', '邮件 短信 钉钉 企业微信'],
  ['settings', 'tab', 'station-notifications', '子站告警策略', '站级 下发 通知方式'],
  ['settings', 'tab', 'reports', '报表管理', 'PDF 归档 抬头'],
  ['settings', 'tab', 'station', '站点档案', '变量列表 站点管理 监控设备'],
  ['settings', 'tab', 'commissioning', '接入调试', 'MQTT 通道管理 点表 报文'],
  ['settings', 'tab', 'checks', '配置检查', '智能检查'],
]

export function menuMatches(needle: string, termsFor: (...names: string[]) => string) {
  if (!needle) return []
  const range = termsFor('数值区间统计', '套餐配置').toLowerCase().includes(needle) && canOpen('data-query') && menuVisible('data-query') && !platformRouteRestriction('data-query')
    ? [{ href: routeHref('data-query', { tab: 'statistics', group: 'range' }), label: '数值区间统计' }] : []
  return range.concat(targets.flatMap(([route, key, value, label, terms]) => {
    if (!termsFor(label, terms || '').toLowerCase().includes(needle)) return []
    if (!canOpen(route) || (route !== 'settings' && !menuVisible(route)) || platformRouteRestriction(route)) return []
    if (route === 'settings') {
      if (['station', 'commissioning', 'checks'].includes(value) && (!canOpen('points') || platformRouteRestriction('points'))) return []
      if (value === 'mobile' && !canReadTelemetry()) return []
      if (value === 'operation-security' && !(hasCurrentStationAccess() && allows('devices.view', 'notifications.manage'))) return []
      if (['delivery', 'station-notifications'].includes(value) && !allows('notifications.manage')) return []
      if (value === 'station-notifications' && (!canOpen('project-hub') || platformRouteRestriction('project-hub') || !allows('alarms.view'))) return []
    }
    return [{ href: routeHref(route, { [key]: value }), label }]
  }))
}
