// Only a visible reader may request a batch. No timers run in the server
// between batches. The browser never chooses a thread, a cursor or a scope.
import {randomUUID} from 'node:crypto'
import {withQueue} from './store.mjs'
import {listening} from './web-sync.mjs'
import {attended,checkpoint,finish,foreground,fresh,leaseMs,off,save,summary} from './update-state.mjs'

export function updateStatus(){
 if(off())return {disabled:true,phase:'disabled'}
 try{
  const info=summary()
  if(!info.disabled&&!info.active&&!listening())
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
  return updateStatus()
 })
}
// The automatic reader must never queue a message or wake a desktop thread.
export function requestUpdate(){
 if(off())return updateStatus()
 const now=Date.now()
 return withQueue(sql=>{
  const s=checkpoint()
  if(s.disabled)return summary(s,now)
  if(s.id&&!fresh(s,now))finish(s,'expired',Math.min(now,(s.touched||now)+leaseMs))
  if(s.id){
   // Only a visible tab sends a pulse. This cannot extend an unclaimed
   // ticket, since its own worker heartbeat expires independently.
   const pulse=!attended(s,now)||now-s.visible>=5000
   if(pulse)s.visible=now
   if(pulse)save(s)
   return summary(s,now)
  }
  const info=summary(s,now)
  if(info.nextAt>now)return info
  const stop=foreground(sql)
  if(stop)return {...info,phase:'deferred',reason:stop}
  if(!listening())return {...info,phase:'deferred',reason:'desktop'}
  Object.assign(s,{id:randomUUID(),phase:'waiting',touched:now,visible:now,added:0,updated:0,skipped:0,reason:''})
  save(s)
  return summary(s,now)
 })
}
