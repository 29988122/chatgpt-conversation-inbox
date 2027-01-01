import fs from 'node:fs'
import path from 'node:path'
import {randomUUID} from 'node:crypto'
import {execFile} from 'node:child_process'
import {setTimeout as delay} from 'node:timers/promises'
import {pendingTicket} from './direct-state.mjs'
import {waitingUpdate} from './update-state.mjs'
import {root} from './candidates.mjs'
import {queueInfo,withQueue} from './store.mjs'
import {recoverExpired,blockedReason,webStatus as status,saveWebStatus as save} from './writer.mjs'

export {status}
const listener=path.join(root,'web-listener')
export const listening=()=>Date.now()-(fs.statSync(listener,{throwIfNoEntry:false})?.mtimeMs||0)<15000
export const listen=(op,key)=>withQueue(sql=>listenerOperation(op,key,sql))
function listenerOperation(op,key,sql){
 if(op==='listen'){
  if(listening())return {busy:true}
  key=randomUUID()
  fs.writeFileSync(listener,key,{mode:0o600})
  return {key}
 }
 if(!fs.existsSync(listener)||fs.readFileSync(listener,'utf8')!==key)return {closed:true}
 if(op==='close'){fs.unlinkSync(listener);return {closed:true}}
 fs.utimesSync(listener,new Date(),new Date())
 const ticket=pendingTicket(sql)
 if(ticket?.phase==='waiting')return {direct:ticket.id}
 const state=status()
 if(state.phase==='waiting')return {id:state.id}
 const updates=waitingUpdate()
 return updates?{updates}:{}
}
const active=['waiting','writing','fetching']
function blocked(sql){
 if(pendingTicket(sql))throw Error('正在處理即時操作，請稍候')
 const block=blockedReason()
 if(block?.stop==='cooldown')throw Error('限流等待中，請於 '+new Date(block.until).toLocaleTimeString('zh-TW',{timeZone:'Asia/Taipei'})+' 後再同步')
 if(block||fs.existsSync(path.join(root,'bridge'))||queueInfo().running)throw Error('已有工作執行中或擷取已暫停，請查看盤點')
}
export function requestSync(dispatch=enqueue){
 recoverExpired()
 const s=withQueue(sql=>{
  if(active.includes(status().phase))return null
  blocked(sql)
  return save({id:randomUUID(),phase:'waiting',limit:queueInfo().limit,at:Date.now()})
 })
 if(!s)return status()
 // Delayed CLI warnings must not move a request back from writing to waiting.
 const fail=(reason='failed')=>withQueue(()=>{
  const v=status()
  if(v.id===s.id&&v.phase==='waiting')save({...v,phase:reason==='manual'?'waiting':'failed',manual:reason==='manual'})
 })
 try{if(!listening())dispatch(s.id,fail)}catch{fail()}
 return status()
}
function enqueue(id,fail){
 const {cli,thread,project}=JSON.parse(fs.readFileSync(path.join(root,'desktop.json'),'utf8'))
 if(!path.isAbsolute(cli)||!path.isAbsolute(project)||!/^[a-f0-9-]{36}$/.test(thread))throw Error('未設定桌面對話')
 const message='拾頁網頁同步 '+id+'。請在本專案用 Codex 桌面原生工具執行一次。依 README 的網頁同步段落，在 functions.exec 讀取 web-worker.js 並以此請求 ID 呼叫，等待完成。只處理這次明確提交的操作及新對話。若請求已處理或過期就直接結束，不另啟同步。'
 execFile(cli,['queue','--thread',thread,'--message',message,'--resume'],{cwd:project,timeout:30000},(err,out,stderr)=>{if(err)fail();else if(/failed|cannot|could not|unable|not running/i.test(stderr+out))fail('manual')})
}
export const transition=(id,op,details={})=>withQueue(sql=>advance(id,op,details,sql))
function advance(id,op,details,sql){
 const s=status()
 if(!s.id||s.id!==id)return {phase:'ignored'}
 if(op==='begin'){
  if(s.phase!=='waiting')return {phase:'ignored'}
  try{blocked(sql)}catch{
   const block=blockedReason()
   return save({...s,phase:'failed',reason:block?.stop||'busy',until:block?.until,at:Date.now()})
  }
  return save({...s,phase:'writing',manual:false,at:Date.now()})
 }
 if(!['writing','fetching'].includes(s.phase))return {phase:'ignored'}
 if(op==='fetching'||op==='finish'||op==='failed'){
  const q=queueInfo(s.limit)
  const phase=op==='finish'?(q.remaining||q.running||details.partial?'partial':'done'):op
  return save({...s,...details,id:s.id,limit:s.limit,phase,remaining:q.remaining,review:q.review,at:Date.now()})
 }
 throw Error('未知同步步驟')
}
if(process.argv[1]?.endsWith('/web-sync.mjs')){
 const [, ,id,op]=process.argv
 if(['listen','tick','close'].includes(id)){
  let result=listen(id,op)
  if(id==='tick'&&process.argv[4]==='wait'){
   const until=Date.now()+4000
   while(!result.id&&!result.direct&&!result.updates&&!result.closed&&Date.now()<until){
    await delay(250)
    result=listen(id,op)
   }
  }
  console.log(JSON.stringify(result))
 }else console.log(JSON.stringify(transition(id,op,op==='begin'?{}:JSON.parse(fs.readFileSync(0,'utf8')||'{}'))))
}
