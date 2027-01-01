// The batch ticket and the user's actions commit in the same SQLite
// transaction. This private preference is never returned to the browser.
import {randomUUID} from 'node:crypto'
const key='desktop-dispatch'
export const handoffMs=60000
export const lifetimeMs=90000
export const directActions=['rename','reply','project','pin','unpin','undo']
export const ticket=({get})=>JSON.parse(get('SELECT v FROM prefs WHERE k=?',key)?.v||'null')
export function saveTicket({run},s){
 if(s)run('INSERT OR REPLACE INTO prefs(k,v) VALUES(?,?)',key,JSON.stringify(s))
 else run('DELETE FROM prefs WHERE k=?',key)
}
export function queued({get},id){
 return !!get("SELECT 1 FROM jobs WHERE status='queued' AND json_extract(before,'$.direct')=? LIMIT 1",id)
}
export function closeTicket(sql,id,note){
 const s=ticket(sql)
 if(!s||s.id!==id)return false
 sql.run("UPDATE jobs SET status='error',note=? WHERE status='queued' AND json_extract(before,'$.direct')=?",note,id)
 saveTicket(sql,null)
 return true
}
export function pendingTicket(sql){
 const s=ticket(sql)
 if(s?.phase==='waiting'){
  if(!queued(sql,s.id)){saveTicket(sql,null);return null}
  if(Date.now()-s.at>=handoffMs||s.at>Date.now()){
   closeTicket(sql,s.id,'桌面未在時限內接手，未送出。請確認登入與桌面連線')
   return null
  }
 }
 return s
}
export function assignTicket(sql){
 const prior=pendingTicket(sql)
 if(prior)return {id:prior.id,launch:false}
 const id=randomUUID()
 saveTicket(sql,{id,phase:'waiting',at:Date.now()})
 return {id,launch:true}
}
