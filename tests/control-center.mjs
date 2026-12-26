// Run after scripts/init_projects.py. All accounts, ports, queues and sessions are disposable.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'

const fixture = `
from contextlib import ExitStack
import json, socket, subprocess, sys
from pathlib import Path
from tempfile import TemporaryDirectory
from scripts.export_server import ROOT, checked_config, stage_server

with TemporaryDirectory(prefix='hn-control-') as temp:
    spec = checked_config(ROOT, 'deploy/control.example.json')
    with ExitStack() as reserved:
        def port():
            sock = reserved.enter_context(socket.socket())
            sock.bind(('127.0.0.1', 0))
            return sock.getsockname()[1]
        spec['monitorPort'] = port()
        for item in spec['services']:
            item['port'] = port()
        stage_server(ROOT, Path(temp), spec)
    def stack(action):
        subprocess.run([sys.executable, '-B', '-X', 'utf8', 'platform_stack.py', action],
                       cwd=temp, stdout=sys.stderr, check=True)
    try:
        stack('start')
        print(json.dumps({i['id']:i['port'] for i in spec['services']}), flush=True)
        sys.stdin.readline()
    finally:
        stack('stop')
`
const worker = spawn(process.env.PYTHON || 'python', ['-B', '-X', 'utf8', '-c', fixture], {
  cwd: fileURLToPath(new URL('../', import.meta.url)), windowsHide: true, stdio: ['pipe', 'pipe', 'inherit'],
})
const closed = once(worker, 'exit')
let browser
try {
  const [data] = await Promise.race([once(worker.stdout, 'data'), closed.then(() => { throw Error('控制中心测试启动失败') })])
  const ports = JSON.parse(data)
  const home = id => 'http://127.0.0.1:' + ports[id] + '/'
  browser = await chromium.launch(process.env.HUINENG_TEST_BROWSER
    ? { executablePath: process.env.HUINENG_TEST_BROWSER } : { channel: 'msedge' })
  const page = await browser.newPage({ viewport: { width: 1366, height: 768 } })
  const failures = []
  page.on('pageerror', error => failures.push(error.message))
  page.setDefaultTimeout(9000)
  const click = (name, parent = page) => parent.getByRole('button', { name, exact: true }).click()
  const row = name => page.locator('tbody tr').filter({ hasText: name })
  const fill = (name, value) => page.locator('form [name="' + name + '"]').fill(value)
  const screenshot = async name => {
    if (process.env.HUINENG_CONTROL_SCREENSHOTS) {
      await page.screenshot({ path: process.env.HUINENG_CONTROL_SCREENSHOTS + '/' + name + '.png', fullPage: true })
    }
  }
  const create = async (username, display, pass) => {
    await fill('username', username)
    await fill('displayName', display)
    await fill('password', pass)
    await fill('confirmPassword', pass)
  }
  await page.goto(home('identity'))
  await create('demo-admin', '演示管理员', randomUUID())
  await click('创建管理员')
  await click('确认创建')
  await row('东区配电房').waitFor()
  assert.equal(await page.locator('tbody tr').count(), 3)
  await click('编辑授权', row('东区配电房'))
  await page.locator('[value="analysis"]').uncheck()
  await screenshot('policy')
  await click('发布授权')
  await click('确认发布')
  await row('东区配电房').getByText(/v1/).waitFor()
  const station = home('east-room')
  const policy = await (await page.request.get(station + 'api/session')).json()
  assert.equal(policy.control.version, 1)
  assert(!policy.control.modules.includes('analysis'))
  await click('刷新')
  await row('东区配电房').getByText(/已回执/).waitFor()
  await screenshot('sites')
  await click('统一账号')
  await click('新增账号')
  const secret = randomUUID()
  await create('east-reader', '东区值班员', secret)
  await page.locator('[name="tenantIds"][value="EAST"]').check()
  await click('保存账号')
  await click('确认保存')
  await row('东区值班员').waitFor()
  await click('审计记录')
  await row('新增统一账号').waitFor()
  await click('退出登录')
  await click('确认退出')
  await fill('username', 'east-reader')
  await fill('password', secret)
  await click('登录')
  await row('东区配电房').waitFor()
  assert.equal(await page.locator('tbody tr').count(), 2)
  assert.equal(await row('西区储能站').count(), 0)
  await page.setViewportSize({ width: 375, height: 820 })
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await screenshot('mobile')
  await click('进入站点', row('东区配电房'))
  await page.waitForURL(url => url.origin === new URL(station).origin && url.pathname === '/')
  const session = await (await page.request.get(station + 'api/session')).json()
  assert.equal(session.user?.sso, true)
  assert.equal(session.user?.username, 'east-reader')
  assert(!session.user.permissions.some(p => p.startsWith('analysis.') || p === 'devices.control'))
  assert(!page.url().includes('code='))
  await page.goto(home('identity'))
  await click('退出登录')
  await click('确认退出')
  await page.getByRole('button', { name: '登录', exact: true }).waitFor()
  assert.equal((await (await page.request.get(station + 'api/session')).json()).user, null)
  assert.deepEqual(failures, [])
  console.log('控制中心跨站授权、回执、租户范围、只读登录及会话撤销通过')
} finally {
  worker.stdin.end()
  await browser?.close()
  assert.equal((await closed)[0], 0)
}
