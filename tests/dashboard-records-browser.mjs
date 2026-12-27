import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { chromium } from 'playwright-core'
import { planningStation } from './planning-browser-fixture.mjs'

// Isolated gateway and project database, no customer account or external origin.
const station = await planningStation()
const origin = new URL(station.url).origin
const endpoint = origin + '/api/analysis/dashboards'
const account = { username: 'board-operator', password: randomUUID() }
const button = (page, name) => page.getByRole('button', { name, exact: true })
const ready = (page, text) => page.locator('.board-sync').filter({ hasText: text }).waitFor()
const errors = []
let browser
let writes = 0

async function open(width, first = false) {
  const page = await browser.newPage({ viewport: { width, height: 850 }, reducedMotion: 'reduce' })
  page.setDefaultTimeout(6500)
  page.on('pageerror', e => errors.push(e.message))
  page.on('request', r => { if (r.url() === endpoint && r.method() === 'POST') writes += 1 })
  const reply = await page.request.post(station.url + 'api/session/' + (first ? 'setup' : 'login'), {
    headers: { Origin: origin }, data: first ? { ...account, name: '配电值班' } : account,
  })
  assert.equal(reply.status(), 200)
  const { user } = await reply.json()
  if (first) await page.addInitScript(id => localStorage.setItem('huineng.my-dashboards.v1.' + id, JSON.stringify({
    selected: 'local-0', boards: Array.from({ length: 12 }, (_, index) => ({
      id: 'local-' + index, name: '配电房值班 ' + (index + 1), points: ['in1.p'],
    })),
  })), user.id)
  await page.goto(station.url + '#/my-dashboard')
  await page.locator('.board-selector').waitFor()
  return page
}

async function save(page, status = 200) {
  const pending = page.waitForResponse(r => r.url() === endpoint && r.request().method() === 'POST')
  await button(page, '保存布局').click()
  const response = await pending
  assert.equal(response.status(), status, await response.text())
  return response.request().postDataJSON()
}

try {
  browser = await chromium.launch({ channel: 'msedge', headless: true })
  const a = await open(1366, true)
  await ready(a, /默认布局/)
  assert.equal(await button(a, '配电房值班 1').count(), 0)
  await button(a, '载入本机布局').click()
  await ready(a, /未保存/)
  await button(a, '放弃更改').click()
  await button(a, '常用测点').click()
  assert.equal(writes, 0)
  await button(a, '载入本机布局').click()
  const first = await save(a)
  assert.equal(first.revision, 0)
  assert.equal(first.value.boards.length, 12)
  await ready(a, /V1/)
  assert.equal(await button(a, '载入本机布局').count(), 0)
  const b = await open(390)
  await ready(b, /V1/)
  await button(b, '下一个看板').click()
  assert.equal(await button(b, '配电房值班 2').getAttribute('aria-pressed'), 'true')
  assert.ok(await b.locator('.board-selector').evaluate(strip => strip.scrollWidth > strip.clientWidth && strip.offsetHeight < 65))
  assert.ok(await b.locator('.my-dashboard').evaluate(page => page.scrollWidth <= page.clientWidth + 1))
  assert.equal(writes, 1)
  await button(a, '添加值班模板').click()
  await save(a)
  await ready(a, /V2/)
  await button(b, '新建看板').click()
  await b.getByLabel('看板名称').fill('旧版本草稿')
  await button(b, '创建看板').click()
  await save(b, 409)
  await b.getByText(/其他终端已更新/).waitFor()
  assert.ok(await button(b, '保存布局').isDisabled())
  assert.ok(await button(b, '旧版本草稿').isVisible())
  await button(b, '放弃并重新读取').click()
  await ready(b, /V2/)
  assert.equal(await button(b, '旧版本草稿').count(), 0)
  await b.route(endpoint, route => route.abort())
  await button(b, '刷新布局').click()
  await b.getByText(/无法读取最新布局/).waitFor()
  assert.ok(await button(b, '配电房值班 2').isVisible())
  await b.unroute(endpoint)
  await button(b, '重新读取').click()
  await ready(b, /V2/)
  await button(b, '添加值班模板').click()
  await b.route(endpoint, route => route.abort())
  await button(b, '保存布局').click()
  await b.getByText(/可重试保存/).waitFor()
  await ready(b, /未保存/)
  await b.unroute(endpoint)
  assert.equal((await save(b)).revision, 2)
  await ready(b, /V3/)
  await b.route(origin + '/api/session', async route => {
    const response = await route.fetch()
    const json = await response.json()
    json.user.sso = true
    await route.fulfill({ response, json })
  })
  await b.reload()
  await ready(b, /只读/)
  assert.equal(await button(b, '编辑看板').count(), 0)
  await button(b, '配电房值班 1').click()
  assert.equal(writes, 5)
  assert.deepEqual(errors, [])
  console.log('dashboard records OK: migration, explicit save/discard, mobile, 409, retry, read-only session UI')
} finally {
  await browser?.close()
  await station.close()
}
