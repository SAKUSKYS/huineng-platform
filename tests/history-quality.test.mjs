import assert from 'node:assert/strict'
import test from 'node:test'
import { createServer } from 'vite'

const vite = await createServer({ configFile:false, appType:'custom', optimizeDeps:{ noDiscovery:true },
  server:{ middlewareMode:true, ws:false, watch:null } })
const { channelMissing, clock, exceptionRuns, hourState, isQualityReport, minuteMap,
  intervalLength, shownIntervals, percentage, summarize } = await vite.ssrLoadModule('/src/historyQuality.ts')
await vite.close()
const start = Date.parse('2026-12-27T00:00:00+08:00')
const end = start + 65*60000
const first = {point:'in1.p',minutes:'10002210',count:8,backfillCount:3,stale:false}
const other = {point:'in1.u',minutes:'11001111',count:6,backfillCount:0,stale:true}
const channel = {gatewayId:'main', source:'ingest', connected:true,lastReceivedAt:end,
  observedFrom:start+57*60000, points:[first,other]}
const report = {start,end,generatedAt:end+5000,channels:[channel]}

test('only closed, observed minutes count toward coverage, including real zeros and replays', () => {
  const timeline = minuteMap(start,channel,first)
  assert.equal(timeline.length,1440)
  assert.deepEqual(summarize(timeline),{total:8,missing:4,longest:3,replayed:2})
  assert.deepEqual(summarize(timeline.slice(0,60)),{total:3,missing:2,longest:2,replayed:0})
  assert.equal(hourState(summarize(timeline.slice(120))),'outside')
  assert.equal(percentage(summarize('----')),'—')
  assert.equal(percentage(summarize('1'.repeat(1439)+'0')),'99.9%')
  assert.equal(percentage({total:50000,missing:1}),'>99.9%')
  assert.equal(percentage({total:50000,missing:49999}),'<0.1%')
  assert.equal(percentage({total:5,missing:5}),'0%')
  assert.equal(percentage({total:5,missing:0}),'100%')
  assert.equal(clock(1440),'24:00')
})

test('whole-channel interruptions remain distinguishable from a single point gap after filtering', () => {
  const gaps = channelMissing(channel)
  assert.equal(gaps,'00110000')
  assert.deepEqual(exceptionRuns(first,57,gaps),[
    {start:58,end:59,kind:'部分测点无样本'}, {start:59,end:61,kind:'网关下全部测点无样本'},
    {start:61,end:63,kind:'含补传'}, {start:64,end:65,kind:'部分测点无样本'},
  ])
})


test('confirmed sampling intervals preserve exact times, peak and latest without double counting',()=>{
  const pair = [start + 57*60_000+5_000,start+57*60_000+37_529]
  const gap = {count:1,latest:[pair],longest:pair}
  const intervals = {thresholdMs:30000,incomplete:[],byPoint:{[first.point]:gap}}
  const valid = (part) => isQualityReport({...report,channels:[{...channel,intervals:part}]},'')
  assert.ok(valid(intervals))
  assert.ok(valid(null))
  assert.equal(intervalLength(pair),'32.529 秒')
  assert.equal(intervalLength([1,125001]),'2 分 5 秒')
  assert.deepEqual(shownIntervals(gap),[pair])
  assert.ok(!valid({...intervals,byPoint:{'alien.p':gap}}))
  assert.ok(!valid({...intervals,incomplete:[first.point]}))
  for (const change of [{count:0},{count:2},{latest:[]},{longest:[0,1]},
    {longest:[pair[0],end]}, {latest:[[pair[1],pair[0]]]}, {latest:[pair,pair],count:2}]) {
    assert.ok(!valid({...intervals,byPoint:{[first.point]:{...gap,...change}}}))
  }
})

test('malformed or mismatched station snapshots do not replace the current report', () => {
  assert.ok(isQualityReport(report,''))
  assert.ok(isQualityReport(report,'2026-12-27'))
  assert.ok(!isQualityReport(report,'2026-12-26'))
  assert.ok(!isQualityReport({...report,end:end+1},''))
  assert.ok(!isQualityReport({...report,channels:[channel,channel]},''))
  for (const change of [{minutes:'1'}, {minutes:'10032210'}, {count:3}, {backfillCount:1}, {backfillCount:7},
    {stale:0}, {point:other.point}, {point:''}]) {
    assert.ok(!isQualityReport({...report,channels:[{...channel,points:[{...first,...change},other]}]},''))
  }
  const zero = {...first,minutes:'',count:0,backfillCount:0}
  assert.ok(isQualityReport({...report,channels:[{...channel,observedFrom:null,points:[zero]}]},''))
})
