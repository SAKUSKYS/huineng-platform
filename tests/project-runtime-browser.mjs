// Read-only checks. Pass temporary customer origins as arguments, or use the four local demos.
import assert from 'node:assert/strict'
import { mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium } from 'playwright-core'

const origins = process.argv.slice(2)
if (!origins.length) for (const port of [18731,18741,18751,18761]) origins.push('http://127.0.0.1:' + port)
const captures = process.env.PROJECT_CAPTURES
if (captures) await mkdir(captures, { recursive: true })
const browser = await chromium.launch(process.env.HUINENG_TEST_BROWSER ?
  { executablePath: process.env.HUINENG_TEST_BROWSER } : { channel: 'msedge' })
const button = (root, name) => root.getByRole('button', { name, exact: true })
const endpoint = '/api/project-runtime'
const direct = '/#/settings?tab=runtime'
const label = '项目运行状态'
async function inspect(origin, full) {
  const page = await browser.newPage({ viewport: { width:1366, height:768 }, reducedMotion:'reduce' })
  page.setDefaultTimeout(6500)
  const requests = [], errors = []
  page.on('pageerror', error => errors.push(error.message))
  page.on('request', request => {
    if (new URL(request.url()).pathname === endpoint) requests.push(request)
  })
  const nav = page.getByRole('navigation', { name:'设置分区' })
  const panel = page.getByRole('region', { name:label })
  const combo = name => panel.locator('button[role="combobox"]').and(panel.getByRole('combobox', { name, exact:true }))
  const choose = async (name, search, text) => {
    await combo(name).click()
    await page.getByRole('searchbox', { name:'搜索选项' }).fill(search)
    await page.getByRole('option', { name:text, exact:true }).click()
    assert.equal(await combo(name).innerText(), text)
  }
  const link = nav.getByRole('link', { name:label })
  const snap = async suffix => {
    // Wait for resize observers and the responsive navigation to finish layout.
    const widths = await panel.evaluate(async el => {
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
      const main = el.closest('main')
      return { panel: el.scrollWidth - el.clientWidth, document: document.documentElement.scrollWidth - innerWidth,
        main: main.scrollWidth - main.clientWidth }
    })
    assert.ok(widths.panel <= 1 && widths.document <= 0 && widths.main <= 1, suffix + ' ' + JSON.stringify(widths))
    if (captures) await page.screenshot({ path:join(captures, 'runtime-' + new URL(origin).port + '-' + suffix + '.png') })
  }
  try {
    await page.goto(origin + '/#/settings')
    await link.waitFor()
    assert.equal(requests.length, 0)
    await nav.getByRole('searchbox').fill('sqlite')
    const payload = page.waitForResponse(origin + endpoint)
    await link.click()
    const response = await payload
    assert.ok(response.ok(), String(response.status()))
    assert.equal(response.request().method(), 'GET')
    assert.equal(response.request().headers()['x-role'], 'operator')
    assert.equal(page.url(), origin + direct)
    const snapshot = await response.json()
    await panel.locator('.check').first().waitFor()
    assert.equal(await panel.locator('.check').count(), snapshot.components.length)
    assert.ok((await panel.innerText()).includes(snapshot.project.name))
    const details = panel.locator('#runtime-detail')
    const current = details.locator('#runtime-component')
    assert.equal(await current.innerText(), '采集网关')
    await snap('dark')
    if (full) {
      for (const item of snapshot.components) {
        await button(panel, item.name + '详情').click()
        assert.equal(await current.innerText(), item.name)
        const info = item.inspection
        assert.ok(info?.route.length, item.name)
        assert.deepEqual(await details.locator('.route li').allTextContents(), info.route)
        const route = await details.locator('.route').innerText()
        assert.ok(route.includes(info.direction) && route.includes(info.protocol))
        const chart = details.getByRole('slider', { name: item.name + '近期巡检' })
        if (item.observations?.length) {
          await chart.press('Home')
          assert.equal(await chart.getAttribute('aria-valuenow'), '1')
          await chart.press('End')
          assert.equal(await chart.getAttribute('aria-valuenow'), await chart.getAttribute('aria-valuemax'))
          await button(details,'逐次记录').click()
          await details.getByRole('table', {name:'逐次巡检记录'}).waitFor()
          await button(details,'逐次记录').click()
        }
        if (await button(details, '缓存与补传').count()) {
          await button(details, '缓存与补传').click()
          if (info.facts.some(f => f.label === '待补传')) await details.getByText('待补传', { exact:true }).waitFor()
          assert.ok(await details.locator('dt:visible').count())
          await snap('queue')
        }
        for (const table of info.tables) {
          const category = table.title === '历史统计覆盖' ? '历史存储' : table.title
          if (await button(details, category).count()) await button(details, category).click()
          const region = details.getByRole('region', { name:table.title, exact:true })
          await region.waitFor()
          assert.deepEqual(await region.locator('th').allTextContents(), table.columns)
          assert.ok(await region.locator('tbody tr').count())
          if (item.id === 'telemetry') await snap('devices')
        }
      }
    }
    await choose('时间轴范围', '24', '近 24 小时')
    const timeline = panel.getByRole('slider', { name:'SQLite 业务库状态时间轴' })
    await timeline.press('Home')
    assert.equal(await timeline.inputValue(), '0')
    await timeline.press('End')
    assert.equal(await timeline.inputValue(), '287')
    await button(panel, 'SQLite 业务库详情').press('Enter')
    await panel.getByText('日志模式').waitFor()
    await button(panel, '查看运行记录').click()
    await combo('记录组件').filter({hasText:'SQLite 业务库'}).waitFor()
    await button(panel, '采样记录').click()
    await panel.locator('.sample:not(.labels)').first().waitFor()
    const file = page.waitForEvent('download')
    await button(panel, '导出 CSV').click()
    const csv = await readFile(await (await file).path(), 'utf-8')
    assert.ok(csv.includes('SQLite 业务库') && csv.includes('SQLite 峰值') && !csv.includes('采集网关'))
    await choose('组件分类', '连接', '外部连接')
    assert.equal(await panel.locator('.check').count(), snapshot.components.filter(x => x.group === 'connection').length)
    await choose('组件分类', '全部', '全部组件')
    await page.evaluate(() => window.huinengAppearance.write({ mode:'light', shape:'glass-v3' }))
    await page.setViewportSize({ width:1580, height:960 })
    await panel.evaluate(el => { el.closest('main').scrollTop = 0 })
    await snap('glass')
    await page.setViewportSize({ width:390, height:844 })
    await snap('narrow')
    await page.setViewportSize({ width:320, height:720 })
    await snap('compact')
    await choose('当前状态', '正常', '正常')
    await choose('当前状态', '全部', '全部状态')
    await choose('记录组件', 'api', '项目接口')
    await choose('记录组件', 'sqlite', 'SQLite 业务库')
    await snap('records')
    const db = snapshot.components.find(item => item.id === 'database')
    const inventory = details.getByRole('region', { name:'本机备份', exact:true })
    const backupInfo = db.inspection?.tables.find(t => t.title === '本机备份')
    if (db.inspection?.facts.some(f => f.label === '本机备份')) {
      await button(panel, '本机备份').and(panel.locator('.metrics button')).click()
      assert.equal(page.url(), origin + direct + '&component=database')
      assert.equal(await current.innerText(), db.name)
      if (backupInfo) {
        await inventory.waitFor()
        assert.deepEqual(await inventory.locator('th').allTextContents(), backupInfo.columns)
        assert.equal(await inventory.locator('tr td:first-child').count(), backupInfo.rows.length)
        await snap('backup-live')
      } else {
        await details.getByText('本机备份', { exact:true }).waitFor()
      }
      await page.reload()
      await current.filter({ hasText:db.name }).waitFor()
      assert.equal(await current.innerText(), db.name)
      await button(panel, '采集网关详情').click()
      assert.equal(await current.innerText(), '采集网关')
      assert.equal(page.url(), origin + direct)
    }
    if (full) {
      // Only the browser receives these fixtures. Leave the underlying database untouched.
      const sample = structuredClone(snapshot)
      const info = sample.components.find(item => item.id === 'database').inspection
      const columns = ['生成时间','来源','版本','大小','文件状态','最近完整校验']
      const rows = [
        ['2026-12-27 12:45:23','手动','1.12.3','1,212.30 MiB','已完整校验','2026-12-27 13:25:13'],
        ['2026-12-26 12:45:23','升级前','1.12.2','940.31 MiB','创建快检','—'],
        ['2026-12-25 12:45:23','手动','1.12.2','928.11 MiB','清单已变化','2026-12-25 12:45:25'],
        ['2026-12-24 12:45:23','手动','1.12.2','896.51 MiB','文件缺失','—'],
      ]
      info.facts = info.facts.filter(f => !['本机备份','最近备份状态'].includes(f.label))
      info.facts.push({label:'本机备份',value:rows[0][0]}, {label:'最近备份状态',value:rows[0][4]})
      info.tables = info.tables.filter(t => t.title !== '本机备份')
      info.tables.push({ title:'本机备份', columns, rows })
      const showCopies = route => route.fulfill({ json:sample })
      await page.route(origin + endpoint, showCopies)
      await page.setViewportSize({ width:1440, height:1040 })
      await page.goto(origin + direct + '&component=database')
      await page.reload()
      await inventory.waitFor()
      assert.deepEqual(await inventory.locator('tbody [data-state]').evaluateAll(els => els.map(e => e.dataset.state)),
        ['ok','unknown','warning','warning'])
      await button(details, '详细参数').click()
      assert.ok(await inventory.isHidden())
      await panel.locator('.metrics button').click()
      await inventory.waitFor()
      for (const width of [1440,1340,1110,1070,768,390,320]) {
        await page.setViewportSize({ width, height:width > 800 ? 1040 : 820 })
        await inventory.scrollIntoViewIfNeeded()
        await snap('backup-' + width)
        assert.ok(await inventory.evaluate(el => el.scrollWidth <= el.clientWidth + 1))
      }
      info.tables.pop()
      info.facts.pop()
      info.facts.at(-1).value = '登记异常'
      await button(panel,'刷新').click()
      await details.getByText('登记异常', { exact:true }).waitFor()
      assert.equal(await inventory.count(), 0)
      assert.equal(await panel.locator('.metrics button').getAttribute('data-state'), 'warning')
      const storage = details.locator('.storage')
      const coverage = storage.getByRole('region', { name:'历史统计覆盖' })
      const replicaFields = ['历史副本','待同步时段','最近同步','副本心跳','副本核对']
      const queryFields = ['历史查询策略','最近查询库','查询核对','查询时间']
      const query = storage.locator('dl[aria-label="历史查询"]')
      const setQuery = (policy,source,check,time) => {
        info.facts = info.facts.filter(f => !queryFields.includes(f.label))
        const values = [policy,source,check,time]
        info.facts.push(...queryFields.map((label,i) => ({ label, value:values[i] })))
      }
      info.tables = info.tables.filter(t => t.title !== '历史统计覆盖')
      info.facts = info.facts.filter(f => !replicaFields.includes(f.label) && !queryFields.includes(f.label))
      await button(panel, '刷新').click()
      await button(panel, '刷新').waitFor()
      assert.equal(await button(details,'历史存储').count(), 0)
      const queryTime = '2026-12-28 18:01:05'
      setQuery('本机查询','SQLite','本机查询',queryTime)
      await button(panel,'刷新').click()
      await button(details,'历史存储').press('Enter')
      await storage.getByText('暂无统计时段').waitFor()
      assert.deepEqual(await query.locator('dd').allTextContents(),['本机查询','SQLite',queryTime])
      assert.equal(await storage.locator('strong').count(),0)
      const replica = {label:'历史副本',value:'未启用'}
      info.facts.push(replica)
      setQuery('优先副本','SQLite','副本不可用',queryTime)
      await button(panel,'刷新').click()
      await query.getByText('副本不可用').waitFor()
      assert.equal(await storage.locator('strong').getAttribute('data-state'),'disabled')
      assert.equal(await storage.locator('dl[aria-label="副本同步"]').count(),0)
      assert.deepEqual(await query.locator('dd').allTextContents(),['优先副本','SQLite','副本不可用',queryTime])
      assert.equal(await query.getByText('副本不可用').getAttribute('data-state'),'warning')
      info.facts = info.facts.filter(f => !queryFields.includes(f.label))
      const coverageRows = [
        ['gateway-01','分钟','2026-12-03 00:00:00','2026-12-28 18:00:00'],
        ['gateway-01','小时','2026-11-03 00:00:00','2026-12-28 18:00:00'],
        ['gateway-02','小时','—','—'],
      ]
      info.tables.push({title:'历史统计覆盖',columns:['网关','粒度','最早时段','最近时段'],rows:coverageRows})
      info.facts.push({label:'待同步时段',value:'0'}, {label:'最近同步',value:'2026-12-28 18:00:15'},
        {label:'副本心跳',value:'2026-12-28 18:00:18'}, {label:'副本核对',value:'2026-12-28 18:00:12'})
      for (const [value,state] of [['初始化','unknown'],['追平中','unknown'],['待复核','warning'],
        ['连接异常','error'],['心跳超时','error'],['已同步','ok']]) {
        replica.value = value
        await button(panel,'刷新').click()
        await storage.getByText(value,{exact:true}).waitFor()
        assert.equal(await storage.locator('strong').getAttribute('data-state'),state)
        assert.match(await storage.innerText(),/本机业务库\s*SQLite/)
        assert.equal(await query.count(),0)
        assert.deepEqual(await coverage.locator('td').allTextContents(),coverageRows.flat())
        const labels = await details.locator('dt').allTextContents()
        assert.deepEqual(labels.filter(k => replicaFields.includes(k)),replicaFields.slice(1))
        if (state === 'warning') {
          await storage.scrollIntoViewIfNeeded()
          await snap('storage-glass')
        }
      }
      assert.equal(await storage.locator('dd').first().innerText(),'0')
      assert.equal(await button(details,'历史统计覆盖').count(),0)
      for (const [policy,source,result,state] of [
        ['双库核对','—','尚未核对','disabled'],['双库核对','SQLite','结果不符','error'],
        ['优先副本','SQLite','归属不符','error'],['本机查询','—','配置异常','error'],
        ['双库核对','SQLite','查询繁忙','warning'],['优先副本','SQLite','查询超时','warning'],
        ['优先副本','SQLite','副本滞后','warning'],['优先副本','MySQL','一致','ok'],
      ]) {
        const time = source === '—' ? '—' : queryTime
        setQuery(policy,source,result,time)
        await button(panel,'刷新').click()
        await query.getByText(result,{ exact:true }).waitFor()
        assert.deepEqual(await query.locator('dd').allTextContents(),[policy,source,result,time])
        assert.equal(await query.getByText(result).getAttribute('data-state'),state)
        assert.equal(await button(details,'历史存储').locator('svg').count(),['warning','error'].includes(state) ? 1 : 0)
        assert.equal(await storage.locator('strong').innerText(),'已同步')
        assert.deepEqual((await details.locator('dt').allTextContents()).filter(k => queryFields.includes(k)),queryFields)
      }
      assert.equal(await storage.locator('button,input,select').count(),0)
      await page.evaluate(() => window.huinengAppearance.write({ mode:'dark', shape:'electric-v1' }))
      for (const width of [1440,1110,768,390,320]) {
        await page.setViewportSize({ width, height:width > 800 ? 900 : 820 })
        await storage.scrollIntoViewIfNeeded()
        await snap('storage-' + width)
        assert.ok(await coverage.evaluate(el => el.scrollWidth <= el.clientWidth + 1))
      }
      const history = storage.getByRole('link',{name:'历史统计'})
      if (snapshot.project.id === 'enterprise-demo' || await history.count()) {
        assert.equal(await history.getAttribute('href'),'#/history?view=statistics')
        await history.click()
        await page.getByRole('region',{name:'历史统计'}).waitFor()
      }
      await page.unroute(origin + endpoint, showCopies)
      await page.goto(origin + direct)
      await page.setViewportSize({ width:1366, height:768 })
      await page.evaluate(() => window.huinengAppearance.write({ mode:'light', shape:'square' }))
      // Fault and access transitions are injected only into this browser context.
      let mode = 'outage'
      const change = { id:1, time:snapshot.serverTime, name:'SQLite 业务库', component:'database',
        previous:'error', status:'ok', summary:'业务库已恢复', durationMs:62000 }
      await page.route(origin + endpoint, route => {
        if (mode === 'outage') return route.abort()
        if (mode === 'forbidden') return route.fulfill({ status:403, json:{} })
        return route.fulfill({ json:{ ...snapshot, events:[change,...snapshot.events],
          intervalMs:1000, storageOk:mode !== 'disk', checkedAt:mode === 'old' ? snapshot.serverTime - 90000 : snapshot.checkedAt } })
      })
      await button(panel,'刷新').click()
      await panel.getByText('上次快照').waitFor()
      mode = 'disk'
      await button(panel,'重试').click()
      await panel.getByText(/运行记录存储异常/).waitFor()
      mode = 'old'
      await panel.getByText(/巡检超时/).waitFor()
      mode = 'ok'
      await button(panel,'状态变更').click()
      await choose('记录状态', '恢复', '异常恢复')
      await panel.getByText('业务库已恢复').first().waitFor()
      await panel.getByText('1 分 2 秒').first().waitFor()
      await snap('recovery')
      await nav.getByRole('link', { name:'外观' }).click()
      await panel.waitFor({state:'detached'})
      const paused = requests.length
      await page.waitForTimeout(1250)
      assert.equal(requests.length, paused)
      await link.click()
      await panel.locator('.check').first().waitFor()
      mode = 'forbidden'
      await panel.getByText(/没有查看权限/).waitFor()
      assert.equal(await panel.locator('.check,.records').count(), 0)
      const denied = requests.length
      await page.waitForTimeout(1250)
      assert.equal(requests.length, denied)
      let administrator = false, siteScope = 'all'
      await page.route(origin + '/api/session', route => route.fulfill({json:{ mode:'authenticated', user:{
        id:'browser', username:'browser', name:'验收', administrator, permissions:[], mustChangePassword:false, siteScope,
      } }}))
      for (const [admin,scope] of [[false,'all'],[true,[]],[true,['other']]]) {
        administrator = admin
        siteScope = scope
        await page.reload()
        await page.locator('.settings-status').first().waitFor()
        assert.equal(await link.count(), 0)
        assert.equal(await panel.count(), 0)
        assert.equal(requests.length, denied)
      }
      siteScope = ['@current-station']
      mode = 'ok'
      await page.route(origin + endpoint, showCopies)
      await page.reload()
      await panel.locator('.check').first().waitFor()
      assert.equal(requests.at(-1).headers()['x-role'], undefined)
      await button(panel,'SQLite 业务库详情').click()
      await button(details,'历史存储').click()
      await coverage.waitFor()
      assert.equal(await history.count(),0)
    }
    assert.deepEqual(errors, [])
    console.log(snapshot.project.id, snapshot.components.length, 'components, runtime checks passed')
  } finally { await page.close() }
}
try {
  for (const [index, origin] of origins.entries()) await inspect(new URL(origin).origin, index === 0)
} finally { await browser.close() }
