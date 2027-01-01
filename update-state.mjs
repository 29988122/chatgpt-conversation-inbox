// Private, restart-safe read checkpoint. Only the numeric summary goes to
// the page. All changes are serialized with the existing local SQLite mutex.
import fs from 'node:fs'
import path from 'node:path'
import {randomUUID} from 'node:crypto'
import {root,read} from './candidates.mjs'
import {ticket} from './direct-state.mjs'
import {blockedReason,webStatus} from './writer.mjs'

export const interval=15*60000,spacing=60000,leaseMs=90000,visibleMs=40000
export const file=f=>path.join(root,f)
export const exists=f=>fs.existsSync(file(f))
export const off=()=>process.env.INBOX_DEMO==='1'||exists('offline')
export function checkpoint(){
 const s=exists('updates.json')?read('updates.json'):{}
 if(!s||typeof s!=='object'||Array.isArray(s)||s.todo!=null&&!Array.isArray(s.todo)||
    ['nextAt','checked','touched','visible'].some(k=>s[k]!=null&&!Number.isFinite(s[k])))throw Error('invalid checkpoint')
 return s
}
export function replace(name,data){
 const tmp=file(name+'.'+randomUUID()+'.tmp')
 fs.writeFileSync(tmp,JSON.stringify(data),{flag:'wx',mode:0o600})
 fs.renameSync(tmp,file(name))
}
export const save=s=>replace('updates.json',s)
export const fullAt=()=>exists('refresh.json')?read('refresh.json').at||0:0
export const fresh=(s,now)=>s.id&&s.touched<=now&&now-s.touched<leaseMs
export const attended=(s,now)=>s.visible<=now&&now-s.visible<visibleMs
export function foreground(sql){
 if(ticket(sql)||exists('bridge')||['waiting','writing','fetching'].includes(webStatus().phase))return 'foreground'
 return blockedReason()?.stop
}
export function waitingUpdate(){
 if(off())return
 let s
 try{s=checkpoint()}catch{return}
 const now=Date.now()
 if(s.phase==='waiting'&&fresh(s,now)&&attended(s,now))return s.id
}
export function summary(s=checkpoint(),now=Date.now()){
 const active=fresh(s,now)
 const manual=fullAt()
 const nextAt=Math.max(s.nextAt||0,manual+interval)
 const phase=s.disabled?'disabled':s.id&&!active?'expired':s.phase||'idle'
 return {phase,nextAt,active:!!active,disabled:!!s.disabled,lastAt:Math.max(s.checked||0,manual),
  added:s.added||0,updated:s.updated||0,skipped:s.skipped||0,pending:s.todo?.length||0,reason:s.reason||''}
}
export function finish(s,reason,now){
 const backoff=['failed','expired','unavailable','auth','invalid','pagination','no_progress'].includes(reason)
 s.failures=backoff?Math.min(4,(s.failures||0)+1):0
 const wait=backoff?interval*2**(s.failures-1):['more','foreground','hidden'].includes(reason)?spacing:interval
 s.nextAt=now+wait
 s.phase=backoff?'failed':reason==='complete'?'done':'deferred'
 s.reason=reason
 delete s.id
 delete s.owner
 delete s.item
 delete s.touched
 delete s.visible
 delete s.dispatched
 delete s.read
 save(s)
 return {status:reason,added:s.added||0,updated:s.updated||0,skipped:s.skipped||0,pending:s.todo?.length||0}
}
