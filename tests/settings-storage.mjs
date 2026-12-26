import assert from 'node:assert/strict'
import { createServer } from 'vite'
import vue from '@vitejs/plugin-vue'
import { chromium } from 'playwright-core'

// Detached storage station. No production data or live gateway is contacted.
const time = Date.parse('2026-12-12T18:00:00+08:00')
const frame = {
  site: { id: 'site-A', instanceId: 'storage', projectId: 'test' }, timestamp: time, scenario: 'normal',
  delivery: { sentAt: time, gatewayId: 'test', mode: 'simulation', connected: true, staleMs: 8000 },
  points: [{ id: 'ess1.soc', name: 'SOC', value: 32, quality: 'good', time, unit: '%', device: '储能系统' }],
}
const samples = Array.from({ length: 145 }, (_, i) => ({ timestamp: time - (144 - i) * 300000, batteryKw: 15, soc: 32 }))
const server = await createServer({
  configFile: false, appType: 'custom', cacheDir: 'node_modules/.vite-test-settings-storage',
  optimizeDeps: { include: ['vue', 'lucide-vue-next', 'pdf-lib', '@pdf-lib/fontkit'] },
  server: { host: '127.0.0.1', port: 0, watch: null },
  plugins: [vue(), {
    name: 'storage-settings-fixture',
    configureServer(instance) {
      instance.middlewares.use((req, res, next) => {
        if (req.url.startsWith('/api/energy-history')) {
          res.setHeader('Content-Type', 'application/json')
          res.end(JSON.stringify({ samples }))
        } else if (req.url === '/') {
          res.setHeader('Content-Type', 'text/html;charset=utf-8')
          res.end(`<!doctype html><html lang="zh"><head><link rel="icon" href="data:,">
            <script id="project-modules" type="application/json">{"profile":"storage","name":"测试站","modules":["storage","storage-analysis","history"],"home":"storage"}</script></head>
            <body><div id="app" class="business-page" style="display:grid;height:100vh;overflow:auto"></div><script type="module" src="/test-ess.js"></script></body></html>`)
        } else next()
      })
    },
    resolveId(id) { if (id === '/test-ess.js') return id },
    load(id) {
      if (id === '/test-ess.js') return `
        import { createApp, h, ref } from 'vue'
        import '/src/theme.css'
        import '/src/style.css'
        import { useNavigation } from '/src/navigation'
        import { session } from '/src/session'
        import StoragePage from '/src/StoragePage.vue'
        import SettingsStorage from '/src/SettingsStorage.vue'
        import { SearchableSelects } from '/src/searchableSelects'
        session.value = { mode: 'demo' }
        const frame = ref(${JSON.stringify(frame)})
        window.frame = frame
        window.session = session
        createApp({setup() {
          const nav = useNavigation()
          return () => nav.value.route === 'settings' ? h(SettingsStorage)
            : h(StoragePage,{key: nav.value.route, analysis: nav.value.route === 'storage-analysis'})
        }}).provide('receivedTelemetry',frame).use(SearchableSelects).mount('#app')
      `
    },
  }],
})
await server.listen()
const browser = await chromium.launch({ channel: 'msedge', headless: true })
try {
  const context = await browser.newContext({ viewport: { width: 936, height: 690 }, reducedMotion: 'reduce' })
  const page = await context.newPage()
  page.setDefaultTimeout(6000)
  const errors = []
  page.on('pageerror', e => errors.push(e.message))
  page.on('request', request => { if (request.method() !== 'GET') errors.push(request.method()) })
  page.on('console', e => { if(e.type()==='error')console.log(e.text().slice(0,360)) })
  const go = path => page.goto(server.resolvedUrls.local[0] + '#/' + path)
  const button = name => page.getByRole('button', { name, exact: true })
  const field = name => page.getByLabel(name, { exact: true })
  const settings = 'settings?tab=storage'
  await go(settings)
  await field('SOC 下限').fill('100')
  assert.ok(await button('保存储能参数').isDisabled())
  await field('SOC 下限').fill('40')
  await field('SOC 上限').fill('85')
  await field('额定容量').fill('720')
  await field('单向效率').fill('90')
  await page.getByText(/低于下限/).waitFor()
  await page.getByText(/324.00 kWh/).waitFor()
  await page.getByRole('checkbox').check()
  await field('峰段单价').fill('-1')
  assert.ok(await button('保存储能参数').isDisabled())
  await field('峰段单价').fill('1.2')
  await button('保存储能参数').click()
  await button('取消').click()
  assert.equal(await page.evaluate(() => Object.keys(localStorage).filter(key => key.startsWith('huineng.storage.')).length), 0)
  await button('保存储能参数').click()
  await button('确认保存').click()
  await page.getByText(/已保存，当前账号/).waitFor()
  await go('storage')
  await page.locator('.ess-window').filter({ hasText: '低于下限' }).waitFor()
  assert.equal(await page.evaluate(() => window.frame.value.points[0].value), 32)
  await go('storage-analysis?tab=cycles')
  assert.equal(await field('额定容量 (kWh)').inputValue(), '720')
  assert.equal(await field('放电效率 (%)').inputValue(), '90')
  await go('storage-analysis?tab=strategy')
  assert.equal(await field('初始 SOC (%)').inputValue(), '40')
  await go('storage-analysis?tab=returns')
  await page.locator('.return-summary').getByText(/1.2 元/).waitFor()
  await go(settings)
  await page.reload()
  assert.equal(await field('额定容量').inputValue(), '720')
  await page.setViewportSize({ width: 390, height: 844 })
  assert.ok(await page.locator('.storage-settings').evaluate(el => el.scrollWidth <= el.clientWidth + 1))
  await page.evaluate(() => { window.frame.value.site.id = 'site-B' })
  assert.equal(await field('额定容量').inputValue(), '480')
  await page.evaluate(() => { window.frame.value.site.id = 'site-A'; window.frame.value.delivery.mode = 'ingest' })
  assert.equal(await field('额定容量').inputValue(), '')
  await page.evaluate(() => {
    window.frame.value.delivery.mode = 'simulation'
    window.session.value = { mode: 'authenticated', user: { id: 'other', permissions: ['monitor.view'] } }
  })
  assert.equal(await field('额定容量').inputValue(), '480')
  await page.evaluate(() => { window.session.value = { mode: 'demo' } })
  assert.equal(await field('额定容量').inputValue(), '720')
  await button('恢复默认').click()
  await button('确认恢复').click()
  assert.equal(await field('额定容量').inputValue(), '480')
  await page.evaluate(() => { Storage.prototype.setItem = () => { throw new DOMException('QuotaExceededError') } })
  await button('保存储能参数').click()
  await button('确认保存').click()
  await page.getByText(/本机保存失败/).waitFor()
  assert.deepEqual(errors, [])
  console.log('储能参数通过预览、校验、保存、监控及分析联动、范围隔离、恢复与存储失败测试。')
} finally {
  await browser.close()
  await server.close()
}
