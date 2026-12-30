import {mkdirSync,writeFileSync} from 'node:fs'
import {spawnSync} from 'node:child_process'
const cwd='.runtime/engine'
mkdirSync(cwd,{recursive:true})
writeFileSync(cwd+'/package.json',JSON.stringify({name:'orderdesk-local',private:true}))
const result=spawnSync(process.execPath,[process.env.npm_execpath,'install','--legacy-peer-deps','--no-fund','--no-audit','n8n@2.50.22'],{cwd,stdio:'inherit'})
process.exitCode=result.status??1
