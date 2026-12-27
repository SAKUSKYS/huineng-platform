import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { createServer } from 'vite'
import vue from '@vitejs/plugin-vue'
import { chromium } from 'playwright-core'

const vite = await createServer({ configFile:false, root:'projects/enterprise-demo', publicDir:'../../public',
  plugins:[vue()], cacheDir:'../../node_modules/.vite-calculated', optimizeDeps:{ entries:['index.html'] },
  server:{ host:'127.0.0.1', port:0, watch:null, hmr:false, fs:{ allow:[process.cwd()] } } })
await vite.listen()
const browser = await chromium.launch({ channel:'msedge' })
const screenshots = process.env.HUINENG_TEST_SCREENSHOTS
const errors = []
const station = spawn('python', ['-B', '-X', 'utf8', '-u', '-c', `
from pathlib import Path
from secrets import token_hex
from tempfile import TemporaryDirectory
from threading import Thread
from unittest.mock import patch
from gateway.client import signed_post
from gateway.model import sampled_values
from gateway.protocol import now_ms
from server import HuinengServer

config = dict(id='room-feed', secret=token_hex(32), port=1, push=True, mode='simulation')
with TemporaryDirectory() as folder, HuinengServer(0,Path(folder)/'points.sqlite3',gateway=config) as app:
    Thread(target=app.serve_forever,daemon=True).start()
    try:
        end = now_ms()
        with patch('gateway_receiver.now_ms', new=lambda: at):
            for offset in range(-295000, 1, 5000):
                if -160000 <= offset <= -145000:
                    continue
                at = end + offset
                values = sampled_values(at,'normal')
                frame = dict(gatewayId=config['id'],customerId='customer',mode=config['mode'],scenario='normal',
                             sentAt=at,samples={k:[at,v] for k,v in values.items()})
                assert signed_post(app.server_port,'/internal/telemetry',config['secret'].encode(),frame,timeout=3)['ok']
        print(app.server_port)
        input()
    finally:
        app.shutdown()
`], { stdio:['pipe','pipe','inherit'], windowsHide:true })
const ended = once(station,'exit')
const stdout = createInterface({ input:station.stdout })
try {
  const [port] = await Promise.race([once(stdout,'line'),ended])
  assert.match(port,/^\d+$/)
  const origin = 'http://127.0.0.1:' + port
  const url = vite.resolvedUrls.local[0] + '#/points'
  const page = await browser.newPage({ reducedMotion:'reduce', viewport:{ width:1440, height:900 } })
  page.setDefaultTimeout(9000)
  page.on('pageerror',e => errors.push(e.message))
  const btn = name => page.getByRole('button',{name,exact:true})
  const take = async name => {
    await page.waitForTimeout(150)
    const overflow = await page.evaluate(() => {
      const boxes = [document.documentElement, ...document.querySelectorAll('.calculated,.calculated .inspector,.calculated .directory')]
      return boxes.filter(el => el.clientWidth && el.scrollWidth > el.clientWidth+1).map(el => [el.className,el.clientWidth,el.scrollWidth])
    })
    assert.deepEqual(overflow,[],name)
    if (screenshots) await page.screenshot({path:join(screenshots,name+'.png')})
  }
  let denyHistory = false, fail = false, details = 0
  await page.route('**/api/**', async route => {
    const req = route.request(), u = new URL(req.url())
    if (u.pathname === '/api/calculated-points') {
      if (u.search) details++
      if (fail) return route.fulfill({ status:503, json:{ error:'连接中断' } })
    }
    const headers = {...req.headers(),host:'127.0.0.1:'+port}
    if (req.method() === 'POST') headers.origin = origin
    const response = await route.fetch({url:origin+u.pathname+u.search,headers})
    if (denyHistory && u.pathname === '/api/calculated-points') {
      return route.fulfill({response,json:{...await response.json(),canHistory:false,canManage:false}})
    }
    await route.fulfill({response})
  })
  await page.goto(url)
  assert.equal(await page.evaluate(() => performance.getEntriesByType('resource').some(e => e.name.includes('CalculatedPoints.vue'))),false)
  await btn('虚拟测点').click()
  await page.getByText('暂无虚拟测点').waitFor()
  await btn('出线总有功功率').click()
  const area = page.locator('#calc-formula')
  const formula = await area.inputValue()
  assert.match(formula,/^\[out1\.p\]/)
  await btn('试算').click()
  await page.locator('.result').waitFor()
  await page.locator('.calculated [data-series]').waitFor()
  assert.ok(await page.locator('.calculated [data-series] path').count() >= 2,'missing break')
  await take('editor')
  await btn('保存测点').click()
  await page.locator('.title').getByText('出线总有功功率').waitFor()
  assert.match(await page.locator('.result').innerText(),/room-feed/)
  await page.locator('.calculated [data-series]').waitFor()
  await btn('新建测点').click()
  await page.getByLabel('测点名称').fill('进线有功')
  await btn('插入 in1.p').click()
  await btn('插入 +').click()
  await btn('插入 in1.u').click()
  assert.equal(await area.inputValue(),'[in1.p] + [in1.u]')
  await btn('试算').click()
  await page.getByText(/单位必须一致/).waitFor()
  assert.ok(await btn('保存测点').isDisabled())
  await area.fill('[in1.p] / 0')
  await btn('试算').click()
  await page.getByText('除数为零').waitFor()
  await area.fill('[in1.p]')
  assert.ok(await btn('保存测点').isDisabled())
  await btn('试算').click()
  await btn('保存测点').click()
  await page.locator('.title').getByText('进线有功').waitFor()
  await page.getByLabel('筛选虚拟测点').fill('出线')
  await page.locator('.directory mark').waitFor()
  await page.getByLabel('筛选虚拟测点').fill('')
  await take('detail')
  await btn('编辑').click()
  const list = await (await fetch(origin+'/api/calculated-points')).json()
  const current = list.items.find(p=>p.name === '进线有功')
  const changed = await fetch(origin+'/api/calculated-points',{method:'POST',headers:{
    Origin:origin,'X-Role':'editor','Content-Type':'application/json'},body:JSON.stringify({
    action:'save',name:'进线有功修订',formula:current.formula,version:current.version,id:current.id})})
  assert.equal(changed.status,200)
  await btn('试算').click()
  await page.getByText(/已由其他人更新/).waitFor()
  await btn('重新读取').click()
  await page.locator('.title').getByText('进线有功修订').waitFor()
  fail = true
  await btn('刷新').click()
  await page.getByText('刷新失败 · 保留上次记录').waitFor()
  assert.match(await page.locator('.reading').innerText(),/失效/)
  fail = false
  await btn('刷新').click()
  await btn('编辑').waitFor()
  for (const width of [800,390,320]) {
    await page.setViewportSize({width,height:840})
    await take('detail-'+width)
    await btn('编辑').click()
    await take('editor-'+width)
    if (width < 400) {
      await btn('插入测点').click()
      await page.getByLabel('筛选来源测点').fill('in1.p')
      await btn('插入 in1.p').click()
      await area.waitFor()
    }
    await btn('取消').click()
  }
  await btn('删除').click()
  await btn('确认删除').click()
  await page.locator('.title').getByText('出线总有功功率').waitFor()
  await page.locator('.calculated [data-series]').waitFor()
  denyHistory = true
  const before = details
  await page.reload()
  await page.locator('.title').getByText('出线总有功功率').waitFor()
  assert.equal(await btn('编辑').count(),0)
  assert.equal(await page.locator('.calculated .trend').count(),0)
  assert.equal(details,before)
  await btn('实时测点').click()
  await page.locator('#points-title').waitFor()
  for (const width of [320,390,768,1024,1366]) {
    await page.setViewportSize({width,height:840})
    await btn('虚拟测点').waitFor()
    const clipped = await page.locator('.points-header').evaluate(el => el.scrollWidth > el.clientWidth + 1)
    assert.ok(!clipped,'points header overflow at '+width)
  }
  await page.close()
  assert.deepEqual(errors,[])
  console.log('Virtual points: signed station, editor, preview, gaps, unit validation, write conflict, reconnect, permissions, desktop/tablet/phone passed')
} finally {
  station.stdin.end('\n')
  await Promise.all([ended,browser.close(),vite.close()])
}
