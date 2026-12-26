// Only disposable loopback servers and a fresh database are used here.
// Set API_CONSOLE_BUILD to a staged customer build, then run with Node.
import { chromium } from 'playwright-core'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir } from 'node:fs/promises'
import assert from 'node:assert/strict'

const source = `
from contextlib import ExitStack
from pathlib import Path
from secrets import token_urlsafe
from threading import Thread
from tempfile import TemporaryDirectory
from provider.server import ProviderServer
from server import HuinengServer
import sys
with ExitStack() as stack:
    root = Path(stack.enter_context(TemporaryDirectory()))
    provider = stack.enter_context(ProviderServer(0, 1))
    project = stack.enter_context(HuinengServer(0, root/'test.db', dist=sys.argv[1],
        gateway=dict(id="test", mode="simulation", push=True, port=1, secret=token_urlsafe(32))))
    for server in (project,provider):
        Thread(target=server.serve_forever, args=(0.05,), daemon=True).start()
        stack.callback(server.shutdown)
    print(f'{project.server_port} {provider.server_port}',flush=True)
    sys.stdin.readline()
`
const build = process.env.API_CONSOLE_BUILD || 'projects/enterprise-demo/build'
const out = process.env.API_CONSOLE_CAPTURES
if (out) await mkdir(out,{recursive:true})
const worker = spawn('python',['-u','-c',source,build],{stdio:['pipe','pipe','inherit']})
const ready = Promise.race([once(worker.stdout,'data'),once(worker,'exit').then(() => { throw Error('服务未启动') })])
let browser
try {
  const [project,provider] = (await ready)[0].toString().trim().split(' ')
  browser = await chromium.launch({channel:'msedge'})
  for (const [key, port, hash] of [['project',project,'#/settings?tab=api'],['provider',provider,'#/api']]) {
    const page = await browser.newPage({ viewport:{ width:1440, height:900 }, reducedMotion:'reduce' })
    page.setDefaultTimeout(7000)
    const errors = []
    page.on('pageerror', e=>errors.push(e.message))
    await page.addInitScript(() => Object.defineProperty(navigator,'clipboard',{ value:{
      writeText: async value => { window.copied = value },
    }}))
    const origin = 'http://127.0.0.1:' + port
    const api = page.locator('.api-console')
    const usage = api.locator('.ac-usage')
    let catalogCalls = 0
    const catalogUrl = origin + '/api/api-catalog'
    page.on('request', r => { if (r.url() === catalogUrl) catalogCalls++ })
    const refresh = async path => {
      const response = page.waitForResponse(r => r.url() === catalogUrl)
      await api.getByRole('button',{name:'刷新目录'}).click()
      const entry = (await (await response).json()).items.find(item => item.path === path && item.method === 'GET')
      await usage.locator('.ac-usage-summary').waitFor()
      assert.equal(await usage.locator('time').nth(1).getAttribute('datetime'),new Date(entry.usage.asOf).toISOString())
      assert.equal(await usage.locator('dd').first().innerText(),entry.usage.requests.toLocaleString('zh-CN'))
      const rows = usage.locator('tbody tr')
      assert.equal(await rows.count(),entry.usage.recent.length)
      for (const [i, item] of entry.usage.recent.entries()) {
        assert.equal(await rows.nth(i).locator('time').getAttribute('datetime'),new Date(item.at).toISOString())
        assert.deepEqual((await rows.nth(i).locator('td').allTextContents()).slice(1),[String(item.status),item.elapsedMs+' ms'])
      }
      return entry.usage
    }
    const run = api.getByRole('button',{name:'发送请求'})
    const search = api.getByRole('searchbox',{name:'搜索接口'})
    const shot = async id => {
      if (out) await page.screenshot({path:out + '/' + key + '-' + id + '.png'})
    }
    const directory = page.waitForResponse(r => r.url() === origin + '/api/api-catalog')
    await page.goto(origin + '/' + hash)
    const catalog = await directory
    assert.equal(catalog.status(),200)
    assert.equal(catalog.request().headers()['x-role'], key === 'project' ? 'operator' : undefined)
    try {
      await usage.waitFor()
      const snapshot = await usage.innerText()
      await run.click()
      await api.locator('.ac-output').waitFor()
      await shot('health')
      assert.match(await api.locator('.ac-status').innerText(),/HTTP 200/)
      assert.equal(JSON.parse(await api.locator('.ac-output').innerText()).ok,true)
      await api.getByRole('button',{name:'复制响应'}).click()
      assert.equal(await page.evaluate(()=>window.copied),await api.locator('.ac-output').innerText())
      assert.equal(await usage.innerText(),snapshot)
      await search.fill('/API/heALth')
      assert.equal(await api.locator('.ac-list mark').first().textContent(),'/api/health')
      assert.equal(JSON.parse(await api.locator('.ac-output').innerText()).ok,true)
      await search.fill('')
      assert.equal(await api.locator('mark').count(),0)
      assert.equal(catalogCalls,1)
      for (let i = 0; i < 5; i++) {
        await run.click()
        await api.locator('.ac-output').waitFor()
      }
      const health = await refresh('/api/health')
      assert.ok(health.requests>=6)
      assert.equal(health.recent.length,5)
      await shot('usage')
      if (key === 'project') {
        const fields = api.locator('.ac-fields')
        const order = (await catalog.json()).items.find(item => item.method === 'GET' && item.path === '/api/workorders')
        assert.ok(order.detailFields.length)
        await search.fill('/api/workorders ' + order.detailFields[0])
        assert.deepEqual((await fields.locator('span').allTextContents()).slice(0, 2), ['列表字段', '详情字段'])
        assert.deepEqual((await fields.nth(1).locator('code').textContent()).split(/\s+/), [...new Set(order.detailFields)])
        await search.fill('/api/history transport')
        assert.equal(await fields.locator('mark').first().textContent(),'transport')
        assert.deepEqual(await fields.locator('span').allTextContents(), ['响应字段', '按需返回'])
        const [regular, optional] = (await fields.locator('code').allTextContents()).map(row => row.split(/\s+/))
        assert.ok(regular.includes('samples') && optional.includes('recent') && optional.includes('transport'))
        assert.equal(new Set([...regular, ...optional]).size, regular.length + optional.length)
        await search.fill('/api/history')
        assert.equal(await api.getByRole('combobox',{name:'分辨率'}).innerText(),'请选择')
        const params = new URL((await api.locator('.ac-path code').last().innerText()),origin)
        assert.equal(params.searchParams.get('point'),'in1.p')
        assert.equal(params.searchParams.get('hours'),'1')
        assert.ok(!params.searchParams.has('resolution') && !params.searchParams.has('recent'))
        await api.getByRole('button',{name:'复制 URL'}).click()
        assert.equal(await page.evaluate(()=>window.copied),params.href)
        await run.click()
        await api.locator('.ac-output').waitFor()
        await shot('history')
        assert.match(await api.locator('.ac-status').innerText(),/HTTP 200/)
        await api.getByLabel('结束时间（毫秒时间戳）').fill('123')
        assert.ok(await api.locator('.ac-output').isHidden())
        await run.click()
        await api.locator('.ac-output').waitFor()
        assert.match(await api.locator('.ac-status').innerText(),/HTTP 400/)
        const failed = await refresh('/api/history')
        assert.ok(failed.failures>=1)
        assert.equal(await search.inputValue(),'/api/history')
        assert.equal(await usage.locator('tbody tr').first().locator('.ac-failed').innerText(),'400')
        await shot('failed')
        await api.getByLabel('结束时间（毫秒时间戳）').fill('')
        await page.setViewportSize({width:390,height:844})
        await api.getByRole('combobox',{name:'测点编码'}).click()
        await page.getByRole('searchbox',{name:'搜索测点编码'}).fill('out1.thd')
        await shot('point-search')
        await page.getByRole('option',{name:'out1.thdi',exact:true}).click()
        assert.equal(await api.getByRole('combobox',{name:'测点编码'}).innerText(),'out1.thdi')
        assert.ok(await api.evaluate(e=>e.scrollWidth<=e.clientWidth+1))
        const history = page.waitForResponse(r=>r.url().startsWith(origin + '/api/history?point=out1.thdi&'))
        await run.click()
        assert.equal((await history).status(),200)
        await page.setViewportSize({width:1440,height:900})
        await search.fill('/api/session')
        assert.equal(await run.count(),0)
        await search.fill('/api/project-runtime')
        const runtime = page.waitForResponse(r=>r.url()===origin + '/api/project-runtime')
        await run.click()
        assert.equal((await runtime).request().headers()['x-role'],'operator')
        await api.locator('.ac-output').waitFor()
        assert.match(await api.locator('.ac-status').innerText(),/HTTP 200/)
      }
      await search.fill(key==='project'?'/api/publish':'/api/service-status/check')
      await usage.getByText('本次启动后暂无调用记录').waitFor()
      assert.equal(await run.count(),0)
      assert.equal(await api.locator('.ac-output').count(),0)
      await search.fill('不存在的接口')
      await api.getByText('未找到匹配的接口').waitFor()
      await search.fill('/api/health')
      await page.route('**/api/health', async route => {
        await new Promise(resolve=>setTimeout(resolve,400))
        await route.continue().catch(()=>{})
      })
      await run.click()
      await api.getByRole('button',{name:'取消',exact:true}).click()
      await page.waitForTimeout(500)
      assert.equal(await api.locator('.ac-status').innerText(),'已取消')
      await search.fill('')
      await run.click()
      await api.locator('.ac-output').waitFor()
      await page.setViewportSize({width:390,height:844})
      assert.ok(await api.evaluate(e=>e.scrollWidth<=e.clientWidth+1))
      assert.ok(await usage.evaluate(e=>e.scrollWidth<=e.clientWidth+1))
      await shot('mobile')
      await usage.scrollIntoViewIfNeeded()
      await shot('mobile-usage')
      if (key === 'project') {
        let calls = 0
        await page.route('**/api/api-catalog', route => { calls++; return route.abort() })
        await page.route('**/api/session', route => route.fulfill({ json:{
          mode:'authenticated', canSetup:false, user:{ id:'limited', name:'只读账号', username:'limited',
            administrator:false, permissions:['monitor.view'], siteScope:'all', mustChangePassword:false },
        }}))
        await page.reload()
        await page.getByText('当前账号或站点未开放此项设置。').waitFor()
        assert.equal(await api.count(),0)
        assert.equal(await page.locator('.settings-sections a[href*="tab=api"]').count(),0)
        assert.equal(calls,0)
      }
      assert.deepEqual(errors,[])
      console.log(key, '目录、只读请求、调用统计、最近请求、参数、复制、取消、文档和窄屏通过')
    } catch (e) {
      await shot('error')
      console.error(errors)
      throw e
    } finally { await page.close() }
  }
} finally {
  await browser?.close()
  worker.stdin.end()
}
