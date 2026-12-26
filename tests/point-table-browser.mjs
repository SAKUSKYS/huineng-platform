// Run with a private Vite output directory. Both servers and databases are disposable.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { chromium } from 'playwright-core'

const build = process.argv[2]
assert.ok(build, 'Pass a local Vite build directory')
const worker = spawn('python', ['-B','-u','-X','utf8','-c',`
import socket, sys, secrets
from pathlib import Path
from threading import Thread
from tempfile import TemporaryDirectory
from contextlib import ExitStack
from server import HuinengServer, Handler
from gateway.server import GatewayServer

Handler.log_request = lambda *args: None
with ExitStack() as stack:
    root = Path(stack.enter_context(TemporaryDirectory()))
    secret = secrets.token_hex(32)
    with socket.socket() as sock:
        sock.bind(('127.0.0.1',0))
        field = sock.getsockname()[1]
        app = stack.enter_context(HuinengServer(0, root/'site.db', instance_id='qa-site', dist=Path(sys.argv[1]),
            gateway=dict(id='qa-edge', port=field, push=True, mode='simulation', intervalMs=500, secret=secret)))
    gateway = stack.enter_context(GatewayServer(field, instance_id='qa-edge', customer_id='qa-site',
        customer_port=app.server_port, interval_ms=500, secret=secret, outbox_path=root/'field.db', point_table_path=root/'settings.db'))
    for server in (app, gateway):
        thread = Thread(target=server.serve_forever,args=(0.05,))
        thread.start()
        stack.callback(thread.join)
        stack.callback(server.shutdown)
    print(app.server_port)
    sys.stdin.readline()
`,build],{stdio:['pipe','pipe','inherit'],windowsHide:true})
const exit = once(worker,'exit')
let browser, page
const errors = []
try {
  const [ready] = await Promise.race([once(worker.stdout,'data'),exit])
  assert.match(String(ready).trim(),/^\d+$/)
  const origin = 'http://127.0.0.1:' + String(ready).trim()
  browser = await chromium.launch(process.env.HUINENG_TEST_BROWSER ?
    {executablePath:process.env.HUINENG_TEST_BROWSER} : {channel:'msedge'})
  page = await browser.newPage({reducedMotion:'reduce',timezoneId:'Asia/Shanghai'})
  page.setDefaultTimeout(8000)
  page.on('pageerror', e => errors.push(e.message))
  const root = page.locator('.point-config')
  const press = (name, parent=root) => parent.getByRole('button',{name,exact:true}).first().click()
  const review = root.locator('dialog')
  const check = async (id, width) => {
    await page.setViewportSize({width,height:920})
    await page.waitForTimeout(260)
    const over = await root.evaluate(el => [document.documentElement,el,...el.querySelectorAll('.layout,.body,.toolbar,.sheet')].filter(n => n.scrollWidth>n.clientWidth+2).map(n => [n.className,n.scrollWidth,n.clientWidth]))
    assert.deepEqual(over,[])
    await page.screenshot({path:'.qa/projects/point-'+id+'.png'})
  }
  await page.goto(origin + '/#/settings?tab=point-table')
  await root.getByText('回读一致 V0').waitFor()
  await check('desktop',1536)
  await check('phone',390)
  await check('tablet',1024)
  await page.setViewportSize({width:1440,height:870})
  const scale = root.getByLabel('in1.u 倍率')
  await scale.fill('0.25')
  await root.getByText('in1.u 参数无效').waitFor()
  await scale.fill('1.02')
  await press('核对发布 · 1')
  await review.waitFor()
  assert.equal(await review.getByText('确认发布').isDisabled(),true)
  await press('取消',review)
  const search = root.getByLabel('筛选当前设备测点')
  await search.fill('in1.u')
  assert.ok(await root.locator('mark').count())
  await search.fill('')
  await press('核对发布 · 1')
  await review.getByLabel('变更原因').fill('临时测试 · 校准')
  await press('确认发布', review)
  await root.getByText('回读一致 V1').waitFor()
  await page.reload()
  await root.getByText('回读一致 V1').waitFor()
  assert.equal(await scale.inputValue(),'1.02')
  await press('版本记录')
  await root.getByText('临时测试 · 校准').waitFor()
  await press('核对回退')
  await review.getByLabel('变更原因').fill('恢复测试前配置')
  await press('确认回退',review)
  await root.getByText('回读一致 V2').waitFor()
  assert.equal(await scale.inputValue(),'1')
  await press('版本记录')
  await root.getByText('恢复测试前配置').waitFor()
  assert.deepEqual(errors,[])
  console.log('point-table passed: 3 sizes, validation, search, cancel, publish, live version, reload, rollback')
} catch (error) {
  console.error((await page?.locator('main').last().innerText({timeout:1200}).catch(()=>''))?.slice(0,650),errors)
  throw error
} finally {
  await browser?.close()
  worker.stdin.end()
  await exit
}
