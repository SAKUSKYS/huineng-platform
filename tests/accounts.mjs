import assert from 'node:assert/strict'
import { openTemporarySite } from './customer-tools.mjs'
import { chooseField } from './select-fields.mjs'

const button = (page, name) => page.getByRole('button', { name, exact: true })
const heading = (page, name) => page.getByRole('heading', { name, exact: true, level: 1 })
const dialog = (page, name) => page.getByRole('dialog', { name, exact: true })
const administrator = { username: 'qa.admin', name: '回归管理员', password: 'TestAdmin-Only-271' }
const employee = { username: 'qa.reader', name: '回归值班员', password: 'TestReader-First-271', replacement: 'TestReader-Changed-271' }
const customer = 'http://127.0.0.1:18731'
const bridge = 'http://127.0.0.1:18732/authorization-bridge.html'
const inventoryBridge = 'http://127.0.0.1:18732/inventory-bridge.html'
const sectionLink = (page, name) => page.getByRole('navigation', { name: '账号与权限' }).getByRole('link', { name, exact: true })

async function checkColumnAlignment(page) {
  const positions = await page.locator('.customer-access-table').evaluate(table => {
    const contentStarts = row => [...row.cells].map(cell => {
      const style = getComputedStyle(cell)
      return [Math.round(cell.getBoundingClientRect().left + parseFloat(style.paddingInlineStart)), style.textAlign]
    })
    return [contentStarts(table.tHead.rows[0]), contentStarts(table.tBodies[0].rows[0])]
  })
  assert.deepEqual(positions[0], positions[1])
  assert.ok(positions[0].every(([, alignment]) => alignment === 'start' || alignment === 'left'))
}

async function createOrganization(page, name, positionName) {
  await sectionLink(page, '组织架构').click()
  await button(page, '新增部门').click()
  const department = dialog(page, '新增部门')
  await department.getByLabel('部门名称').fill(name)
  await button(department, '保存部门').click()
  await department.waitFor({ state: 'hidden' })
  const selected = page.getByRole('button', { name, exact: true, pressed: true })
  const id = await selected.getAttribute('data-department')
  assert.ok(id)
  await button(page, '新增岗位').click()
  const position = dialog(page, '新增岗位')
  await position.getByLabel('岗位名称').fill(positionName)
  await button(position, '保存岗位').click()
  await position.waitFor({ state: 'hidden' })
  const row = page.locator('[data-position]').filter({ hasText: positionName })
  const positionId = await row.getAttribute('data-position')
  assert.ok(positionId)
  return { id, positionId }
}

async function testDemoAccounts(page, { navigate, screenshot }) {
  const demoRequests = []
  const track = request => { if (/\/api\/(accounts|permission-groups|organization|departments|positions|audit)(?:$|[/?])/.test(request.url())) demoRequests.push(request.url()) }
  page.on('request', track)
  await page.goto(customer + '/#/overview')
  await navigate(page, '账号管理', '系统管理')
  await heading(page, '账号管理').waitFor()
  await page.getByText('演示模式', { exact: true }).waitFor()
  const initialTitle = await heading(page, '账号管理').boundingBox()
  const viewer = page.locator('[data-customer-account="demo.viewer"]')
  await viewer.waitFor()
  await checkColumnAlignment(page)
  await screenshot(page, 'account-workspace-demo-1366.png')

  const demoOrg = await createOrganization(page, '示例生产部', '运行值班岗')
  assert.deepEqual(await heading(page, '账号管理').boundingBox(), initialTitle)
  await screenshot(page, 'organization-demo-1366.png')
  await sectionLink(page, '权限组').click()
  await page.getByRole('region', { name: '权限组列表' }).waitFor()
  assert.deepEqual(await heading(page, '账号管理').boundingBox(), initialTitle)
  await button(page, '新增权限组').click()
  const createGroup = dialog(page, '新增权限组')
  const groupName = '演示回归 · 值班组'
  await createGroup.getByLabel('权限组名称').fill(groupName)
  for (const label of ['查看运行总览和大屏', '查看历史和用能分析']) {
    await createGroup.getByRole('checkbox', { name: label, exact: true }).check()
  }
  await button(createGroup, '保存权限组').click()
  const demoGroup = page.locator('[data-customer-group]').filter({ hasText: groupName })
  await demoGroup.waitFor()
  await checkColumnAlignment(page)
  await screenshot(page, 'account-workspace-demo-groups-1366.png')

  await sectionLink(page, '子账号').click()
  await button(viewer, '编辑').click()
  const edit = dialog(page, '编辑子账号')
  await chooseField(edit, '部门', demoOrg.id)
  await chooseField(edit, '岗位', demoOrg.positionId)
  await chooseField(edit, '权限组', { label: groupName })
  const currentSite = edit.getByRole('checkbox', { name: '园区示例站', exact: true })
  const third = edit.getByRole('checkbox', { name: '东区新增站', exact: true })
  await third.waitFor()
  const inventoryFrame = page.frame({ url: inventoryBridge })
  assert.ok(inventoryFrame)
  await currentSite.uncheck()
  await third.check()
  assert.equal(await edit.locator('input[type=password]').count(), 0)
  await screenshot(page, 'organization-account-scope-demo-1366.png')
  await button(edit, '保存账号').click()
  await edit.waitFor({ state: 'hidden' })
  await viewer.getByText(groupName, { exact: true }).waitFor()
  await viewer.getByText('示例生产部 / 运行值班岗', { exact: true }).waitFor()

  await button(viewer, '查看权限').click()
  const inspect = dialog(page, '查看生效权限')
  await inspect.getByText('2 / 2 项', { exact: true }).waitFor()
  await inspect.getByText('东区新增站', { exact: true }).waitFor()
  await inventoryFrame.evaluate(() => window.publishInventory('东区改名站'))
  await inspect.getByText('东区改名站', { exact: true }).waitFor()
  const authorizationFrame = page.frame({ url: bridge })
  assert.ok(authorizationFrame)
  await authorizationFrame.evaluate(() => window.sendAuthorization('suspended'))
  await inspect.getByText('1 / 2 项', { exact: true }).waitFor()
  await inspect.getByText('平台暂不可用', { exact: true }).waitFor()
  await screenshot(page, 'account-workspace-demo-paused-1366.png')
  await authorizationFrame.evaluate(() => window.sendAuthorization('active'))
  await inspect.getByText('2 / 2 项', { exact: true }).waitFor()
  await inspect.getByRole('link', { name: '预览站点范围', exact: true }).click()
  assert.match(page.url(), /demoAccount=demo-viewer/)
  await page.getByRole('link', { name: '退出预览', exact: true }).click()
  await viewer.waitFor()

  await page.frame({ url: inventoryBridge }).evaluate(() => window.publishInventory(null))
  await button(viewer, '编辑').click()
  await edit.getByRole('checkbox', { name: '未同步 · LOCAL-PARK-03', exact: true }).waitFor()
  assert.equal(await edit.getByRole('checkbox', { name: '未同步 · LOCAL-PARK-03', exact: true }).isChecked(), true)
  await button(edit, '保存账号').click()
  await edit.waitFor({ state: 'hidden' })
  await viewer.getByText(/1 个指定站点/).waitFor()

  await button(viewer, '停用').click()
  await button(dialog(page, '管理子账号状态'), '确认停用').click()
  await viewer.getByText('已停用', { exact: true }).waitFor()
  await button(viewer, '查看权限').click()
  await inspect.getByText('0 / 2 项', { exact: true }).waitFor()
  await button(inspect, '关闭').click()

  await button(page, '新增子账号').click()
  const create = dialog(page, '新增子账号')
  await create.getByLabel('姓名', { exact: true }).fill('演示回归成员')
  await create.getByLabel('登录账号').fill('demo.qa')
  assert.equal(await create.locator('input[type=password]').count(), 0)
  await button(create, '保存账号').click()
  await create.waitFor({ state: 'hidden' })
  const disconnectInventory = route => route.abort()
  await page.route(inventoryBridge, disconnectInventory)
  await page.reload()
  await page.locator('[data-customer-account="demo.qa"]').waitFor()
  await viewer.getByText('已停用', { exact: true }).waitFor()
  await button(viewer, '编辑').click()
  await edit.getByRole('checkbox', { name: '园区示例站', exact: true }).waitFor()
  assert.equal(await edit.getByRole('checkbox', { name: '未同步 · LOCAL-PARK-03', exact: true }).isChecked(), true)
  await button(edit, '取消').click()
  await page.unroute(inventoryBridge, disconnectInventory)

  await page.setViewportSize({ width: 390, height: 844 })
  await page.evaluate(() => window.huinengAppearance.write({ mode: 'light', shape: 'round' }))
  const table = page.getByRole('region', { name: '子账号列表' })
  assert.equal(await table.evaluate(element => element.scrollWidth <= element.clientWidth), true)
  await screenshot(page, 'account-workspace-demo-390.png')
  await sectionLink(page, '权限组').click()
  const groups = page.getByRole('region', { name: '权限组列表' })
  assert.equal(await groups.evaluate(element => element.scrollWidth <= element.clientWidth), true)
  assert.equal(await button(demoGroup, '删除').isDisabled(), true)
  await screenshot(page, 'account-workspace-demo-groups-390.png')
  await sectionLink(page, '组织架构').click()
  await page.getByRole('button', { name: '示例生产部', exact: true }).click()
  await page.getByRole('region', { name: '岗位列表' }).waitFor()
  assert.equal(await page.locator('.customer-access').evaluate(element => element.scrollWidth <= element.clientWidth), true)
  await screenshot(page, 'organization-demo-390.png')
  await sectionLink(page, '子账号').click()
  await navigate(page, '审计日志', '系统管理')
  await heading(page, '审计日志').waitFor()
  await button(page, '操作审计').click()
  await page.getByRole('region', { name: '操作审计列表' }).waitFor()
  await page.getByLabel('日志关键字').fill('demo.viewer')
  await button(page, '查询').click()
  await page.getByText('停用账号', { exact: true }).waitFor()
  await screenshot(page, 'organization-audit-demo-390.png')
  await button(page, '清除筛选').click()
  await button(page, '登录日志').click()
  await chooseField(page, '操作结果', 'failure')
  await button(page, '查询').click()
  const loginRows = page.locator('[data-audit-event]')
  await loginRows.first().waitFor()
  assert.equal(await loginRows.count(), 1)
  assert.match(await loginRows.first().innerText(), /失败/)

  await page.evaluate(() => {
    const key = 'huineng.customer-access.demo.v1'
    const saved = JSON.parse(localStorage.getItem(key))
    for (const [offset, occurredAt] of ['2026-11-30T15:59:59Z', '2026-11-30T16:00:00Z', '2026-12-01T16:00:00Z'].entries()) {
      saved.events.unshift({ id: 100 + offset, type: 'login', action: 'login', result: 'success',
        occurredAt, actorId: null, actorUsername: '北京时间边界样例', targetId: null, targetLabel: null, detail: '' })
    }
    localStorage.setItem(key, JSON.stringify(saved))
  })
  await page.reload()
  await page.getByLabel('日志关键字').fill('北京时间边界样例')
  await page.getByLabel('开始日期（北京时间）').fill('2026-12-01')
  await page.getByLabel('结束日期（北京时间）').fill('2026-12-01')
  await button(page, '查询').click()
  await loginRows.first().waitFor()
  assert.equal(await loginRows.count(), 1)
  assert.match(await loginRows.first().innerText(), /2026\/12\/01 00:00:00/)
  await page.getByText('北京时间 · UTC+8', { exact: true }).waitFor()
  await page.goto(customer + '/#/accounts')
  await sectionLink(page, '子账号').click()
  await page.setViewportSize({ width: 1366, height: 768 })
  await page.evaluate(() => window.huinengAppearance.write({ mode: 'dark', shape: 'square' }))
  assert.deepEqual(demoRequests, [], '演示账号功能不访问真实账号与权限接口')
  page.off('request', track)
}

async function signIn(page, account, password = account.password) {
  await heading(page, '登录汇能智能').waitFor()
  await page.getByLabel('账号', { exact: true }).fill(account.username)
  await page.getByLabel('密码', { exact: true }).fill(password)
  await button(page, '登录').click()
}

export async function testAccounts(browser, url, { navigate, screenshot }) {
  const administratorContext = await browser.newContext({ viewport: { width: 1366, height: 768 } })
  const employeeContext = await browser.newContext({ viewport: { width: 1366, height: 768 } })
  await openTemporarySite(administratorContext, url)
  await openTemporarySite(employeeContext, url)
  await administratorContext.route(inventoryBridge, route => route.fulfill({ contentType: 'text/html; charset=utf-8', body: `<!doctype html>
    <script>
      let revision = 0
      let label = '东区新增站'
      function publishInventory(next = label) {
        if (next !== label) revision++
        label = next
        const names = [['LOCAL-PARK-01', '园区示例站'], ['LOCAL-PARK-02', '西区配电站']]
        if (label) names.push(['LOCAL-PARK-03', label])
        parent.postMessage({ type: 'huineng:inventory-snapshot', version: 1, revision, customerId: 'LOCAL-PARK',
          catalogVersion: null, projects: [], sites: names.map(([id, name]) => ({ id, name, projectId: null, areas: [], devices: [] })) }, '${customer}')
      }
      addEventListener('message', event => { if (event.data?.type === 'huineng:inventory-request') publishInventory() })
    </script>` }))
  await administratorContext.route(bridge, route => route.fulfill({ contentType: 'text/html', body: `<!doctype html>
    <script>
      let revision = 0
      let status = 'active'
      function sendAuthorization(next = status) {
        if (next !== status) revision++
        status = next
        parent.postMessage({ type: 'huineng:authorization-snapshot', version: 1, customerId: 'LOCAL-PARK', revision,
          authorization: { status, startsAt: null, endsAt: null, modules: ['monitoring', 'analytics'], quotas: { sites: null, users: null } } }, '${customer}')
      }
      addEventListener('message', event => { if (event.data?.type === 'huineng:authorization-request') sendAuthorization() })
    </script>` }))
  const admin = await administratorContext.newPage()
  const reader = await employeeContext.newPage()
  const errors = []
  const readerRequests = []
  for (const page of [admin, reader]) {
    page.setDefaultTimeout(9000)
    page.on('pageerror', error => errors.push(error.message))
  }
  reader.on('request', request => readerRequests.push(new URL(request.url()).pathname))
  try {
    await admin.goto(customer + '/#/login')
    await heading(admin, '登录汇能智能').waitFor()
    await button(admin, '显示密码').click()
    assert.equal(await admin.getByLabel('密码', { exact: true }).getAttribute('type'), 'text')
    await button(admin, '隐藏密码').click()
    assert.equal(await admin.getByLabel('密码', { exact: true }).getAttribute('type'), 'password')
    assert.deepEqual(await admin.locator('.access-filing a').evaluateAll(links => links.map(link => link.href)), [
      'https://beian.miit.gov.cn/', 'https://beian.mps.gov.cn/#/query/webSearch?code=33038202005207',
    ])
    await admin.setViewportSize({ width: 390, height: 844 })
    await screenshot(admin, 'login-demo-mobile.png')
    assert.equal(await admin.evaluate(() => document.documentElement.scrollWidth), 390)
    await admin.getByRole('link', { name: '进入演示站' }).click()
    await admin.locator('.workbench').waitFor()
    await admin.setViewportSize({ width: 1366, height: 768 })
    await testDemoAccounts(admin, { navigate, screenshot })
    await admin.getByRole('link', { name: '启用本站账号', exact: true }).click()
    await heading(admin, '启用账号管理').waitFor()
    await admin.getByLabel('账号', { exact: true }).fill(administrator.username)
    await admin.getByLabel('姓名', { exact: true }).fill(administrator.name)
    await admin.getByLabel('密码', { exact: true }).fill(administrator.password)
    await admin.getByLabel('确认密码', { exact: true }).fill(administrator.password)
    await button(admin, '创建管理员').click()
    await heading(admin, '账号管理').waitFor()
    await admin.locator('[data-customer-account="qa.admin"]').waitFor()
    assert.equal(await admin.locator('[data-customer-account^="demo."]').count(), 0)
    await checkColumnAlignment(admin)
    const formalOrg = await createOrganization(admin, '配电运行部', '当值工程师')
    await screenshot(admin, 'organization-formal-1366.png')

    await sectionLink(admin, '权限组').click()
    await button(admin, '新增权限组').click()
    const createGroup = dialog(admin, '新增权限组')
    const groupName = '回归 · 运行值班'
    await createGroup.getByLabel('权限组名称').fill(groupName)
    for (const label of ['查看运行总览和大屏', '查看设备和实时测点', '查看工单']) {
      await createGroup.getByRole('checkbox', { name: label, exact: true }).check()
    }
    await button(createGroup, '保存权限组').click()
    const group = admin.locator('[data-customer-group]').filter({ hasText: groupName })
    await group.waitFor()
    await checkColumnAlignment(admin)
    await screenshot(admin, 'customer-permission-groups.png')

    await sectionLink(admin, '子账号').click()
    await button(admin, '新增子账号').click()
    const createAccount = dialog(admin, '新增子账号')
    await createAccount.getByLabel('姓名', { exact: true }).fill(employee.name)
    await createAccount.getByLabel('登录账号').fill(employee.username)
    await chooseField(createAccount, '部门', formalOrg.id)
    await chooseField(createAccount, '岗位', formalOrg.positionId)
    await chooseField(createAccount, '权限组', { label: groupName })
    await chooseField(createAccount, '站点数据范围', 'selected')
    await createAccount.getByRole('checkbox', { name: '当前采集站', exact: true }).check()
    await createAccount.getByLabel('临时密码').fill(employee.password)
    await createAccount.getByText('按账号增减权限', { exact: true }).click()
    await chooseField(createAccount, '保存个人通知偏好的账号权限', 'grant')
    await chooseField(createAccount, '查看设备和实时测点的账号权限', 'deny')
    await button(createAccount, '保存账号').click()
    const account = admin.locator(`[data-customer-account="${employee.username}"]`)
    await account.getByText('待修改密码').waitFor()
    await screenshot(admin, 'customer-accounts.png')
    await button(account, '查看权限').click()
    const permissions = dialog(admin, '查看生效权限')
    await permissions.getByText('查看工单', { exact: true }).waitFor()
    await permissions.getByText('当前采集站', { exact: true }).waitFor()
    await permissions.getByText('配电运行部 / 当值工程师', { exact: true }).waitFor()
    assert.equal(await permissions.getByText('查看设备和实时测点', { exact: true }).count(), 0)
    await button(permissions, '重置密码').click()
    const reset = dialog(admin, '重置子账号密码')
    await reset.getByLabel('临时密码').waitFor()
    await button(reset, '取消').click()

    await reader.goto(`${customer}/#/overview`)
    await signIn(reader, employee)
    await heading(reader, '修改密码').waitFor()
    assert.ok(!readerRequests.some(path => ['/api/alarms', '/api/telemetry', '/api/history'].includes(path)))
    await reader.getByLabel('当前密码').fill(employee.password)
    await reader.getByLabel('新密码', { exact: true }).fill(employee.replacement)
    await reader.getByLabel('确认密码').fill(employee.replacement)
    await button(reader, '保存新密码').click()
    await heading(reader, '运行总览').waitFor({ state: 'attached' })
    const navigation = reader.getByRole('navigation', { name: '业务导航' })
    assert.equal(await navigation.getByRole('link', { name: '账号管理', exact: true }).count(), 0)
    assert.equal(await navigation.getByRole('link', { name: '设备台账', exact: true }).count(), 0)
    assert.equal(await navigation.getByRole('link', { name: '告警中心', exact: true }).count(), 0)
    await reader.goto(`${customer}/#/account`)
    await heading(reader, '个人账号').waitFor()
    await reader.getByText(`${employee.name} · ${employee.username} · 成员账号`, { exact: true }).waitFor()
    await screenshot(reader, 'account-workspace-personal-1366.png')

    await navigate(reader, '工单中心', '告警运维')
    await heading(reader, '工单中心').waitFor()
    assert.equal(await reader.getByRole('link', { name: '新建工单' }).count(), 0)
    await reader.goto(`${url}#/workorders?new=1`)
    assert.equal(await dialog(reader, '新建工单').count(), 0)
    for (const route of ['accounts', 'permission-groups', 'organization', 'audit-records', 'alarms', 'devices', 'editor']) {
      await reader.goto(`${customer}/#/${route}`)
      await heading(reader, '没有此页面的访问权限').waitFor()
    }
    assert.ok(!readerRequests.some(path => ['/api/accounts', '/api/permission-groups', '/api/organization', '/api/audit', '/api/alarms', '/api/alarm', '/api/draft'].includes(path)))

    await reader.goto(customer + '/#/notifications')
    await reader.getByLabel('接收邮箱').fill('reader@example.com')
    await button(reader, '保存订阅').click()
    await reader.getByText('已保存订阅设置。').waitFor()
    await admin.goto(customer + '/#/settings?tab=delivery')
    await admin.getByLabel('接收邮箱').waitFor()
    assert.equal(await admin.getByLabel('接收邮箱').inputValue(), '')

    await button(reader, '退出').click()
    // Signing out resets to the project home, which can differ from the overview.
    await heading(reader, '登录汇能智能').waitFor()
    await reader.goto(customer + '/#/overview')
    await signIn(reader, employee, employee.replacement)
    await heading(reader, '运行总览').waitFor({ state: 'attached' })
    await navigate(admin, '账号管理', '系统管理')
    await button(account, '停用').click()
    await button(dialog(admin, '管理子账号状态'), '确认停用').click()
    await account.getByText('已停用').waitFor()
    await heading(reader, '登录汇能智能').waitFor()
    assert.equal(await reader.locator('.workbench').count(), 0)
    await signIn(reader, employee, employee.replacement)
    await reader.getByRole('alert').waitFor()
    await screenshot(reader, 'customer-login.png')
    await navigate(admin, '审计日志', '系统管理')
    await heading(admin, '审计日志').waitFor()
    await chooseField(admin, '操作结果', 'failure')
    await button(admin, '查询').click()
    await admin.getByRole('region', { name: '登录日志列表' }).getByText('失败', { exact: true }).waitFor()
    await button(admin, '清除筛选').click()
    await button(admin, '操作审计').click()
    await admin.getByLabel('日志关键字').fill(employee.username)
    const beijingDay = new Date(Date.now() + 8 * 60 * 60_000).toISOString().slice(0, 10)
    await admin.getByLabel('开始日期（北京时间）').fill(beijingDay)
    await admin.getByLabel('结束日期（北京时间）').fill(beijingDay)
    const auditRequest = admin.waitForRequest(request => {
      const url = new URL(request.url())
      return url.pathname === '/api/audit' && url.searchParams.get('utcOffsetMinutes') === '480' &&
        url.searchParams.get('from') === beijingDay && url.searchParams.get('to') === beijingDay
    })
    await button(admin, '查询').click()
    await auditRequest
    const operation = admin.getByRole('region', { name: '操作审计列表' })
    await operation.getByText('更新账号', { exact: true }).waitFor()
    assert.ok(!(await operation.innerText()).includes(employee.password))
    await screenshot(admin, 'organization-audit-formal-1366.png')
    assert.deepEqual(errors, [])
  } finally {
    await Promise.all([administratorContext.close(), employeeContext.close()])
  }
}
