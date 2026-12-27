// Usage: node tests/comtrade-browser.mjs .qa/comtrade-build
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { join } from 'node:path'
import { chromium } from 'playwright-core'
import { fixture } from './comtrade-fixture.mjs'

const build = process.argv[2]
assert.ok(build,'Pass an isolated Vite output directory')
const station = spawn('python',['-B','-u','-X','utf8','-c',`
import sys
from pathlib import Path
from threading import Thread
from tempfile import TemporaryDirectory
from server import HuinengServer, Handler
Handler.log_request = lambda *args: None
with TemporaryDirectory() as folder, HuinengServer(0,Path(folder)/'site.db',dist=Path(sys.argv[1])) as app:
    Thread(target=app.serve_forever, daemon=True).start()
    try:
        print(app.server_port)
        sys.stdin.readline()
    finally:
        app.shutdown()
`,build],{stdio:['pipe','pipe','inherit'],windowsHide:true})
const done = once(station,'exit')
let browser
try {
  const [port] = await Promise.race([once(station.stdout,'data'),done])
  assert.match(String(port).trim(),/^\d+$/)
  const origin = 'http://127.0.0.1:'+String(port).trim()
  browser = await chromium.launch({channel:'msedge'})
  const page = await browser.newPage({viewport:{width:1440,height:960},reducedMotion:'reduce'})
  page.setDefaultTimeout(8000)
  const errors = []
  page.on('pageerror',err=>errors.push(err.message))
  await page.route('**/*',async route=>{
    const request = route.request()
    const url = new URL(request.url())
    if (url.origin!==origin) return route.abort()
    if (request.method()!=='GET' || url.href.includes('private-record')) {
      errors.push('Unexpected request '+request.method()+' '+url.pathname)
      return route.abort()
    }
    return route.continue()
  })
  const btn = name => page.getByRole('button',{name,exact:true})
  const root = page.locator('.ct')
  const input = page.locator('input[type=file][aria-label="选择录波文件"]')
  const files = type => {
    const {config,dat} = fixture(type)
    return [{name:'private-record.CFG',mimeType:'text/plain',buffer:Buffer.from(config)},
            {name:'private-record.dat',mimeType:'application/octet-stream',buffer:dat}]
  }
  async function capture(name) {
    await page.waitForTimeout(80)
    if (process.env.HUINENG_TEST_SCREENSHOTS) await page.screenshot({path:join(process.env.HUINENG_TEST_SCREENSHOTS,name+'.png')})
    const overflow = await page.locator('html,.pq-page,.pq-heading,.ct,.ct *').evaluateAll(els=>
      els.filter(el=>el.clientWidth && el.scrollWidth>el.clientWidth+2).map(el=>[el.tagName,el.className,el.clientWidth,el.scrollWidth]))
    assert.deepEqual(overflow,[],name)
  }
  await page.goto(origin+'/#/power-quality')
  await btn('离线录波').click()
  await root.waitFor()
  assert.match(page.url(),/mode=comtrade/)
  await capture('import')
  const [cfg,dat] = files('ASCII')
  await input.setInputFiles(cfg)
  await input.setInputFiles(dat)
  await root.getByText('隔离站',{exact:true}).waitFor()
  assert.equal(await root.locator('.wave').count(),4)
  assert.equal(await root.getByRole('slider').inputValue(),'20')
  await capture('desktop')
  await btn('下一帧').click()
  await btn('放大波形').click()
  assert.match(await root.locator('output').innerText(),/第 22 帧/)
  await btn('下次变位').click()
  assert.equal(await root.getByRole('slider').inputValue(),'25')
  await btn('触发点').click()
  await btn('一次侧').click()
  assert.match(await root.locator('[data-channel="A1"] .caption').innerText(),/70[0-9]/)
  await root.locator('[data-channel="A1"] .canvas').click({position:{x:2,y:10}})
  assert.notEqual(await root.getByRole('slider').inputValue(),'20')
  await root.getByRole('checkbox').nth(1).uncheck()
  assert.equal(await root.locator('.wave').count(),3)
  await btn('清除').click()
  const bad = files('BINARY')
  bad[1].buffer = bad[1].buffer.subarray(1)
  await input.setInputFiles(bad)
  await root.getByRole('alert').waitFor()
  assert.match(await root.innerText(),/文件长度/)
  await input.setInputFiles(files('BINARY'))
  await root.getByText('隔离站',{exact:true}).waitFor()
  for (const width of [1024,768,390,320]) {
    await page.setViewportSize({width,height:940})
    await capture('wave-'+width)
  }
  await btn('站点数据').click()
  await page.locator('[data-pq-mode=site]').waitFor()
  await btn('波形回放').click()
  await page.locator('[data-pq-mode=replay]').waitFor()
  await btn('离线录波').click()
  await root.locator('.intake').waitFor()
  assert.equal(await root.locator('.wave').count(),0)
  assert.deepEqual(errors,[])
  console.log('Local COMTRADE: paired import, worker, cursor, RMS, scaling, status changes, invalid file, no uploads, responsive layout and source switching passed')
} finally {
  station.stdin.end('\n')
  await Promise.all([done,browser?.close()])
}
