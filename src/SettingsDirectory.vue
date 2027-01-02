<script setup lang="ts">
import SearchHit from './SearchHit.vue'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { Activity, BatteryCharging, Bell, Braces, Building2, ClipboardCheck, FileText, KeyRound, List, Monitor, Palette, Radio, Router, ScanLine, Search, Send, Server, ShieldCheck, Smartphone, Sun, X, Zap } from 'lucide-vue-next'
import { followLink, isPlainClick } from './navigation'
import { revealInList } from './revealInList'
import { useMenuTerms } from './menuSearch'
type Link = { id: string; label: string; href: string }
const props = defineProps<{ links: Link[]; active: string }>()
const directory: Record<string,[string, typeof Palette, string]> = {
  appearance: ['个人偏好', Palette, '外观 界面风格 主题 工业风 工业UI industrial 电气V1 electric-v1 电气V2 电气 V2 electric-v2 澄境 clarity 直角 圆角 无框 毛玻璃 颜色 动效 深色 浅色 启动 首页'],
  menu: ['个人偏好', List, '菜单 显示 隐藏 目录 导航'],
  mobile: ['站点维护', Smartphone, '安卓 Android App 手机 平板 二维码 站点码 扫码 接入 地址 绑定 版本'],
  'operation-security': ['个人偏好', ShieldCheck, '操作 二次验证 密码 短信 手机号 模板 同步 分合闸 开关'],
  patrol: ['监测业务', Monitor, '企业 总览 巡视 轮播 子站 刷新 趋势 异常 跟踪'],
  monitoring: ['监测业务', Activity, '实时 测点 置顶 排序 设备 目录 关注 异常 优先 越限 失效'],
  distribution: ['监测业务', Zap, '配电 回路 进出线 高压 低压 分时 电费 负荷 用能 总览 曲线 时长'],
  solar: ['监测业务', Sun, '光伏 发电 逆变器 收益 单价 日照 辐射 电价 性能比 装机 容量'],
  storage: ['监测业务', BatteryCharging, '储能 电池 soc 循环 充放电 效率 费率 收益 容量'],
  alerts: ['告警与报表', Bell, '本机 告警 消息 提醒 弹窗 停留 时间 声音 提示音 恢复 持续'],
  delivery: ['告警与报表', Send, '站外 通知 邮件 邮箱 微信 短信 钉钉 订阅 手机'],
  'station-notifications': ['告警与报表', Radio, '站点 通道 告警 策略 下发 级别 批量 恢复'],
  reports: ['告警与报表', FileText, '报表 日报 定时 计划 归档 签名 打印 抬头 PDF'],
  runtime: ['站点维护', Server, '后台 服务 数据库 SQLite API 监控 连接 网关 采集 健康 诊断 日志 记录 历史 异常 恢复'],
  edge: ['站点维护', Router, '网关 断网 离线 缓存 队列 补传 上报 恢复 联网 逐点 核对 签收 读数 实写 重复 过期 缺口'],
  'point-table': ['站点维护', List, '模型 点表 版本 发布 回退 偏移 倍率 测点 校准'],
  api: ['站点维护', Braces, 'API 接口 调用 试调 调试 请求 响应 参数 查询 GET JSON'],
  station: ['站点维护', Building2, '站点 档案 网关 设备 位置 地图 采集 接入'],
  commissioning: ['站点维护', ScanLine, '接入 调试 网关 协议 测点 数据 诊断'],
  checks: ['站点维护', ClipboardCheck, '配置 检查 验收 质量'],
  security: ['站点维护', KeyRound, '账号 安全 个人 修改密码 登录设备 登录会话 注销'],
}
const search = ref('')
const termsFor = useMenuTerms()
const nav = ref<HTMLElement>()
const filtered = computed(() => {
  const terms = search.value.trim().toLowerCase().split(/\s+/)
  const groups = new Map<string, Link[]>()
  for (const item of props.links) {
    const [group, , words] = directory[item.id]
    const target = termsFor(group, item.label, words).toLowerCase().replaceAll(' ', '')
    if (!terms.every(term => target.includes(term))) continue
    const entries = groups.get(group) ?? []
    entries.push(item)
    groups.set(group, entries)
  }
  return [...groups.entries()]
})
const locate = () => revealInList(nav.value, 'a[aria-current]')
let previous: { top: number; left: number } | undefined
watch(() => !!search.value, filtering => {
  const box = nav.value
  if (!box) return
  if (filtering) previous = { top: box.scrollTop, left: box.scrollLeft }
  else if (previous) {
    const position = previous
    previous = undefined
    void nextTick(() => box.scrollTo(position))
  }
})

function open(event: MouseEvent, item: Link) {
  if (!isPlainClick(event)) return
  if (search.value && item.id === props.active) {
    previous = undefined
    search.value = ''
    void nextTick(locate)
  }
  followLink(event, item.href)
}

// Telemetry rebuilds the links even when membership is unchanged. Wait for
// the actual route selection (including an initially unavailable deep link).
watch(() => props.links.some(link => link.id === props.active) ? props.active : null, active => {
  if (!active) return
  previous = undefined
  search.value = ''
  void nextTick(locate)
})
const compact = window.matchMedia('(max-width: 1150px)')
onMounted(() => {
  locate()
  compact.addEventListener('change', locate)
})
onBeforeUnmount(() => compact.removeEventListener('change', locate))
</script>

<template>
  <nav class="settings-sections business-surface" aria-label="设置分区">
    <div class="find"><Search :size="15"/>
      <input type="search" placeholder="搜索设置" aria-label="搜索设置" v-model="search" @keydown.esc="search=''"
        @keydown.enter.prevent="nav?.querySelector('a')?.click()" />
      <button v-if="search" type="button" aria-label="清除搜索" @click="search=''"><X :size="14"/></button>
    </div>
    <div ref="nav" class="sections">
      <div v-for="[group, items] in filtered" :key="group" class="settings-group">
        <strong>{{ group }}</strong>
        <a v-for="item in items" :key="item.id" :href="item.href" :aria-current="active === item.id ? 'page' : undefined"
          @click="open($event,item)"><component :is="directory[item.id][1]" :size="16"/><span><SearchHit :text="item.label" :query="search" /></span></a>
      </div>
      <p v-if="!filtered.length" role="status">未找到匹配设置</p>
    </div>
  </nav>
</template>
<style scoped>
.settings-sections { display:flex; flex-direction:column; min-width:0; position:sticky; top:0; max-height:calc(100dvh - 140px); overflow:hidden; font-size:14px; color:var(--theme-text) }
.find { display:flex; align-items:center; gap:6px; margin:9px 10px 5px; padding:0 8px; border:1px solid var(--theme-border); color:var(--theme-text-muted); background:var(--theme-row); border-radius:var(--business-control-radius); min-height:34px }
.find:focus-within { border-color:var(--theme-link) }
.find input,.find button { min-width:0; font:inherit; color:var(--theme-text); outline:0; border:0; padding:0; background:transparent }
.find input { width:100%; font-size:13px }
.find input::-webkit-search-cancel-button { display:none }
.find button { display:grid; place-items:center; height:28px; cursor:pointer }
.find button:focus-visible { outline:1px solid var(--theme-link) }
.sections { overflow:auto; padding:0 0 8px; scrollbar-gutter:stable }
.settings-group { margin:0 8px 3px }
.settings-group + .settings-group { border-top:1px solid var(--business-rule); margin-top:6px }
.settings-group strong,.sections p { display:block; font-size:12px; font-weight:500; color:var(--theme-text-muted); padding:9px 10px 5px; margin:0 }
.settings-group a { padding:0 10px; display:flex; align-items:center; min-height:36px; gap:9px; text-decoration:none; white-space:nowrap; color:inherit; border-radius:var(--business-control-radius); margin-block:2px }
.settings-group a svg { color:var(--theme-text-muted); stroke-width:1.7 }
.settings-group a:hover { background:var(--theme-row) }
.settings-group a[aria-current] { background:var(--theme-accent-soft); color:var(--theme-link); box-shadow:inset 3px 0 var(--theme-link); font-weight:650 }
.settings-group a[aria-current] svg { color:inherit }
@media(max-width:1150px) {
  .settings-sections { position:static; max-height:none; min-height:max-content; display:grid; grid-template-columns:minmax(130px,168px) minmax(0,1fr); align-items:center }
  .sections,.settings-group { padding:0; margin:0; display:flex; align-items:center; scrollbar-gutter:auto }
  .find { margin:6px }
  .settings-group + .settings-group { border:0; border-left:1px solid var(--business-rule); margin:0 4px }
  .settings-group strong,.settings-group a svg { display:none }
  .settings-group a { min-height:34px; margin:3px 2px }
  .settings-group a[aria-current] { box-shadow:inset 0 -2px var(--theme-link) }
}
@media(max-width:680px) {
  .settings-sections { display:block }
  .sections { padding:0 4px }
  .find { min-height:40px; margin:8px 8px 0 }
  .find input { height:38px }
  .find button { width:40px; height:38px }
  .settings-group a { min-height:40px; margin:0 2px }
}
</style>
