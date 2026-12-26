// Read-only layout regression against the comprehensive demo. Run after local activation.
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { chromium } from 'playwright-core'
import { join } from 'node:path'

const site=process.env.HUINENG_DEMO_URL || 'http://127.0.0.1:18731/'
const output=process.env.HUINENG_PAGE_WALK
const source=await readFile(new URL('../src/navigation.ts',import.meta.url),'utf8')
const destinations=source.split('const routes = [')[1].split('] as const')[0]
const restricted=new Set(['account-setup','account','editor','device'])
const routes=[...destinations.matchAll(/'([a-z-]+)'/g)].map(m=>m[1]).filter(id=>!restricted.has(id))
routes.push('device?device=in1','settings?tab=alerts','settings?tab=runtime','settings?tab=api','project-hub?view=projects','power-quality?tab=harmonics','power-quality?tab=assessment')
const browser=await chromium.launch({channel:'msedge'})
const report=[]
if(output)await mkdir(output,{recursive:true})
async function walk(width,height) {
  const page=await browser.newPage({viewport:{width,height},deviceScaleFactor:.6,reducedMotion:'reduce'})
  const errors=[]
  page.on('pageerror',error=>errors.push(error.message))
  await page.route('**/api/**',route=>route.request().method()==='GET' ? route.continue() : route.abort())
  await page.goto(site+'#/devices')
  await page.locator('.device-list tbody tr').first().waitFor({timeout:15000})
  for(const route of routes) {
    await page.goto(site+'#/'+route)
    await page.waitForTimeout(480)
    const row=await page.evaluate(()=>{
      const root=document.querySelector('main') || document.body
      const title=root.querySelector('h1')?.innerText.trim()
      const lists=[...root.querySelectorAll('div,aside,section')].filter(el=>el.scrollHeight-el.clientHeight>4 && /(auto|scroll)/.test(getComputedStyle(el).overflowY))
      const info={title,overflow:Math.max(document.documentElement.scrollWidth-window.innerWidth,root.scrollWidth-root.clientWidth),
        text:root.innerText.trim().length,lists:lists.length,route:location.hash,
        warnings:[...root.querySelectorAll('p,small')].filter(el=>el.offsetHeight>0&&el.innerText.length>=45).map(el=>el.innerText.slice(0,120)).slice(0,4)}
      for(const el of [root,...lists]) if(el.scrollHeight>el.clientHeight) el.scrollTop=el.scrollHeight
      return info
    })
    const issues=errors.splice(0)
    if((!row.title && route!=='live') || /页面未找到|检查平台授权|没有访问权限/.test(row.title)) issues.push('title')
    if(row.overflow>2) issues.push('overflow')
    if(row.text<6 && route!=='live')issues.push('empty')
    const result={width,route,...row,issues}
    report.push(result)
    if(issues.length)console.log(width,route,row.title,row.overflow,issues)
    if(output){
      await page.waitForTimeout(80)
      await page.screenshot({path:join(output,width+'-'+route.replace(/[^a-z0-9-]/g,'_')+'.png')})
    }
  }
  await page.close()
}
try {
  await Promise.all([walk(1366,768),walk(390,844)])
  if(output)await writeFile(join(output,'walk.json'),JSON.stringify(report,null,2))
  console.log(report.length,'page views;',report.filter(r=>r.issues.length).length,'issues')
  if(report.some(r=>r.issues.length))process.exitCode=1
} finally { await browser.close() }
