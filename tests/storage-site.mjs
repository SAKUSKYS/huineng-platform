import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'vite'
import vue from '@vitejs/plugin-vue'
import { chromium } from 'playwright-core'

// Serve a detached component harness with backend-generated test fixtures.
const data = JSON.parse(execFileSync('python', ['-c', `
import json
from datetime import datetime
from gateway.model import sampled_values,MEASURES
from gateway.energy import energy_frame
at = int(datetime.fromisoformat('2026-12-20T13:30:00+08:00').timestamp()*1000)
points = [dict(id=k, value=v, name=MEASURES[k[5:]][0], unit=MEASURES[k[5:]][1], quality='good',time=at) for k,v in sampled_values(at,'normal').items() if k.startswith('ess1.')]
samples = [dict(timestamp=t, **energy_frame(t,0)) for t in range(at-86400000,at+1,300000)]
print(json.dumps(dict(samples=samples,frame=dict(points=points,timestamp=at,scenario='normal',delivery=dict(sentAt=at,gatewayId='test',mode='simulation',connected=True,staleMs=8000)))))
`], {encoding:'utf8'}))
const vite = await createServer({ configFile:false, appType:'custom', cacheDir:'node_modules/.vite-storage-test',
  optimizeDeps:{include:['vue','lucide-vue-next','pdf-lib','@pdf-lib/fontkit']}, plugins:[vue(),{
  name:'storage-test', configureServer(server) {
    server.middlewares.use((req,res,next)=>{
      if (req.url.startsWith('/api/energy-history')) {
        res.setHeader('Content-Type','application/json')
        res.end(JSON.stringify({ samples:data.samples }))
      } else if(req.url === '/') {
        res.setHeader('Content-Type','text/html;charset=utf-8')
        res.end(`<!doctype html><html lang="zh"><head><link rel="icon" href="data:,">
          <script id="project-modules" type="application/json">{"profile":"storage","name":"储能测试站","modules":["storage","storage-analysis","history"],"home":"storage"}</script></head>
          <body><div id="app" style="display:grid;height:100vh"></div><script type="module" src="/storage-test-entry.js"></script></body></html>`)
      } else next()
    })
  },
  resolveId(id) { if (id === '/storage-test-entry.js') return id },
  load(id) { if (id === '/storage-test-entry.js') return `
    import { createApp, h, ref } from 'vue'
    import '/src/theme.css'
    import '/src/style.css'
    import { useNavigation } from '/src/navigation'
    import { session } from '/src/session'
    import StoragePage from '/src/StoragePage.vue'
    session.value = {mode:'demo'}
    const frame = ref(${JSON.stringify(data.frame)})
    window.testFrame = frame
    createApp({setup() {
      const nav = useNavigation()
      return () => h(StoragePage,{ key:nav.value.route, analysis:nav.value.route==='storage-analysis', display:nav.value.display })
    }}).provide('receivedTelemetry',frame).mount('#app')
  ` }
}],server:{host:'127.0.0.1',port:19845,watch:null}})
await vite.listen()
let browser
try {
  browser = await chromium.launch({ channel:process.env.BROWSER_CHANNEL || 'msedge', headless:true })
  const page = await browser.newPage({ viewport:{ width:1180, height:776 }, reducedMotion:'reduce' })
  const errors = []
  page.on('pageerror', e=>{ errors.push(e); console.error(e) })
  page.on('console', e=>{ if(['error','warning'].includes(e.type())) console.error(e.text().slice(0,300)) })
  page.setDefaultTimeout(6000)
  const goto = route => page.goto(vite.resolvedUrls.local[0]+'#/'+route)
  const click = name => page.getByRole('button',{name,exact:true}).click()
  const capture = async name => {
    assert.ok(await page.locator('.ess').evaluate(el=>el.scrollWidth <= el.clientWidth+1))
    if(process.env.ESS_SHOTS) {
      await page.waitForTimeout(600)
      console.log(name,await page.locator('.ess').evaluate(el=>({height:el.scrollHeight, viewport:el.clientHeight})))
      await page.screenshot({path:join(tmpdir(),'ess-'+name+'.png')})
    }
  }
  await goto('storage')
  await page.locator('[data-series=batteryKw] path').waitFor()
  await capture('home')
  await click('SOC')
  await page.locator('[data-series=soc] path').waitFor()
  await click('放电')
  await page.getByText(/计划电量 273/).waitFor()
  await click('测点详情')
  await page.locator('[data-gateway-point="ess1.soh"]').waitFor()
  await click('日内计划与试算')
  await page.getByLabel('SOC 上限 (%)').fill('35')
  await page.getByText(/受 SOC 边界限制/).waitFor()
  await capture('trial')
  await page.getByLabel('充电结束').selectOption('1200')
  await page.getByRole('alert').waitFor()
  await goto('storage-analysis')
  await page.locator('.return-grid').waitFor()
  await capture('analysis')
  assert.equal(await page.locator('.return-chart').count(), 4)
  assert.equal(await page.locator('.return-summary tbody tr').count(),5)
  const cost = page.locator('[data-metric="expense"]')
  const total = cost.getByRole('button',{name:'总',exact:true})
  await total.click()
  assert.equal(await cost.locator('svg path').count(),0)
  assert.equal(await page.locator('.return-chart svg path').count(),3)
  assert.ok(await cost.locator('[data-band]').count())
  await total.click()
  assert.equal(await cost.locator('svg path').count(),1)
  await cost.getByRole('button',{name:'平',exact:true}).click()
  assert.equal(await cost.locator('[data-band=平]').count(),0)
  await cost.locator('.chart-readers button').nth(5).click()
  assert.equal(await page.locator('.chart-readers button[aria-pressed=true]').count(),4)
  await cost.locator('.chart-readers button').nth(8).hover()
  assert.equal(await page.locator('.chart-slot.active:nth-child(9)').count(),4)
  await click('恢复图表')
  assert.ok(await cost.locator('[data-band=平]').count())
  assert.equal(await page.locator('.chart-readers button[aria-pressed=true]').count(),0)
  await page.locator('.return-grid').scrollIntoViewIfNeeded()
  await capture('charts')
  await click('表格')
  assert.equal(await page.locator('.microgrid-history-table tbody tr').count(),25)
  await click('图表')
  await page.setViewportSize({width:390,height:844})
  await page.evaluate(()=>{document.documentElement.dataset.theme='light'})
  await page.locator('.return-chart').first().scrollIntoViewIfNeeded()
  await capture('charts-mobile')
  await page.setViewportSize({width:1180,height:776})
  await page.evaluate(()=>{delete document.documentElement.dataset.theme})
  await click('近 7 天')
  await cost.locator('.chart-slot.gap').first().waitFor()
  assert.equal(await cost.locator('.chart-slot').count(),8)
  assert.equal(await cost.locator('.chart-slot.gap').count(),6)
  await capture('returns-week')
  await click('近 24 小时')
  await cost.locator('.chart-slot').nth(24).waitFor()
  const beforePrice = await page.locator('.return-summary tbody tr:last-child td').first().textContent()
  await page.locator('.ess-prices summary').click()
  await page.getByLabel('峰段单价 (元/kWh)').fill('1.5')
  await click('应用试算')
  assert.notEqual(await page.locator('.return-summary tbody tr:last-child td').first().textContent(),beforePrice)
  await page.locator('.ess-prices summary').getByText(/临时试算电价/).or(page.locator('.ess-prices summary').filter({hasText:/临时试算电价/})).first().waitFor()
  await click('策略试算')
  await page.locator('.ess-prices summary').filter({hasText:/临时试算电价/}).waitFor()
  await click('峰谷收益')
  const download = page.waitForEvent('download')
  await click('导出 CSV')
  assert.match((await download).suggestedFilename(),/收益估算/)
  const pdf = page.waitForEvent('download',{timeout:15000})
  await click('导出 PDF')
  assert.match((await pdf).suggestedFilename(),/收益估算.*\.pdf$/)
  await click('循环分析')
  await page.getByText('等效循环 (次)',{exact:true}).first().waitFor()
  await goto('display')
  await page.locator('.ess-wall').waitFor()
  await capture('display')
  await goto('storage')
  await page.setViewportSize({width:390,height:844})
  await page.evaluate(()=>{document.documentElement.dataset.theme='light'})
  await page.locator('[data-series=batteryKw] path').waitFor()
  await capture('mobile')
  await page.evaluate(()=>{window.testFrame.value.delivery.connected=false})
  await page.getByText('网关上报中断').waitFor()
  assert.equal(await page.locator('[data-series]').count(),0)
  assert.deepEqual(errors,[])
  console.log('Storage site interactions passed')
} finally {
  await browser?.close()
  await vite.close()
}
