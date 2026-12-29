import { build } from 'vite'
import vue from '@vitejs/plugin-vue'
import { createHash } from 'node:crypto'
import { cp, readFile, writeFile, mkdir, rename, rm, mkdtemp } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'
import { exportActivity } from './tools/activity.mjs'

const root = dirname(fileURLToPath(import.meta.url))
const workspace = dirname(root)
const sites = { enterprise:'enterprise-demo', power:'power-room', solar:'solar-station', storage:'storage-station' }
const read = path => readFile(join(workspace,path), 'utf8')
const projects = {}
for (const [key, folder] of Object.entries(sites)) {
  const {projectId, initialRelease, home, modules, profile, inventory} = JSON.parse(await read('projects/'+folder+'/project.json'))
  if (!modules.includes(home) || new Set(modules).size !== modules.length) throw Error('模块清单无效 '+folder)
  projects[key] = {projectId, release:initialRelease, home, modules, profile, name:inventory?.name}
}

// Only the isolated build knows the public paths. Fail loudly when upstream URLs change.
function routes() {
  return {
    name: 'experience-routes', enforce:'pre',
    transform(code,id) {
      if (id.includes('?')) return
      function replace(pattern,replacement) {
        const result = code.replace(pattern,replacement)
        if (result === code) throw Error('请核对体验版站点跳转 '+id)
        code = result
      }
      if (id.endsWith('/src/OperationsHandoverPage.vue') || id.endsWith('/src/DeviceJournal.vue') ||
          id.endsWith('/src/MeteringPage.vue') || id.endsWith('/src/AssetManagementPage.vue') ||
          id.endsWith('/src/useRenewableAssets.ts')) {
        replace("session.value?.mode === 'demo'",'true')
        code = code.replaceAll('Date.now()', 'globalThis.hnReplayNow()')
      } else if (/\/src\/(CalendarReportPanel|DataQueryPage|EnergyBenchmarkPanel|CustomReportPanel|SolarAnalysisPage|SolarDiagnosis|HistoryStatistics|HistoryQuality|HistoryPage|OperationsWorkload|InspectionsPage|AlarmReviewPane|CarbonAnalysisPage|ElectricityYear|ElectricityBill)\.vue$/.test(id)
        || /\/src\/(useMonitoringFeed|operationsHandover)\.ts$/.test(id)) {
        // Date pickers use the same clock as the sampled data. Leave network timeouts and login untouched.
        if (id.endsWith('/HistoryStatistics.vue')) {
          replace('无记录 {{ missing }} /', '有记录 {{ data.buckets.length - missing }} /')
        }
        if (id.endsWith('/ElectricityYear.vue')) {
          replace('已录 ', '示例台账 · 已录 ')
        }
        if (id.endsWith('/ElectricityBill.vue')) {
          replace('按账单录入，单一价与分时价选其一', '示例电价与账单，仅用于本次试算')
        }
        if (id.endsWith('/OperationsWorkload.vue')) {
          replace('<script setup lang="ts">','<script setup lang="ts">\nconst experienceClock = globalThis.hnReplayNow')
          replace(/Date\.now\(\)/g,'experienceClock()')
        } else {
          code = code.replaceAll('Date.now()', 'globalThis.hnReplayNow()')
        }
      } else if (id.endsWith('/src/SettingsOperationSecurity.vue')) {
        replace('>操作验证</h2>', '>操作验证</h2><span class="muted">体验设置仅在本次会话生效，请勿输入真实密码</span>')
        replace('操作密码已保存。','已演示操作密码设置，未保存密码。')
      } else if (id.endsWith('/src/SettingsDelivery.vue')) {
        replace('暂不发送站外消息','仅保存订阅选项，不保存联系方式或发送消息')
      } else if (id.endsWith('/src/SettingsEdge.vue')) {
        replace('现场端状态暂不可用','回放记录仅含网关采样，不含现场队列')
      } else if (id.endsWith('/src/stationReports.ts')) {
        replace('generation = { scheduled:', "generation = { replay:'回放自动生成', scheduled:")
        replace("entry.trigger === 'preview' ?", "entry.trigger === 'replay' ? '回放日报' : entry.trigger === 'preview' ?")
        replace('归档编号 ', '日报编号 ')
      } else if (id.endsWith('/src/StationReports.vue')) {
        replace('定时归档未启用','按日回放')
      } else if (id.endsWith('/src/enterpriseOperations.ts')) {
        replace(/return \['127\.0\.0\.1', 'localhost'\][^\n]*\n[^\n]*/, 'return window.HNExperience.site(site.profile) + path')
      } else if (id.endsWith('/src/ProjectHub.vue')) {
        replace(/const sameHost = [^\n]*\nconst url = [^\n]*/, 'const url = (site: Site) => window.HNExperience.site(site.profile)')
      } else if (id.endsWith('/src/Workbench.vue')) {
        replace('<div class="site-context">','<div class="site-context"><a class="experience-back" href="/" title="返回体验中心">体验中心</a>')
      } else if (id.endsWith('/src/localProviderBridge.ts') || id.endsWith('/src/useInventoryBridge.ts')) {
        replace("'http://127.0.0.1:18732'",'location.origin + "/manage"')
      } else return
      return {code, map:null}
    },
  }
}

// Only build the shared Vue application once. The small HTML entries select the site profile.
const secret = process.env.HN_EXPERIENCE_PASSWORD || JSON.parse(await read('experience/access.local.json')).password
if (typeof secret !== 'string' || secret.length < 8) throw Error('请提供体验专用口令')
const digest = createHash('sha256').update(secret).digest('hex')
const out = await mkdtemp(join(root,'.build-'))
const dist = join(root,'dist')
try {
  await build({
    root, envFile:false, configFile:false, publicDir:join(workspace,'public'), base:'/',
    plugins:[routes(), vue()], logLevel:'warn',
    build:{ outDir:out, copyPublicDir:false, emptyOutDir:false, rollupOptions:{input:join(root,'station.html')}, chunkSizeWarningLimit:3000 },
  })
  const html = await readFile(join(out,'station.html'),'utf8')
  if (!html.includes('<!--project-->')) throw Error('缺少站点标识')
  for (const [key,project] of Object.entries(projects)) {
    await mkdir(join(out,key))
    const insert = '<script id="project-modules" type="application/json">'+JSON.stringify(project).replaceAll('<','\\u003c')+'</script>'
    await writeFile(join(out,key,'index.html'),html.replace('<!--project-->',insert+'<script src="/guard.js"></script>'))
  }
  await rm(join(out,'station.html'))
  for (const name of ['appearance-bootstrap-v5.js','brand.svg','grid-valley.webp','access-campus.webp','glass-v2-wind.jpg','gongan.png','twin-preview','twin-tiles','patrol','screen-flow','noto-sans-sc-license.html']) {
    await cp(join(workspace,'public',name),join(out,name),{recursive:true})
  }
  await cp(join(root,'portal'),out,{recursive:true})
  await cp(join(workspace,'../huineng-website/public/assets/img/mark-180.png'),join(out,'mark.png'))
  await mkdir(join(out,'data'))
  await writeFile(join(out,'data','access.json'),JSON.stringify({user:'演示账号',digest}))
  await writeFile(join(out,'data','sites.json'),JSON.stringify(projects))
  await cp(join(workspace,'seed.json'),join(out,'data','drawing.json'))
  for (const script of ['replay.py','monitoring.py']) {
    execFileSync(process.env.PYTHON || (process.platform==='win32'?'python':'python3'),
      ['-B','-X','utf8',join(root,'tools',script),join(out,'data')], {cwd:workspace,stdio:'inherit'})
  }
  const incidents={}
  for (const key of Object.keys(projects)) {
    const {open,counts}=await exportActivity(join(out,'data'),key)
    incidents[key]=open
    if (key==='enterprise') {
      const {items}=JSON.parse(await readFile(join(out,'data','enterprise-reports.json'),'utf8'))
      await writeFile(join(out,'data','counts.json'),JSON.stringify({...counts,reports:items.length}))
    }
  }
  await writeFile(join(out,'data','incidents.json'),JSON.stringify(incidents))
  const {buildOps} = await import('./ops/build.mjs')
  await buildOps(out)
  // Publish only after all components and samples were assembled.
  await rm(dist,{recursive:true,force:true})
  await rename(out,dist)
  console.log('体验站已构建',Object.keys(projects).join(' / '))
} finally {
  await rm(out,{recursive:true,force:true})
}
