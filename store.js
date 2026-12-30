import {DatabaseSync} from 'node:sqlite'
import {randomUUID} from 'node:crypto'
import {normalize,classify} from './policy.js'

export function openStore(file=':memory:', now=Date.now) {
  const db = new DatabaseSync(file)
  db.exec(`PRAGMA busy_timeout=5000;
    PRAGMA journal_mode=WAL;
    CREATE TABLE IF NOT EXISTS stock(sku TEXT PRIMARY KEY,qty INTEGER CHECK(qty>=0),price INTEGER);
    INSERT OR IGNORE INTO stock VALUES ('LED-24',120,6500),('DRV-60',65,18000),('KIT-10',200,2500);
    CREATE TABLE IF NOT EXISTS orders(
      id INTEGER PRIMARY KEY,customer TEXT,po TEXT,body TEXT,total INTEGER,reasons TEXT,
      state TEXT,created INTEGER,attempts INTEGER DEFAULT 0,due INTEGER DEFAULT 0,lease TEXT,reference TEXT,
      UNIQUE(customer,po));
    CREATE TABLE IF NOT EXISTS events(id INTEGER PRIMARY KEY, job INTEGER,at INTEGER,event TEXT);
    CREATE TABLE IF NOT EXISTS erp(id INTEGER PRIMARY KEY, payload TEXT);
    CREATE TABLE IF NOT EXISTS faults(id INTEGER PRIMARY KEY,mode TEXT);
    INSERT OR IGNORE INTO faults VALUES(1,'ok');`)
  const run = (sql,...args)=>db.prepare(sql).run(...args)
  const one = (sql,...args)=>db.prepare(sql).get(...args)
  const all = sql=>db.prepare(sql).all()
  const get = id=>one('SELECT * FROM orders WHERE id=?',id)
  const log = (id,event)=>run('INSERT INTO events(job,at,event) VALUES(?,?,?)',id,now(),event)
  const conflict = error=>({error,status:409})
  const quote = input=>{
    const order=normalize(input)
    if(order.error) return order
    const old=one('SELECT * FROM orders WHERE customer=? AND po=?',order.customer,order.po)
    if(old) return old.body===JSON.stringify(order) ? {...old,duplicate:true} : conflict('PO already used with different data')
    const limit=({NOVA:500000,ATLAS:1500000})[order.customer]
    if(!limit) return {error:'Unknown account',status:422}
    return {order,limit,stock:all('SELECT * FROM stock')}
  }
  function reserve(id,order) {
    for(const l of order.lines) {
      if(!run('UPDATE stock SET qty=qty-? WHERE sku=? AND qty>=?',l.qty,l.sku,l.qty).changes)
        throw Error('Reservation invariant failed')
    }
    run("UPDATE orders SET state='queued' WHERE id=?",id)
    log(id,'RESERVED')
  }
  function create(order,route) {
    // Reprice inside the write transaction. Another buyer may have taken the last unit.
    const q=quote(order)
    if(!q.order) return q
    const calculated=classify(q)
    if(calculated.error) return calculated
    if(calculated.route!==route) return conflict('Quote changed. Resubmit PO')
    const id=run(`INSERT INTO orders(customer,po,body,total,reasons,state,created)
      VALUES(?,?,?,?,?,'review',?)`,q.order.customer,q.order.po,JSON.stringify(q.order),
      calculated.total,JSON.stringify(calculated.reasons),now()).lastInsertRowid
    log(id,'RECEIVED')
    if(route==='reserve') reserve(id,q.order)
    else log(id,'REVIEW')
    return get(id)
  }
  const ops={
    quote,
    review: x=>create(x.order,'review'),
    reserve: x=>create(x.order,'reserve'),
    decide({id,action}) {
      const row=get(id)
      if(!row) return {error:'Unknown order',status:404}
      if(action==='replay' && row.state==='dead') {
        run("UPDATE orders SET state='queued',attempts=0,due=0 WHERE id=?",id)
        log(id,'REPLAY')
      } else if(row.state==='review' && action==='approve') {
        const order=JSON.parse(row.body)
        if(order.lines.some(l=>one('SELECT qty FROM stock WHERE sku=?',l.sku).qty<l.qty))
          return conflict('Insufficient stock. Restock the item before approving this order.')
        log(id,'APPROVED')
        reserve(id,order)
      } else if(row.state==='review' && action==='reject') {
        run("UPDATE orders SET state='rejected' WHERE id=?",id)
        log(id,'REJECTED')
      } else return conflict('Invalid transition')
      return get(id)
    },
    claim() {
      const row=one("SELECT id FROM orders WHERE state IN ('queued','retry','sending') AND due<=? ORDER BY due,id LIMIT 1",now())
      if(!row) return {idle:true}
      run("UPDATE orders SET state='sending',lease=?,attempts=attempts+1,due=? WHERE id=?",randomUUID(),now()+30000,row.id)
      log(row.id,'DISPATCH')
      const {id,lease,attempts,body}=get(row.id)
      return {id,lease,attempts,order:JSON.parse(body)}
    },
    settle({id,lease,action,reference}) {
      const row=get(id)
      if(!row || row.state!=='sending' || row.lease!==lease || !['sent','dead','retry'].includes(action))
        return conflict('Stale lease or invalid outcome')
      if(action==='sent' && reference!=='ERP-'+id) return conflict('Bad receipt')
      run('UPDATE orders SET state=?,reference=?,lease=NULL,due=? WHERE id=?',
        action,action==='sent'?reference:null,now()+5000*2**Math.min(row.attempts-1,5),id)
      log(id,action.toUpperCase())
      return get(id)
    },
    erp({id,order}) {
      const {mode}=one('SELECT mode FROM faults')
      if(mode==='down') return {transient:true}
      if(mode==='reject') return {transient:false}
      const saved=one('SELECT payload FROM erp WHERE id=?',id)
      if(saved && saved.payload!==JSON.stringify(order)) return {transient:false}
      if(!saved) run('INSERT INTO erp VALUES(?,?)',id,JSON.stringify(order))
      if(mode==='lost' && !saved) return {transient:true}
      return {reference:'ERP-'+id}
    },
    fault({mode}) {
      if(!['ok','down','reject','lost'].includes(mode)) return {error:'Unknown mode',status:422}
      run('UPDATE faults SET mode=?',mode)
      return {mode}
    },
    restock({sku}) {
      if(!run('UPDATE stock SET qty=qty+100 WHERE sku=?',sku).changes) return {error:'Unknown SKU',status:422}
      log(null,'+100 '+sku)
      return {sku}
    },
    snapshot() {
      return {orders:all('SELECT id,po,customer,total,state,reasons,created,attempts,reference,body,due FROM orders ORDER BY id DESC LIMIT 100'),
        events:all('SELECT * FROM events ORDER BY id DESC LIMIT 30'),stock:all('SELECT * FROM stock'),
        erp:one('SELECT COUNT(*) AS n FROM erp').n,mode:one('SELECT mode FROM faults').mode}
    }
  }
  return {close:()=>db.close(), call(op,data={}) {
    if(!Object.hasOwn(ops,op)) return {error:'Not found',status:404}
    db.exec('BEGIN IMMEDIATE')
    try {
      const result=ops[op](data)
      db.exec('COMMIT')
      return result
    } catch(e) {db.exec('ROLLBACK');throw e}
  }}
}
