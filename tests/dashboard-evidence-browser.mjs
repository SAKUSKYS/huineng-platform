// A private temporary project receives its readings from the gateway fixture.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { chromium } from 'playwright-core'
import { planningStation } from './planning-browser-fixture.mjs'

const fixture = await planningStation()
const { url } = fixture
let browser
try {
  browser = await chromium.launch({channel:'msedge'})
  const page = await browser.newPage({ viewport: { width: 1366, height: 848 }, reducedMotion:'reduce' })
  page.setDefaultTimeout(9000)
  const errors = []
  page.on('pageerror',e=>errors.push(e.message))
  const setup = await page.request.post(url+'api/session/setup',{
    headers:{Origin:new URL(url).origin},data:{username:'board-admin',name:'值班员',password:randomUUID()+'Aa!'},
  })
  assert.ok(setup.ok())
  const root = page.locator('.my-dashboard')
  const card = root.locator('[data-widget="value"][data-board-point="in1.p"]')
  const modal = page.getByRole('dialog')
  const open = async () => {
    await card.locator('.board-inspect').click()
    await modal.locator('.reading-detail').waitFor()
  }
  await page.goto(url+'#/my-dashboard')
  await card.locator('[data-quality="good"]').first().waitFor()
  await open()
  await modal.getByText('qa-edge',{exact:true}).waitFor()
  await modal.getByText('当前值',{exact:true}).waitFor()
  assert.match(await modal.innerText(), /kW/)
  assert.equal(await modal.getByRole('link',{name:'历史趋势'}).getAttribute('href'),'#/history?point=in1.p&hours=24')
  await page.keyboard.press('Escape')
  await modal.waitFor({state:'hidden'})
  await root.locator('[data-widget="ranking"] .board-inspect').first().click()
  assert.match(await modal.innerText(),/out[1-4]\.p/)
  await page.keyboard.press('Escape')
  await modal.waitFor({state:'hidden'})
  let missing = true
  const stamp = Date.parse('2026-01-05T16:00:09+08:00')
  await page.route('**/api/telemetry*', async route => {
    const response = await route.fetch()
    if (!missing) return route.fulfill({response})
    const json = await response.json()
    Object.assign(json.points.find(p=>p.id==='in1.p'),{quality:'stale',value:null,staleReason:'sampleExpired',lastValid:{time:stamp,value:0}})
    return route.fulfill({response,json})
  })
  await page.setViewportSize({width:360,height:740})
  await card.locator('.board-quality[data-quality="stale"]').waitFor()
  assert.equal((await card.locator('.board-reading').innerText()).trim(),'—')
  await open()
  await modal.getByText('读数过期',{exact:true}).waitFor()
  await modal.getByText('最后有效值',{exact:true}).waitFor()
  await modal.getByText('2026-01-05 16:00:09',{exact:true}).waitFor()
  assert.match(await modal.locator('strong').innerText(),/^0(\.0+)? kW$/)
  assert.ok(await modal.evaluate(el=>el.scrollWidth <= el.clientWidth+1))
  missing = false
  await modal.getByText('当前值',{exact:true}).waitFor()
  await modal.getByRole('link',{name:'实时测点'}).click()
  await page.waitForURL('**/#/points?point=in1.p')
  await page.locator('.points-page, [aria-labelledby="points-title"], h1').filter({hasText:'实时测点'}).first().waitFor()
  assert.deepEqual(errors,[])
  console.log('Dashboard: per-point inspection, rank detail, last valid zero, dropout, recovery, drill-through and 360px verified.')
} finally {
  await browser?.close()
  await fixture.close()
}
