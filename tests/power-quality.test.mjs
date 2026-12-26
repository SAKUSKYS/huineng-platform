import assert from 'node:assert/strict'
import test from 'node:test'
import {
  powerQualityEvents, powerQualityLinePairs, powerQualityModels, powerQualityPhases, powerQualityReplay,
  powerQualityReplayIndex, powerQualityReplayStart, powerQualitySampleCount, powerQualitySampleInterval,
  powerQualityStation, powerQualityTrend,
} from '../src/powerQuality.ts'

function closeTo(actual, expected, tolerance = 1e-9) {
  assert.ok(Math.abs(actual - expected) <= tolerance, actual + ' ≠ ' + expected)
}

test('replays the same 24-hour calendar day for both catalogue models', () => {
  assert.deepEqual(powerQualityModels, ['YQK-9200', 'YQK-9200B'])
  const day = powerQualityTrend('voltage')
  assert.equal(day.length, 1440)
  assert.equal(day.length, powerQualitySampleCount)
  assert.equal(day[0].time, powerQualityReplayStart)
  assert.equal((day.at(-1).time - day[0].time) / 60_000, 1439)
  day.forEach((sample, index) => {
    assert.equal(sample.time, powerQualityReplayStart + index * powerQualitySampleInterval)
    powerQualityPhases.forEach(phase => assert.ok(sample.values[phase] === null || Number.isFinite(sample.values[phase])))
  })
  assert.deepEqual(powerQualityReplay(557), powerQualityReplay(557))
  assert.equal(powerQualityReplay(-100).time, day[0].time)
  assert.equal(powerQualityReplay(1e10).time, day.at(-1).time)
  assert.deepEqual(powerQualityTrend('voltage', 5, 4), [])
})

test('holds phase quantities, total values, THD and frequency deviation to one snapshot', () => {
  const metrics = ['voltage', 'current', 'activePower', 'frequency', 'voltageThd', 'currentThd', 'voltageUnbalance', 'currentUnbalance', 'flickerPst']
  for (const index of [1, 504, 644, 856, 1058, 1330]) {
    const frame = powerQualityReplay(index)
    assert.equal(frame.mode, 'replay')
    assert.deepEqual(frame.harmonics.map(harmonic => harmonic.order), Array.from({ length: 51 }, (_, i) => i + 1))
    for (const phase of powerQualityPhases) {
      const sample = frame.phases[phase]
      closeTo(sample.apparentPower, sample.voltage * sample.current)
      if (sample.apparentPower > 0) closeTo(sample.powerFactor, sample.activePower / sample.apparentPower)
      else assert.equal(sample.powerFactor, null)
      assert.ok(sample.apparentPower + 1e-9 >= Math.hypot(sample.activePower, sample.reactivePower))
      if (!sample.voltage) {
        assert.equal(sample.voltageThd, null)
        assert.equal(sample.currentThd, null)
        assert.ok(frame.harmonics.every(harmonic => harmonic.voltage[phase] === null && harmonic.current[phase] === null))
      } else {
        closeTo(frame.harmonics[0].voltage[phase], 100)
        closeTo(frame.harmonics[0].current[phase], 100)
        closeTo(sample.voltageThd, Math.hypot(...frame.harmonics.slice(1).map(harmonic => harmonic.voltage[phase])))
        closeTo(sample.currentThd, Math.hypot(...frame.harmonics.slice(1).map(harmonic => harmonic.current[phase])))
      }
    }
    closeTo(frame.activePowerTotal, powerQualityPhases.reduce((sum, phase) => sum + frame.phases[phase].activePower, 0))
    closeTo(frame.reactivePowerTotal, powerQualityPhases.reduce((sum, phase) => sum + frame.phases[phase].reactivePower, 0))
    closeTo(frame.apparentPowerTotal, powerQualityPhases.reduce((sum, phase) => sum + frame.phases[phase].apparentPower, 0))
    if (frame.frequency !== null) closeTo(frame.frequencyDeviation, frame.frequency - 50)
    else assert.equal(frame.frequencyDeviation, null)
    for (const metric of metrics) {
      const [point] = powerQualityTrend(metric, index, index)
      assert.equal(point.time, frame.time)
      for (const [channel, value] of Object.entries(point.values)) {
        const exact = channel === 'total' ? (metric === 'activePower' ? frame.activePowerTotal : frame[metric]) :
          powerQualityLinePairs.includes(channel) ? frame.flickerPst[channel] : frame.phases[channel][metric]
        assert.equal(value, exact)
      }
    }
  }
})

test('retains each missing minute and never interprets valid sampled zero as missing', () => {
  const start = 3 * 60 + 12
  const gap = powerQualityTrend('voltage', start - 1, start + 8)
  assert.ok(gap[0].values.A > 0)
  assert.ok(gap[9].values.A > 0)
  assert.equal(gap.length, 10)
  assert.ok(gap.slice(1, 9).every(sample => Object.values(sample.values).every(value => value === null)))
  assert.equal(powerQualityReplay(start).harmonics.length, 0)

  const interruption = powerQualityEvents.find(event => event.kind === 'voltage-interruption')
  const frame = powerQualityReplay(interruption.sampleIndex)
  assert.ok(powerQualityPhases.every(phase => frame.phases[phase].voltage === 0 && frame.phases[phase].current === 0))
  assert.deepEqual(frame.lineVoltage, { AB: 0, BC: 0, CA: 0 })
  assert.equal(frame.voltageUnbalance, null)
  assert.equal(frame.currentUnbalance, null)
  assert.equal(frame.powerFactorTotal, null)
  assert.equal(frame.activePowerTotal, 0)

  const [isolated] = powerQualityTrend('flickerPst', 0, 0)
  isolated.values.AB = -1
  assert.ok(powerQualityTrend('flickerPst', 0, 0)[0].values.AB > 0)
})

test('matches event timestamps, extent of values and affected channels to the sampled waveform', () => {
  assert.equal(powerQualityEvents.length, 4)
  let lastEnd = powerQualityReplayStart
  for (const event of powerQualityEvents) {
    assert.ok(event.time > lastEnd && event.endTime > event.time)
    lastEnd = event.endTime
    assert.equal(powerQualityReplayIndex(event.time), event.sampleIndex)
    assert.equal(powerQualityReplay(event.sampleIndex).time, event.time)
    const frame = powerQualityReplay(powerQualityReplayIndex(event.peakTime))
    const before = powerQualityReplay(event.sampleIndex - 1)
    const after = powerQualityReplay(Math.ceil((event.endTime - powerQualityReplayStart) / powerQualitySampleInterval))
    assert.equal(frame.time, event.peakTime)
    const phase = event.phase ?? 'A'
    const value = event.kind === 'harmonic-distortion' ? frame.phases[phase].currentThd : frame.phases[phase].voltage
    closeTo(value, event.peak)
    if (event.kind === 'voltage-sag') {
      assert.ok(value < before.phases.B.voltage * .65 && after.phases.B.voltage > value)
      assert.ok(frame.phases.A.voltage > .22 && frame.phases.C.voltage > .22)
      assert.ok(frame.voltageUnbalance > before.voltageUnbalance)
    } else if (event.kind === 'voltage-swell') {
      assert.ok(value > before.phases.C.voltage * 1.15 && value > after.phases.C.voltage)
    } else if (event.kind === 'harmonic-distortion') {
      assert.ok(value > 2 * before.phases.A.currentThd && value > 2 * after.phases.A.currentThd)
      assert.ok(frame.phases.B.currentThd < 1.2 * before.phases.B.currentThd)
    }
  }
})

test('gateway quality channels preserve measured zeros, unit boundaries and aggregate THD', () => {
  const time = 1_808_000_000_000
  const field = (id,unit,value,quality='good') => ({id,unit,value,time,quality,device:'进线',name:id})
  const frame = powerQualityStation([
    field('in1.f','Hz',49.93), field('in1.pf','',0), field('in1.ua','V',223), field('in1.vbc','V',398),
    field('in1.thdu','%',1.87), field('in1.thdi','%',5.63,'alarm'), field('in1.unbu','%',.3,'stale'),
    field('in1.unbi','V',8.1), field('out1.unbi','%',2.7),
  ], time,true,true)
  assert.equal(frame.frequency,49.93)
  assert.equal(frame.powerFactorTotal,0)
  assert.equal(frame.phases.A.voltage,.223)
  assert.equal(frame.lineVoltage.BC,.398)
  assert.equal(frame.voltageThdTotal,1.87)
  assert.equal(frame.currentThdTotal,5.63)
  assert.equal(frame.voltageUnbalance,null)
  assert.equal(frame.currentUnbalance,null)
  assert.equal(frame.phases.A.voltageThd,null)
  assert.deepEqual(frame.harmonics,[])
})

test('maps the authorized current in1 fields by exact identity and unit', () => {
  const timestamp = 1_766_000_001_982
  const reading = (id, unit, value, quality = 'good', time = timestamp - 982) => ({
    id, name: id, device: '1号进线', time, unit, value, quality,
  })
  const snapshot = powerQualityStation([
    reading('in1.u', 'V', 397), reading('in1.i', 'A', 55), reading('in1.p', 'kW', -23.5),
    reading('in1.ia', 'A', 0), reading('in1.ib', 'A', 61.7, 'alarm'), reading('in1.ic', 'A', 61.7, 'stale'),
    reading('hv-pt.uab', 'kV', 10.2), reading('out2.ic', 'A', 44), reading('in1.f', 'Hz', 50), reading('in1.pf', '', .91),
  ], timestamp)
  assert.equal(snapshot.mode, 'station')
  assert.equal(snapshot.time, timestamp)
  closeTo(snapshot.lineVoltageMeasured, .397)
  assert.equal(snapshot.lineCurrentMeasured, 55)
  assert.equal(snapshot.activePowerTotal, -23.5)
  assert.equal(snapshot.phases.A.current, 0)
  assert.equal(snapshot.phases.B.current, 61.7)
  assert.equal(snapshot.phases.C.current, null)
  assert.deepEqual(snapshot.lineVoltage, { AB: null, BC: null, CA: null })
  assert.deepEqual(snapshot.flickerPst, { AB: null, BC: null, CA: null })
  assert.deepEqual(snapshot.harmonics, [])
  for (const key of ['frequency', 'powerFactorTotal', 'frequencyDeviation', 'voltageUnbalance', 'currentUnbalance',
    'reactivePowerTotal', 'apparentPowerTotal']) assert.equal(snapshot[key], null)
  for (const phase of powerQualityPhases) assert.equal(snapshot.phases[phase].voltage, null)

  const unavailable = powerQualityStation([
    reading('in1.u', 'kV', .397), reading('in1.i', 'A', 55, 'good', timestamp - 1000),
    reading('in1.p', 'kW', 23.5, 'good', timestamp + 1), reading('in1.ia', 'A', NaN),
  ], timestamp)
  assert.deepEqual(unavailable, powerQualityStation([]))
  assert.equal(powerQualityStation([reading('in1.u', 'V', 397)]).time, null)
})
