import assert from 'node:assert/strict'

const stages = [
  { 'in1.i': 68, 'in1.p': 107, 'out1.p': 84, 'out2.p': 12, 'out3.p': 11, 'out4.p': 0 },
  { 'in1.i': 204, 'in1.p': 149, 'out1.p': 84, 'out2.p': 54, 'out3.p': 11, 'out4.p': 0 },
  { 'in1.i': 82, 'in1.p': 115, 'out1.p': 84, 'out2.p': 20, 'out3.p': 11, 'out4.p': 0 },
  { 'in1.i': 178, 'in1.p': 160, 'out1.p': 84, 'out2.p': 65, 'out3.p': 11, 'out4.p': 0 },
]

export async function mockPowerStages(context, url) {
  let stage = 0
  const telemetry = new URL('/api/telemetry', url).href
  await context.route(telemetry, async route => {
    assert.equal(route.request().method(), 'GET')
    const response = await route.fetch()
    const payload = await response.json()
    const values = stages[stage]
    payload.points = payload.points.map(point => Object.hasOwn(values, point.id)
      ? { ...point, value: values[point.id], quality: 'good' } : point)
    await route.fulfill({ response, json: payload })
  })
  return {
    set(value) { assert.ok(stages[value]); stage = value },
    response: response => response.url() === telemetry,
  }
}

async function measureTransition(locator, property, action, increasing) {
  const sample = locator.evaluate((element, property) => new Promise((resolve, reject) => {
    const start = performance.now()
    const values = []
    let transition
    let entered = false
    const measure = () => {
      values.push(Number.parseFloat(getComputedStyle(element).getPropertyValue(property)))
      entered ||= element.getAnimations().some(animation => animation instanceof CSSAnimation)
      transition ??= element.getAnimations().find(animation => animation instanceof CSSTransition && animation.transitionProperty === property)
      if (transition?.playState === 'finished') { resolve({ values, entered }); return }
      if (performance.now() - start > 7500) { reject(new Error(`找不到 ${property} 的值更新过渡`)); return }
      requestAnimationFrame(measure)
    }
    measure()
  }), property)
  const [{ values, entered }] = await Promise.all([sample, action()])
  assert.equal(entered, false, `${property} 更新不应重播首次入场`)
  const [before, after] = [values[0], values.at(-1)]
  assert.ok(increasing ? before < after : before > after, `${property} 的更新方向应和真实数值一致（${before} → ${after}）`)
  assert.ok(values.some(value => value > Math.min(before, after) && value < Math.max(before, after)), `${property} 应实际绘制中间帧`)
  return { before, after }
}

export async function testValueMotion(browser, url, screenshot) {
  const context = await browser.newContext({ viewport: { width: 1366, height: 768 } })
  try {
    const power = await mockPowerStages(context, url)
    const page = await context.newPage()
    const branch = page.locator('.run-branch-list li').filter({ hasText: '照明回路' }).locator('.run-share-track > span')
    const arc = page.locator('.run-ring-segment[data-color="1"]')
    const refresh = page.getByRole('button', { name: '刷新数据', exact: true })
    await page.goto(`${url}#/overview`)
    await branch.waitFor()
    await page.waitForFunction(() => !document.querySelector('.run-branch [data-workspace-reveal]'))
    const oldHeadline = await page.locator('#run-branch-title').boundingBox()
    const action = () => { power.set(1); return refresh.click() }
    await Promise.all([
      measureTransition(branch, 'width', action, true),
      measureTransition(arc, 'stroke-dasharray', async () => {}, true),
    ])
    assert.equal((await page.locator('#run-branch-title').boundingBox()).y, oldHeadline.y)
    await screenshot(page, 'value-motion-overview-1366.png')

    await page.getByRole('navigation', { name: '业务导航' }).getByRole('link', { name: '我的看板', exact: true }).click()
    const gauge = page.locator('.widget-gauge-track i')
    const ranking = page.locator('.widget-ranking li').filter({ hasText: '照明回路' }).locator('.widget-ranking-fill')
    await gauge.waitFor()
    await page.waitForFunction(() => !document.querySelector('.my-dashboard [data-workspace-reveal]'))
    await Promise.all([
      measureTransition(gauge, 'left', async () => power.set(2), false),
      measureTransition(ranking, 'width', async () => {}, false),
    ])
    await screenshot(page, 'value-motion-dashboard-1366.png')

    await page.emulateMedia({ reducedMotion: 'reduce' })
    const changed = page.waitForResponse(power.response)
    power.set(3)
    await changed
    await page.locator('.board-reading').filter({ hasText: '178 A' }).waitFor()
    assert.equal(await gauge.evaluate(el => el.getAnimations().length), 0)
    assert.equal(await ranking.evaluate(el => el.getAnimations().length), 0)
  } finally {
    await context.unrouteAll({ behavior: 'wait' })
    await context.close()
  }
}
