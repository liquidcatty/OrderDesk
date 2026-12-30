import {writeFileSync} from 'node:fs'
import {normalize,classify,delivery} from './policy.js'

const nodes=[], connections={}
const node=(name,type,x,y,parameters,extra={})=>{
  nodes.push({id:'desk-'+(nodes.length+1),name,type:'n8n-nodes-base.'+type,
    typeVersion:({webhook:2,code:2,httpRequest:4.2,if:2.2,scheduleTrigger:1.2,respondToWebhook:1.4})[type]||1,
    position:[x*224,y*176],parameters,...extra})
  return name
}
function link(from,to,out=0) {
  const edges=(connections[from]??={main:[]}).main
  while(edges.length<=out) edges.push([])
  edges[out].push({node:to,type:'main',index:0})
}
function chain(...steps) {steps.slice(1).forEach((to,i)=>link(steps[i],to))}
const hook=(path,y)=>node('POST '+path,'webhook',0,y,{httpMethod:'POST',path:'desk/'+path,responseMode:'responseNode',options:{}},{webhookId:'desk-'+path})
const code=(name,x,y,jsCode)=>node(name,'code',x,y,{jsCode})
const http=(op,x,y,body='$json',extra={})=>node(op,'httpRequest',x,y,{
  method:'POST',url:'http://127.0.0.1:8787/internal/'+op,
  sendBody:true,contentType:'json',specifyBody:'json',jsonBody:'={{ '+body+' }}',options:{timeout:6000}
},extra)
const branch=(name,x,y,expression)=>node(name,'if',x,y,{
  conditions:{options:{caseSensitive:true,leftValue:'',typeValidation:'strict',version:2},
  conditions:[{id:'condition-'+x,leftValue:'={{ '+expression+' }}',rightValue:'',operator:{type:'boolean',operation:'true',singleValue:true}}],combinator:'and'},options:{}})
const reply=(name,x,y)=>node(name,'respondToWebhook',x,y,{respondWith:'json',responseBody:'={{ $json }}',options:{responseCode:'={{ $json.status || 200 }}'}})
const valid=branch('Valid PO?',2,0,'!$json.error')
const fresh=branch('New customer PO?',4,0,'!!$json.order')
const ok=branch('Known products?',6,0,'!$json.error')
const auto=branch('Within policy?',7,0,"$json.route === 'reserve'")
const done=reply('Order result',9,0)
chain(hook('orders',0),code('Normalize PO',1,0,normalize+"\nreturn [{json:normalize($json.body)}]"),valid,http('quote',3,0),fresh,
 code('Check price, stock and limit',5,0,classify+"\nreturn [{json:classify($json)}]"),ok,auto,http('reserve',8,-0.6),done)
const stop=reply('Invalid or existing',6,1.3)
for(const gate of [valid,fresh,ok]) link(gate,stop,1)
link(auto,http('review',8,0.65),1)
link('review',done)
chain(hook('decision',2.4),http('decide',1,2.4,'$json.body'),reply('Decision result',2,2.4))
const timer=node('Every 10 seconds','scheduleTrigger',0,5,{rule:{interval:[{field:'seconds',secondsInterval:10}]}})
const busy=branch('Lease acquired?',2,4,'!$json.idle')
const ack=reply('Worker result',6,4)
chain(hook('dispatch',4),http('claim',1,4,'{}'),busy,
 http('erp',3,4,'$json',{onError:'continueRegularOutput'}),
 code('Receipt or backoff',4,4,delivery+"\nreturn [{json:delivery($('claim').first().json,$json)}]"),
 http('settle',5,4),ack)
link(timer,'claim')
link(busy,ack,1)
for(const [y,title,width] of [[-1.6,'01    /    Intake     •     Validate → quote → reserve or review',2250],[1.78,'02    /    Operator     •     Approve, reject or replay',880],[3.32,'03    /    Outbox     •     Lease → ERP → reconcile',1550]])
 node(title,'stickyNote',-0.18,y,{content:'## '+title,width,height:88,color:5})
writeFileSync('OrderDesk.json',JSON.stringify({id:'OrderDeskDemo001',name:'OrderDesk • B2B fulfilment',nodes,connections,active:false,
 settings:{executionOrder:'v1',timezone:'Europe/Warsaw',saveDataSuccessExecution:'none'}},null,2)+'\n')
