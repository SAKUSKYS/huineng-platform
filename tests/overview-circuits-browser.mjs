// Read-only UI regression against the two gateway-fed electrical sites.
import { chromium } from 'playwright-core'
import { readFile, mkdir } from 'node:fs/promises'
import { resolve } from 'node:path'
import assert from 'node:assert/strict'

const browser = await chromium.launch(process.env.HUINENG_TEST_BROWSER ? { executablePath:process.env.HUINENG_TEST_BROWSER } : { channel:'msedge' })
const captures = process.env.PROJECT_CAPTURES
if (captures) await mkdir(captures, { recursive:true })
async function check(origin) {
  const page = await browser.newPage({ viewport:{ width:1366, height:768 }, reducedMotion:'reduce' })
  const errors = [], requested = []
  page.setDefaultTimeout(8500)
  page.on('pageerror', error => errors.push(error.message))
  page.on('request', request => {
    const u = new URL(request.url())
    if (u.pathname === '/api/history') requested.push(u.searchParams.get('point'))
  })
  if (process.env.HUINENG_TEST_DIST) {
    const dist = resolve(process.env.HUINENG_TEST_DIST)
    await page.route(origin + '/', async route => {
      const response = await route.fetch()
      const script = /<script id="project-modules" type="application\/json">.*?<\/script>/
      const entry = (await response.text()).match(script)[0]
      const html = await readFile(resolve(dist,'index.html'),'utf-8')
      await route.fulfill({ contentType:'text/html',body:html.replace(script,entry) })
    })
    await page.route(origin + '/assets/*', route => route.fulfill({ path:resolve(dist, '.' + new URL(route.request().url()).pathname) }))
  }
  const dashboard = page.locator('.run-overview')
  const combo = page.getByRole('combobox', {name:'负荷与电参回路'})
  async function choose(query, name) {
    await combo.click()
    await page.getByRole('searchbox', {name:'搜索回路名称或编码'}).fill(query)
    await page.getByRole('option', {name, exact:true}).click()
    assert.equal(await combo.innerText(), name)
  }
  const button = (name) => dashboard.getByRole('button', { name, exact:true })
  const point = key => dashboard.locator('[data-point="' + key + '"]')
  const snap = async name => {
    await page.waitForTimeout(230)
    assert.ok(await dashboard.evaluate(el=>el.scrollWidth <= el.clientWidth + 1 && document.documentElement.scrollWidth <= innerWidth), name)
    if (captures) await page.screenshot({path:resolve(captures, 'ov-' + new URL(origin).port + '-' + name + '.png')})
  }
  try {
    await page.goto(origin + '/#/overview')
    await point('in1.ia').locator('strong').filter({ hasText:/\d/ }).waitFor()
    await dashboard.locator('a[data-point="in1.ia"]').waitFor()
    await snap('default')
    const change = page.waitForResponse(r => r.url().includes('/api/history?point=out1.p&hours=1'))
    await button('查看动力回路电参').click()
    assert.ok((await (await change).json()).recent.length > 0)
    await combo.filter({hasText:'动力回路'}).waitFor()
    assert.equal(await point('out1.ib').count(), 1)
    await button('电压').click()
    await point('out1.vab').locator('strong').filter({ hasText:/\d/ }).waitFor()
    await button('质量').click()
    assert.match(await point('out1.pf').locator('strong').innerText(), /\d\.\d{3}/)
    await snap('branch')
    await button('24 小时').click()
    const link = point('out1.thdi')
    assert.equal(await link.getAttribute('href'), '#/history?point=out1.thdi&hours=24')
    await link.click()
    await page.waitForURL('**/#/history?point=out1.thdi&hours=24')
    await page.goBack()
    await point('out1.thdi').waitFor()
    await choose('out2','照明回路')
    await button('功率').click()
    await point('out2.kva').waitFor()
    await page.evaluate(() => window.huinengAppearance.write({ mode:'light',shape:'glass-v3' }))
    await page.setViewportSize({width:1680,height:950})
    await snap('glass')
    await page.setViewportSize({width:390,height:844})
    await choose('动力','动力回路')
    await point('out1.kva').waitFor()
    await combo.click()
    await page.getByRole('searchbox', {name:'搜索回路名称或编码'}).fill('照明')
    await snap('search')
    await page.getByRole('option', {name:'照明回路'}).click()
    await point('out2.kva').scrollIntoViewIfNeeded()
    await snap('narrow')
    await button('总进线').click()
    await point('in1.kva').waitFor()
    await page.setViewportSize({width:1366,height:768})
    await page.route(origin + '/api/telemetry', async route => {
      const response = await route.fetch()
      const data = await response.json()
      data.delivery.connected = false
      await route.fulfill({ json:data })
    })
    await dashboard.getByText('网关断联').first().waitFor()
    assert.ok(await dashboard.locator('.run-metric strong').evaluateAll(rows=>rows.every(row=>row.textContent==='—')))
    assert.deepEqual(errors, [])
    assert.ok(requested.includes('out2.p') && requested.includes('out1.thdi'))
    console.log(origin,'overview selection, trend, no-data and layout checks passed')
  } finally { await page.close() }
}
try {
  for (const url of process.argv.length > 2 ? process.argv.slice(2) : ['http://127.0.0.1:18731','http://127.0.0.1:18741']) await check(new URL(url).origin)
} finally { await browser.close() }
