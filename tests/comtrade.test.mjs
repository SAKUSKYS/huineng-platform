import test from 'node:test'
import assert from 'node:assert/strict'
import { fixture } from './comtrade-fixture.mjs'
import { parseRecording, scale, trace, nearest } from '../src/comtrade.ts'

const bytes = value => typeof value === 'string' ? new TextEncoder().encode(value).buffer : Uint8Array.from(value).buffer
const parse = (config,dat) => parseRecording(bytes(config),bytes(dat))

for (const type of ['ASCII','BINARY','BINARY32','FLOAT32']) test(type+' scaling, signed data, status and RMS',()=>{
  const {config,dat} = fixture(type)
  const result = parse(config,dat)
  assert.equal(result.trigger,20)
  assert.equal(result.time[99],99)
  assert.equal(result.digital[0].changes,2)
  assert.equal(result.digital[0].values[25],1)
  assert.equal(result.analog[0].values[15],-100)
  for (const ch of result.analog) {
    assert.equal(scale(ch,'P'),10)
    assert.equal(scale(ch,'S'),1)
    const plot = trace(ch.values,result.time,0,99,1)
    assert.ok(Math.abs(plot.rms-100/Math.SQRT2)<.25)
    assert.ok(plot.path.startsWith('M0 '))
  }
  assert.equal(nearest(result.time,30.6),31)
  assert.equal(nearest(result.time,120),99)
})

test('empty fields and binary sentinel remain missing',()=>{
  const {config,text} = fixture()
  const record = parse(config,text.replace('1,0,-2,','1,0,,'))
  const graph = trace(record.analog[0].values,record.time,0,99,1)
  assert.equal(graph.valid,99)
  assert.equal(graph.rms,null)
  assert.ok(Number.isFinite(trace(record.analog[0].values,record.time,1,99,1).rms))
  const binary = fixture('BINARY')
  binary.dat.writeInt16LE(-32768,8)
  assert.equal(parse(binary.config,binary.dat).analog[0].missing,1)
  const unknown = parse(config.replaceAll(',1000,100,S',',,,'),text)
  assert.equal(scale(unknown.analog[0],'P'),null)
})

test('explicit time, nanosecond timestamps, multiple rates and trigger day crossing',()=>{
  const {config,text} = fixture()
  const dynamic = config.replace('1\r\n1000,100','0\r\n0,100').replace('ASCII\r\n1','ASCII\r\n2')
  assert.equal(parse(dynamic,text).time[20],40)
  const nano = dynamic.replaceAll('.000000','.000000000').replaceAll('.020000','.020000000')
  assert.equal(parse(nano,text).time[20],.04)
  const multi = config.replace('1\r\n1000,100','2\r\n1000,50\r\n2000,100')
  const record = parse(multi,text)
  assert.equal(record.time[99],74)
  assert.ok(record.notices.some(m=>m.includes('偏差')))
  const crossing = config.replace('07/02/2025,01:02:03.000000','06/02/2025,23:59:59.990000')
    .replace('07/02/2025,01:02:03.020000','07/02/2025,00:00:00.005000')
  assert.equal(parse(crossing,text).trigger,15)
})

test('invalid layout, size, dates, stamps, counts and oversized series are rejected',()=>{
  const {config,text} = fixture()
  const binary = fixture('BINARY')
  assert.throws(()=>parse(binary.config,binary.dat.slice(1)),/文件长度/)
  assert.throws(()=>parse(config,text.replace('2,1000,','3,1000,')),/序号不连续/)
  assert.throws(()=>parse(config,text.replace('3,2000,','3,500,')),/倒退/)
  assert.throws(()=>parse(config,text.replace('1,0,-2,','1,0,NaN,')),/模拟量无效/)
  assert.throws(()=>parse(config.replace('1000,100\r\n','1000,500000\r\n'),text),/250000/)
  assert.throws(()=>parse(config.replace('4,3A','2,3A'),text),/计数|总数/)
  assert.throws(()=>parse(config.replace('07/02/2025','31/02/2025'),text),/时间无效/)
  assert.throws(()=>parse(config.replace('ASCII','RAW'),text),/类型不支持/)
  assert.throws(()=>parse(config.replace('2013','1991'),text),/1999/)
  assert.throws(()=>parse(config,text+'extra'),/行数/)
})

test('one-sample spikes are retained even when compressed to a pixel',()=>{
  const time = Float64Array.from({length:20_000},(_,i)=>i)
  const values = new Float64Array(time.length)
  values[501] = 20
  const result = trace(values,time,0,time.length-1,1)
  assert.match(result.path,/V6\.00/)
  assert.ok(result.path.length<25000)
  for (let i=0; i<values.length; i+=2) values[i]=NaN
  const sparse = trace(values,time,0,time.length-1,1)
  assert.equal(sparse.rms,null)
  assert.ok(sparse.path.length<25000)
})

test('legacy 1999 split files and GB18030 station names',()=>{
  const {config,dat} = fixture('BINARY')
  const legacy = Buffer.concat([Buffer.from([0xb2,0xe2,0xca,0xd4]),Buffer.from(config.slice(3).replace('2013','1999'))])
  const result = parse(legacy,dat)
  assert.equal(result.encoding,'GB18030')
  assert.equal(result.station,'测试')
  assert.equal(result.revision,'1999')
})
