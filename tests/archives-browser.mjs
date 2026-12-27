// Run from any directory with node tests/archives-browser.mjs. No server or print dialog needed.
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'

const entry = new URL('../../内部资料/汇能智能-平台关系图.html#ops-heartbeat', import.meta.url).href
const browser = await chromium.launch({ channel: 'msedge', headless: true })
const problems = []
const heartbeat = '远程联络与身份校验'

async function inspectPrint(page, mode, expectedTitles) {
  const print = page.locator('#print')
  await print.click()
  if (mode !== 'document') await page.locator('[data-print="' + mode + '"]').click()
  const pages = page.locator('#print-pages')
  await pages.locator(':scope > *').first().waitFor({ state: 'attached' })
  await page.emulateMedia({ media: 'print' })
  try {
    assert.ok(await pages.isVisible(), mode + ' 打印区不可见')
    assert.ok(await page.locator('.mast, #rail, #manual, #reading').evaluateAll(elements =>
      elements.every(el => !el.getClientRects().length)), mode + ' 混入了页面导航或屏幕内容')
    if (mode === 'document') {
      const doc = pages.locator('.document')
      assert.equal(await doc.locator('h2').innerText(), expectedTitles[0])
      assert.equal(await doc.locator('[id]').count(), 0, '打印副本不应重复原章节锚点')
      assert.equal(await doc.textContent(), await page.locator('#reading .document').textContent())
      assert.ok(await doc.locator('pre code').first().isVisible())
      assert.ok(await doc.locator('table').first().isVisible())
      assert.equal(await pages.locator('.sheet').count(), 0)
    } else {
      const diagrams = pages.locator('.sheet svg.diagram')
      assert.deepEqual(await diagrams.evaluateAll(nodes => nodes.map(el => el.getAttribute('aria-label'))), expectedTitles)
      assert.ok(await diagrams.evaluateAll(nodes => nodes.every(el =>
        el.getBoundingClientRect().height > 0 && el.querySelector('[data-node]') && el.querySelector('[data-edge]'))))
      const appendices = pages.locator('.appendix')
      assert.equal(await appendices.count(), mode === 'diagram' ? 0 : 2 * expectedTitles.length)
      if (mode !== 'diagram') {
        const headings = await appendices.locator('h2').allTextContents()
        assert.ok(headings.every((s, i) => s.startsWith(i % 2 ? '交互关系' : '节点说明')))
        assert.ok(await appendices.evaluateAll(nodes => nodes.every(el => el.querySelector('article h3'))))
      }
    }
  } finally {
    await page.evaluate(() => window.dispatchEvent(new Event('afterprint')))
    await page.emulateMedia({ media: 'screen' })
    assert.equal(await pages.locator(':scope > *').count(), 0)
    assert.ok(await page.locator('.mast').isVisible())
  }
}

async function verify(viewport) {
  const page = await browser.newPage({ viewport, reducedMotion: 'reduce' })
  page.setDefaultTimeout(6000)
  page.on('pageerror', e => problems.push(e.stack || String(e)))
  page.on('requestfailed', req => problems.push(req.url() + ' ' + req.failure()?.errorText))
  await page.route(/^https?:/, route => {
    problems.push('离线档案发起了网络请求 ' + route.request().url())
    return route.abort()
  })
  // Only replace the OS print dialog. The page's own print handlers build and clean the print DOM.
  await page.addInitScript(() => { window.print = () => window.dispatchEvent(new Event('beforeprint')) })
  const mobile = viewport.width === 390
  const nav = page.locator('#chapters')
  const reader = page.locator('#reading')
  const records = reader.locator('a.record')
  const search = page.locator('#query')
  const brand = page.locator('.brand')
  const openNav = async () => {
    if (mobile && !await nav.isVisible()) await page.getByRole('button', { name: '章节目录' }).click()
    await nav.waitFor()
  }
  async function layout(label) {
    const clipped = await page.locator('html, body, .mast, main:not([hidden]), .document, .catalog').evaluateAll(nodes =>
      nodes.filter(el => el.scrollWidth > el.clientWidth + 2).map(el => [el.id || el.className || el.tagName, el.clientWidth, el.scrollWidth]))
    assert.deepEqual(clipped, [], label + ' 发生整体横向溢出 ' + JSON.stringify(clipped))
    if (mobile) assert.ok(await page.locator('#shade').isHidden(), label + ' 未收起目录')
  }
  async function lookup(term) {
    await page.keyboard.press('Control+k')
    await search.waitFor()
    assert.ok(await search.evaluate(el => el === document.activeElement), 'Ctrl K 应聚焦搜索框')
    await search.fill(term)
  }
  async function section(id) {
    await page.waitForURL(url => url.hash === '#' + id)
    await reader.locator('#' + id).waitFor()
    await page.waitForFunction(key => {
      const rect = document.getElementById(key).getBoundingClientRect()
      const box = document.getElementById('reading').getBoundingClientRect()
      return rect.top >= box.top - 1 && rect.bottom <= box.bottom + 1
    }, id)
  }

  try {
    await page.goto(entry)
    await page.locator('#paper svg.diagram').waitFor()
    assert.equal(await page.locator('#title').innerText(), heartbeat)
    assert.equal(await page.locator('#book-title').innerText(), '系统架构手册')
    await layout('原始手册入口')
    await openNav()
    const chapterTitles = await nav.locator('a span:nth-child(2)').allTextContents()
    assert.ok(chapterTitles.length > 1 && chapterTitles.includes(heartbeat))
    if (mobile) await page.keyboard.press('Escape')
    if (!mobile) {
      await inspectPrint(page, 'diagram', [heartbeat])
      await inspectPrint(page, 'chapter', [heartbeat])
      await inspectPrint(page, 'all', chapterTitles)
    }

    await brand.click()
    await page.waitForURL(url => url.hash === '#archive')
    await records.first().waitFor()
    const total = await records.count()
    assert.ok(total >= 17, '档案库收录量不足，实际 ' + total)
    assert.equal(await records.filter({ hasText: '系统架构手册' }).count(), 1)
    assert.equal(await reader.locator('header span').innerText(), total + ' 份')
    await layout('档案首页')
    await reader.locator('a.record[href="#doc-changelog"]').click()
    await section('doc-changelog')
    const journal = reader.locator('.document')
    const date = await journal.locator('h3').first().getAttribute('id')
    assert.match(date, /^doc-changelog-\d{4}-\d{2}-\d{2}$/)
    assert.equal(await journal.locator('a[href^="http"]').count(), 0)
    await page.goto(entry.split('#')[0] + '#' + date)
    await section(date)
    await layout('开发日志')
    await brand.click()
    await records.first().waitFor()
    const research = ['thingscloud', 'tcaccess', 'tcdata', 'tcdelivery']
    for (const key of research) {
      await reader.locator('a.record[href="#doc-' + key + '"]').click()
      await section('doc-' + key)
      const report = reader.locator('.document')
      assert.match(await report.locator('h2').innerText(), /ThingsCloud/)
      assert.doesNotMatch(await report.textContent(), /〔凭据已省略〕|〔本机路径〕/)
      const links = await report.locator('a[href^="https:"]').evaluateAll(items =>
        items.map(el => [el.hostname, el.target, el.relList.contains('noopener') && el.relList.contains('noreferrer')]))
      assert.ok(links.length > 0 && links.every(([host, target, safe]) =>
        host === 'www.thingscloud.xyz' && target === '_blank' && safe), key + ' 文档来源链接异常')
      if (key === 'thingscloud') {
        for (const other of research.slice(1)) {
          assert.ok(await report.locator('a[href="#doc-' + other + '"]').count() >= 2)
        }
        if (!mobile) await inspectPrint(page, 'document', [await report.locator('h2').innerText()])
      }
      await layout('ThingsCloud · ' + key)
      await brand.click()
      await records.first().waitFor()
    }
    await reader.locator('a.record[href="#doc-progress20261221"]').click()
    await section('doc-progress20261221')
    const progress = reader.locator('.document')
    assert.match(await progress.innerText(), /四站运行清单/)
    assert.equal(await progress.locator('table').first().locator('tbody tr').count(), 4)
    await layout('开发进度与架构')
    await brand.click()
    await records.first().waitFor()
    await openNav()
    const groups = await nav.locator('a.category').evaluateAll(links => links.slice(1).map(link => ({
      name: link.firstElementChild.textContent, count: Number(link.lastElementChild.textContent), href: link.hash,
    })))
    assert.ok(groups.length > 1)
    assert.equal(groups.reduce((sum, g) => sum + g.count, 0), total)
    const gateway = reader.locator('a.record[href="#doc-gateway"]')
    const groupName = await gateway.locator(':scope > span:nth-child(2)').textContent()
    const group = groups.find(g => g.name === groupName)
    assert.ok(group)
    await nav.locator('a.category[href="' + group.href + '"]').click()
    await reader.getByRole('heading', { name: group.name, exact: true }).waitFor()
    assert.equal(await records.count(), group.count)
    assert.ok(await records.evaluateAll((rows, name) => rows.every(row => row.children[1].textContent === name), group.name))
    await layout('分类结果')
    const title = await gateway.locator('b').textContent()
    await gateway.click()
    await section('doc-gateway')
    assert.equal(await page.locator('#book-title').innerText(), title)
    await openNav()
    await nav.locator('a[href="#doc-gateway-2"]').click()
    await section('doc-gateway-2')
    await layout('文档章节')
    if (!mobile) await inspectPrint(page, 'document', [title])
    const related = reader.locator('.doc-related a').first()
    const target = await related.getAttribute('href')
    const nextTitle = await related.textContent()
    await related.click()
    await section(target.slice(1))
    assert.equal(await page.locator('#book-title').innerText(), nextTitle)
    await page.goBack()
    await section('doc-gateway-2')
    await reader.locator('.group-return').click()
    await gateway.waitFor()
    assert.equal(await records.count(), group.count)
    await brand.click()
    await reader.getByRole('heading', { name: '全部档案' }).waitFor()
    await records.filter({ hasText: '系统架构手册' }).click()
    await page.locator('#manual').waitFor()
    assert.equal(await page.locator('#title').innerText(), chapterTitles[0])

    await lookup('独立联络进程')
    const node = nav.locator('a.result[href="#ops-heartbeat/node/ops-heartbeat-2"]')
    await node.waitFor()
    await node.click()
    await page.locator('#inspector').waitFor()
    assert.match(await page.locator('#details').innerText(), /独立联络进程/)
    assert.equal(await search.inputValue(), '')
    await layout('节点详情')
    await lookup('帧已签收但读数过期')
    const replay = nav.locator('a.result[href^="#doc-tcaccess-"]').first()
    await replay.waitFor()
    const replayId = (await replay.getAttribute('href')).slice(1)
    await replay.click()
    await section(replayId)
    assert.match(await reader.locator('.document').innerText(), /已验证的本地边界/)
    await lookup('backfillRanges')
    const hit = nav.locator('a.result[href="#doc-gateway-2"]')
    assert.match(await hit.innerText(), /backfillRanges/i, '应匹配正文代码而非只检索标题')
    await hit.click()
    await section('doc-gateway-2')
    assert.equal(await search.inputValue(), '')
    await openNav()
    await page.locator('#back-archive').click()
    await records.first().waitFor()
    assert.equal(await records.count(), total)
    console.log(viewport.width + 'px · ' + total + ' 份档案 · ' + groups.length + ' 类 · 图册 ' + chapterTitles.length + ' 章')
  } finally {
    await page.close()
  }
}

try {
  await verify({ width: 1440, height: 900 })
  await verify({ width: 390, height: 844 })
  assert.deepEqual(problems, [])
} finally {
  await browser.close()
}
