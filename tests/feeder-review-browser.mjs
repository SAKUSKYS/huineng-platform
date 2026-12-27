import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { createServer } from 'vite'
import vue from '@vitejs/plugin-vue'
import { chromium } from 'playwright-core'

const vite = await createServer({ configFile:false, root:'projects/enterprise-demo', publicDir:'../../public',
  plugins:[vue()], cacheDir:'../../node_modules/.vite-feeder', optimizeDeps:{ entries:['index.html'] },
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

config = dict(id='feeder-meter', secret=token_hex(32), port=1, push=True, mode='simulation')
with TemporaryDirectory() as folder, HuinengServer(0,Path(folder)/'feeders.sqlite3',gateway=config) as app:
    Thread(target=app.serve_forever,daemon=True).start()
    try:
        end = now_ms()
        with patch('gateway_receiver.now_ms', new=lambda: at):
            for i, voltage in enumerate([398, 0, 0, 396]):
                at = end - 6000 + i*2000
                values = sampled_values(at, 'normal')
                values.update({'in1.u':voltage, 'out1.vab':voltage, 'out1.s':[1,0,0,1][i],
                               'out2.vab':[398,0,398,396][i], 'hv-in.s':1})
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
  const signalResponse = await fetch(origin + '/api/point-signal?point=in1.u')
  assert.equal(signalResponse.status, 200)
  const signal = await signalResponse.json()
  assert.equal(signal.largestStep.delta, -398)
  assert.equal(signal.longestFlat.ms, 2000)
  assert.equal(signal.samples, 4)
  const base = vite.resolvedUrls.local[0] + '#/alarms'
  const page = await browser.newPage({ reducedMotion:'reduce', viewport:{ width:1440,height:960 } })
  page.setDefaultTimeout(9000)
  page.on('pageerror',e => errors.push(e.message))
  const feeder = page.locator('.feeder')
  const btn = name => feeder.getByRole('button',{name,exact:true})
  const tab = name => page.getByRole('link',{name,exact:true})
  const rows = kind => feeder.locator('[data-kind="'+kind+'"]')
  const take = async name => {
    await page.waitForTimeout(150)
    if (screenshots) await page.screenshot({path:join(screenshots,name+'.png')})
    const overflow = await page.evaluate(() => {
      const boxes = [document.documentElement,...document.querySelectorAll('.alarm-analysis-tabs,.feeder,.feeder *')]
      return boxes.filter(el => el.clientWidth && el.scrollWidth > el.clientWidth+2).map(el => [el.className,el.clientWidth,el.scrollWidth])
    })
    assert.deepEqual(overflow,[],name)
  }
  let failure = 0, partial = false, limited = false, project, requests = 0, diagnosticRequests = 0
  await page.route('**/api/**',async route => {
    const req = route.request(), u = new URL(req.url())
    if (u.pathname === '/api/circuit-diagnostics') {
      diagnosticRequests++
      assert.equal(req.method(),'GET')
      assert.match(u.search,/^\?device=(?:in1|out1)&days=1$/)
    }
    if (limited && u.pathname === '/api/session') return route.fulfill({json:{mode:'authenticated', user:{
      id:'staff', username:'staff', name:'值班员', administrator:false, permissions:['alarms.view','monitor.view'],siteScope:['@current-station'],
    }}})
    if (u.pathname === '/api/feeder-review') {
      requests++
      assert.equal(req.method(),'GET')
      assert.match(u.search,/^\?days=[17]$/)
      if (failure) return route.fulfill({status:failure,json:{error:'无法访问'}})
    }
    const response = await route.fetch({url:origin+u.pathname+u.search,headers:{...req.headers(),host:'127.0.0.1:'+port}})
    if (project && u.pathname === '/api/telemetry') {
      const data = await response.json()
      const inventory = project.inventory
      const points = data.points.filter(p => inventory.devices.includes(p.id.split('.')[0]) && !inventory.excludePoints.includes(p.id))
      return route.fulfill({response,json:{...data,points}})
    }
    if (partial && u.pathname === '/api/feeder-review') {
      const data = await response.json()
      return route.fulfill({response,json:{...data,truncated:true,partial:true,template:false,
        devices:data.devices.map(d => ({...d,stale:true})),events:[...data.events,...data.events,...data.events]}})
    }
    await route.fulfill({response})
  })
  await page.goto(base)
  await tab('供电分析').waitFor()
  assert.equal(requests,0)
  await tab('供电分析').click()
  await rows('outage').first().waitFor()
  assert.match(page.url(),/view=feeders/)
  assert.match(await feeder.locator('.right').innerText(),/feeder-meter/)
  assert.equal(await rows('outage').count(),1)
  const notice = page.locator('button[data-notice-close]').first()
  if (await notice.isVisible()) await notice.click()
  const diagnosis = feeder.locator('[aria-label="设备诊断"]')
  const heading = diagnosis.locator('.disclosure')
  assert.equal(diagnosticRequests,0)
  await heading.click()
  await diagnosis.getByLabel('设备温度复核上限').fill('5')
  await diagnosis.getByText('峰值超限').waitFor()
  assert.equal(diagnosticRequests,1)
  await diagnosis.scrollIntoViewIfNeeded()
  await take('health')
  await btn('开关寿命').click()
  await diagnosis.getByLabel('额定机械循环次数').fill('10000')
  await diagnosis.getByLabel('累计机械循环次数').fill('-1')
  assert.equal(await btn('保存本机参数').isDisabled(),true)
  await diagnosis.getByLabel('累计机械循环次数').fill('2500')
  assert.match(await diagnosis.innerText(), /25 %/)
  assert.match(await diagnosis.innerText(), /7500 次/)
  await btn('主变经济运行').click()
  await diagnosis.getByLabel('额定容量').fill('200')
  await diagnosis.getByLabel('空载损耗').fill('160')
  await diagnosis.getByLabel('额定负载损耗').fill('1000')
  assert.match(await diagnosis.innerText(), /80 kVA/)
  await btn('保存本机参数').click()
  await diagnosis.getByText('已存至本机').waitFor()
  for (const width of [1024,390,320]) {
    await page.setViewportSize({width,height:910})
    await diagnosis.scrollIntoViewIfNeeded()
    await take('loss-'+width)
  }
  await btn('健康测点').click()
  await diagnosis.scrollIntoViewIfNeeded()
  await take('health-320')
  await page.setViewportSize({width:1440,height:960})
  await feeder.locator('[data-feeder="out1"]').click()
  assert.match(page.url(),/feeder=out1/)
  await diagnosis.getByRole('link',{name:/out1\.temp/}).waitFor()
  assert.equal(await diagnosis.getByLabel('设备温度复核上限').inputValue(),'')
  assert.equal(await btn('主变经济运行').count(),0)
  const path = feeder.locator('[aria-label="供电路径"]')
  await path.getByRole('button',{name:'1号进线'}).click()
  assert.match(page.url(),/feeder=in1/)
  await diagnosis.getByRole('link',{name:/in1\.temp/}).waitFor()
  assert.equal(await diagnosis.getByLabel('设备温度复核上限').inputValue(),'5')
  await btn('清空参数').click()
  assert.equal(await diagnosis.getByLabel('设备温度复核上限').inputValue(),'')
  await heading.click()
  await feeder.locator('[aria-label="下级回路"]').getByRole('button',{name:'动力回路'}).click()
  await rows('open').first().waitFor()
  assert.equal(await rows('close').count(),1)
  assert.match(await rows('outage').first().innerText(),/4 秒/)
  assert.match(await rows('outage').locator('a').first().getAttribute('href'),/history\?point=out1.vab.*at=\d+/)
  await take('desktop')
  await btn('开关变位').click()
  assert.equal(await rows('outage').count(),0)
  await btn('全部回路').click()
  await btn('待核实').click()
  assert.ok(await rows('uncertain').count() > 0)
  await rows('uncertain').filter({hasText:'out2.vab'}).first().locator('.locate').click()
  assert.match(page.url(),/feeder=out2/)
  assert.equal(await rows('outage').count(),0)
  await btn('近 7 天').click()
  await rows('uncertain').first().waitFor()
  assert.match(page.url(),/supplyDays=7/)
  const download = page.waitForEvent('download')
  await btn('导出供电分析 CSV').click()
  const file = await download
  assert.match(file.suggestedFilename(),/7天.csv/)
  assert.match(await readFile(await file.path(),'utf8'),/失压后恢复.*out1\.vab/)
  await feeder.locator('[data-feeder="out1"]').click()
  for (const width of [1024,800,390,320]) {
    await page.setViewportSize({width,height:910})
    await take('view-'+width)
  }
  await feeder.locator('.expand').click()
  await feeder.locator('[data-feeder="hv-in"]').click()
  await feeder.getByText(/无电压测点/).waitFor()
  await page.setViewportSize({width:1440,height:960})
  failure = 503
  await btn('刷新供电分析').click()
  await feeder.getByText(/刷新失败/).waitFor()
  assert.match(await feeder.locator('.right').innerText(),/失效/)
  assert.ok(await btn('导出供电分析 CSV').isDisabled())
  failure = 0
  partial = true
  await btn('刷新供电分析').click()
  await feeder.getByText(/部分回路仅统计最近记录/).waitFor()
  assert.equal(await feeder.locator('[aria-label="供电路径"]').count(),0)
  await btn('全部回路').click()
  await btn('下一页').click()
  await btn('上一页').click()
  failure = 403
  await btn('刷新供电分析').click()
  await feeder.getByText('无供电分析查看权限').waitFor()
  assert.equal(await feeder.locator('.right').count(),0)
  limited = true
  const before = requests
  await page.reload()
  await tab('告警记录').waitFor()
  await page.locator('input[aria-label="搜索告警"]').waitFor()
  assert.equal(await tab('供电分析').count(),0)
  assert.equal(requests,before)
  limited = false
  failure = 0
  partial = false
  await page.route(vite.resolvedUrls.local[0],async route => {
    const response = await route.fetch()
    const manifest = '<script id="project-modules" type="application/json">'+JSON.stringify(project)+'</script>'
    await route.fulfill({response,body:(await response.text()).replace('<body>','<body>'+manifest)})
  })
  for (const id of ['solar-station','storage-station','power-room']) {
    await page.goto('about:blank')
    project = JSON.parse(await readFile('projects/'+id+'/project.json','utf8'))
    await page.goto(base+'?view=feeders&feeder=out1')
    await tab('留档查询').waitFor()
    if (id === 'power-room') {
      await rows('outage').first().waitFor()
      assert.match(await feeder.locator('.right').innerText(),/动力回路/)
      assert.equal(requests,before+1)
    } else {
      await page.locator('input[aria-label="搜索告警"]').waitFor()
      assert.equal(await tab('供电分析').count(),0)
      assert.equal(requests,before)
    }
  }
  await page.close()
  assert.deepEqual(errors,[])
  console.log('Feeder review: signed input, outage evidence, diagnostics, local parameters, estimated losses, switching, filtering, CSV, permissions, desktop/tablet/phone passed')
} finally {
  station.stdin.end('\n')
  await Promise.all([ended,browser.close(),vite.close()])
}
