<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { ArrowUpRight, Check, Copy, MonitorPlay, RefreshCw, RotateCcw, Layers3 } from 'lucide-vue-next'
import { customerRequest } from './customerAccess'
import { activeScenes, availableScenes, compositionHref, includesRoute, isComposed, sceneNames, type SceneId } from './projectScenes'
import { project } from './projectProfile'
import { canOpen } from './permissions'
import { isMenuRoute } from './platformMenu'
import type { PageRoute } from './navigation'
import './business-page.css'

type Site = { id: string; name: string; profile: Exclude<SceneId, 'microgrid'>; status: 'online'|'offline'|'unknown'|'protected'; port: number; release?: string }
const content = {
  distribution: { image:'room-power', lead:'配电房三维巡视', tags:['柜体电参','一次接线','电能质量'], target:'live' },
  solar: { image:'pv-field', lead:'光伏发电运营', tags:['辐照与出力','逆变效率','发电收益'], target:'solar-monitoring' },
  storage: { image:'battery-park', lead:'储能充放电运营', tags:['电池健康','运行计划','峰谷收益'], target:'storage' },
  microgrid: { image:'campus', lead:'微电网能量管理', tags:['源网荷储','功率平衡','能碳分析'], target:'microgrid' },
} as const
const statusNames = { online:'运行中', offline:'离线', protected:'需登录', unknown:'状态未知' }
const sites = ref<Site[]>([])
const error = ref(false)
const busy = ref(false)
const updated = ref('')
const selected = ref<SceneId[]>([...activeScenes])
const feedback = ref('')
const options = availableScenes.filter(id => isMenuRoute(content[id].target) && canOpen(content[id].target))
const pages = computed(() => project.modules.filter(route => includesRoute(route,selected.value) && canOpen(route as PageRoute)))
const combined = computed(() => compositionHref(selected.value))
const active = computed(() => activeScenes.map(id => sceneNames[id]).join(' / '))
const focus = computed(() => options.filter(item => selected.value.includes(item)))
const sameHost = ['localhost','127.0.0.1'].includes(location.hostname)
const url = (site: Site) => sameHost && Number.isInteger(site.port) && site.port > 0 && site.port < 65536 ? 'http://' + location.hostname + ':' + site.port + '/' : ''
let tick: number | undefined
async function refresh() {
  if (busy.value || document.hidden) return
  busy.value = true
  try {
    const result = await customerRequest<{sites:Site[]}>('/api/project-directory', {signal:AbortSignal.timeout(6500)})
    sites.value = result.sites.filter(site => Object.hasOwn(content,site.profile))
    updated.value = new Date().toLocaleTimeString('zh-CN',{hour12:false})
    error.value = false
  } catch { error.value = true }
  finally { busy.value = false }
}
onMounted(() => { void refresh(); tick=window.setInterval(refresh,20000); document.addEventListener('visibilitychange',refresh) })
onUnmounted(() => { window.clearInterval(tick); document.removeEventListener('visibilitychange',refresh) })
function toggle(id: SceneId) {
  selected.value = selected.value.includes(id) ? selected.value.filter(i => i !== id) : [...selected.value,id]
  feedback.value = ''
}
async function copy() {
  try { await navigator.clipboard.writeText(combined.value);feedback.value = '已复制组合地址' }
  catch { feedback.value = combined.value }
}
</script>
<template>
  <main class="business-page project-hub">
    <header class="hub-heading">
      <div><h1>项目中心</h1><span>企业综合站</span></div>
      <div><span v-if="updated">状态更新于 {{ updated }}</span><button :disabled="busy" @click="refresh"><RefreshCw :size="14" />刷新</button></div>
    </header>
    <div class="hub-top"><h2>下属项目</h2><span v-if="sites.length">{{ sites.length }} 个独立站点</span></div>
    <div v-if="error" class="hub-empty" role="status">站点目录暂时无法读取，请稍后刷新。</div>
    <section v-else-if="sites.length" class="hub-grid" aria-label="下属项目">
      <article class="business-surface" v-for="site in sites" :key="site.id">
        <div class="hub-name"><h3>{{ site.name }}</h3><span :data-status="site.status"><i />{{ statusNames[site.status] }}</span></div>
        <div class="hub-illustration"><img :src="'/twin-preview/' + content[site.profile].image + '.webp'" alt="" /></div>
        <div class="hub-facts"><strong>{{ content[site.profile].lead }}</strong><small v-if="site.release">v{{ site.release }}</small></div>
        <p>{{ content[site.profile].tags.join('　·　') }}</p>
        <div v-if="url(site)" class="hub-actions">
          <a :href="url(site)" target="_blank" rel="noopener noreferrer" class="primary">进入子平台<ArrowUpRight :size="16"/></a>
          <a :href="url(site)+'#/display'" target="_blank" rel="noopener noreferrer"><MonitorPlay :size="16"/>值守屏</a>
        </div>
        <p v-else>待配置访问地址</p>
      </article>
    </section>
    <div v-else class="hub-empty">{{ busy ? '读取项目中…' : '尚未关联独立项目' }}</div>
    <section class="business-surface hub-compose">
      <div class="hub-top"><h2><Layers3 :size="19"/>业务组合</h2>
        <a v-if="isComposed" :href="compositionHref(availableScenes)"><RotateCcw :size="14"/>恢复全部业务</a>
        <span v-else>当前为综合站完整目录</span></div>
      <p v-if="isComposed">正在展示　{{ active }}</p>
      <div class="hub-choices">
        <button v-for="item in options" :key="item" :aria-pressed="selected.includes(item)" @click="toggle(item)">
          <span class="hub-check"><Check v-if="selected.includes(item)" :size="14" /></span>
          <span><b>{{ sceneNames[item] }}</b><small>{{ content[item].tags.join(' / ') }}</small></span>
        </button>
      </div>
      <div class="hub-apply">
        <div><strong>{{ selected.length ? pages.length : 0 }}</strong> 个菜单入口<span>　仅本机视图 · 权限不变</span></div>
        <button :disabled="!selected.length" @click="copy"><Copy :size="14"/>复制组合地址</button>
        <a class="primary" v-if="selected.length" :href="combined">应用组合</a>
        <button v-else disabled>请选择业务</button>
      </div>
      <p v-if="feedback" role="status">{{ feedback }}</p>
      <div class="hub-shortcuts"><a v-for="item in focus" :key="item" :href="compositionHref(selected,content[item].target)">{{ content[item].lead }}<ArrowUpRight :size="14" /></a></div>
    </section>
  </main>
</template>
<style scoped>
.project-hub{display:flex;flex-direction:column;gap:12px;overflow:auto;color:var(--theme-text)}
.project-hub h1,.project-hub h2,.project-hub h3,.project-hub p{margin:0}
.hub-heading,.hub-heading>div,.hub-top,.hub-name,.hub-facts,.hub-actions,.hub-apply,.hub-shortcuts,.project-hub h2{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
.hub-heading,.hub-name,.hub-facts,.hub-top{justify-content:space-between}
.hub-heading h1{font-size:26px}
.hub-top h2,.hub-name h3{font-size:17px}
.hub-heading span,.hub-top>span,.hub-apply span,.project-hub p,.project-hub small{font-size:13px;color:var(--theme-text-muted);overflow-wrap:anywhere}
.project-hub a,.project-hub button {display:inline-flex;align-items:center;justify-content:center;gap:7px;color:var(--theme-text);background:var(--theme-surface-muted);border:1px solid var(--theme-input-border);font:inherit;font-size:14px;text-decoration:none;cursor:pointer;min-height:34px;padding:6px 14px;border-radius:var(--business-control-radius)}
.project-hub button:disabled{cursor:default;opacity:.6}
.project-hub a:hover,.project-hub button:hover{border-color:var(--theme-accent);color:var(--theme-link)}
.project-hub .primary{background:var(--theme-accent);color:var(--theme-on-accent);border-color:transparent;font-weight:650}
.project-hub .primary:hover{background:var(--theme-accent-hover);color:var(--theme-on-accent)}
.hub-grid,.hub-choices {display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px}
.hub-grid article,.hub-compose,.hub-empty{padding:17px;display:flex;flex-direction:column;gap:10px;background:var(--theme-surface);border-radius:var(--business-card-radius);min-width:0}
.hub-name span{font-size:12px;color:var(--theme-text-muted)}
.hub-name [data-status=online]{color:var(--theme-chart-2)}
.hub-name i{display:inline-block;width:7px;height:7px;background:currentColor;margin-right:6px;border-radius:50%}
.hub-illustration{height:clamp(145px,20vh,248px);overflow:hidden;background:#132233}
.hub-illustration img{width:100%;height:100%;object-fit:cover;transition:transform .35s}
.hub-grid article:hover img{transform:scale(1.035)}
.hub-actions{margin-top:auto;padding-top:6px}
.hub-actions a{flex:1}
.hub-choices{grid-template-columns:repeat(auto-fit,minmax(min(100%,225px),1fr));gap:8px}
.hub-choices button{justify-content:flex-start;text-align:left;gap:10px;padding:12px}
.hub-choices button[aria-pressed=true]{background:var(--theme-accent-soft);border-color:var(--theme-accent-border)}
.hub-choices small{display:block;margin-top:5px;font-size:12px}
.hub-check{width:18px;height:18px;border:1px solid var(--theme-text-muted);display:grid;place-items:center;flex:none}
[aria-pressed=true] .hub-check{background:var(--theme-accent);border-color:var(--theme-accent);color:var(--theme-on-accent)}
.hub-apply{padding-top:6px}.hub-apply>div{margin-right:auto}.hub-apply strong{font-size:21px;color:var(--theme-link)}
.hub-shortcuts{border-top:1px solid var(--theme-border);padding-top:8px;gap:20px}
.hub-shortcuts a{color:var(--theme-link);background:none;border:none;padding:0;min-height:24px;font-size:13px}
@media(max-width:1080px){.hub-grid{grid-template-columns:repeat(auto-fit,minmax(min(100%,285px),1fr))}}
@media(prefers-reduced-motion:reduce){.hub-grid article:hover img{transform:none}}
</style>
