// Dedicated n8n profile, shared by Windows and Unix. Never touches ~/.n8n.
import {spawn,spawnSync} from 'node:child_process'
import {resolve} from 'node:path'
import {existsSync,mkdirSync} from 'node:fs'
import {createServer} from 'node:net'
const root=resolve(process.env.DESK_RUNTIME || '.runtime')
const cli=resolve(root,'engine/node_modules/n8n/bin/n8n')
if(!existsSync(cli)) throw Error('Run npm run setup first')
for(const port of [5678,5679,8787]){
  await new Promise((ok,fail)=>{
    const s=createServer().once('error',fail)
    s.listen(port,'127.0.0.1',()=>s.close(ok))
  })
}
const profile=resolve(root,'profile')
mkdirSync(profile,{recursive:true})
const env={...process.env,N8N_USER_FOLDER:profile,N8N_LISTEN_ADDRESS:'127.0.0.1',
  N8N_DIAGNOSTICS_ENABLED:'false',N8N_PERSONALIZATION_ENABLED:'false',
  N8N_VERSION_NOTIFICATIONS_ENABLED:'false',N8N_TEMPLATES_ENABLED:'false'}
function run(...args){
  const child=spawnSync(process.execPath,[cli,...args],{env,stdio:'inherit'})
  if(child.status!==0) throw Error('n8n '+args[0]+' failed')
}
run('import:workflow','--input=OrderDesk.json')
run('publish:workflow','--id=OrderDeskDemo001')
const service=spawn(process.execPath,[cli,'start'],{env,stdio:'inherit'})
const api=spawn(process.execPath,['server.js'],{env,stdio:'inherit'})
service.on('exit',code=>{api.kill();process.exitCode=code||0})
api.on('exit',code=>{service.kill();process.exitCode=code||0})
for(const sig of ['SIGINT','SIGTERM']) process.on(sig,()=>{service.kill();api.kill()})
