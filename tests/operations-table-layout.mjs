// Run from the project root with node tests/operations-table-layout.mjs
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { createServer } from 'vite'
import vue from '@vitejs/plugin-vue'

const now = Date.now()
const device = '1号进线'
const devices = [device]
const alarm = { id: 'A1', device, pointId: 'in1.i', level: 2, message: '电流越限', start: now - 60000,
  end: null, acknowledgedAt: null, workOrderId: null }
const plan = { id: 'P1', device, name: '检查进线柜温升及端子状态', intervalDays: 1, checklist: '检查端子',
  active: true, lastRun: null, nextDue: now, revision: 1 }
const feeds = {
  '/api/session': { mode: 'demo', canSetup: true, user: null },
  '/api/telemetry': { timestamp: now, source: 'simulation', points: [] },
  '/api/alarms': { source: 'simulation', events: [alarm, { ...alarm, id: 'A2',
    message: '三相电流持续超过额定范围，请复核进线柜保护整定及下游回路的用电负荷。'.repeat(4) }] },
  '/api/workorders': { devices, orders: [{ id: 'W1', device, title: '复核电流越限', alarmId: alarm.id,
    status: 'pending', priority: 'high', assignee: '', createdAt: now, updatedAt: now }] },
  '/api/inspections': { devices, plans: [plan] },
  '/api/inspection-records': { devices, records: [{ id: 'R1', device, planId: plan.id, planName: plan.name,
    dueAt: now, executedAt: now, result: 'normal', actor: '测试员', workOrderId: null }] },
}

async function checkTable(page, route, selector) {
  await page.evaluate(id => { location.hash = '#/' + id }, route)
  await page.locator(selector).first().waitFor()
  const table = page.locator('.ops-list-page table').first()
  for (const width of [1366, 681, 680, 390]) {
    await page.setViewportSize({ width, height: 850 })
    const problems = await table.evaluate(table => {
      const issues = []
      const compact = matchMedia('(max-width: 680px)').matches
      const rows = Array.from(table.tBodies[0].rows)
      if (compact) {
        if (table.scrollWidth > table.parentElement.clientWidth + 1) issues.push('横向溢出')
        if (rows.some(row => getComputedStyle(row).display !== 'grid')) issues.push('未切换为卡片')
      } else {
        for (const row of table.rows) {
          const bounds = row.getBoundingClientRect()
          for (const cell of row.cells) {
            const rect = cell.getBoundingClientRect()
            if (getComputedStyle(cell).display !== 'table-cell' || Math.abs(rect.top - bounds.top) > 1 ||
                Math.abs(rect.bottom - bounds.bottom) > 1) issues.push(`第 ${row.rowIndex + 1} 行第 ${cell.cellIndex + 1} 列边界错位`)
          }
        }
      }
      for (const row of rows) {
        const cell = row.lastElementChild
        const box = cell.getBoundingClientRect()
        for (const action of cell.children) {
          const rect = action.getBoundingClientRect()
          if (Math.abs(rect.top + rect.height / 2 - box.top - box.height / 2) > 1) issues.push('操作未居中')
        }
      }
      return issues
    })
    assert.deepEqual(problems, [], `${route} @ ${width}px ${problems.join('、')}`)
  }
}

const server = await createServer({
  configFile: false, root: 'projects/enterprise-demo', publicDir: '../../public', plugins: [vue()],
  cacheDir: '../../node_modules/.vite-operations-table', optimizeDeps: { entries: ['index.html'] },
  server: { host: '127.0.0.1', port: 0, watch: null, hmr: false, fs: { allow: [process.cwd()] } },
})
let browser
try {
  await server.listen()
  const origin = new URL(server.resolvedUrls.local[0]).origin
  browser = await chromium.launch({ channel: process.env.HUINENG_TEST_BROWSER_CHANNEL || 'msedge' })
  const page = await browser.newPage({ reducedMotion: 'reduce' })
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.route('**/*', route => {
    const url = new URL(route.request().url())
    if (url.origin !== origin) return route.abort()
    if (url.pathname.startsWith('/api/')) return route.fulfill({ json: feeds[url.pathname] ?? {} })
    return route.continue()
  })
  await page.goto(origin + '/#/alarms')
  await checkTable(page, 'alarms', '[data-alarm-id="A2"]')
  // Defects imports the shared operations stylesheet again after the alarm styles.
  await page.evaluate(() => { location.hash = '#/defects' })
  await page.locator('.ops-transfer-page').waitFor()
  await checkTable(page, 'alarms', '[data-alarm-id="A2"]')
  await checkTable(page, 'workorders', '[data-work-order-id]')
  await checkTable(page, 'inspections', '[data-inspection-plan-id]')
  await checkTable(page, 'inspection-records', '[data-inspection-record-id]')
  assert.deepEqual(errors, [])
  console.log('Passed operations table borders, action alignment and compact cards before and after lazy imports.')
} finally {
  await browser?.close()
  await server.close()
}
