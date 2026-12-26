// Launched by test_website_inquiries.py with a temporary SQLite database.
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'

const port = Number(process.argv[2])
assert(Number.isInteger(port) && port > 0 && port <= 65535)
assert(['success','unavailable'].includes(process.argv[3]))
const origin = 'http://127.0.0.1:' + port
const browser = await chromium.launch({channel:'msedge'})
try {
  const page = await browser.newPage({reducedMotion:'reduce'})
  page.setDefaultTimeout(6000)
  const errors = []
  page.on('pageerror', e => errors.push(e.message))
  await page.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort())
  const endpoint = origin + '/api/inquiries'
  const submit = page.getByRole('button',{name:'提交需求'})
  const field = name => page.locator('#f-' + name)
  const status = page.locator('#formOk')
  const submitForm = async expected => {
    const request = page.waitForResponse(response => response.url() === endpoint)
    await submit.click()
    const response = await request
    assert.equal(response.status(),expected)
    const result = await response.json()
    assert.match(result.id,/^HN-\d{6}-[0-9A-F]{10}$/)
    await status.filter({hasText:result.id}).waitFor()
    assert.equal(await field('phone').inputValue(),'')
    assert.equal(await submit.isEnabled(),true)
    return result.id
  }

  await page.goto(origin + '/contact.html')
  await submit.click()
  assert.equal(await page.locator('#f-name-error').innerText(),'请填写称呼。')
  assert.equal(await page.locator('#f-phone-error').innerText(),'请填写电话或微信号。')
  await field('name').fill('测试访客')
  await field('phone').fill('++123')
  await field('email').fill('bad@example')
  await submit.click()
  await page.locator('#f-phone-error').filter({hasText:'格式'}).waitFor()
  await page.locator('#f-email-error').filter({hasText:'有效邮箱'}).waitFor()
  const normal = async () => {
    await field('name').fill('测试访客')
    await field('company').fill(' 临时测试公司 ')
    await field('phone').fill('wx_for_test')
    await field('email').fill('test@example.com')
    await field('type').selectOption('光伏电站监控')
    await field('msg').fill('申请查看阵列数据\n含小时发电量')
  }
  await normal()
  const receipts = []
  if (process.argv[3] === 'unavailable') {
    const request = page.waitForResponse(response => response.url() === endpoint)
    await submit.click()
    assert.equal((await request).status(),503)
    await status.filter({hasText:'留言暂时无法保存'}).waitFor()
    await status.locator('a[href^="tel:"]').waitFor()
    assert.equal(await field('phone').inputValue(),'wx_for_test')
    assert.equal(await field('msg').inputValue(),'申请查看阵列数据\n含小时发电量')
    assert.equal(await submit.isEnabled(),true)
  } else {
    const first = await submitForm(201)
    await normal()
    assert.equal(await submitForm(200),first)

    await page.goto(origin)
    await page.locator('a.screen__demo').click()
    await page.waitForURL(origin+'/contact.html?subject=software-demo')
    await page.setViewportSize({width:390,height:844})
    assert.equal(await field('type').inputValue(),'software-demo')
    await field('name').fill('演示申请人')
    await field('phone').fill('010-00000000 转 123')
    const second = await submitForm(201)
    assert.notEqual(first,second)
    assert.equal(await field('type').inputValue(),'software-demo')
    assert.equal(await page.locator('body').evaluate(el => el.scrollWidth <= window.innerWidth),true)
    receipts.push(first,second)
  }
  assert.deepEqual(errors,[])
  process.stdout.write(JSON.stringify(receipts))
} finally { await browser.close() }
