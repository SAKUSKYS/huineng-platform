// Build the station first. No customer database, login or gateway is required.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { chromium } from 'playwright-core'

const service = spawn('python', ['-B', '-X', 'utf8', '-u', '-c', `
from server import HuinengServer
from tempfile import TemporaryDirectory
from pathlib import Path
from threading import Thread
import sys
with TemporaryDirectory() as tmp:
    with HuinengServer(0, Path(tmp)/'example.sqlite3', dist=Path(sys.argv[1])) as app:
        Thread(target=app.serve_forever, daemon=True).start()
        print(app.server_port)
        try:
            sys.stdin.readline()
        finally:
            app.shutdown()
`, resolve(process.env.STATION_BUILD || 'dist')], { stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true })
const exit = once(service, 'exit')
const port = createInterface({ input:service.stdout })
let browser
try {
  const [number] = await Promise.race([once(port, 'line'), exit])
  assert.match(number, /^\d+$/)
  const base = 'http://127.0.0.1:' + number
  browser = await chromium.launch({channel:process.env.MOBILE_TEST_BROWSER || 'msedge'})
  const page = await browser.newPage({viewport:{width:1893, height:915}, reducedMotion:'reduce'})
  const errors = []
  page.on('pageerror', e => errors.push(e.message))
  page.setDefaultTimeout(7000)
  const choose = async code => {
    await page.locator('.hn-language-button:visible').click()
    await page.locator('#hn-language-menu [lang="' + code + '"]').click()
    assert.equal(await page.locator('html').getAttribute('lang'), code)
  }
  await page.goto(base + '/#/login')
  await page.locator('.access-masthead .hn-language-button').waitFor()
  const account = page.locator('.account-access-form input').first()
  await account.fill('演示输入')
  await choose('en')
  assert.equal(await account.inputValue(), '演示输入')
  assert.equal(await page.locator('h1').innerText(), 'Sign in')
  await page.goto(base + '/#/energy?view=efficiency')
  await page.locator('.efficiency-page').waitFor()
  assert.equal(await page.locator('html').getAttribute('lang'), 'en')
  const controls = await page.locator('.energy-button').evaluateAll(nodes => nodes.map(n => {
    const style = getComputedStyle(n)
    return [style.display,style.appearance,style.borderTopStyle]
  }))
  assert.ok(controls.length && controls.every(([display,appearance,border]) =>
    ['flex','inline-flex'].includes(display) && appearance === 'none' && border === 'solid'))
  const find = page.locator('.nav-lookup input')
  await find.fill('Equipment register')
  await page.locator('#platform-sidebar a[href="#/devices"]:visible').first().waitFor()
  await find.clear()
  await choose('ja')
  await page.reload()
  await page.locator('.efficiency-page').waitFor()
  assert.equal(await page.locator('html').getAttribute('lang'), 'ja')
  await choose('zh-CN')
  await page.getByText('用能分析',{exact:true}).first().waitFor()
  assert.deepEqual(errors, [])
  console.log('正式站登录输入、三语切换、菜单搜索和独立加载的节能按钮通过')
} finally {
  await browser?.close()
  port.close()
  service.stdin.end()
  await exit
}
