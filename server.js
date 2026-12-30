import {createServer} from 'node:http'
import {readFileSync} from 'node:fs'
import {openStore} from './store.js'
import {classify,delivery} from './policy.js'
const standalone=process.argv.includes('--standalone')
const store=openStore(process.env.DESK_DB || 'desk.sqlite')
const call=store.call
const page=readFileSync(new URL('./index.html',import.meta.url))
function simulate(op,data) {
  if(op==='decision') return call('decide',data)
  if(op==='orders'){
    const q=call('quote',data)
    if(!q.order) return q
    const plan=classify(q)
    return plan.error ? plan : call(plan.route,plan)
  }
  const job=call('claim')
  return job.idle ? job : call('settle',delivery(job,call('erp',job)))
}
if(standalone) setInterval(()=>simulate('dispatch',{}),10000)
createServer(async(req,res)=>{
  res.setHeader('Cache-Control','no-store')
  const send=(data,status=data.status||200)=>{
    res.writeHead(status,{'Content-Type':'application/json'})
    res.end(JSON.stringify(data))
  }
  try{
    if(!['127.0.0.1:8787','localhost:8787'].includes(req.headers.host) ||
      (req.headers.origin && req.headers.origin!=='http://'+req.headers.host)) return send({error:'Origin'},403)
    if(req.url==='/' && req.method==='GET'){
      res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'})
      return res.end(page)
    }
    if(req.url==='/api/state' && req.method==='GET') return send({...call('snapshot'),standalone})
    if(req.method!=='POST' || !/^application\/json(?:;|$)/i.test(req.headers['content-type']||'')) return send({error:'JSON required'},415)
    const chunks=[]
    let size=0
    for await(const piece of req){
      if((size+=piece.length)>65536) return send({error:'Too large'},413)
      chunks.push(piece)
    }
    const body=Buffer.concat(chunks).toString()
    const data=JSON.parse(body)
    if(!data || typeof data!=='object' || Array.isArray(data)) return send({error:'Object required'},400)
    const [,area,op]=req.url.split('/')
    if(area==='internal') return send(call(op,data),200)
    if(area!=='api') return send({error:'Path'},404)
    if(['restock','fault'].includes(op)) return send(call(op,data))
    if(!['orders','decision','dispatch'].includes(op)) return send({error:'Path'},404)
    if(standalone) return send(simulate(op,data))
    const result=await fetch('http://127.0.0.1:5678/webhook/desk/'+op,
      {method:'POST',headers:{'Content-Type':'application/json'},body,signal:AbortSignal.timeout(20000)})
    const output=await result.json()
    if(!result.ok && !output.error) throw Error('Workflow unavailable')
    send(output,result.status)
  } catch(e) {
    if(e instanceof SyntaxError) return send({error:'Invalid JSON'},400)
    console.error(e.message)
    send({error:'Check that n8n is running and the OrderDesk workflow is published.'},502)
  }
}).listen(8787,'127.0.0.1',()=>console.log('http://127.0.0.1:8787 • '+(standalone?'simulator':'n8n')))
