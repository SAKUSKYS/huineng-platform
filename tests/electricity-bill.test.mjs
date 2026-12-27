import assert from 'node:assert/strict'
import test from 'node:test'
import { newBill, calculateBill, compareMonths, billCsv, basicCharges, decodeBill, decimal } from '../src/electricityBill.ts'

function input() {
  const b = newBill()
  b.bands[1] = { kwh:'1000', price:'1.03451' }
  b.bands[3] = { kwh:'2000', price:'0.240005' }
  return Object.assign(b, { mode:'contract', capacity:'200', capacityPrice:'19.8', peak:'110',
    contract:'100', demandPrice:'30', allowance:'5', multiplier:'2', loss:'0.005', transmission:'0.11',
    system:'0.028', fund:'0.015', adjustBase:'5000', adjustPercent:'-0.50', other:'-12.12', invoice:'5251.40' })
}
test('monthly total and invoice reconcile with four independent volumetric charges and a negative adjustment', () => {
  const b = input()
  const r = calculateBill(b)
  assert.equal(r.power,151452n)
  assert.deepEqual(r.unitsByType.map(v=>v.amount), [1500n,33000n,8400n,4500n])
  assert.equal(r.adjustment,-2500n)
  assert.equal(r.base,330000n)
  assert.equal(r.total,525140n)
  assert.equal(r.delta,0n)
  assert.equal(decimal(r.mean,4),'1.7505')
  assert.equal(calculateBill({...b,invoice:'5251.41'}).delta,-1n)
  assert.equal(calculateBill({...b,invoice:''}).delta,null)
})
test('capacity vs actual vs declared demand with fractional allowance and multiplier', () => {
  const b = input()
  const {fees,crossover} = basicCharges(b)
  assert.deepEqual(fees,{ none:0n, capacity:396000n, actual:330000n, contract:330000n })
  assert.equal(crossover,132000n)
  assert.equal(basicCharges(b,105000n).excess,0n)
  assert.equal(basicCharges({...b,allowance:'5.5',multiplier:'1.25'},105501n).excess,4n)
  assert.equal(calculateBill({...b,mode:'actual',peak:'0'}).base,0n)
  assert.equal(calculateBill({...b,mode:'capacity',demandPrice:''}).base,396000n)
  assert.equal(calculateBill({...b,demandPrice:'0'}).basic.crossover,null)
})
test('rounds each price band half up and each charge separately, preserving zero and negative adjustments', () => {
  const b = newBill()
  b.bands[0] = b.bands[3] = { kwh:'0.010', price:'0.5' }
  Object.assign(b,{adjustBase:'1',adjustPercent:'-0.5'})
  const r = calculateBill(b)
  assert.equal(r.total,1n)
  assert.equal(r.adjustment,-1n)
  const zero = newBill()
  zero.bands[5] = { kwh:'0',price:'0' }
  assert.equal(calculateBill(zero).mean,null)
  assert.equal(calculateBill(zero).total,0n)
  assert.equal(calculateBill(zero).adjustment,null)
})
test('rejects ambiguous, partial and malformed pricing instead of silently charging zero', () => {
  const b = input()
  for (const changes of [{mode:'other'},{peak:''},{contract:'0'},{capacity:'0'},{multiplier:'0.99'}, {allowance:'1e2'},
    {adjustBase:''},{adjustPercent:'-100.01'},{loss:'0.0000001'}, {transmission:' 0'}, {invoice:'10000000000000.01'},
    {other:'1.'},{system:3},{peak:'0'.repeat(33)},{total:'100'}, {bands:[]}]) {
    assert.throws(()=>decodeBill({...b,...changes}))
  }
  b.bands[5] = { kwh:'1',price:'1' }
  assert.equal(calculateBill(b),null)
  b.bands[5].price=''
  assert.equal(calculateBill(b),null)
  assert.equal(calculateBill(newBill()),null)
})
test('keeps exact fen when scaled products exceed safe integer range and exports exact amounts', () => {
  const b = input()
  Object.assign(b,{peak:'10000000',contract:'1',multiplier:'100',allowance:'0',demandPrice:'10000',other:'9999999999999.99'})
  const r = calculateBill(b)
  assert.equal(r.basic.excess,999999900000000n)
  assert.equal(decimal(r.total),'19999999011963.51')
  assert.ok(billCsv(b,r,'out1.p','2026-11','V1').flat().includes('19999999011963.51'))
})
test('month bridge isolates changes including different bands, no cent residual', () => {
  const now = input(), last = input()
  last.bands[1] = { kwh:'1100', price:'1' }
  last.mode='capacity'
  for (const expected of [5,4]) {
    const change = compareMonths(now,calculateBill(now),last)
    assert.equal(change.items.length,expected)
    assert.equal(change.items.reduce((a,[,v])=>a+v,0n),change.total)
    if (expected === 5) {
      assert.equal(change.items[0][1],-10000n)
      assert.equal(change.items[1][1],3451n)
    }
    last.bands[1] = { kwh:'',price:'' }
  }
})
