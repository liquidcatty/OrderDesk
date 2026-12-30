import test from 'node:test'
import assert from 'node:assert/strict'
import {openStore} from '../store.js'
import {normalize,classify,delivery} from '../policy.js'
import {mkdtempSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'

const line={sku:'LED-24',qty:2,price:6500}
const po={po:'X-1',currency:'PLN',customer:'NOVA',lines:[line]}
function setup(t){
  let time=0
  const {call,close}=openStore(':memory:',()=>time)
  t.after(close)
  const add=(input=po)=>{
    const q=call('quote',input)
    if(!q.order) return q
    const plan=classify(q)
    return plan.error ? plan : call(plan.route,plan)
  }
  const dispatch=()=>{
    const job=call('claim')
    return job.idle?job:call('settle',delivery(job,call('erp',job)))
  }
  return {call,add,dispatch,tick:n=>time+=n,state:()=>call('snapshot')}
}
test('reject malformed, fractional, negative and duplicate lines',()=>{
  for(const lines of [[],[line,line],null,[null],...[0,-1,1.2,'2',10001].map(qty=>[{...line,qty}])])
    assert.equal(normalize({...po,lines}).status,422)
})
test('unknown product and customer leave no trace in stock',t=>{
  const {add,state}=setup(t)
  assert.equal(add({...po,customer:'UNKNOWN'}).status,422)
  assert.equal(add({...po,lines:[{...line,sku:'NO'}]}).status,422)
  assert.equal(state().orders.length,0)
})
test('canonical idempotency, collision and tenant scope',t=>{
  const {add,state}=setup(t)
  const lines=[line,{sku:'KIT-10',qty:1,price:2500}]
  add({...po,lines})
  assert.equal(add({...po,lines:lines.reverse()}).duplicate,true)
  assert.equal(add().status,409)
  assert.equal(add({...po,customer:'ATLAS'}).state,'queued')
  assert.equal(state().stock[0].qty,116)
})
test('stale quote cannot oversell or reserve a partial basket',t=>{
  const {call,add,state}=setup(t)
  const plan=classify(call('quote',{...po,lines:[line,{sku:'DRV-60',qty:20,price:18000}]}))
  add({...po,po:'X-2',customer:'ATLAS',lines:[{sku:'DRV-60',qty:60,price:18000}]})
  assert.equal(call('reserve',plan).status,409)
  assert.equal(state().stock[0].qty,120)
  assert.equal(state().orders.length,1)
})
test('approval cannot waive stock',t=>{
  const {call,add,state}=setup(t)
  const {id,reasons}=add({...po,lines:[{...line,qty:121}]})
  assert.deepEqual(JSON.parse(reasons),['STOCK:LED-24','LIMIT'])
  assert.equal(call('decide',{id,action:'approve'}).status,409)
  call('restock',{sku:'LED-24'})
  assert.equal(call('decide',{id,action:'approve'}).state,'queued')
  assert.equal(call('decide',{id,action:'approve'}).status,409)
  assert.equal(state().stock[0].qty,99)
})
test('manual rejection is terminal',t=>{
  const {call,add,dispatch}=setup(t)
  const {id}=add({...po,lines:[{...line,price:1}]})
  assert.equal(call('decide',{id,action:'reject'}).state,'rejected')
  assert.equal(call('decide',{id,action:'approve'}).status,409)
  assert.ok(dispatch().idle)
})
test('lost receipt does not duplicate the ERP document',t=>{
  const {call,add,state,dispatch,tick}=setup(t)
  add()
  call('fault',{mode:'lost'})
  assert.equal(dispatch().state,'retry')
  tick(4999)
  assert.ok(dispatch().idle)
  tick(1)
  assert.equal(dispatch().reference,'ERP-1')
  assert.equal(state().erp,1)
})
test('expired lease fences late acknowledgement',t=>{
  const {call,add,tick}=setup(t)
  add()
  const job=call('claim')
  assert.ok(call('claim').idle)
  tick(30001)
  assert.notEqual(call('claim').lease,job.lease)
  assert.equal(call('settle',delivery(job,call('erp',job))).status,409)
})
test('retry budget and manual replay preserve reservation',t=>{
  const {call,add,state,dispatch,tick}=setup(t)
  const {id}=add()
  call('fault',{mode:'down'})
  for(const delay of [5000,10000]){
    assert.equal(dispatch().state,'retry')
    tick(delay)
  }
  assert.equal(dispatch().state,'dead')
  call('fault',{mode:'ok'})
  call('decide',{id,action:'replay'})
  assert.equal(dispatch().state,'sent')
  assert.equal(state().stock[0].qty,118)
})
test('permanent errors stop immediately',t=>{
  const {call,add,dispatch}=setup(t)
  add()
  call('fault',{mode:'reject'})
  assert.equal(dispatch().state,'dead')
})
test('restart after remote commit recovers without second document',t=>{
  const dir=mkdtempSync(join(tmpdir(),'orderdesk-'))
  const file=join(dir,'test.sqlite')
  let first=openStore(file,()=>0)
  try {
    const plan=classify(first.call('quote',po))
    first.call(plan.route,plan)
    first.call('erp',first.call('claim'))
  } finally {first.close()}
  const second=openStore(file,()=>31000)
  t.after(()=>{second.close();rmSync(dir,{recursive:true})})
  const job=second.call('claim')
  assert.equal(job.attempts,2)
  const result=second.call('settle',delivery(job,second.call('erp',job)))
  assert.equal(result.state,'sent')
  assert.equal(second.call('snapshot').erp,1)
  assert.equal(second.call('snapshot').stock[0].qty,118)
})
