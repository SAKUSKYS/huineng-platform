import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import { accounts, customers } from './svg-layout.mjs'

const button = (scope, name) => scope.getByRole('button', { name, exact: true })
const pause = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds))
// Notifications is a legacy deep link. The sidebar now opens the settings route.
const clickedRoutes = new Set(['workorders', 'automation', 'alarms', 'settings'])
const demoRoutes = customers.filter(([route, title]) => title && !route.includes('workorders?'))
const typographyExceptions = new Set(['overview', 'screen', 'invalid-layout-route'])

function probeTitles() {
  let active
  window.titleAudit = {
    start(config) { active = { ...config, samples: [], moving: [] } },
    stop() { const result = active; active = undefined; return result },
  }

  function changed(value, identity) {
    return value !== 'none' && value.split(/\s+/).some(part => Number.parseFloat(part) !== identity)
  }

  function measure() {
    if (active && location.hash.split('?')[0] === `#/${active.route.split('?')[0]}`) {
      const root = document.querySelector('main')
      const title = active.route === 'overview' ? root?.querySelector('#run-load-title')
        : root?.querySelector('h1')
      const box = title?.getBoundingClientRect()
      if (box?.width && box.height && title.textContent.trim() === active.title) {
        const styles = getComputedStyle(title)
        active.samples.push({ y: box.y, x: box.x, height: box.height, size: styles.fontSize, weight: styles.fontWeight, line: styles.lineHeight })
        for (let element = title; element && element !== document.body; element = element.parentElement) {
          const style = getComputedStyle(element)
          if (style.transform !== 'none' && !new DOMMatrixReadOnly(style.transform).isIdentity ||
            changed(style.translate, 0) || changed(style.scale, 1) || changed(style.rotate, 0)) {
            const item = { element: element.className || element.tagName, transform: style.transform, translate: style.translate, scale: style.scale, rotate: style.rotate }
            if (!active.moving.some(entry => entry.element === item.element)) active.moving.push(item)
          }
        }
      }
    }
    requestAnimationFrame(measure)
  }
  requestAnimationFrame(measure)
}

async function record(page, key, action) {
  const [route, name] = key
  const title = route === 'overview' ? '负荷曲线' : name
  await page.evaluate(config => window.titleAudit.start(config), { route, title })
  await action()
  await page.getByRole('heading', { name, exact: true, level: 1 }).waitFor()
  await pause(510)
  return page.evaluate(() => window.titleAudit.stop())
}

async function navigateByScrolledSidebar(page, route, label) {
  const bar = page.getByRole('navigation', { name: '业务导航' })
  if (await page.locator('.topbar-toggle').getAttribute('aria-expanded') === 'false') await button(page, '展开导航').click()
  const entry = page.locator(`a[href="#/${route}"]`)
  const group = bar.locator('.nav-group').filter({ has: entry })
  const collapsed = group.locator('.nav-group-toggle[aria-expanded="false"]')
  if (await collapsed.count()) await collapsed.click()
  const scroll = bar.locator('.nav-scroll')
  await scroll.evaluate(area => { area.scrollTop = area.scrollHeight })
  assert.ok(await scroll.evaluate(area => area.scrollTop > 0), '应从已滚动的侧栏切换页面')
  await bar.getByRole('link', { name: label, exact: true }).and(entry).click()
}

async function setupPage(context, url) {
  await context.addInitScript(probeTitles)
  const origin = new URL(url).origin
  await context.route(`${origin}/api/**`, async route => {
    if (route.request().method() === 'GET' && !route.request().url().endsWith('/api/session')) await pause(300)
    await route.continue()
  })
  const page = await context.newPage()
  page.setDefaultTimeout(6500)
  await page.goto(`${url}#/overview`)
  await page.getByRole('heading', { name: '运行总览', exact: true, level: 1 }).waitFor()
  return page
}

async function viewportChecks(browser, url, viewport, shots, adminState) {
  const context = await browser.newContext({ viewport, storageState: adminState })
  const results = []
  try {
    const page = await setupPage(context, url)
    if (viewport.width <= 500) await page.evaluate(() => window.huinengAppearance.write({ mode: 'light', shape: 'round' }))
    for (const item of adminState ? accounts : demoRoutes) {
      const [route, label] = item
      const action = !adminState && clickedRoutes.has(route)
        ? () => navigateByScrolledSidebar(page, route, label)
        : () => page.evaluate(route => { location.hash = `/${route}` }, route)
      results.push(await record(page, item, action))
      if (!adminState && route === 'workorders') {
        const tabs = page.getByRole('navigation', { name: '工单类型' })
        const service = await record(page, item, () => tabs.getByRole('link', { name: '汇能服务工单', exact: true }).click())
        const internal = await record(page, item, () => tabs.getByRole('link', { name: '内部工单', exact: true }).click())
        results.push({ ...service, variant: 'service-tab' }, { ...internal, variant: 'internal-tab' })
        await page.screenshot({ path: path.join(shots, `title-workorders-${viewport.width}.png`) })
      }
      if (!adminState && route === 'automation') {
        const tabs = page.getByRole('navigation', { name: '联动规则导航' })
        const history = await record(page, item, () => button(tabs, '执行记录').click())
        const rules = await record(page, item, () => button(tabs, '规则').click())
        results.push({ ...history, variant: 'execution-tab' }, { ...rules, variant: 'rules-tab' })
        await page.screenshot({ path: path.join(shots, `title-automation-${viewport.width}.png`) })
      }
    }
    return results.map(result => ({ ...result, width: viewport.width }))
  } finally {
    await context.unrouteAll({ behavior: 'wait' })
    await context.close()
  }
}

export async function testTitleLayout(browser, url, shots) {
  const viewports = [{ width: 1366, height: 768 }, { width: 390, height: 844 }]
  const demo = await Promise.all(viewports.map(viewport => viewportChecks(browser, url, viewport, shots)))
  const auth = await browser.newContext()
  let state
  try {
    const origin = new URL(url).origin
    const response = await auth.request.post(`${origin}/api/session/setup`, {
      headers: { Origin: origin }, data: { username: 'title.layout', name: '标题回归', password: 'Title-Layout-Test_01!' },
    })
    assert.ok(response.ok(), await response.text())
    state = await auth.storageState()
  } finally { await auth.close() }
  const authorized = await Promise.all(viewports.map(viewport => viewportChecks(browser, url, viewport, shots, state)))
  const results = [...demo.flat(), ...authorized.flat()]
  await writeFile(path.join(shots, 'title-layout-report.json'), JSON.stringify(results, null, 2))
  const failures = []
  for (const result of results) {
    const label = `${result.width}px ${result.route} ${result.variant ?? ''}`
    if (result.samples.length < 5) { failures.push(`${label} 缺少连续标题帧`); continue }
    const ys = result.samples.map(sample => sample.y)
    const changed = ['x', 'y', 'height'].some(key => {
      const values = result.samples.map(sample => sample[key])
      return Math.max(...values) - Math.min(...values) >= 1
    })
    if (changed || result.moving.length) failures.push(`${label} 标题移动 ${Math.min(...ys)} → ${Math.max(...ys)} ${JSON.stringify(result.moving)}`)
  }
  for (const viewport of viewports) {
    const sample = results.find(result => result.route === 'points' && result.width === viewport.width)?.samples[0]
    const header = results.find(result => result.route === 'workorders' && result.width === viewport.width)?.samples[0]
    for (const result of results.filter(result => result.width === viewport.width && !typographyExceptions.has(result.route))) {
      const current = result.samples[0]
      if (!sample || !current) continue
      if (sample.size !== current.size || sample.weight !== current.weight || sample.line !== current.line) {
        failures.push(`${viewport.width}px ${result.route} 标题字重或字号不一致 (${current.size}/${current.weight}/${current.line} 与 ${sample.size}/${sample.weight}/${sample.line})`)
      }
      if (result.route !== 'points' && header && (Math.abs(header.x - current.x) >= 1 || Math.abs(header.y - current.y) >= 1)) {
        failures.push(`${viewport.width}px ${result.route} 标题位置不一致 (${current.x}/${current.y} 与 ${header.x}/${header.y})`)
      }
    }
  }
  assert.deepEqual(failures, [], '业务标题应原位显示且排版一致')
  console.log(`Edge 标题巡检 ${results.length} 个页面及标签状态，${results.reduce((total, result) => total + result.samples.length, 0)} 帧。`)
}
