import assert from 'node:assert/strict'
import { join } from 'node:path'
import { readFile } from 'node:fs/promises'
import { chromium } from 'playwright-core'
import { chooseField } from './select-fields.mjs'

const dist = process.argv[2]
if (!dist) throw new Error('Pass the local Vite outDir')
const hour = 3600000
const now = Date.parse('2026-12-20T15:30:00+08:00')
const events = Array.from({length:16},(_,i)=>({
  id:'A'+i,device:i<10?'进线柜':'出线柜',pointId:i<10?'in1.p':'out1.p',
  message:i<10?'进线有功高于上限':'出线柜通信中断',level:i===0?3:2,start:now-(i+1)*hour,
  end:i<3?null:now-i*hour, acknowledgedAt:i<6?null:now-i*hour,
}))
const orders = Array.from({length:10},(_,i)=>({
  id:'W'+i,device:i%2?'主进线柜':'照明出线',title:'柜门检查记录 '+i,assignee:i===0?'':i%2?'林巡检':'夏工',
  createdAt:now-(i+1)*12*hour,updatedAt:now-i*hour,completedAt:i<4?null:now-i*hour,
  status:i<2?'pending':i<4?'in_progress':'completed',priority:i===2?'urgent':'normal',alarmId:i===2?'A0':null,
}))
const errors = []
const browser = await chromium.launch({channel:'msedge',headless:true})
const capture = async (page,name) => {
  if (process.env.HUINENG_TEST_SCREENSHOTS) await page.screenshot({path:join(process.env.HUINENG_TEST_SCREENSHOTS,name+'.png')})
}
const csv = async page => {
  const [file] = await Promise.all([page.waitForEvent('download'),page.locator('main').getByRole('button',{name:'导出 CSV',exact:true}).click()])
  return readFile(await file.path(),'utf8')
}
try {
  for (const width of [1366,390]) {
    const formal = width===390
    const page = await browser.newPage({viewport:{width,height:840},timezoneId:'America/Los_Angeles'})
    page.on('pageerror',e=>errors.push(e.message))
    page.setDefaultTimeout(5000)
    await page.clock.setFixedTime(now)
    await page.addInitScript(mode => localStorage.setItem('huineng.appearance.v1',JSON.stringify({mode,shape:'flat',accent:'blue'})),formal ? 'light':'dark')
    const calls = []
    await page.route('**/*',async route=>{
      const url = new URL(route.request().url())
      const path = url.pathname
      if (url.hostname!=='localhost') return route.abort()
      if (!path.startsWith('/api/')) {
        return route.fulfill({path:join(dist,path==='/'?'index.html':decodeURIComponent(path))}).catch(()=>route.abort())
      }
      calls.push([route.request().method(),path])
      if (path==='/api/session') return route.fulfill({json:formal ? {mode:'authenticated',user:{id:'reader',name:'夏工',username:'xia',administrator:false,
        permissions:['workorders.view','alarms.view'],siteScope:['@current-station']}} : {mode:'demo',user:null}})
      if (path==='/api/alarms') return route.fulfill({json:{source:'simulation',events}})
      if (path==='/api/workorders') return route.fulfill({json:{orders,devices:[]}})
      if (path==='/api/telemetry') return route.fulfill({json:{timestamp:now,points:[],scenario:'normal'}})
      return route.fulfill({json:{records:[]}})
    })
    const main = page.locator('main.ops-list-page')
    const queue = label => main.locator('.ops-queue').getByRole('button',{name:label})
    const go = async path => { await page.goto('http://localhost/#/'+path); await main.waitFor() }
    const noOverflow = async () => assert.ok(await main.evaluate(el=>el.scrollWidth<=el.clientWidth),page.url())
    await go('alarms')
    await queue(/待确认 6/).waitFor()
    const notice = page.locator('button[data-notice-close]').first()
    if (await notice.isVisible()) await notice.click()
    await queue(/待确认 6/).click()
    await page.waitForFunction(()=>document.querySelectorAll('[data-alarm-id]').length===6)
    await queue(/重复告警组 2/).click()
    await main.locator('.repeat-list button').last().click()
    assert.equal(await main.locator('[data-alarm-id]').count(),6)
    assert.match(await csv(page),/出线柜通信中断/)
    await noOverflow()
    await capture(page,'alarm-'+width)
    await main.getByRole('button',{name:'清除筛选'}).click()
    await queue(/紧急未恢复 1/).click()
    await main.locator('[data-alarm-id="A0"]').waitFor()
    await go('workorders')
    await queue(/未结超 24 h 2/).click()
    await page.waitForFunction(()=>document.querySelectorAll('[data-work-order-id]').length===2)
    await chooseField(main,'负责人筛选','夏工')
    await main.locator('[data-work-order-id="W2"]').waitFor()
    const exported = await csv(page)
    assert.match(exported,/W2/)
    assert.doesNotMatch(exported,/W3/)
    await main.getByRole('button',{name:'清除筛选'}).click()
    await chooseField(main,'工单排序','oldest')
    await page.waitForFunction(()=>document.querySelector('[data-work-order-id]')?.getAttribute('data-work-order-id')==='W9')
    await noOverflow()
    await capture(page,'orders-'+width)
    if (formal) {
      assert.equal(await main.getByText('新建工单',{exact:true}).count(),0)
      await queue(/我的待办 1/).click()
      await page.waitForFunction(()=>document.querySelectorAll('[data-work-order-id]').length===1)
    }
    await go('workload')
    await main.locator('.workload-chart').waitFor()
    await noOverflow()
    await capture(page,'load-'+width)
    await main.locator('.columns button').last().click()
    await main.getByText(/2026-12-20 ×/).waitFor()
    const load = await csv(page)
    assert.match(load,/柜门检查记录 0/)
    assert.doesNotMatch(load,/柜门检查记录 3/)
    await go('shift-handover')
    if (formal) {
      await main.getByText('正式站点尚未启用交接班记录。').waitFor()
      assert.ok(!calls.some(([,p])=>p==='/api/inspection-records'))
    } else {
      await main.getByRole('button',{name:'工单 4'}).click()
      assert.equal(await main.locator('.open-list tbody tr').count(),4)
      await main.getByRole('button',{name:'发起交班'}).click()
      const dialog = page.getByRole('dialog',{name:'发起交班'})
      await chooseField(dialog,'交接班次','night')
      await dialog.getByLabel('交班人',{exact:true}).fill('夏工')
      await dialog.getByLabel('接班人',{exact:true}).fill('林巡检')
      await dialog.getByLabel('交班纪要').fill('核对柜门')
      await dialog.getByLabel('搜索未结事项').fill('记录 0')
      await dialog.getByRole('button',{name:'全选 1 项'}).click()
      await dialog.getByLabel('搜索未结事项').fill('')
      assert.equal(await dialog.getByRole('checkbox',{name:/柜门检查记录 0/}).isChecked(),true)
      await dialog.getByRole('button',{name:'保存交班'}).click()
      const detail = page.getByRole('dialog',{name:'交接班详情'})
      await detail.getByRole('button',{name:'以林巡检身份确认接班'}).click()
      await detail.getByRole('heading',{name:'接班确认'}).waitFor()
      await detail.getByRole('button',{name:'关闭详情'}).click()
      await chooseField(main,'班次筛选','night')
      await main.getByText('仍未结 1').waitFor()
      assert.match(await csv(page),/核对柜门/)
      await main.getByRole('button',{name:'无移交记录 3 项'}).click()
      assert.equal(await main.locator('.open-list tbody tr').count(),3)
      await main.getByRole('button',{name:'无移交记录 3 项'}).click()
      await noOverflow()
      await capture(page,'shift-'+width)
    }
    assert.ok(!calls.some(([method])=>method!=='GET'))
    await page.close()
  }
  assert.deepEqual(errors,[])
  console.log('Operations queues passed · grouping, CSV, aging, workload, handover, read-only access')
} finally { await browser.close() }
