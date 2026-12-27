// Part of history-statistics-browser.mjs. Synthetic response fixtures never enter site data.
import assert from 'node:assert/strict'
import { mkdir, readFile } from 'node:fs/promises'

const minute = 60_000
function qualityFixture(midnight, generatedAt, previous) {
  const start = midnight - (previous ? minute*1440 : 0)
  const end = previous ? midnight : generatedAt - generatedAt % minute
  const channel = (gatewayId, points, since = 0) => ({
    gatewayId, source:'ingest', lastReceivedAt:generatedAt - 1500, connected:true, observedFrom:start + since*minute,
    points:points.map((id,i) => {
      let minutes = '1'.repeat((end-start) / minute - since)
      if (since === 0) {
        minutes = minutes.slice(0,56) + '0000000' + minutes.slice(63)
        if (i === 0) minutes = minutes.slice(0,63) + '0022211' + minutes.slice(70)
      }
      return {point:id, stale:i===1, minutes, count:minutes.replaceAll('0','').length*2,
        backfillCount:minutes.replaceAll(/[^2]/g,'').length}
    })
  })
  const peak=[start+53*minute+11000,start+53*minute+43529]
  const latest=[start+72*minute+14000,start+72*minute+44000]
  const intervals = {thresholdMs:30000,incomplete:[],byPoint:{
    'in1.p':{count:2,longest:peak,latest:[latest,peak]},
  }}
  return {start,end,generatedAt,channels:[
    {...channel('gateway-east',['in1.p','in1.i']),intervals:previous?null:intervals},
    channel('gateway-west',Array.from({length:18},(_,i)=>'west.'+i),100),
  ]}
}

export async function verifyQuality(page, origin, midnight, generatedAt, calls) {
  let state = 200, replayed = false
  await page.route('**/api/history-quality*', route => {
    const url = new URL(route.request().url())
    const previous = url.searchParams.get('date') === '2026-12-26'
    if (url.origin !== origin) return route.abort()
    const result = qualityFixture(midnight,generatedAt,previous)
    if (replayed && !previous) result.channels[0].intervals.byPoint = {}
    if (state === 'invalid') result.channels[0].points[0].minutes += '9'
    return route.fulfill({status:state === 'invalid' ? 200 : state,json:state === 200 || state === 'invalid'?result:{}})
  })
  const panel = page.getByRole('region',{name:'采集质量',exact:true})
  const button = name => panel.getByRole('button',{name,exact:true})
  const row = panel.locator('.record').first()
  const detail = panel.getByRole('region',{name:'in1.p 采集明细',exact:true})
  await page.setViewportSize({width:1680,height:1000})
  await page.goto(origin + '/#/history?view=quality')
  await row.waitFor()
  assert.equal(await panel.locator('.record').count(),16)
  await button('下一页').click()
  assert.equal(await panel.locator('.record').count(),4)
  await button('上一页').click()
  await panel.getByRole('button',{name:/gateway-west/}).click()
  assert.equal(await panel.locator('.record .partial').count(),0)
  await panel.getByRole('button',{name:/全部测点/}).click()
  await button('长间隔 1').click()
  assert.equal(await panel.locator('.record').count(),1)
  await row.locator('.identity').click()
  await detail.waitFor()
  let signalCalls = 0
  await page.route('**/api/point-signal*', route => {
    assert.equal(new URL(route.request().url()).searchParams.get('point'),'in1.p')
    signalCalls++
    if (signalCalls > 1) return route.fulfill({status:signalCalls===2 ? 503 : 403,json:{}})
    return route.fulfill({json:{point:'in1.p', gatewayId:'gateway-east', generatedAt,lastReceivedAt:generatedAt-500,
      stale:false,frames:5,samples:4,repeated:1,backwards:0,missing:0,gaps:0,changeCount:1,
      largestStep:{start:generatedAt-2000,end:generatedAt-1000,before:5,after:13,delta:8},
      longestFlat:{start:generatedAt-4000,end:generatedAt-2000,ms:2000,value:5},maxLag:null}})
  })
  const diagnosis = button('近 5 分钟信号诊断')
  await diagnosis.click()
  await detail.getByText('重复时标 1').waitFor()
  await detail.getByLabel('跳变复核幅度').fill('7')
  assert.match(await detail.locator('.signal b.attention').innerText(),/8/)
  await diagnosis.click()
  await detail.getByText(/上次结果已失效/).waitFor()
  await diagnosis.click()
  await detail.getByText('当前测点不可用').waitFor()
  assert.equal(await detail.locator('.signals').count(),0)
  assert.match(await detail.innerText(), /最长 32.529 秒/)
  assert.equal(await detail.locator('.sampling-list button').count(),2)
  assert.equal(await detail.locator('.after-interval').count(),1)
  await detail.getByRole('button',{name:/01:12:14/}).click()
  assert.match(await detail.innerText(), /01:00–02:00/)
  assert.equal(await detail.locator('.after-interval').count(),1)
  assert.equal(await detail.locator('.minute-track i.located:nth-child(13)').count(),1)
  await button('有缺口 2').click()
  assert.equal(await panel.locator('.record').count(),2)
  assert.equal(await panel.locator('.record .partial').count(),4)
  await button('含补传 1').click()
  assert.equal(await panel.locator('.record').count(),1)
  const csv = page.waitForEvent('download')
  await button('导出 CSV').click()
  const content = await readFile(await (await csv).path(),'utf8')
  assert.equal(await panel.locator('.metrics dd').first().innerText(),'98.1%')
  assert.equal(content.trim().split('\n').length,2)
  assert.match(content,/00:53:11\.000 → 2026-12-27 00:53:43\.529/)
  assert.match(content,/01:12:14\.000 → 2026-12-27 01:12:44\.000/)
  assert.match(content,/00:56–01:03 网关下全部测点无样本.*01:03–01:05 部分测点无样本.*01:05–01:08 含补传/)
  await button('全部 20').click()
  await panel.getByRole('searchbox').fill('进线')
  assert.equal(await panel.locator('.record').count(),2)
  assert.ok(await panel.locator('mark').count() >= 2)
  const firstHour = row.locator('.hours button').first()
  await firstHour.focus()
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('Enter')
  await detail.waitFor()
  assert.match(await detail.innerText(),/01:00–02:00/)
  assert.equal(await detail.locator('.minute-track i.missing').count(),5)
  assert.equal(await detail.locator('.minute-track i.replay').count(),3)
  for (const width of [1680,1440,1250,1120,1024,920,768,600,430,390,360,320]) {
    await page.setViewportSize({width,height:900})
    const overflow = await panel.evaluate(async target => {
      await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))
      return [target, target.closest('main'), document.documentElement, ...target.querySelectorAll(
        '.metrics, .quality-top, .row, .detail, .record, .sampling, .sampling-list, .legend, .compact-selects, header, .hours, .business-segments, .date-tools')].
        filter(e=>e.scrollWidth > e.clientWidth + 1).map(e=>[e.className,e.scrollWidth-e.clientWidth])
    })
    assert.deepEqual(overflow,[],width+'px layout overflow '+JSON.stringify(overflow))
    if (process.argv.includes('--capture')) {
      await mkdir('.qa/history-statistics',{recursive:true})
      await page.screenshot({path:'.qa/history-statistics/quality-'+width+'.png'})
    }
  }
  await page.setViewportSize({width:1310,height:920})
  await detail.getByRole('button',{name:/01:12:14/}).click()
  await detail.getByRole('link',{name:'分钟明细'}).click()
  const stats = page.getByRole('region',{name:'历史统计'})
  await stats.locator('.metrics').waitFor()
  assert.equal(calls.at(-1).get('hour'),'1')
  assert.match(await stats.innerText(), /01:00–02:00/)
  const readout = stats.getByRole('group',{name:'定位分钟'})
  const highlighted = stats.locator('tr[aria-current=time]')
  const statsButton = name => stats.getByRole('button',{name,exact:true})
  await readout.waitFor()
  assert.equal(calls.at(-1).has('minute'),false)
  const requestCount = calls.length
  assert.match(await highlighted.innerText(),/01:12/)
  assert.match(await readout.innerText(),/01:12:00\.000/)
  assert.match(await stats.locator('footer').innerText(),/4 \/ 4/)
  assert.equal(await stats.locator('.review-cursor circle').count(),3)
  for (const width of [1440,1100,768,390,320]) {
    await page.setViewportSize({width,height:850})
    const overflow = await readout.evaluate(box=>[box,...box.children,box.closest('main'),document.documentElement]
      .filter(el=>el.scrollWidth > el.clientWidth + 1).map(el=>el.className))
    assert.deepEqual(overflow,[],width+'px pinned minute')
  }
  await page.setViewportSize({width:1310,height:920})
  await statsButton('下一分钟').click()
  assert.match(await highlighted.innerText(),/01:13/)
  await stats.locator('.stat-plot').press('ArrowRight')
  assert.match(await highlighted.innerText(),/01:14/)
  await statsButton('下一分钟').click()
  assert.match(await highlighted.innerText(),/01:15.*无记录/)
  assert.match(await readout.innerText(),/该分钟无记录/)
  assert.equal(await stats.locator('.review-cursor circle').count(),0)
  assert.match(await stats.locator('footer').innerText(),/3 \/ 4/)
  await statsButton('定位 2026-12-27 01:22').click()
  assert.match(await highlighted.innerText(),/01:22/)
  await statsButton('上一分钟').click()
  assert.match(await highlighted.innerText(),/01:21/)
  await statsButton('无记录').click()
  assert.equal(await readout.count(),0)
  await statsButton('全部').click()
  const plot = stats.locator('.stat-plot')
  await plot.scrollIntoViewIfNeeded()
  const rect = await plot.boundingBox()
  await plot.click({position:{x:rect.width-17,y:rect.height/2}})
  assert.match(await highlighted.innerText(),/01:59/)
  assert.ok(await statsButton('下一分钟').isDisabled())
  await statsButton('下一页').click()
  assert.equal(await readout.count(),0)
  assert.match(await stats.locator('footer').innerText(),/2 \/ 4/)
  assert.equal(calls.length,requestCount)
  await page.goBack()
  await detail.waitFor()
  assert.equal(await detail.locator('i.located:nth-child(13)').count(),1)
  replayed = true
  await button('刷新').click()
  await detail.locator('.sampling-list').waitFor({state:'detached'})
  assert.equal(await detail.locator('i.located').count(),0)
  const minutes = detail.getByRole('link',{name:'分钟明细'})
  assert.doesNotMatch(await minutes.getAttribute('href'),/minute=/)
  await detail.getByRole('button',{name:/01:05–01:08/}).click()
  assert.match(await minutes.getAttribute('href'),/minute=5/)
  await minutes.click()
  await readout.waitFor()
  assert.match(await highlighted.innerText(),/01:05/)
  await stats.getByRole('button',{name:'返回全天'}).click()
  await stats.locator('.metrics').waitFor()
  assert.equal(calls.at(-1).has('hour'),false)
  assert.equal(await readout.count(),0)
  assert.doesNotMatch(page.url(), /minute=/)
  await page.goBack()
  await detail.waitFor()
  await button('前一天').click()
  await panel.getByText(/截至 24:00/).waitFor()
  await button('今天').click()
  await panel.getByText(/截至 08:00/).waitFor()
  state = 'invalid'
  await button('刷新').click()
  await panel.getByText('刷新失败 · 保留上次记录').waitFor()
  assert.equal(await panel.locator('.record').count(),2)
  state = 403
  await button('刷新').click()
  await panel.getByRole('alert').filter({hasText:'当前账号无法读取采集质量'}).waitFor()
  assert.equal(await panel.locator('.record').count(),0)
  console.log('Quality: channels, cross-hour gaps, replay, export, keyboard, hourly navigation, failed snapshots and 320–1680px passed')
}
