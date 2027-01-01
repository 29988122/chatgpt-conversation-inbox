import fs from 'node:fs'
import path from 'node:path'
import {randomUUID} from 'node:crypto'
import {execFile} from 'node:child_process'
import {root} from './candidates.mjs'
import {queueInfo} from './store.mjs'

const file=path.join(root,'web-sync.json')
const read=()=>fs.existsSync(file)?JSON.parse(fs.readFileSync(file,'utf8')):null
const save=s=>{
 const tmp=file+'.'+randomUUID()
 fs.writeFileSync(tmp,JSON.stringify(s),{mode:0o600})
 fs.renameSync(tmp,file)
 return s
}
const listener=path.join(root,'web-listener')
export const listening=()=>Date.now()-(fs.statSync(listener,{throwIfNoEntry:false})?.mtimeMs||0)<15000
export function listen(op,key){
 if(op==='listen'){
  if(listening())return {busy:true}
  key=randomUUID()
  fs.writeFileSync(listener,key,{mode:0o600})
  return {key}
 }
 if(!fs.existsSync(listener)||fs.readFileSync(listener,'utf8')!==key)return {closed:true}
 if(op==='close'){fs.unlinkSync(listener);return {closed:true}}
 fs.utimesSync(listener,new Date(),new Date())
 const state=status()
 return state.phase==='waiting'?{id:state.id}:{}
}
const active=['waiting','writing','fetching']
export function status(){
 const s=read()
 if(!s)return {phase:'idle'}
 if(active.includes(s.phase)&&Date.now()-s.at>(s.phase==='waiting'?180000:3600000))return {...s,phase:'expired'}
 return s
}
function blocked(){
 const f=path.join(root,'backoff')
 const until=fs.existsSync(f)?Number(fs.readFileSync(f,'utf8')):0
 if(until>Date.now())throw Error('限流等待中，請於 '+new Date(until).toLocaleTimeString('zh-TW',{timeZone:'Asia/Taipei'})+' 後再同步')
 if(['bridge','intake.lock','pause'].some(n=>fs.existsSync(path.join(root,n)))||queueInfo().running)throw Error('已有工作執行中或擷取已暫停，請查看盤點')
}
export function requestSync(dispatch=enqueue){
 const prior=status()
 if(active.includes(prior.phase))return prior
 blocked()
 const s=save({id:randomUUID(),phase:'waiting',limit:queueInfo().limit,at:Date.now()})
 const fail=(reason='failed')=>{const v=status();if(v.id===s.id&&v.phase==='waiting')save({...v,phase:reason==='manual'?'waiting':'failed',manual:reason==='manual'})}
 try{if(!listening())dispatch(s.id,fail)}catch{fail()}
 return status()
}
function enqueue(id,fail){
 const {cli,thread,project}=JSON.parse(fs.readFileSync(path.join(root,'desktop.json'),'utf8'))
 if(!path.isAbsolute(cli)||!path.isAbsolute(project)||!/^[a-f0-9-]{36}$/.test(thread))throw Error('未設定桌面對話')
 const message='拾頁網頁同步 '+id+'。請在本專案用 Codex 桌面原生工具執行一次。依 README 的網頁同步段落，在 functions.exec 讀取 web-worker.js 並以此請求 ID 呼叫，等待完成。只處理這次明確提交的操作及新對話。若請求已處理或過期就直接結束，不另啟同步。'
 execFile(cli,['queue','--thread',thread,'--message',message,'--resume'],{cwd:project,timeout:30000},(err,out,stderr)=>{if(err)fail();else if(/failed|cannot|could not|unable|not running/i.test(stderr+out))fail('manual')})
}
export function transition(id,op,details={}){
 const s=status()
 if(!s.id||s.id!==id)return {phase:'ignored'}
 if(op==='begin'){
  if(s.phase!=='waiting')return {phase:'ignored'}
  blocked()
  return save({...s,phase:'writing',at:Date.now()})
 }
 if(!['writing','fetching'].includes(s.phase))return {phase:'ignored'}
 if(op==='fetching'||op==='finish'||op==='failed'){
  const q=queueInfo(s.limit)
  const phase=op==='finish'?(q.remaining||details.partial?'partial':'done'):op
  return save({...s,...details,phase,remaining:q.remaining,review:q.review,at:Date.now()})
 }
 throw Error('未知同步步驟')
}
if(process.argv[1]?.endsWith('/web-sync.mjs')){
 const [, ,id,op]=process.argv
 if(['listen','tick','close'].includes(id)){
  console.log(JSON.stringify(listen(id,op)))
 }else if(op==='begin'){
  const lock=file+'.claim'
  try{fs.mkdirSync(lock)}catch{console.log('{"phase":"ignored"}');process.exit()}
  try{console.log(JSON.stringify(transition(id,op)))}finally{fs.rmdirSync(lock)}
 }else console.log(JSON.stringify(transition(id,op,JSON.parse(fs.readFileSync(0,'utf8')||'{}'))))
}
