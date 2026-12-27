import assert from 'node:assert/strict'
import { join } from 'node:path'
import { readFile } from 'node:fs/promises'
import { chromium } from 'playwright-core'
import { chooseField } from './select-fields.mjs'

const dist = process.argv[2]
if (!dist) throw new Error('Pass the local Vite outDir')
const device = '1号进线', day=86400000, now=Date.parse('2026-12-20T10:00:00+08:00')
const plans = [-1,0,2,-1].map((d,i)=>({id:'P'+i,device,name:'巡查 '+i,active:i!==3,checklist:'检查柜门',nextDue:now+d*day,lastRun:null,intervalDays:3}))
const records = [0,1,2,3].map(i=>({id:'R'+i,planId:i===3?'P2':'P0',planName:'巡查 '+(i===3?'2':'0'),device,actor:i===2?'夏工':'林巡检',
  result:i===0?'normal':'abnormal',executedAt:now-i*day,dueAt:now-(i===2?3:i)*day,note:'检查 '+i,checklist:'检查柜门',workOrderId:i===2?'W0':null}))
const browser = await chromium.launch({channel:'msedge',headless:true})
const errors = []
try {
  for(const width of [1366,390]) {
    const viewer = width===390
    const page = await browser.newPage({viewport:{width,height:830},timezoneId:'Asia/Shanghai',reducedMotion:'reduce'})
    page.on('pageerror',e=>errors.push(e.message))
    page.setDefaultTimeout(4500)
    await page.clock.setFixedTime(now)
    await page.addInitScript(mode=>localStorage.setItem('huineng.appearance.v1',JSON.stringify({mode,shape:'flat',accent:'blue'})),viewer?'light':'dark')
    const saved=[]
    const calls=[]
    await page.route('**/*',async route=>{
      const url = new URL(route.request().url()), path=url.pathname
      if (url.hostname!=='localhost') return route.abort()
      if (!path.startsWith('/api/')) return route.fulfill({path:join(dist,path==='/'?'index.html':decodeURIComponent(path))}).catch(()=>route.abort())
      calls.push(path)
      if (path==='/api/session') return route.fulfill({json:viewer?{mode:'authenticated',user:{id:'member',username:'member',name:'巡检员',
        administrator:false,permissions:['inspections.view'],siteScope:['@current-station']}}:{mode:'demo',user:null}})
      if(path==='/api/workorders') {
        if (route.request().method()==='POST') {
          const order = {...route.request().postDataJSON(),id:'W1',createdAt:now,updatedAt:now,status:'pending'}
          saved.push(order)
          return route.fulfill({json:order})
        }
        return route.fulfill({json:{devices:[device],orders:saved}})
      }
      if(path==='/api/inspections') return route.fulfill({json:{plans,devices:[device]}})
      if(path==='/api/inspection-records') {
        const record=records.find(r=>r.id===url.searchParams.get('id'))
        return route.fulfill({json:record ? {...record,signed:true,signature:[[5,6,30,50,260,90],[320,12,330,220]]} : {records,devices:[device]}})
      }
      if(path==='/api/telemetry') return route.fulfill({json:{timestamp:now,points:[],scenario:'normal'}})
      return route.fulfill({json:{events:[]}})
    })
    const main=page.locator('main.ops-list-page')
    const go=path=>page.goto('http://localhost/#/'+path)
    const button=name=>main.getByRole('button',{name,exact:true})
    const capture=async name=>{
      assert.ok(await main.evaluate(el=>el.scrollWidth<=el.clientWidth))
      if (process.env.HUINENG_TEST_SCREENSHOTS) await page.screenshot({path:join(process.env.HUINENG_TEST_SCREENSHOTS,name+'-'+width+'.png')})
    }
    await go('inspections')
    await button('已过期未检 1').waitFor()
    await capture('plans')
    await button('已过期未检 1').click()
    await page.waitForFunction(()=>document.querySelectorAll('[data-inspection-plan-id]').length===1)
    if(viewer) assert.equal(await button('执行巡检').count(),0)
    await main.getByRole('link',{name:'历史记录'}).click()
    await button('同计划重复异常 2').click()
    await page.waitForFunction(()=>document.querySelectorAll('[data-inspection-record-id]').length===2)
    await capture('visits')
    await main.locator('[data-inspection-record-id="R1"] a').first().click()
    const detail=page.getByRole('dialog')
    await detail.getByRole('link',{name:/正常/}).waitFor()
    const ink=detail.getByRole('img',{name:'现场签名'})
    await ink.waitFor()
    assert.equal(await ink.locator('polyline').count(),2)
    assert(await ink.evaluate(el=>el.getBoundingClientRect().right<=innerWidth))
    assert.equal(await detail.getByRole('button',{name:'创建工单'}).count(),viewer?0:1)
    await detail.getByRole('button',{name:'关闭详情'}).click()
    await button('清除筛选').click()
    await chooseField(main,'记录人筛选','夏工')
    await main.getByLabel('执行开始日期').fill('2026-12-18')
    await main.getByLabel('执行结束日期').fill('2026-12-18')
    await button('跨日补检 1').click()
    await page.waitForFunction(()=>document.querySelectorAll('[data-inspection-record-id]').length===1)
    const [file]=await Promise.all([page.waitForEvent('download'),button('导出 CSV').click()])
    const csv=await readFile(await file.path(),'utf8')
    assert.match(csv,/R2/)
    assert.doesNotMatch(csv,/R3/)
    if(viewer) {
      assert.ok(!calls.includes('/api/workorders'))
      assert.equal(await main.getByRole('link',{name:'W0'}).count(),0)
    } else {
      await go('defects')
      await button('转工单').first().waitFor()
      await capture('defects')
      await chooseField(main,'缺陷责任人筛选','陈值班')
      await button('未关联工单 1').click()
      await button('转工单').click()
      assert.match(await detail.getByLabel('任务说明').inputValue(),/DF-DEMO-01/)
      assert.equal(saved.length,0)
      await detail.getByRole('button',{name:'保存工单'}).click()
      await main.getByText('已关联工单 W1').waitFor()
      await button('清除筛选').click()
      await main.getByRole('link',{name:/W1/}).waitFor()
      assert.equal(saved.length,1)
      assert.equal(await button('转工单').count(),0)
    }
    await page.close()
  }
  assert.deepEqual(errors,[])
  console.log('Inspection plans, date windows, repeat visits, CSV, defect linking and reader access passed.')
} finally { await browser.close() }
