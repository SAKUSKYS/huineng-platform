// Read-only browser checks for the local audit. Regenerate it with python scripts/demo_audit.py first.
import { chromium } from 'playwright-core'
import { pathToFileURL } from 'node:url'
import assert from 'node:assert/strict'

const browser = await chromium.launch({ channel: 'msedge' })
try {
  const page = await browser.newPage({ viewport: { width: 1560, height: 920 }, deviceScaleFactor: .75 })
  const issues = []
  page.on('pageerror', error => issues.push(error.message))
  page.setDefaultTimeout(4000)
  await page.goto(pathToFileURL('docs/快控与汇能逐项对照.html').href)
  const visible = page.locator('#list tbody tr:visible')
  const tab = id => page.click('[data-view=' + id + ']')
  const count = async () => {
    const n = await visible.count()
    assert.ok(n > 0)
    assert.equal(await page.locator('output').innerText(), '当前 ' + n + ' 条')
    return n
  }
  assert.equal(await page.locator('#overview').isVisible(), true)
  await tab('audit')
  const notes = await count()
  await tab('bottom')
  const bottom = await count()
  assert.ok(bottom <= notes)
  await tab('menu')
  const total = await count()
  await tab('added')
  const additions = await count()
  assert.equal(total, 169 + additions)
  assert.equal(await page.locator('tr:visible [data-refs]').count(), additions)
  const added = await visible.first().evaluate(row => ({ part: row.dataset.part, state: row.dataset.status }))
  await tab('menu')
  await page.selectOption('#linked', '1')
  const linked = await count()
  assert.equal(linked, total, '每条菜单应能查到实测记录或未能核实的原因')
  const linkedNotes = await page.locator('#list tr[data-kind=menu] [data-refs]').evaluateAll(
    nodes => new Set(nodes.flatMap(n => n.dataset.refs.split(','))).size)
  assert.equal(linkedNotes, notes, '每条现场记录应能从对应目录找到')
  await page.selectOption('#linked', '0')
  assert.equal(await visible.count(), total - linked)
  await tab('overview')
  const overview = page.locator('#overview')
  assert.equal(await overview.locator('tbody tr').count(), 11)
  assert.deepEqual(await overview.locator('thead th').allInnerTexts(), ['栏目', '已接', '演示', '部分', '待补', '外链', '合计'])
  assert.equal(await overview.locator('tfoot td:last-child').innerText(), String(total))
  assert.equal(await page.locator('.tools').isVisible(), false)
  await tab('menu')
  assert.equal(await page.locator('#linked').inputValue(), '0')
  assert.equal(await visible.count(), total - linked)
  await page.click('#clear')
  assert.equal(await count(), total)
  await page.selectOption('#part', '系统设置')
  await page.fill('#query', '站点管理')
  const note = page.locator('tr:visible [data-refs]').first()
  await note.click()
  const dialog = page.locator('dialog')
  assert.match(await dialog.innerText(), /站点管理/)
  assert.match(await dialog.innerText(), /关键变量/)
  if (process.env.AUDIT_PREVIEW) await page.screenshot({ path: process.env.AUDIT_PREVIEW })
  await page.keyboard.press('Escape')
  assert.equal(await dialog.isVisible(), false)
  assert.equal(await page.locator('#query').inputValue(), '站点管理')
  await page.selectOption('#linked', '1')
  await tab('overview')
  // Verify every cell against the merged menu paths, independently of note
  // counts, and exercise all nonzero status, column and grand totals.
  const overviewErrors = await page.evaluate(() => {
    const table = document.querySelector('#overview table')
    const list = [...document.querySelectorAll('#list tr[data-kind=menu]')]
    const headings = [...table.tHead.rows[0].cells].map(th => th.textContent)
    const errors = []
    for (const row of [...table.tBodies[0].rows, table.tFoot.rows[0]]) {
      const part = row.parentElement === table.tFoot ? '' : row.cells[0].textContent
      for (const cell of [...row.cells].slice(1)) {
        const status = cell.cellIndex === headings.length - 1 ? '' : headings[cell.cellIndex]
        const expected = list.filter(r => (!part || r.dataset.part === part) && (!status || r.dataset.status === status))
        const btn = cell.querySelector('button')
        if (Number(cell.textContent) !== expected.length || !!btn !== Boolean(expected.length)) {
          errors.push([part, status, cell.textContent, expected.length])
          continue
        }
        if (!btn) continue
        btn.click()
        const actual = list.filter(r => !r.hidden)
        if (document.querySelector('#list').hidden || document.querySelector('#query').value ||
            document.querySelector('#linked').value || document.querySelector('#part').value !== part ||
            document.querySelector('#status').value !== status || actual.length !== expected.length ||
            actual.some((r, i) => r !== expected[i])) errors.push([part, status, '清单不匹配'])
        document.querySelector('#back').click()
        if (document.activeElement !== btn || document.querySelector('#overview').hidden) errors.push([part, status, '未返回'])
      }
    }
    return errors
  })
  assert.deepEqual(overviewErrors, [])
  await overview.locator(`button[data-part="${added.part}"][data-status="${added.state}"]`).click()
  assert.equal(await page.locator('#part').inputValue(), added.part)
  assert.equal(await page.locator('#status').inputValue(), added.state)
  await count()
  await page.locator('tr[data-source=新增]:visible [data-refs]').first().click()
  assert.ok((await dialog.innerText()).includes(added.part))
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: '返回差距总览' }).click()
  assert.equal(await overview.isVisible(), true)
  await tab('menu')
  await page.click('#clear')
  await tab('change')
  const updates = await count()
  assert.match(await overview.locator('p').textContent(), new RegExp('更新的 ' + updates + ' 项'))
  await page.fill('#query', 'PDF')
  assert.ok(await count() > 4)
  await page.click('#clear')
  await tab('decision')
  const decisions = await count()
  for (const button of await page.locator('tr:visible [data-refs]').all()) {
    const name = await button.innerText()
    await button.click()
    assert.ok((await dialog.innerText()).includes(name))
    await dialog.getByRole('button', { name: '关闭' }).click()
  }
  assert.deepEqual(await page.evaluate(() => {
    const audit = document.querySelectorAll('tr[data-kind=audit]')
    return Array.from(document.querySelectorAll('[data-refs]')).filter(button => {
      const part = button.closest('tr').dataset.part
      return button.dataset.refs.split(',').some(i => audit[i]?.dataset.part !== part)
    }).map(button => button.innerText)
  }), [])
  await page.setViewportSize({width: 390, height: 844})
  await page.locator('tr:visible [data-refs]').first().click()
  assert.ok(await dialog.evaluate(d => d.scrollWidth <= d.clientWidth))
  await page.keyboard.press('Escape')
  await tab('overview')
  assert.ok(await overview.evaluate(el => el.scrollWidth <= el.clientWidth && document.documentElement.scrollWidth <= innerWidth))
  await page.setViewportSize({width: 320, height: 640})
  assert.ok(await overview.evaluate(el => el.scrollWidth <= el.clientWidth && document.documentElement.scrollWidth <= innerWidth))
  const all = overview.locator('tfoot td:last-child button')
  await all.click()
  assert.equal(await count(), total)
  await page.click('#back')
  assert.equal(await all.evaluate(btn => btn === document.activeElement), true)
  assert.deepEqual(issues, [])
  console.log({ notes, bottom, total, additions, linked, updates, decisions })
} finally {
  await browser.close()
}
