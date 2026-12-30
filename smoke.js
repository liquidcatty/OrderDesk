import assert from 'node:assert/strict'
const base='http://127.0.0.1:8787/api/'
const state=()=>fetch(base+'state').then(r=>r.json())
async function waitFor(check){
  for(let i=0;i<80;i++){
    const snapshot=await state()
    if(check(snapshot)) return snapshot
    await new Promise(resolve=>setTimeout(resolve,150))
  }
  assert.fail('Expected order state was not reached')
}
const post=async(path,data={},status=200)=>{
  const response=await fetch(base+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)})
  const out=await response.json()
  assert.equal(response.status,status,JSON.stringify(out))
  return out
}
const start=await state()
assert.ok(!start.standalone || process.argv.includes('--standalone'),'Expected real n8n')
assert.equal(start.orders.length,0,'Use an empty demo database')
const order={po:'PO-401',customer:'NOVA',currency:'PLN',lines:[{sku:'LED-24',price:6500,qty:2}]}
await post('orders',{},422)
await post('fault',{mode:'lost'})
const both=await Promise.all([post('orders',order),post('orders',order)])
assert.equal(both.filter(x=>x.duplicate).length,1)
await post('orders',{...order,lines:[{...order.lines[0],qty:3}]},409)
await post('dispatch')
await waitFor(s=>s.erp===1 && ['retry','sent'].includes(s.orders[0].state))
await new Promise(r=>setTimeout(r,5200))
await post('dispatch')
const end=await waitFor(s=>s.orders[0].state==='sent')
assert.equal(end.orders[0].state,'sent')
assert.equal(end.stock[0].qty,118)
assert.equal(end.erp,1)
await post('fault',{mode:'ok'})
const review=await post('orders',{...order,po:'PO-402',lines:[{...order.lines[0],price:5000}]})
assert.equal(review.state,'review')
assert.equal((await post('decision',{id:review.id,action:'approve'})).state,'queued')
await post('decision',{id:review.id,action:'approve'},409)
await post('dispatch')
await waitFor(s=>s.erp===2 && s.orders[0].state==='sent')
console.log('PASS • '+(start.standalone?'simulator':'n8n')+' • duplicates, conflict, lost receipt, review, ERP')
