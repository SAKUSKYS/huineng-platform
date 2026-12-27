// Requires a compiled enterprise frontend. Only a disposable local customer DB is used.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, readFile } from 'node:fs/promises'
import { createInterface } from 'node:readline'
import { chromium } from 'playwright-core'

const fixture = spawn(process.env.PYTHON || 'python', ['-B', '-X', 'utf8', '-u', '-c', `
import json, os, sys
from pathlib import Path
from tests.test_customer_accounts import CustomerAccountTests
case = CustomerAccountTests()
try:
    case.setUp()
    dist = Path(os.environ.get("HUINENG_TEST_DIST", "projects/enterprise-demo/build")).resolve()
    assert (dist / "index.html").is_file()
    case.server.dist = dist
    case.server.project_release = dict(json.loads(Path("projects/enterprise-demo/project.json").read_text("utf-8")), mode="customer")
    print(case.origin, flush=True)
    sys.stdin.readline()
finally:
    case.doCleanups()
`], { stdio: ['pipe', 'pipe', 'inherit'] })
const done = once(fixture, 'exit')
const lines = createInterface({ input: fixture.stdout })[Symbol.asyncIterator]()
const out = process.env.HUINENG_TEST_SCREENSHOTS
const errors = []
let browser
try {
  const origin = (await lines.next()).value
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/)
  if (out) await mkdir(out, { recursive: true })
  browser = await chromium.launch({ channel: 'msedge' })
  const context = await browser.newContext({ viewport: { width: 1366, height: 850 },
    timezoneId: 'America/Los_Angeles', locale: 'zh-CN', reducedMotion: 'reduce' })
  const admin = await context.request.post(origin + '/api/session/setup', {
    headers: { Origin: origin }, data: { username: 'owner', password: randomUUID(), name: '值班主管' },
  })
  assert.equal(admin.status(), 200)
  const page = await context.newPage()
  page.setDefaultTimeout(6000)
  page.on('pageerror', err => errors.push(err.message))
  const book = () => context.request.get(origin + '/api/metering').then(r => r.json())
  const visible = text => page.getByText(text, { exact: true }).first().waitFor()
  const hit = name => page.getByRole('button', { name, exact: true }).click()
  const input = (name, value) => page.getByRole('dialog').getByLabel(name, { exact: true }).fill(value)
  const capture = async name => {
    const ok = await page.evaluate(() => {
      const main = document.querySelector('.metering-page')
      return document.body.scrollWidth <= window.innerWidth + 1 && main && main.scrollWidth <= main.clientWidth + 1
    })
    assert.ok(ok, name)
    if (out) await page.screenshot({ path: out + '/' + name + '.png' })
  }
  const now = new Date(Date.now() + 8 * 3_600_000)
  const current = now.toISOString().slice(0, 7)
  const previous = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1)).toISOString().slice(0, 7)
  await page.goto(origin + '/#/metering')
  await visible('尚未登记电总表')
  assert.equal((await book()).revision, 0)
  await hit('登记总表')
  await input('表计名称', '高压进线总表')
  await input('表计编号', 'A01')
  await input('倍率', '10')
  await input('日用量上限（kWh）', '250')
  await hit('登记表计')
  await visible('表计已登记。')
  async function append(at, bottom) {
    await hit('录入抄表')
    await input('抄表时刻（北京时间）', at + 'T00:00')
    await input('表底（kWh）', bottom)
    await hit('保存记录')
    await visible('抄表已保存。')
  }
  await append(previous + '-01', '100')
  await hit('登记换表')
  await input('抄表时刻（北京时间）', previous + '-14T13:00')
  await input('旧表终值（kWh）', '338.5')
  await input('新表起值（kWh）', '0')
  await input('新表倍率', '2.5')
  await input('新表编号', 'A02')
  await input('换表说明', '计量表轮换')
  await hit('保存记录')
  await visible('换表已登记。')
  await append(current + '-01', '444.5')
  await visible('A02')
  assert.equal((await book()).readings.length, 3)
  await capture('metering-readings-1366')
  await hit('账单归档')
  await hit('生成账单')
  await input('单价（元/kWh）', '0.88')
  await hit('归档账单')
  await visible('账单已归档。')
  const bill = (await book()).bills[0]
  assert.deepEqual([bill.period, bill.usage, bill.rate, bill.amount], [previous, '3496250000', 8800, '307670'])
  const download = page.waitForEvent('download')
  await hit('导出 CSV')
  const csv = await readFile(await (await download).path(), 'utf8')
  assert.ok(csv.includes('站点台账') && csv.includes('3076.7'))
  await page.reload()
  await visible(bill.id)
  assert.equal(await page.evaluate(() => Object.keys(localStorage).some(k => k.startsWith('huineng.metering.'))), false)
  await capture('metering-bills-1366')
  for (const width of [320, 390, 768, 1152]) {
    await page.setViewportSize({ width, height: 810 })
    await hit('抄表记录')
    await capture('metering-readings-' + width)
    await hit('账单归档')
    await capture('metering-bills-' + width)
  }
  await hit('抄表记录')
  await hit('新增分项表')
  await input('表计名称', '生产线 1')
  await input('表计编号', 'B01')
  await input('日用量上限（kWh）', '120')
  await hit('登记表计')
  await visible('暂无抄表记录')
  await visible('B01')
  assert.equal((await book()).revision, 6)
  for (const [label, code, unit] of [['蒸汽','S','t'], ['冷量','C','kWh'], ['压缩空气','A','Nm³']]) {
    await hit(label)
    await hit('登记总表')
    await input('表计名称', label + '进线')
    await input('表计编号', code + '21')
    await input('日用量上限（' + unit + '）', '200')
    await hit('登记表计')
    await visible(code + '21')
    await hit('录入抄表')
    await input('抄表时刻（北京时间）', previous + '-01T00:00')
    await input('表底（' + unit + '）', '15.65')
    await hit('保存记录')
    await visible('抄表已保存。')
    const record = await book()
    assert.equal(record.meters.at(-1).id, code+'-1')
    assert.equal(record.readings.at(-1).bottom,15650)
  }
  await page.reload()
  await visible('A21')
  assert.equal((await book()).revision, 12)
  assert.deepEqual(errors, [])
  console.log('Formal metering: customer setup, registration, readings, steam, cooling, compressed air, exchange, bill, CSV and 320–1366 px passed.')
} finally {
  await browser?.close()
  fixture.stdin.end()
  const [code] = await done
  assert.equal(code, 0)
}
