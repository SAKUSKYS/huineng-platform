import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join, resolve, sep } from 'node:path'
import { chromium } from 'playwright-core'

const dist = resolve(process.env.HUINENG_TEST_DIST || 'dist')
const pageHtml = await readFile(join(dist, 'index.html'), 'utf8')
const manifest = { profile:'solar', name:'双网关光伏验证站', home:'solar-monitoring',
  modules:['solar-monitoring','solar-analysis','screen','devices','points','history','twin'] }
const html = pageHtml.replace(/(<script id="project-modules"[^>]*>).*?(<\/script>)/, (_, before, after) =>
  before + JSON.stringify(manifest) + after)
assert.notEqual(html, pageHtml)
const time = Date.parse('2026-12-20T14:00:00+08:00')
const origin = 'http://solar-fleet.localhost/'
const step = 300000
const bindings = [
  { deviceId:'pv1', model:'solar-inverter', gatewayId:'east', address:'1', name:'东区 1 号逆变器', ratedKw:120, dcKwp:140 },
  { deviceId:'pv2', model:'solar-inverter', gatewayId:'west', address:'1', name:'西区 2 号逆变器', ratedKw:100, dcKwp:116 },
]
const units = { p:'kW', pdc:'kW', irr:'W/m²', panel:'°C', eff:'%', s:'' }
const values = [{ p:90, pdc:100, irr:800, panel:24, eff:90, s:1 }, { p:60, pdc:75, irr:640, panel:27, eff:80, s:1 }]
const errors = []
const commands = []
const requested = new Set()
let offline = false
let paused = false
const browser = await chromium.launch({ channel:'msedge', headless:true })
const page = await browser.newPage({ viewport:{ width:1366,height:900 }, reducedMotion:'reduce' })
page.setDefaultTimeout(6000)
page.on('pageerror', err => errors.push(err.message))
try {
  await page.clock.setFixedTime(time)
  await page.route('**/*', route => {
    const req = route.request()
    if (!req.url().startsWith(origin)) return route.abort()
    const { pathname,searchParams } = new URL(req.url())
    const json = data => route.fulfill({ json:data })
    if (pathname === '/') return route.fulfill({ contentType:'text/html', body:html })
    if (pathname === '/api/session') return json({ mode:'demo', user:null })
    if (pathname === '/api/telemetry') {
      const channels = bindings.map((b,i) => ({ ...b, mode:'simulation', connected:!(i && offline),
        sentAt:time - i * 1100, intervalMs:2000, staleMs:120000, devices:[b.deviceId] }))
      const points = bindings.flatMap((b,i) => Object.entries(units).map(([key,unit]) => ({
        id:b.deviceId + '.' + key, device:b.name, gatewayId:b.gatewayId, name:key, unit, time:channels[i].sentAt,
        value:channels[i].connected ? values[i][key] : null, quality:channels[i].connected ? 'good' : 'stale',
        staleReason:channels[i].connected ? null : 'gatewayTimeout' })))
      return json({ timestamp:time, scenario:'normal', site:{ bindings, id:'PV', instanceId:'test' }, points,
        delivery:{ ...channels[0], channels } })
    }
    if (pathname === '/api/history') {
      const point = searchParams.get('point')
      requested.add(point)
      const [code,key] = point.split('.')
      const i = bindings.findIndex(b => b.deviceId === code)
      if (i < 0 || !Object.hasOwn(units,key)) return route.fulfill({status:404})
      const samples = Array.from({ length:289 }, (_,n) => ({
        time:time - (288-n)*step - i*1100, value:values[i][key] * (1 - Math.abs(n-240)/480), backfilled:i===1 && n===260 }))
      return json({ source:'simulation', point, gatewayId:bindings[i].gatewayId, unit:units[key], stepMs:step, samples, transport:'push',
        today:{ energyKwh:i ? 321 : 563, coverage:i ? .5 : 1 }, yesterday:{ energyKwh:i ? 247 : 380, coverage:1 },
        backfillRanges:i ? [{ start:time-29*step, end:time-28*step, receivedAt:time, count:1 }] : [] })
    }
    if (pathname === '/api/edge-collection') {
      if (req.method() === 'POST') {
        commands.push(req.postDataJSON())
        paused = commands.at(-1).action === 'pause'
      }
      const channels = bindings.map((d,i) => ({ ...d, serverTime:time, mode:'simulation', canSimulate:true,
        connected:!(i && paused), intervalMs:2000, backfill:{ frames:0, ranges:[] },
        outbox:{ healthy:true, enabled:true, paused:!!i && paused, pending:0, replayed:0, expired:0, bytes:0 } }))
      return json({ ...channels[0], channels })
    }
    if (pathname.startsWith('/api/')) return json({ status:'unconfigured', events:[] })
    const path = resolve(dist, '.' + decodeURIComponent(pathname))
    return path.startsWith(dist + sep) ? route.fulfill({ path }) : route.abort()
  })
  const main = page.locator('main').last()
  const metric = i => page.locator('.pv-metrics strong').nth(i)
  const select = name => page.locator('.pv-plant > .business-segments').getByRole('button',{ name,exact:true }).click()
  const go = route => page.goto(origin + '#/' + route)
  await go('solar-monitoring')
  await page.locator('[data-series="station.p"]').first().waitFor()
  assert.equal(await metric(0).innerText(),'150.000')
  assert.equal(await metric(1).innerText(),'884')
  assert.match(await main.innerText(),/采样覆盖 75%.*昨日同期 627/)
  assert.match(await main.innerText(),/直流 256 kWp · 交流 220 kW/)
  await page.locator('.backfill-band').first().waitFor()
  assert.deepEqual([...requested].sort(), ['pv1.irr','pv1.p','pv1.pdc','pv2.irr','pv2.p','pv2.pdc'])
  if (process.env.HUINENG_TEST_SCREENSHOTS) await page.screenshot({ path:join(process.env.HUINENG_TEST_SCREENSHOTS,'pv-fleet.png') })
  await select(bindings[1].name)
  assert.equal(await metric(0).innerText(),'60.000')
  assert.equal(await metric(1).innerText(),'321')
  await page.locator('[data-series="pv2.p"]').first().waitFor()
  await page.locator('[data-gateway-point="pv2.irr"]').first().waitFor()
  await main.getByRole('link',{ name:'发电分析' }).click()
  await page.locator('[data-series="pv2.p"]').first().waitFor()
  assert.match(page.url(),/pvDevice=pv2/)
  await select('全站合计')
  assert.equal(await metric(0).innerText(),'884')
  const review = main.locator('.solar-check')
  const option = name=>review.getByRole('button',{name,exact:true}).click()
  await review.getByLabel('目标 PR').fill('85')
  await review.locator('tbody tr').first().waitFor()
  await option('逆变器对比')
  assert.equal(await review.locator('tbody tr').count(),2)
  assert.match(await review.innerText(),/west · 补传/)
  await option('组串离散')
  await review.locator('textarea').fill('a,1\nb,3')
  assert.match(await review.innerText(),/离散率 50 %/)
  await option('清洗计划')
  await review.getByLabel('上次清洗').fill('2026-12-19')
  await review.getByLabel('清洗间隔').fill('10')
  await option('保存本机计划')
  assert.match(await review.innerText(),/2026-12-29/)
  await select(bindings[1].name)
  assert.equal(await review.getByLabel('上次清洗').inputValue(),'')
  await select('全站合计')
  assert.equal(await review.getByLabel('上次清洗').inputValue(),'2026-12-19')
  for (const width of [1366,390,320]) {
    await page.setViewportSize({width,height:900})
    await review.scrollIntoViewIfNeeded()
    assert.ok(await review.evaluate(el=>el.scrollWidth<=el.clientWidth+2))
    if (process.env.HUINENG_TEST_SCREENSHOTS) await page.screenshot({path:join(process.env.HUINENG_TEST_SCREENSHOTS,'solar-plan-'+width+'.png')})
  }
  await page.setViewportSize({width:1366,height:900})
  await go('display')
  await page.locator('.wall-fleet').first().getByText(bindings[1].name).waitFor()
  const choice = page.locator('select[aria-label="逆变器范围"]')
  await choice.selectOption('pv2')
  await page.locator('.board [data-gateway-point="pv2.p"]').first().waitFor()
  await go('devices')
  await page.locator('.device-list').getByText(/pv2.*west/).first().waitFor()
  await go('twin?zone=solar&point=pv2.irr')
  await page.locator('[data-equipment="pv2"][aria-pressed="true"]').waitFor()
  await page.locator('[data-equipment="pv1"]').click()
  await page.locator('[data-equipment="pv1"][aria-pressed="true"]').waitFor()
  await go('settings?tab=solar')
  assert.equal(await page.locator('.solar-settings').getByLabel(/直流装机/).inputValue(),'256')
  await go('settings?tab=edge')
  await page.locator('.edge select').selectOption('west')
  await page.locator('.edge').getByRole('button',{ name:'暂停上报' }).click()
  await page.locator('.edge').getByRole('button',{ name:'恢复上报' }).click()
  await page.locator('.edge').getByRole('button',{ name:'暂停上报' }).waitFor()
  assert.deepEqual(commands,[{ action:'pause',gatewayId:'west' },{ action:'resume',gatewayId:'west' }])
  offline = true
  await go('solar-monitoring')
  await page.reload()
  await page.locator('[data-inverter="pv2"]').getByText('网关上报中断').waitFor()
  assert.equal(await metric(0).innerText(),'—')
  assert.match(await main.innerText(),/有效小计 90 kW/)
  await select(bindings[1].name)
  assert.equal(await metric(0).innerText(),'—')
  await select(bindings[0].name)
  assert.equal(await metric(0).innerText(),'90.000')
  await page.setViewportSize({ width:390,height:844 })
  assert(await main.evaluate(el => el.scrollWidth <= el.clientWidth + 1))
  assert.deepEqual(errors,[])
  console.log('Fleet power, daily totals, backfill, selection, twin, edge commands and offline checks passed.')
} catch (error) {
  console.error(page.url(),errors,(await page.locator('body').innerText()).slice(-1500))
  throw error
} finally { await browser.close() }
