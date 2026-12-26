import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { createServer } from 'vite'
import vue from '@vitejs/plugin-vue'
import { chromium } from 'playwright-core'

const manifest = { profile: 'solar', name: '屋顶光伏电站', home: 'solar-monitoring', modules: ['solar-monitoring','solar-analysis','screen'] }
const vite = await createServer({ configFile:false, plugins:[vue()], cacheDir:'node_modules/.vite-pv-monitor',
  server:{host:'127.0.0.1', port:0, hmr:false, watch:null} })
await vite.listen()
const url = new URL(vite.resolvedUrls.local[0]).origin
const browser = await chromium.launch({channel:'msedge'})
const errors = []
const screen = process.env.HUINENG_TEST_SCREENSHOTS
const timestamp = Date.parse('2026-12-16T06:00:00Z')
const { points, history } = JSON.parse(execFileSync(process.env.PYTHON || 'python',['-B','-X','utf8','-c',`
import json
from gateway.model import MEASURES, DEVICE_NAMES, sampled_values
at = ${timestamp}
values = sampled_values(at,'normal')
points = []
for point in values:
    device,code = point.split('.')
    if device != 'pv1': continue
    name,unit = MEASURES[code]
    points.append(dict(id=point, name=name, device=DEVICE_NAMES[device], unit=unit, value=values[point], quality='good', time=at))
history = {p:[] for p in ['pv1.p','pv1.pdc','pv1.irr']}
for t in range(at-168*3600000, at+1, 300000):
    data = sampled_values(t,'normal')
    for key in history: history[key].append(dict(time=t,value=data[key]))
print(json.dumps(dict(points=points,history=history)))
`],{encoding:'utf8',windowsHide:true}))

try {
  const page = await browser.newPage({viewport:{width:1366,height:900},reducedMotion:'reduce'})
  page.setDefaultTimeout(7000)
  page.on('pageerror', err => { errors.push(err.message); console.error(err.message) })
  await page.clock.setFixedTime(timestamp)
  let offline = false
  await page.route(url+'/', route => route.fulfill({contentType:'text/html',body:`<!doctype html><html lang="zh-CN" data-theme="dark" data-accent="blue" data-shape="flat"><head><meta charset="UTF-8"><script id="project-modules" type="application/json">${JSON.stringify(manifest)}</script></head><body><div id="app"></div><script type="module" src="/projects/enterprise-demo/src/main.ts"></script></body></html>`}))
  await page.route('**/api/**', route => {
    const {pathname, searchParams} = new URL(route.request().url())
    if (pathname === '/api/session') return route.fulfill({json:{mode:'demo',canSetup:true,user:null,serviceTicketsDemo:false}})
    if (pathname === '/api/telemetry') return route.fulfill({json:{timestamp,scenario:'normal',points,
      delivery:{mode:'simulation',connected:!offline,sentAt:timestamp,gatewayId:'pv-test',staleMs:60000,lastReceivedAt:timestamp,intervalMs:1000}}})
    if (pathname === '/api/history') {
      const point = searchParams.get('point')
      const samples = history[point].slice(-(Number(searchParams.get('hours')) * 12 + 1))
      return route.fulfill({json:{point,source:'simulation',transport:'push',unit:points.find(p=>p.id===point).unit,stepMs:300000,samples}})
    }
    return route.fulfill({json:{status:'unconfigured'}})
  })
  const screenshot = async name => { if (screen) {
    await page.waitForFunction(() => !document.querySelector('[data-chart-traces][clip-path]'))
    await page.screenshot({path:join(screen,name+'.png')})
  } }
  const main = page.locator('main.solar-workspace')
  const button = name => main.getByRole('button',{name,exact:true})
  const link = name => main.getByRole('link',{name,exact:true})
  const selected = name => main.getByRole('button',{name,exact:true,pressed:true}).waitFor()
  async function checkRoundTrip() {
    await link('发电分析').click()
    await link('光伏监控').waitFor()
    await selected('交直流')
    await button('近七日逐日').click()
    await button('辐照度').click()
    await link('光伏监控').click()
    await selected('逆变器')
    await selected('辐照度')
    await main.getByText('近 24 小时出力曲线').waitFor()
    await button('并网点').click()
    await page.reload()
    await selected('并网点')
    await selected('辐照度')
    await link('发电分析').click()
    await selected('近七日逐日')
    await page.goBack()
    await selected('并网点')
    await selected('辐照度')
    await page.goForward()
    await button('今日逐时').click()
    await button('辐照对标').click()
    await link('光伏监控').click()
    await selected('并网点')
    await selected('辐照对标')
    await button('光伏阵列').click()
    assert.doesNotMatch(page.url(),/pvArea|pvDays|pvChart|inverter=/)
  }
  await page.goto(url+'/#/solar-monitoring')
  await main.getByText('86',{exact:true}).first().waitFor().catch(async error=>{console.error(await page.locator('body').innerText());throw error})
  assert.doesNotMatch(await main.innerText(),/配电|储能|园区示例站/)
  await screenshot('solar-plant')
  assert.doesNotMatch(page.url(),/pvArea|pvDays|pvChart/)
  await button('逆变器').click()
  await main.locator('.pv-machine').getByText('视在功率').waitFor()
  await button('交直流').click()
  await main.locator('[data-series="pv1.pdc"]').waitFor()
  await main.getByLabel('峰值日照').fill('4')
  await main.getByLabel('综合电价').fill('0.5')
  await main.getByText('705.2 元',{exact:true}).waitFor()
  await page.setViewportSize({width:390,height:844})
  await screenshot('solar-plant-mobile')
  assert(await main.evaluate(el => el.scrollWidth <= el.clientWidth + 1))
  await page.setViewportSize({width:1366,height:900})
  await checkRoundTrip()
  await page.goto(url+'/#/solar-analysis')
  await button('近七日逐日').click()
  await main.locator('tbody tr:nth-child(7)').waitFor()
  await button('导出 CSV').waitFor()
  await screenshot('solar-plant-analysis')
  const download = page.waitForEvent('download')
  await button('导出 CSV').click()
  assert.match((await download).suggestedFilename(),/光伏发电/)
  await page.goto(url+'/#/display')
  await page.locator('.solar-display .pv-machine').waitFor()
  await page.locator('.solar-display [data-series="pv1.p"]').waitFor()
  assert.equal(await main.locator('input').count(),0)
  await screenshot('solar-plant-display')
  offline = true
  await page.goto(url+'/#/solar-monitoring')
  await page.reload()
  await main.getByText('网关上报中断').waitFor()
  assert.equal(await main.locator('.pv-metrics strong').first().innerText(),'—')
  offline = false
  manifest.profile = 'enterprise'
  await page.reload()
  await main.locator('.solar-site-fields').waitFor()
  await button('逆变器').click()
  await button('交直流').click()
  await checkRoundTrip()
  await page.goto(url+'/#/solar-monitoring?pvArea=bad&pvChart=bad&pvDays=20')
  await selected('光伏阵列')
  await selected('辐照对标')
  assert.doesNotMatch(await link('发电分析').getAttribute('href'),/pvArea|pvDays|pvChart/)
  assert.deepEqual(errors,[])
  console.log('Solar plant monitoring, simulation, analysis, export, mobile and offline checks passed.')
} finally { await browser.close(); await vite.close() }
