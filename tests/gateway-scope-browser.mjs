// Use an enterprise build, private SQLite files and two loopback publishers.
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'

const worker = spawn('python',['-B','-u','-X','utf8','-c',`
from pathlib import Path
import sys, shutil
from gateway.server import Handler
from project_release import read
from scripts.site_template import update_preview
from tests.test_distribution_channels import DistributionChannels
from tests.test_field_collection import eventually

room = DistributionChannels()
try:
    room.setUp()
    dist = room.root / 'web'
    shutil.copytree(sys.argv[1], dist)
    spec = read(Path("projects/power-room/project.json"))
    spec["modules"].remove("automation")
    update_preview(dist, {k:spec[k] for k in ("profile", "home", "modules")} |
                   {"name":spec["inventory"]["name"]})
    Handler.log_request = lambda *args: None
    room.start()
    room.site.dist = dist
    room.site.project_release = dict(spec, inventory=room.inventory, projectId="room",
                                     mode="demo", release="1.0.0")
    eventually(lambda: all(c["connected"] for c in room.call("/api/telemetry")["delivery"]["channels"]))
    print(room.site.server_port)
    for line in sys.stdin:
        room.gateways["outgoing"].publisher.set_link_paused(line.strip() == "pause")
finally:
    room.doCleanups()
`,process.env.HUINENG_TEST_DIST || 'projects/enterprise-demo/build'],{
  cwd:fileURLToPath(new URL('../',import.meta.url)),windowsHide:true,stdio:['pipe','pipe','inherit']
})
const stopped = once(worker, 'exit')
let browser, page
const errors = []
try {
  const [ready] = await Promise.race([once(worker.stdout, 'data'), stopped])
  const port = Number(String(ready).trim())
  assert.ok(port > 1024, 'dual gateway fixture did not start')
  const url = 'http://127.0.0.1:'+port+'/#/'
  browser = await chromium.launch({channel:process.env.BROWSER_CHANNEL || 'msedge'})
  page = await browser.newPage({viewport:{width:1366,height:820}})
  page.on('pageerror', error => errors.push(error.message))
  page.setDefaultTimeout(16000)
  const snapshot = async name => {
    if (process.env.HN_SCOPE_SHOTS) {
      await mkdir(process.env.HN_SCOPE_SHOTS, {recursive:true})
      await page.screenshot({animations:'disabled',path:process.env.HN_SCOPE_SHOTS+'/'+name+'.png'})
    }
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
  }
  const group = page.getByRole('group',{name:'采集网关筛选'})
  const pick = id => group.getByRole('button',{name:new RegExp(id)}).click()
  const waitState = (id,state) => group.getByRole('button',{name:new RegExp(id+'.*'+state)}).waitFor()
  const points = n => page.waitForFunction(n => document.querySelectorAll('[data-runtime-point]').length === n, n)
  await page.goto(url+'points')
  await waitState('outgoing','在线')
  await points(148)
  await snapshot('points')
  await pick('outgoing')
  await points(84)
  assert.match(page.url(), /gateway=outgoing/)
  assert.match(await page.locator('.gateway-scope a').getAttribute('href'), /gateway=outgoing/)
  const download = page.waitForEvent('download')
  await page.getByRole('button',{name:'导出 CSV'}).click()
  const csv = await readFile(await (await download).path(),'utf8')
  const lines = csv.trim().split(/\r?\n/)
  assert.equal(lines.length,85)
  assert.ok(lines.slice(1).every(row => row.includes('outgoing') && !row.includes('incoming')))
  await pick('incoming')
  await points(64)
  await pick('全部网关')
  await points(148)
  await page.goto(url+'devices')
  await waitState('outgoing','在线')
  const rows = page.locator('.device-table [data-device]')
  await rows.nth(8).waitFor()
  await snapshot('devices')
  worker.stdin.write('pause\n')
  await waitState('outgoing','断联')
  await waitState('incoming','在线')
  await snapshot('partial')
  await pick('outgoing')
  assert.equal(await rows.count(),4)
  assert.equal(await rows.locator('.device-status.disconnected').count(),4)
  await rows.first().locator('.device-identity a').click()
  const link = page.locator('.detail-communication a')
  await link.waitFor()
  assert.equal(await link.innerText(),'outgoing')
  assert.match(await link.getAttribute('href'),/gateway=outgoing/)
  await snapshot('detail')
  worker.stdin.write('resume\n')
  await page.locator('.detail-state.online').waitFor()
  await page.setViewportSize({width:390,height:844})
  await page.goto(url+'devices?gateway=outgoing')
  await waitState('outgoing','在线')
  assert.equal(await rows.count(),4)
  await snapshot('mobile-devices')
  await pick('incoming')
  assert.equal(await rows.count(),5)
  await page.goto(url+'points?gateway=outgoing')
  await points(84)
  await snapshot('mobile-points')
  await pick('incoming')
  await points(64)
  assert.deepEqual(errors,[])
  console.log('OK: 148 points, 9 devices, filters, CSV, outage isolation, recovery and mobile')
} catch (e) {
  console.error(page?.url(), await page?.locator('body').innerText().then(v=>v.slice(0,550)),errors)
  throw e
} finally {
  worker.stdin.end()
  await browser?.close()
  await stopped
}
