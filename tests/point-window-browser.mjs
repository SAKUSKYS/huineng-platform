import assert from 'node:assert/strict'
import {chromium} from 'playwright-core'
import {mkdir} from 'node:fs/promises'

const site = process.env.POINT_SITE || 'http://127.0.0.1:18731'
const field = process.env.POINT_GATEWAY || 'http://127.0.0.1:18735'
const browser=await chromium.launch({channel:'msedge'})
const dir='.qa/projects/field-review'
await mkdir(dir,{recursive:true})
const errors=[]
try{
  for(const width of [320,390,430,768,1024,1366,1536,1920]){
    const touch=width<=768
    const page=await browser.newPage({viewport:{width,height:touch?830:930},hasTouch:touch,isMobile:touch,deviceScaleFactor:width>1500?.8:1,reducedMotion:'reduce'})
    page.on('pageerror',e=>errors.push(String(e)))
    page.setDefaultTimeout(7000)
    await page.goto(site+'/?ui=industrial#/points')
    const input=page.getByRole('searchbox',{name:'搜索设备或测点',exact:true})
    await input.fill('a')
    await page.locator('[data-runtime-point] .window-cell svg').first().waitFor({state:'attached'})
    await page.waitForTimeout(400)
    assert.equal(await page.locator('html').getAttribute('data-ui'),'industrial')
    await input.blur()
    await page.screenshot({path:dir+'/points-'+width+'.png'})
    const box=await page.evaluate(()=>{
      const q=s=>document.querySelector(s)
      const dim=s=>q(s).getBoundingClientRect()
      const clips=[...q('[data-runtime-point]').children].filter(n=>n.clientWidth&&n.scrollWidth>n.clientWidth+2).map(n=>n.className)
      return [q('html').scrollWidth-innerWidth, q('.point-table-wrap').scrollWidth-q('.point-table-wrap').clientWidth,
        dim('.points-context').bottom-dim('.point-table-wrap').top,clips]
    })
    console.log(width,JSON.stringify(box))
    if(box[0]>1||box[2]>1||box[1]>2&&touch)errors.push(width+'px '+JSON.stringify(box))
    const tree = page.locator('.tree-body')
    if (await tree.isVisible()) {
      const extra = await tree.evaluate(el=>el.scrollWidth-el.clientWidth)
      assert.ok(extra<=1, width+'px device tree overflow '+extra)
    }
    assert.ok(await page.locator('.pick-point mark').count())
    const first=page.locator('[data-runtime-point]').first()
    await input.fill('进线 ＩＡ')
    await first.locator('mark').first().waitFor()
    assert.ok(await first.locator('.point-device mark').count())
    await input.fill('in1.ia')
    await first.locator('.pick-point').click()
    if(width<=1260){
      await page.locator('dialog[open]').first().waitFor()
      await page.keyboard.press('Escape')
    }
    await page.getByRole('button',{name:'记录基准',exact:true}).click()
    await page.locator('.points-main > .baseline').waitFor()
    if(width===320||width===1366)await page.screenshot({path:dir+'/base-'+width+'.png'})
    await page.goto(site+'/#/points')
    await input.waitFor()
    assert.equal(await page.locator('html').getAttribute('data-ui'),null)
    if(width===320||width===1366||width===1920){
      await page.goto(field)
      await page.locator('#probe').click()
      await page.getByText(/验证通过/).first().waitFor()
      await page.screenshot({path:dir+'/gateway-'+width+'.png',fullPage:true})
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
    }
    await page.close()
  }
  assert.deepEqual(errors,[])
} finally { await browser.close() }
