// No browser-provided paths, commands, thread IDs, titles or message text
// are included in a desktop wakeup. Only a fresh, local batch ticket.
import fs from 'node:fs'
import path from 'node:path'
import {root} from './candidates.mjs'
import {act,withQueue,inspectQueue} from './store.mjs'
import {assignTicket,closeTicket,pendingTicket,directActions,ticket,handoffMs} from './direct-state.mjs'
import {blockedReason,recoverExpired,webStatus} from './writer.mjs'
import {isId,desktopConfig,signalDesktop} from './desktop.mjs'
import {listening} from './web-sync.mjs'

const configured=()=>fs.existsSync(path.join(root,'desktop.json'))
const active=()=>['waiting','writing','fetching'].includes(webStatus().phase)
export async function wake(id,options){
 if(!isId(id))throw Error('請求識別碼錯誤')
 const message='拾頁即時操作 '+id+'。請在本專案依 README「即時操作」用 functions.exec 讀取 instant-worker.js，以此一次性 ID 呼叫並等候完成。只執行此批本人在網頁明確按下的操作與確認送出的回覆，不處理舊清單，不啟動同步。若已處理或過期就結束。勿列出內容。'
 // The desktop already owns the project thread. Do not start a competing
 // CLI writer or use --resume, which can succeed even when the daemon fails.
 return signalDesktop('instant-worker.js',message,()=>withQueue(sql=>{
  const s=pendingTicket(sql)
  return s?.id===id&&s.phase==='waiting'
 }),options)
}
export function closeWaiting(id,note){
 return withQueue(sql=>{
  const s=pendingTicket(sql)
  if(s?.id===id&&s.phase==='waiting')return closeTicket(sql,id,note)
  return false
 })
}
export function submitDirect(input,dispatch=wake){
 if(!directActions.includes(input.action)||!isId(input.id)||!isId(input.requestId)||!input.basis)throw Error('缺少操作識別或對話版本，請重整')
 if(input.action==='reply'&&input.confirmReply!==true)throw Error('請確認送出回覆')
 if(input.action==='undo'&&!Number.isSafeInteger(input.undo))throw Error('缺少復原序號')
 recoverExpired()
 let wakeup
 const seq=act(input,sql=>{
  const stop=blockedReason()
  if(stop?.stop==='cooldown')throw Error('限流暫停，未送出。請稍後再試')
  if(stop||active())throw Error('正在同步、已暫停或離線，未送出')
  const previous=pendingTicket(sql)
  if(fs.existsSync(path.join(root,'bridge'))&&previous?.phase!=='writing')throw Error('其他操作執行中，未送出')
  if(!previous&&!listening()&&dispatch===wake)desktopConfig('instant-worker.js')
  wakeup=assignTicket(sql)
  return wakeup.id
 })
 if(wakeup?.launch){
  const send=()=>{
   const fail=()=>{
    try{closeWaiting(wakeup.id,'無法喚起桌面，未送出。請確認拾頁專案與桌面連線')}
    catch{/* A locked reader will expire this same ticket on its next check. */}
   }
   try{Promise.resolve(dispatch(wakeup.id)).catch(fail)}catch{fail()}
  }
  if(!listening())send()
  else if(dispatch===wake&&configured()){
   // A listener may have just exited after its final tick. Only the server
   // that created the still-unclaimed ticket may attempt one fallback.
   setTimeout(()=>{
    try{
     const s=withQueue(pendingTicket)
     if(s?.id===wakeup.id&&s.phase==='waiting'&&!blockedReason()&&!active())send()
    }catch{/* Fail closed. Never retry a wakeup. */}
   },6000).unref()
  }
 }
 return withQueue(({get})=>{
  const row=get('SELECT status,note FROM jobs WHERE seq=?',seq)
  return {seq,direct:true,status:row.status,note:row.note}
 })
}

// The reader checks this local state on refresh. No desktop call, automatic
// submission or scheduled job is started by reading the page.
export function maintainDirect(){
 const s=inspectQueue(ticket)
 if(!s)return
 if(s.phase==='writing')recoverExpired()
 else if(Date.now()-s.at>=handoffMs||s.at>Date.now())withQueue(pendingTicket)
}
if(process.argv[1]?.endsWith('/immediate.mjs')&&process.argv[2]==='failed'&&isId(process.argv[3])){
 closeWaiting(process.argv[3],'桌面工具無法接手，未送出')
}
