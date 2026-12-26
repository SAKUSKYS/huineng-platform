// vite build --outDir .qa/access-build && node tests/access-review-browser.mjs
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir } from 'node:fs/promises'
import { createInterface } from 'node:readline'
import { join, resolve } from 'node:path'
import { testAccounts } from './accounts.mjs'
import { chooseField } from './select-fields.mjs'
import { chromium } from 'playwright-core'

const build = resolve(process.env.ACCESS_BUILD || '.qa/access-build')
const service = spawn('python', ['-B','-X','utf8','-u','-c',`
from server import HuinengServer
from tempfile import TemporaryDirectory
from pathlib import Path
from threading import Thread
import sys
with TemporaryDirectory() as directory:
    with HuinengServer(0, Path(directory) / "test.sqlite3", dist=Path(sys.argv[1])) as app:
        Thread(target=app.serve_forever, daemon=True).start()
        print(app.server_port)
        try:
            input()
        finally:
            app.shutdown()
`, build], { stdio: ['pipe','pipe','inherit'], windowsHide: true })
const exit = once(service, 'exit')
const port = createInterface({ input: service.stdout })
let browser
try {
  const [num] = await Promise.race([once(port,'line'), exit])
  assert.match(num, /^\d+$/)
  const base = 'http://127.0.0.1:' + num
  browser = await chromium.launch({ channel: 'msedge', headless: true })
  const page = await browser.newPage({ viewport: { width: 1366, height: 768 }, reducedMotion: 'reduce', timezoneId: 'America/New_York' })
  page.setDefaultTimeout(7000)
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.route('**/*', route => {
    const req = route.request()
    if (new URL(req.url()).origin !== base || req.method() !== 'GET') return route.abort()
    return route.continue()
  })
  const button = name => page.getByRole('button', { name, exact: true })
  const shot = async name => {
    if (!process.env.ACCESS_SHOTS) return
    await mkdir(process.env.ACCESS_SHOTS, { recursive: true })
    await page.screenshot({ path: join(process.env.ACCESS_SHOTS, name + '.png') })
  }
  const query = () => new URLSearchParams(page.url().split('?')[1])
  const roster = page.locator('[data-customer-account]')
  await page.goto(base + '/#/accounts')
  await roster.first().waitFor()
  await page.locator('.access-matrix').waitFor()
  await shot('roster')
  await chooseField(page, '筛选生效权限','alarms.manage')
  assert.equal(await roster.count(),1)
  assert.equal(await roster.first().getAttribute('data-customer-account'),'demo.operator')
  await button('清除筛选').click()
  await chooseField(page,'筛选站点范围','none')
  assert.equal(await roster.first().getAttribute('data-customer-account'),'demo.editor')
  await page.goto(base + '/#/permission-groups')
  await page.locator('.access-matrix').waitFor()
  await shot('groups')
  await page.locator('[data-customer-group="viewer"] td:nth-child(3) a').click()
  assert.equal(query().get('group'),'viewer')
  await roster.first().waitFor()
  assert.equal(await roster.count(),1)
  await page.goto(base + '/#/organization')
  await page.locator('[data-position]').first().waitFor()
  await shot('organization')
  await page.locator('[data-position] a').first().click()
  await roster.first().waitFor()
  assert.equal(await roster.count(),1)
  await roster.first().getByRole('link',{name:'审计'}).click()
  await button('详情').click()
  await shot('audit')
  await page.getByRole('link',{name:'核查对象权限'}).click()
  await roster.first().waitFor()
  assert.equal(query().get('user'),'demo-viewer')
  await button('清除筛选').click()
  await page.setViewportSize({width:390,height:844})
  await shot('mobile')
  const matrixEnd = page.locator('.access-matrix tbody tr').last()
  await matrixEnd.scrollIntoViewIfNeeded()
  assert.ok(await matrixEnd.evaluate(e => e.getBoundingClientRect().bottom <= innerHeight+1))
  assert.ok(await page.locator('.customer-access').evaluate(e=>e.scrollWidth<=e.clientWidth))
  assert.deepEqual(errors,[])
  await page.close()
  console.log('Cross-page account checks passed')
  process.env.HUINENG_TEST_DIST = build
  // The account suite routes all API requests to this temporary database.
  await testAccounts(browser,base,{ navigate: async (p,name,section) => {
    const nav = p.getByRole('navigation',{name:'业务导航'})
    const expand = p.getByRole('button',{name:'展开导航',exact:true})
    if (await expand.count()) await expand.click()
    const toggle = nav.getByRole('button',{name:section,exact:true})
    if (await toggle.getAttribute('aria-expanded')==='false') await toggle.click()
    await nav.getByRole('link',{name,exact:true}).click()
  },screenshot: async () => {} })
  console.log('Existing account tests passed')
} finally {
  await browser?.close()
  service.stdin.end('\n')
  await exit
}
