// Only a visible reader may request a batch. No timers run in the server
// between batches. The browser never chooses a thread, a cursor or a scope.
import {randomUUID} from 'node:crypto'
import {withQueue,inspectQueue} from './store.mjs'
import {isId,signalDesktop} from './desktop.mjs'
import {listening} from './web-sync.mjs'
import {attended,checkpoint,exists,finish,foreground,fresh,leaseMs,off,save,summary,waitingUpdate} from './update-state.mjs'

export function updateStatus(){
 if(off())return {disabled:true,phase:'disabled'}
 try{
  const info=summary()
  if(!info.disabled&&!info.active&&!listening()&&!exists('desktop.json'))
   return {...info,phase:'deferred',reason:'desktop'}
  return info
 }catch{
  // A damaged automatic checkpoint must not break the manual status API.
  return {disabled:true,phase:'failed',reason:'checkpoint'}
 }
}
export function setUpdates(enabled){
 if(off())return updateStatus()
 return withQueue(()=>{
  const s=checkpoint()
  s.disabled=!enabled
  if(!enabled&&s.id)finish(s,'disabled',Date.now())
  else save(s)
  return summary(s)
 })
}
export async function wakeUpdate(id,options){
 if(!isId(id))throw Error('無效的更新請求')
 const message='拾頁自動增量更新 '+id+'。請在本專案依 README「自動增量更新」於 functions.exec 讀取 runner.js，以 updates 模式及本次 id 呼叫並等候完成。僅檢查及取得新的 ChatGPT 對話，不執行任何待同步或帳號操作。已過期或已接手直接結束。不要顯示內容。'
 return signalDesktop('auto-worker.js',message,()=>inspectQueue(sql=>!foreground(sql)&&waitingUpdate()===id),options)
}
export function requestUpdate(dispatch=wakeUpdate,now=Date.now()){
 if(off())return updateStatus()
 let notify
 const result=withQueue(sql=>{
  const s=checkpoint()
  if(s.disabled)return summary(s,now)
  if(s.id&&!fresh(s,now))finish(s,'expired',Math.min(now,(s.touched||now)+leaseMs))
  if(s.id){
   // Only a visible tab sends a pulse. This cannot extend an unclaimed
   // ticket, since its own worker heartbeat expires independently.
   const pulse=!attended(s,now)||now-s.visible>=5000
   if(pulse)s.visible=now
   if(!s.dispatched&&s.phase==='waiting'&&!listening()&&!foreground(sql)&&(dispatch!==wakeUpdate||exists('desktop.json'))){
    notify=s.id
    s.dispatched=true
   }
   if(pulse||notify)save(s)
   return summary(s,now)
  }
  const info=summary(s,now)
  if(info.nextAt>now)return info
  const stop=foreground(sql)
  if(stop)return {...info,phase:'deferred',reason:stop}
  const dispatched=!listening()
  if(dispatched&&dispatch===wakeUpdate&&!exists('desktop.json'))return {...info,phase:'deferred',reason:'desktop'}
  const id=randomUUID()
  if(dispatched)notify=id
  Object.assign(s,{id,dispatched,phase:'waiting',touched:now,visible:now,added:0,updated:0,skipped:0,reason:''})
  save(s)
  return summary(s,now)
 })
 if(notify){
  const fail=()=>{
   try{withQueue(()=>{
    const s=checkpoint()
    if(s.id===notify&&s.phase==='waiting')finish(s,'failed',Date.now())
   })}catch{/* An interrupted request expires even if this reply is lost. */}
  }
  try{Promise.resolve(dispatch(notify)).catch(fail)}catch{fail()}
 }
 return result
}
