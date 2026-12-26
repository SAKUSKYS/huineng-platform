// Real customer APIs and disposable database. No connection to an installed instance.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'

const child = spawn(process.env.PYTHON || 'python', ['-B', '-X', 'utf8', '-u', '-c', `
import json, sys
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Thread
from server import HuinengServer
project = Path("projects/power-room")
with TemporaryDirectory() as tmp:
    with HuinengServer(0, Path(tmp) / "test.sqlite3", dist=project/"web", instance_id="qa-room") as server:
        server.project_release = json.loads((project/"legacy-project.json").read_text(encoding="utf-8"))
        worker = Thread(target=server.serve_forever, args=(0.01,))
        worker.start()
        print(server.server_port)
        sys.stdin.buffer.read(1)
        server.shutdown()
        worker.join()
`], { cwd:fileURLToPath(new URL('../', import.meta.url)), windowsHide:true, stdio:['pipe','pipe','inherit'] })
const exited = once(child, 'exit')
const button = (page, name) => page.getByRole('button', { name, exact:true })
const field = (page, name) => page.locator('input[name="' + name + '"]')
const password = async (page, value) => {
  await field(page, 'password').fill(value)
  await field(page, 'confirmPassword').fill(value)
}
const adminSecret = 'TempAdmin-Only-541'
const userSecret = 'TempViewer-Only-542'
const changed = 'ChangedViewer-Only-543'
let browser
try {
  const lines = createInterface({ input:child.stdout })
  const { value:port } = await lines[Symbol.asyncIterator]().next()
  assert.match(port, /^\d+$/)
  const origin = 'http://127.0.0.1:' + port
  const accounts = origin + '/accounts.html'
  browser = await chromium.launch(process.env.EDGE_PATH ? { executablePath:process.env.EDGE_PATH } : { channel:'msedge' })
  const admin = await browser.newPage({ viewport:{ width:1366, height:850 } })
  const reader = await browser.newPage({ viewport:{ width:390, height:844 } })
  const errors = []
  for (const page of [admin, reader]) {
    page.setDefaultTimeout(7000)
    page.on('pageerror', err => errors.push(err.message))
    page.on('request', req => {
      const url = new URL(req.url())
      if (url.origin !== origin || /password/i.test(url.search) || url.href.includes('Only-54')) errors.push('Unexpected request')
    })
  }
  const userCall = async path => reader.request.get(origin + path)
  const login = async (page, secret) => {
    await field(page, 'username').fill('qa.viewer')
    await field(page, 'password').fill(secret)
    await button(page, '登录').click()
  }
  await admin.goto(accounts)
  await field(admin, 'username').fill('qa.admin')
  await field(admin, 'name').fill('测试管理员')
  await password(admin, adminSecret)
  await admin.getByRole('checkbox').check()
  await button(admin, '启用管理员账号').click()
  await button(admin, '新增子账号').click()
  await field(admin, 'username').fill('qa.viewer')
  await field(admin, 'name').fill('值守员')
  await password(admin, userSecret)
  await button(admin, '保存').click()
  await admin.getByText('请至少选择一项查看权限。').waitFor()
  await button(admin, '值守屏账号').click()
  await button(admin, '保存').click()
  await admin.getByText('待改密').waitFor()

  await reader.goto(accounts + '?return=' + encodeURIComponent('/#/display'))
  await login(reader, userSecret)
  await reader.getByRole('heading', { name:'修改初始密码' }).waitFor()
  assert.equal((await userCall('/api/telemetry')).status(), 403)
  await field(reader, 'currentPassword').fill(userSecret)
  await password(reader, changed)
  await button(reader, '修改并继续').click()
  await reader.waitForURL(origin + '/#/display')
  assert.deepEqual((await (await userCall('/api/session')).json()).user.permissions, ['monitor.view'])
  assert.equal((await userCall('/api/telemetry')).status(), 200)
  for (const path of ['/api/accounts', '/api/permission-groups', '/api/history?point=in1.p&hours=1', '/api/alarms']) {
    assert.equal((await userCall(path)).status(), 403)
  }
  await reader.goto(accounts + '?return=' + encodeURIComponent('https://example.com/#/display'))
  await reader.getByRole('heading', { name:'个人账号' }).waitFor()
  assert.equal(reader.url(), accounts)
  assert.equal(await reader.evaluate(() => document.documentElement.scrollWidth), 390)
  assert.equal(await button(reader, '新增子账号').count(), 0)
  await button(admin, '编辑权限').click()
  await button(admin, '全站只读').click()
  await admin.getByLabel('告警记录').uncheck()
  await button(admin, '保存').click()
  await admin.getByText('已启用').waitFor()
  assert.equal((await userCall('/api/history?point=in1.p&hours=1')).status(), 200)
  assert.equal((await userCall('/api/alarms')).status(), 403)

  await admin.setViewportSize({ width:320, height:760 })
  assert.equal(await admin.evaluate(() => document.documentElement.scrollWidth), 320)
  await button(admin, '停用').click()
  await button(admin, '停用子账号').click()
  await admin.getByText('已停用').waitFor()
  assert.equal((await userCall('/api/telemetry')).status(), 401)
  await button(admin, '启用').click()
  await button(admin, '启用子账号').click()
  await admin.getByText('已启用').waitFor()
  await reader.reload()
  await login(reader, changed)
  await button(reader, '退出登录').click()
  await button(reader, '登录').waitFor()
  await login(reader, changed)
  await button(reader, '退出登录').waitFor()
  await button(admin, '重置密码').click()
  await password(admin, userSecret)
  await button(admin, '保存').click()
  await admin.getByText('待改密').waitFor()
  assert.equal((await userCall('/api/telemetry')).status(), 401)
  await reader.reload()
  await login(reader, userSecret)
  await reader.getByRole('heading', { name:'修改初始密码' }).waitFor()
  await button(admin, '退出登录').click()
  await button(admin, '登录').waitFor()
  assert.equal((await admin.request.get(origin + '/api/accounts')).status(), 401)
  assert.deepEqual(errors, [])
  console.log('配电房管理员、值守屏、细分权限、改密、停用、重置和退出通过')
} finally {
  await browser?.close()
  child.stdin.end()
  await exited
}
