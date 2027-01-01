// A single writer for a bounded historical read. Does not open the classification queue.
import fs from 'node:fs'
import {randomUUID} from 'node:crypto'
import {spawnSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import path from 'node:path'
import {catalog,root,start,end,read} from './candidates.mjs'
import {needsTurn,mayUpdate,updateTurn} from './live-cache.mjs'
const [op,owner,id]=process.argv.slice(2)
process.umask(0o077)
const file=f=>path.join(root,f)
const exists=f=>fs.existsSync(file(f))
const output=x=>console.log(JSON.stringify(x))
const lock='intake.lock', tag=lock+'/pickup'
const cooldown=()=>exists('backoff')?Number(fs.readFileSync(file('backoff'),'utf8')):0
const stopped=()=>exists('pause')?'paused':exists('bridge')?'busy':!Number.isFinite(cooldown())||cooldown()>Date.now()?'cooldown':null
const valid=id=>/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id)
const historical=()=>catalog().rows.filter(t=>!t.live&&t.kind==='chatgpt'&&!t.projectId&&t.updatedAt>=start&&t.updatedAt<=end)
const addedRows=()=>catalog().rows.filter(t=>t.live&&t.kind==='chatgpt'&&!t.projectId&&t.createdAt>end).sort((a,b)=>b.updatedAt-a.updatedAt)
const liveTag=lock+'/latest-scope'
const absent=needsTurn
function release(key){
 if(fs.readFileSync(file(tag),'utf8')!==key)throw Error('not lock owner')
 if(exists(liveTag))fs.unlinkSync(file(liveTag))
 fs.unlinkSync(file(tag))
 fs.rmdirSync(file(lock))
}
function recover(key,missing){
 if(!exists('verified-parts.json'))return {restored:0}
 const script=fileURLToPath(new URL('./local_restore.py',import.meta.url))
 const result=spawnSync('python3',['-B',script,'restore'],{
  encoding:'utf8',input:JSON.stringify({key,ids:missing.map(t=>t.id)})
 })
 if(result.status!==0)return null
 return JSON.parse(result.stdout)
}
function take(live=false){
 const rows=live?addedRows():historical()
 let missing=rows.filter(absent)
 if(!missing.length)return {status:'complete',left:0}
 const status=stopped()
 if(exists(lock))return {status:'busy'}
 if(status&&!(status==='cooldown'&&!live&&exists('verified-parts.json')))return {status,until:cooldown()}
 if(!missing.every(t=>valid(t.id)))throw Error('unexpected candidate ID')
 const lastRead=exists('last-read-ms')?Number(fs.readFileSync(file('last-read-ms'),'utf8')):0
 if(!Number.isSafeInteger(lastRead)||lastRead<0||lastRead>Date.now()+1000)throw Error('invalid last read time')
 const key=randomUUID()
 try{fs.mkdirSync(file(lock))}catch(e){if(e.code==='EEXIST')return {status:'busy'};throw e}
 try{
  fs.writeFileSync(file(tag),key,{flag:'wx'})
 }catch(e){fs.rmdirSync(file(lock));throw e}
 let keepLock=false
 try{
  if(live)fs.writeFileSync(file(liveTag),'',{flag:'wx'})
  const recovered=live?{restored:0}:recover(key,missing)
  if(!recovered)return {status:stopped()==='paused'?'paused':'local_review',left:rows.filter(absent).length}
  missing=rows.filter(absent)
  if(!missing.length)return {status:'complete',left:0,...recovered}
  const reason=stopped()
  if(reason)return {status:reason,until:cooldown(),left:missing.length,...recovered}
  keepLock=true
  return {key,lastRead,ids:missing.slice(0,60).map(t=>t.id),before:rows.length-missing.length,left:missing.length,end,live,recovered}
 }finally{if(!keepLock)release(key)}
}
function summary(live=false){
 const rows=live?addedRows():historical()
 const cache=rows.filter(t=>!absent(t)).map(t=>{
  const d=read('turns/'+t.id+'.json')
  if(d.id!==t.id)throw Error('mismatched cache')
  return d
 })
 const missing=rows.length-cache.length
 return {loaded:cache.length,missing,invalid:cache.filter(t=>!t.turn||!Number.isFinite(t.time)||!t.q||typeof t.a!=='string').length,
  unanswered:cache.filter(t=>t.q&&t.a==='').length,outside:cache.filter(t=>t.time<start).length,
  cut:cache.filter(t=>t.truncated).length,until:missing&&cooldown()>Date.now()?cooldown():0}
}
function store(){
 const live=exists(liveTag)
 if(!valid(id))throw Error('not a candidate')
 const row=(live?addedRows():historical()).find(t=>t.id===id)
 if(!row)throw Error('not a candidate')
 const data=JSON.parse(fs.readFileSync(0,'utf8'))
 if(data.id!==id||!data.turn||!Number.isFinite(data.time)||(data.time>end)!==live||
  typeof data.a!=='string'||typeof data.q!=='string'||!data.q.trim()||data.live!==live)throw Error('turn invalid')
 const stage=file(lock+'/staged')
 if(live)data.listUpdatedAt=row.updatedAt
 fs.writeFileSync(stage,JSON.stringify(data),{flag:'wx'})
 // The export importer may finish while a network request is in flight.
 try{
  if(live&&row.refreshFrom&&exists('turns/'+id+'.json'))return updateTurn(row,stage,data)
  fs.linkSync(stage,file('turns/'+id+'.json'))
  if(exists('backoff')&&cooldown()<=Date.now())fs.rmSync(file('backoff'),{force:true})
  return 'added'
 }
 catch(e){if(e.code==='EEXIST')return 'already';throw e}
 finally{fs.rmSync(stage,{force:true})}
}
function run(){
 if(op==='take'||op==='summary'){
  if(owner&&owner!=='latest')throw Error('invalid scope')
  return op==='take'?take(owner==='latest'):summary(owner==='latest')
 }
 if(!valid(owner)||fs.readFileSync(file(tag),'utf8')!==owner)throw Error('not lock owner')
 if(op==='release'){
  release(owner)
  return 'released'
 }
 if(op==='check'&&valid(id)){
  const reason=stopped()
  if(reason)return reason
  const live=exists(liveTag)
  const row=(live?addedRows():historical()).find(t=>t.id===id)
  if(!row||!absent(row))return 'already'
  if(live&&row.refreshFrom&&!mayUpdate(id))return 'protected'
  fs.writeFileSync(file('last-read-ms'),String(Date.now()))
  return 'ready'
 }
 if(op==='store')return store()
 if(op==='cooldown'&&Number.isSafeInteger(Number(id))){
  const until=Math.max(Date.now()+1800000,Number(id),cooldown())
  fs.writeFileSync(file(lock+'/until'),String(until))
  fs.renameSync(file(lock+'/until'),file('backoff'))
  return until
 }
 if(op==='log'){
  const {before,interval,requests,added,status,elapsed,restored=0,updated=0}=JSON.parse(fs.readFileSync(0,'utf8'))
  const live=exists(liveTag)
  const row={at:Date.now(),scope:live?'latest':'snapshot',before,interval,requests,added,updated,status,elapsed,restored,...summary(live)}
  fs.appendFileSync(file('intake-batches.jsonl'),JSON.stringify(row)+'\n')
  return row
 }
 throw Error('unknown operation')
}
output(run())
