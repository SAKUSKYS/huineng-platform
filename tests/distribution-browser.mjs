// Read-only route and API coverage. Use distribution-preview.py for the isolated build and clone test.
import { chromium } from 'playwright-core'
import { readFileSync } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import assert from 'node:assert/strict'
const target = process.env.DISTRIBUTION_URL || 'http://127.0.0.1:18741'
const standalone = Boolean(process.env.DISTRIBUTION_URL)
const captures = process.env.PROJECT_CAPTURES
if (captures) await mkdir(captures, {recursive:true})
const model = JSON.parse(readFileSync('projects/power-room/project.json','utf8'))
const browser = await chromium.launch({ channel:'msedge' })
try {
  const page = await browser.newPage({viewport:{width:1580,height:936},reducedMotion:'reduce'})
  const problems = []
  let route = 'twin'
  page.setDefaultTimeout(13000)
  page.on('pageerror', err => problems.push([route,err.message]))
  page.on('response', response => {
    if (response.status() >= 400) problems.push([route,response.status(),response.url()])
  })
  page.on('request', req => {
    const url = new URL(req.url())
    if (['https:','http:'].includes(url.protocol) && url.origin !== target &&
        (standalone || url.origin !== 'http://127.0.0.1:18732')) problems.push([route,'foreign request',url.href])
  })
  await page.goto(target)
  const config = JSON.parse(await page.locator('#project-modules').textContent())
  assert.equal(config.profile,'distribution')
  assert.equal(config.name,standalone?'二期变配电室':'1号配电房')
  assert.deepEqual(config.modules,model.modules)
  await page.locator('.tv-field.is-ready').first().waitFor()
  const visible = await page.locator('body').innerText()
  assert.ok(visible.includes(config.name))
  const points = await (await page.request.get(target+'/api/telemetry')).json()
  assert.equal(points.points.length,148)
  assert.ok(points.points.every(item => model.inventory.devices.includes(item.id.split('.')[0])))
  const routes = [...model.modules, 'display','settings','notifications','permission-groups','organization','device?device=in1']
  for (const name of routes) {
    route = name
    if (name !== 'twin') await page.goto(target+'/#/'+name)
    await page.waitForTimeout(['twin','screen','display','overview','live'].includes(name) ? 850 : 390)
    const stat = await page.evaluate(() => {
      const content = document.querySelector('main') || document.body
      const text = content.innerText
      return [text.length, text.slice(0,56).replace(/\s+/g,' '), text.match(/.{0,6}(?:暂无权限|无权访问|没有权限|未找到页面|页面不存在|加载失败|西区配电站|园区示例站|屋顶光伏|储能系统|光伏监测|微网分析).{0,12}/g),
        document.documentElement.scrollWidth - innerWidth]
    })
    if (stat[2] || stat[3] > 1 || stat[0] === 0) problems.push([name, ...stat])
    console.log(name,stat[1])
    if (captures && ['twin','overview','devices','points','live','screen','display','workorders','asset-management',
      'model-library','sites','power-quality','platform-authorization','settings','energy','station-monitoring'].includes(name)) {
      await page.screenshot({path:join(captures,'room-'+name+'.png')})
    }
  }
  assert.deepEqual(problems,[])
  console.log(routes.length,'pages OK',config.name)
} finally { await browser.close() }
