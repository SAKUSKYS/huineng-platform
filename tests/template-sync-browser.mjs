// A disposable customer station and provider. Pass the directory of an isolated Vite build.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'

assert.ok(process.argv[2], 'Pass an isolated Vite output directory')
const worker = spawn('python', ['-B','-u','-X','utf8','-c',`
import sys, secrets
from contextlib import ExitStack
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Thread
from server import Handler, HuinengServer
from provider.server import ProviderServer

Handler.log_request = lambda *args: None
with ExitStack() as stack:
    root = Path(stack.enter_context(TemporaryDirectory()))
    gateway = dict(id="meter", port=1, push=True, mode="simulation", intervalMs=500, secret=secrets.token_hex(32))
    app = stack.enter_context(HuinengServer(0, root/"site.db", instance_id="park", dist=Path(sys.argv[1]),
                                          gateway=gateway, gateway_only=True))
    provider = stack.enter_context(ProviderServer(0,1,template_db=root/"library.db"))
    app.operation_security.provider_port = provider.server_port
    for server in (app,provider):
        thread = Thread(target=server.serve_forever,args=(0.05,))
        thread.start()
        stack.callback(thread.join)
        stack.callback(server.shutdown)
    print(app.server_port,provider.server_port)
    sys.stdin.readline()
`,process.argv[2]],{cwd:fileURLToPath(new URL('../',import.meta.url)),stdio:['pipe','pipe','inherit'],windowsHide:true})
const stopped = once(worker,'exit')
let browser
try {
  const [ready] = await Promise.race([once(createInterface({input:worker.stdout}),'line'),stopped])
  assert.match(String(ready).trim(),/^\d+ \d+$/)
  const [site,provider] = String(ready).trim().split(' ').map(port=>'http://127.0.0.1:'+port)
  browser = await chromium.launch(process.env.HUINENG_TEST_BROWSER ?
    {executablePath:process.env.HUINENG_TEST_BROWSER} : {channel:'msedge'})
  const page = await browser.newPage({viewport:{width:1440,height:900},reducedMotion:'reduce'})
  page.setDefaultTimeout(8000)
  const errors = []
  page.on('pageerror',e => errors.push(e.message))
  await page.route('**/*',route=>new URL(route.request().url()).origin===site ? route.continue() : route.abort())
  const templates = provider+'/api/notification-templates'
  const publish = async (id,title) => {
    const headers = {Origin:provider,'X-Template-Editor':'1'}
    const current = await (await page.request.get(templates)).json()
    current.templates.controlSms.templateId = id
    current.templates.alarmEmail.subject = title
    const draft = await page.request.post(templates+'/draft',{headers,data:{version:current.version,templates:current.templates}})
    assert.ok(draft.ok())
    const result = await page.request.post(templates+'/publish',{headers,data:{version:(await draft.json()).version}})
    assert.ok(result.ok())
  }
  const current = async () => (await page.request.get(site+'/api/operation-security')).json()
  await publish('OTP_1','{site} · 告警通知')
  const setup = await page.request.post(site+'/api/session/setup',{headers:{Origin:site},
    data:{username:'site-admin',name:'本站管理员',password:randomUUID()}})
  assert.ok(setup.ok())
  await page.goto(site+'/#/settings?tab=operation-security')
  const panel = page.locator('.op-settings')
  const button = name => panel.getByRole('button',{name,exact:true})
  const acceptance = panel.getByRole('checkbox',{name:/替换操作验证码/})
  const check = async label => {
    const overflow = await page.locator('html,main,.op-settings,.sync-review,.sync-field,.sync-footer')
      .evaluateAll(nodes => nodes.filter(el => el.clientWidth && el.scrollWidth > el.clientWidth + 1).map(el => el.className))
    assert.deepEqual(overflow,[],label+' overflow')
    if (process.env.HUINENG_TEST_SCREENSHOTS)
      await page.screenshot({path:join(process.env.HUINENG_TEST_SCREENSHOTS,label+'.png')})
  }
  await button('同步模板').click()
  await panel.getByText('OTP_1').waitFor()
  assert.equal(await button('确认同步 V1').isDisabled(),true)
  assert.equal((await current()).templateRevision,0)
  await button('取消').click()
  await button('同步模板').click()
  await acceptance.check()
  await check('sync-desktop')
  await publish('OTP_2','{site} · 站点告警')
  await button('确认同步 V1').click()
  await panel.getByRole('alert').waitFor()
  assert.equal((await current()).templateRevision,0)
  await page.setViewportSize({width:390,height:844})
  await button('重新核对').click()
  await panel.getByText('OTP_2').waitFor()
  assert.equal(await acceptance.isChecked(),false)
  await acceptance.check()
  await check('sync-mobile')
  await button('确认同步 V2').click()
  await panel.getByText('本站已同步至 V2。').waitFor()
  assert.equal((await current()).templates.controlSms.templateId,'OTP_2')
  await publish('OTP_2','{site} · <b>告警</b>')
  await button('同步模板').click()
  await panel.getByText('{site} · <b>告警</b>').waitFor()
  assert.equal(await acceptance.count(),0)
  await button('确认同步 V3').click()
  await panel.getByText('本站已同步至 V3。').waitFor()
  await button('同步模板').click()
  await panel.getByText('本站已是最新版本。').waitFor()
  assert.equal((await current()).templateRevision,3)
  assert.deepEqual(errors,[])
  console.log('Template sync passed: local admin, preview, cancel, publication conflict, retry, OTP confirmation, alarm-only, desktop and mobile')
} finally {
  worker.stdin.end()
  await browser?.close()
  await stopped
}
