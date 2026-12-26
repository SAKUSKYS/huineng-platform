// node tests/site-navigation-browser.mjs                   # four disposable demo servers
// node tests/site-navigation-browser.mjs --live            # live professional sites, isolated enterprise
// node tests/site-navigation-browser.mjs --ports=18741,18751,18761
// HUINENG_TEST_DIST may point to one candidate enterprise build for all isolated profiles.
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'
import { snapshot } from './enterprise-analysis.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const projects = ['power-room', 'solar-station', 'storage-station', 'enterprise-demo']
const args = process.argv.slice(2)
const ports = args[0] === '--live' ? [18741, 18751, 18761] :
  args[0]?.startsWith('--ports=') ? args[0].slice(8).split(',').map(Number) : []
if (args.length && (args.length !== 1 || ports.length !== 3 || !ports.every(p => Number.isInteger(p) && p > 0 && p <= 65535))) {
  throw Error('Expected --live or --ports=power,solar,storage')
}
const json = async path => JSON.parse(await readFile(path, 'utf8'))
const python = [
  'from server import HuinengServer',
  'import sys',
  's = HuinengServer(0, sys.argv[1], dist=sys.argv[2])',
  'print(s.server_port, flush=True)',
  's.serve_forever()'
].join('\n')
async function isolated(project, { modules, home, profile, name }, run) {
  const active = join(root, 'projects', project, 'active.json')
  const release = existsSync(active) ? (await json(active)).release : null
  const web = resolve(process.env.HUINENG_TEST_DIST || (release
    ? join(root, 'releases', project, release, 'web') : join(root, 'projects/enterprise-demo/build')))
  const raw = await readFile(join(web, 'index.html'), 'utf8')
  const html = process.env.HUINENG_TEST_DIST || !release
    ? raw.replace(/(<script id="project-modules"[^>]*>).*?(<\/script>)/, (_, start, end) =>
      start + JSON.stringify({ modules, home, profile, name }).replaceAll('<', '\\u003c') + end) : raw
  const temp = resolve(tmpdir())
  const dir = await mkdtemp(join(temp, 'hn-navigation-'))
  const child = spawn(process.env.PYTHON || 'python', ['-u', '-B', '-c', python, join(dir, 'test.sqlite3'), web],
    { cwd: root, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] })
  const closed = new Promise(resolve => child.once('close', resolve))
  let timer
  try {
    const port = Number(await Promise.race([
      once(child.stdout, 'data').then(([msg]) => msg.toString().trim()),
      once(child, 'error').then(() => 0), closed.then(() => 0),
      new Promise(resolve => { timer = setTimeout(() => resolve(0), 15000) })
    ]))
    if (!Number.isInteger(port) || port <= 0 || port > 65535) throw Error()
    await run(port, html)
  } finally {
    clearTimeout(timer)
    if (child.exitCode === null) child.kill()
    await closed
    if (dirname(dir) === temp && /^hn-navigation-\w+$/.test(basename(dir))) {
      await rm(dir, { recursive: true, force: true, maxRetries: 3 })
    }
  }
}

// Check what a user can actually see below the heading. A title, navigation,
// hidden content or a loading placeholder alone cannot satisfy this condition.
function readable({ route, dialog, witness }) {
  if (location.hash.split('?')[0] !== '#/' + route) return false
  const modal = document.querySelector('[role="dialog"],dialog[open]')
  const host = dialog ? modal : document.querySelector('.platform-content,.drawing-shell')
  if (!host || host.querySelector('.async-page-status,.route-missing')) return false
  const visible = e => e?.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })
  if (!visible(host) || (witness && !visible(host.querySelector(witness)))) return false
  const top = host.getBoundingClientRect().top + (dialog ? 40 : 90)
  const exposed = (rect, el) => {
    const x = (Math.max(0, rect.left) + Math.min(innerWidth, rect.right)) / 2
    const y = (Math.max(top, rect.top) + Math.min(innerHeight, rect.bottom)) / 2
    if (rect.width < 1 || rect.height < 2 || x < rect.left || x > rect.right || y < rect.top || y > rect.bottom) return false
    const hit = document.elementFromPoint(x, y)
    return hit && (hit.contains(el) || el.contains(hit)) && visible(el)
  }
  const walker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT)
  const range = document.createRange()
  let count = 0
  while (walker.nextNode()) {
    const text = walker.currentNode
    const el = text.parentElement
    const length = text.data.trim().length
    if (!length || el.closest('h1,header,nav,[role=tablist],script,style,option,svg')) continue
    range.selectNodeContents(text)
    if (exposed(range.getBoundingClientRect(), el)) count += length
    if (count >= 6) return true
  }
  return [...host.querySelectorAll('svg,canvas,img,iframe')].some(el => {
    const r = el.getBoundingClientRect()
    return r.width > 135 && r.height > 90 && exposed(r, el)
  })
}

const tabs = {
  'load-analysis': ['需量分析', '负荷预测', '用电计划', '需求响应'],
  'power-quality': ['谐波报表', '三相不平衡', '周期评估'],
  'solar-analysis': ['电量分析', '发电绩效', '收益报表'],
  storage: ['电池与变流器', '循环分析', '运行总览'],
  microgrid: ['充电桩监测', '微网节点', '策略记录'],
  energy: ['班组能耗', '偏差分析', '用能诊断'],
  'data-query': ['极值查询', '区间统计', '同比/环比'],
  alarms: ['告警统计', '事故追忆', '故障分析', '告警记录'],
  'asset-management': ['资产地图', '资产台账'],
  device: ['测点趋势', '告警与工单', '运维履历', '设备档案', '运行概览'],
  automation: ['执行记录', '站端值守'],
  settings: ['菜单', '实时测点', '告警提醒', '项目运行状态']
}
const details = {
  devices: ['a.detail-link[href^="#/device?"]', 'device'],
  'device-topology': ['a[href^="#/sites"]', 'sites'],
  'asset-management': ['button.asset-workspace-link', null, '详情'],
  alarms: ['button.alarm-detail-trigger', null, '处置详情'],
  reports: ['a.energy-link[href^="#/history"]', 'history', '查看趋势']
}

async function scan(browser, project, spec, port, html) {
  const origin = 'http://127.0.0.1:' + port
  const context = await browser.newContext({
    viewport: { width: 1366, height: 768 }, serviceWorkers: 'block', acceptDownloads: false
  })
  const page = await context.newPage()
  page.setDefaultTimeout(6500)
  const counts = { menu: 0, tab: 0, detail: 0, optionalAbsent: 0 }
  let step = 'start', documents = 0
  const issues = new Set()
  const flag = reason => issues.add(step + '/' + reason)
  page.on('pageerror', () => flag('exception'))
  page.on('console', msg => { if (msg.type() === 'error') flag('console') })
  page.on('response', response => { if (response.status() >= 400) flag('http-' + response.status()) })
  page.on('download', download => { flag('download'); void download.cancel() })
  context.on('page', () => flag('popup'))
  await context.route('**/*', route => {
    const request = route.request()
    const { origin: target, pathname } = new URL(request.url())
    const providerAsset = !html && target === 'http://127.0.0.1:18732' && /^\/[\w-]+\.(html|js|css|png|ico|svg)$/.test(pathname)
    if (request.method() !== 'GET' || (target !== origin && !providerAsset)) {
      flag('blocked')
      return route.abort()
    }
    if (request.isNavigationRequest() && request.frame() === page.mainFrame()) {
      if (++documents > 1) { flag('reload'); return route.abort() }
      if (html) return route.fulfill({ contentType: 'text/html', body: html })
    }
    // Standalone servers have no linked stations. Use the existing test portfolio.
    if (html && pathname === '/api/enterprise-operations') return route.fulfill({ json: { ...snapshot, sites: snapshot.sites.slice(0, 3) } })
    if (html && pathname === '/api/station-rules') return route.fulfill({ json: { rules: [], events: [], canManage: false } })
    if (html && pathname === '/api/enterprise-notifications') return route.fulfill({ json: { sites: [] } })
    if (html && pathname === '/api/site-weather') return route.fulfill({ json: { status: 'unconfigured' } })
    // Standalone simulation provides only distribution measurements.
    if (html && pathname === '/api/history') {
      const point = new URL(request.url()).searchParams.get('point')
      if (point === 'pv1.p' || point === 'ess1.p') return route.fulfill({ json: { point, unit: 'kW', samples: [] } })
    }
    return route.continue()
  })

  const sidebar = page.locator('#platform-sidebar')
  const main = page.locator('.platform-content')
  async function click(kind, target, route, witness = '', dialog = false) {
    const href = await target.getAttribute('href')
    if (href && !href.startsWith('#/' + route)) throw Error()
    if (await target.getAttribute('target') || await target.getAttribute('download') !== null) throw Error()
    await target.click()
    if (href) await page.waitForFunction(h => location.hash === h, href)
    // Allow a route transition and the first paint before testing for stable content.
    await page.waitForTimeout(240)
    await page.waitForFunction(readable, { route, dialog, witness }, { polling: 110 })
    counts[kind]++
    if (dialog) {
      await page.keyboard.press('Escape')
      await page.locator('[role=dialog]:visible,dialog[open]').waitFor({ state: 'hidden' })
    }
  }
  async function inspectTabs(route) {
    const labels = [...(tabs[route] || [])]
    if (route === 'solar-analysis' && project === 'solar-station') labels.splice(0, labels.length, '近七日逐日', '近 24 小时', '今日逐时')
    if (route === 'settings' && project === 'enterprise-demo') labels.push('子站告警策略')
    for (const label of labels) {
      step = route + '/' + label
      const links = main.locator(':is(nav,[role=tablist],.detail-nav,.business-segments,[class*="-tabs"]) :is(button,a):visible, [role=tab]:visible')
      const target = links.filter({ hasText: new RegExp('^\\s*' + label + '\\s*$') }).first()
      const witness = label === '负荷预测' ? '.projection .plot svg' :
        label === '资产地图' ? '#asset-panel-map' : label === '资产台账' ? '#asset-panel-ledger' : ''
      await click('tab', target, route, witness)
    }
  }

  try {
    await page.goto(origin + '/#/points', { waitUntil: 'domcontentloaded' })
    await sidebar.locator('a[href="#/points"]').waitFor({ state: 'attached' })
    const menus = await sidebar.locator('a[href^="#/"]').evaluateAll(links =>
      [...new Set(links.map(a => a.hash.slice(2).split('?')[0]))])
    const expected = spec.modules.filter(name => name !== 'editor').concat('settings')
    if (expected.some(name => !menus.includes(name))) flag('missing-menu')
    for (const name of menus.filter(name => expected.includes(name)).sort((a, b) =>
      Number(['twin', 'screen'].includes(a)) - Number(['twin', 'screen'].includes(b)))) {
      step = name
      const item = sidebar.locator('a[href="#/' + name + '"],a[href^="#/' + name + '?"]').first()
      const group = item.locator('xpath=ancestor::div[contains(@class,"nav-group-body")]')
      if (await group.count() && await group.getAttribute('inert') !== null) {
        await sidebar.locator('button[aria-controls="' + await group.getAttribute('id') + '"]').click()
      }
      await click('menu', item, name)
      if (name === 'project-hub') {
        step = 'project-hub/analysis'
        await click('tab', main.locator('a[href="#/project-hub?view=analysis"]'), name, '.enterprise-analysis')
        step = 'project-hub/overview'
        await click('tab', main.locator('a[href="#/project-hub"]'), name, '.enterprise-metrics')
      }
      await inspectTabs(name)
      if (!details[name]) continue
      step = name + '/detail'
      const [selector, destination, label] = details[name]
      const matches = main.locator(selector)
      const button = (label ? matches.filter({ hasText: label }) : matches).first()
      // Alarm records and supported report types depend on the current data.
      if (['alarms', 'reports'].includes(name) && !await button.isVisible()) {
        counts.optionalAbsent++
        continue
      }
      await click('detail', button, destination || name, '', !destination)
      if (destination === 'device') await inspectTabs('device')
    }
  } catch {
    // No account names, DOM excerpts, query parameters, response bodies or screenshots.
    flag('assertion')
  } finally {
    await context.close()
    console.log(project, JSON.stringify({ ...counts, documents, issues: [...issues] }))
    if (issues.size || documents !== 1 || counts.menu !== spec.modules.filter(name => name !== 'editor').length + 1) {
      process.exitCode = 1
    }
  }
}

const browser = await chromium.launch({ channel: process.env.HUINENG_TEST_BROWSER_CHANNEL || 'msedge' })
try {
  await Promise.all(projects.map(async (project, index) => {
    try {
      const spec = await json(join(root, 'projects', project, 'project.json'))
      const run = (port, html) => scan(browser, project, spec, port, html)
      if (ports[index]) await run(ports[index])
      else await isolated(project, spec, run)
    } catch {
      console.error(project, 'Setup failed. Check Python and the active web release or HUINENG_TEST_DIST.')
      process.exitCode = 1
    }
  }))
} finally {
  await browser.close()
}
