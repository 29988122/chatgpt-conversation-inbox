// The bridge lease is private to the desktop worker. A token fences off a
// stalled worker even if it resumes after another process recovered its job.
import fs from 'node:fs'
import path from 'node:path'
import {randomUUID} from 'node:crypto'
import {root,read,catalog,start} from './candidates.mjs'
import {ticket,pendingTicket,queued,closeTicket,saveTicket,lifetimeMs} from './direct-state.mjs'
import {withQueue,queueInfo} from './store.mjs'

const file=f=>path.join(root,f)
const exists=f=>fs.existsSync(file(f))
const lease=file('bridge')
const leaseMs=300000
const checking='檢查中，尚未送出'
const sending='已開始執行，等待確認'
const validKey=k=>typeof k==='string'&&/^[a-f0-9-]{36}$/.test(k)
const expiry=()=>exists('backoff')?Number(fs.readFileSync(file('backoff'),'utf8')):0
const now=()=>Date.now()

// A long write can outlive the initial request timestamp. Persist its last
// heartbeat before releasing the lease so the handoff to refresh stays valid.
export function webStatus(){
 if(!exists('web-sync.json'))return {phase:'idle'}
 const s=read('web-sync.json')
 const ttl={waiting:180000,writing:leaseMs,fetching:3600000}[s.phase]
 const heartbeat=s.phase==='writing'?fs.statSync(lease,{throwIfNoEntry:false})?.mtimeMs:0
 if(ttl&&now()-Math.max(heartbeat||0,s.at)>ttl)return {...s,phase:'expired',interrupted:s.phase!=='waiting'}
 return s
}
export function saveWebStatus(s){
 const tmp=file('web-sync.'+randomUUID())
 fs.writeFileSync(tmp,JSON.stringify(s),{mode:0o600})
 fs.renameSync(tmp,file('web-sync.json'))
 return s
}

export function blockedReason(){
 const until=expiry()
 if(!Number.isSafeInteger(until)||until<0)return {stop:'invalid_cooldown'}
 if(until>now())return {stop:'cooldown',until}
 if(exists('pause'))return {stop:'paused'}
 if(exists('intake.lock'))return {stop:'busy'}
 if(exists('offline')||process.env.INBOX_DEMO==='1')return {stop:'offline'}
}

export function cooldown(hint){
 const until=Math.max(expiry(),now()+1800000,Number.isSafeInteger(hint)?hint:0)
 if(!Number.isSafeInteger(until))throw Error('冷卻時間無效')
 const tmp=file('backoff.'+randomUUID())
 fs.writeFileSync(tmp,String(until),{mode:0o600})
 fs.renameSync(tmp,file('backoff'))
 return until
}

// Only our own versioned, expired lease can be recovered. Never guess that an
// in-flight mutation failed. No job interrupted by a crash is auto-replayed.
export function recoverExpired(){
 return withQueue(({get,run})=>{
  if(!exists('bridge')){
   // A process can die between unlink and COMMIT. A missing owner has
   // no authority to send again. Limit recovery to its own ticket.
   const s=ticket({get})
   if(s?.phase!=='writing')return false
   const scope="status='running' AND json_extract(before,'$.direct')=?"
   run("UPDATE jobs SET status='error',note='檢查時中斷，未送出' WHERE "+scope+" AND note=?",s.id,checking)
   run("UPDATE jobs SET status='unknown',note='執行中斷，請查看原對話，勿重送' WHERE "+scope,s.id)
   closeTicket({get,run},s.id,'桌面中斷，這筆尚未送出')
   return true
  }
  if(now()-fs.statSync(lease).mtimeMs<leaseMs)return false
  let prior
  try{prior=read('bridge')}catch{return false}
  if(prior.version!==1||!validKey(prior.owner))return false
  run("UPDATE jobs SET status='error',note='檢查時中斷，未送出' WHERE status='running' AND note=?",checking)
  run("UPDATE jobs SET status='unknown',note='執行中斷，無法確認是否生效，請勿重送' WHERE status='running'")
  if(prior.direct)closeTicket({get,run},prior.direct,'桌面中斷，這筆尚未送出')
  fs.unlinkSync(lease)
  return true
 })
}

function acquire({limit=Number.MAX_SAFE_INTEGER,requestId,direct,doneOnly=false,interactive=false}){
 if(!Number.isSafeInteger(limit)||limit<0)throw Error('無效的同步範圍')
 recoverExpired()
 return withQueue(sql=>{
  const batch=pendingTicket(sql)
  if(direct!==undefined){
   if(!validKey(direct)||batch?.id!==direct||batch.phase!=='waiting'||requestId!==undefined||interactive||doneOnly)
    return {stop:'expired'}
  }else if(batch)return {stop:'busy'}
  const blocked=blockedReason()
  if(blocked)return blocked
  if(exists('bridge')||queueInfo().running)return {stop:'busy'}
  const web=webStatus()
  const active=['waiting','writing','fetching'].includes(web.phase)
  if(requestId!==undefined){
   if(!active||!validKey(requestId)||web.id!==requestId||web.phase!=='writing'||web.limit!==limit||interactive||doneOnly)return {stop:'expired'}
  }else if(active)return {stop:'busy'}
  const owner=randomUUID()
  fs.writeFileSync(lease,JSON.stringify({owner,version:1,limit,doneOnly,interactive,requestId,direct}),{flag:'wx',mode:0o600})
  const stop=blockedReason()
  if(stop){fs.unlinkSync(lease);return stop}
  if(direct)saveTicket(sql,{...batch,phase:'writing'})
  return {owner,start}
 })
}

function claim({get,run},{limit,doneOnly,direct}){
 if(queueInfo().running)throw Error('尚有操作未結束')
 const job=get(`SELECT * FROM jobs WHERE status='queued' AND seq<=? AND (?=0 OR action='done')
  AND json_extract(before,'$.direct') IS ? ORDER BY seq LIMIT 1`,limit,Number(doneOnly),direct??null)
 if(!job)return null
 const data=catalog()
 const row=data.rows.find(t=>t.id===job.id)
 const card=get('SELECT meta FROM cards WHERE id=?',job.id)
 const cached=card&&JSON.parse(card.meta)
 const known=!!cached&&cached.id===job.id&&cached.kind==='chatgpt'
 run("UPDATE jobs SET status='running',note=? WHERE seq=?",checking,job.seq)
 return {...job,known,present:!!row,route:data.routes.get(job.id),restorePin:!!job.undo&&JSON.parse(get('SELECT before FROM jobs WHERE seq=?',job.undo).before).state==='later',
  section:data.sections.find(s=>s.name==='已看完2')?.sectionId}
}

function receipt({get,run},{seq,status,note,until,resolution},manual=false){
 const j=get('SELECT * FROM jobs WHERE seq=?',seq)
 if(!j||j.status!==(manual?'unknown':'running')||typeof note!=='string'||!note||note.length>180)throw Error('回執錯誤')
 const statuses=manual?['ok','error']:['ok','error','unknown','resolved','queued']
 if(!statuses.includes(status))throw Error('回執狀態錯誤')
 if(!manual&&j.note===sending&&!['ok','unknown'].includes(status))throw Error('執行後不得自動重送')
 if(status==='queued'&&(j.note!==checking||['open','reply'].includes(j.action)))throw Error('操作不可重排')
 if(status==='resolved'&&(!['done','pin','unpin','project','rename'].includes(j.action)||j.note!==checking))throw Error('無法略過此操作')
 if(status==='ok'&&!manual&&j.note!==sending)throw Error('尚未執行')
 const retryAt=until?cooldown(until):0
 run('UPDATE jobs SET status=?,note=? WHERE seq=?',status,note,seq)
 if(!['ok','resolved'].includes(status))return {retryAt}
 const state=resolution==='in_project'&&j.action==='done'&&status==='resolved'?'project':{
  done:'done',pin:'later',unpin:'inbox',project:'project',
  unproject:JSON.parse(get('SELECT before FROM jobs WHERE seq=?',j.undo||0)?.before||'{}').state,
  reply:JSON.parse(j.before).state==='later'?'later':'waiting',
  check:JSON.parse(j.before).state==='later'?'later':'inbox'
 }[j.action]
 if(state)run('UPDATE cards SET state=? WHERE id=?',state,j.id)
 if(j.action==='rename')run('UPDATE cards SET title=? WHERE id=?',j.value,j.id)
 // Another tab may have started a different draft while verification was running.
 if(j.action==='reply')run("UPDATE cards SET draft='' WHERE id=? AND draft=?",j.id,j.value)
 return {retryAt}
}

export function writer(input){
 const {op,owner,seq}=input
 if(op==='acquire')return acquire(input)
 return withQueue(sql=>{
  if(op==='manual'){
   if(exists('bridge'))throw Error('寫入中')
   return receipt(sql,input,true)
  }
  if(!validKey(owner)||!exists('bridge'))throw Error('沒有寫入權')
  const session=read('bridge')
  if(session.owner!==owner||session.version!==1)throw Error('非本次寫入者')
  if(op==='release'){
   if(queueInfo().running)throw Error('操作尚未結束')
   if(session.direct){
    // An explicit follow-up click racing the last empty poll must be
    // accepted by this owner or obtain a fresh ticket, never fall in a gap.
    if(input.ifEmpty&&queued(sql,session.direct))return {more:true}
    closeTicket(sql,session.direct,'本批已停止，這筆尚未送出，請重新確認')
   }
   if(session.requestId){
    const web=webStatus()
    if(web.id===session.requestId&&web.phase==='writing')saveWebStatus({...web,at:now()})
   }
   fs.unlinkSync(lease)
   return {released:true}
  }
  if(now()-fs.statSync(lease).mtimeMs>=leaseMs)throw Error('寫入權已失效')
  const time=new Date()
  fs.utimesSync(lease,time,time)
  if(op==='ack'){
   if(session.direct&&input.status==='queued')throw Error('即時操作不得延後重送')
   return receipt(sql,input)
  }
  const stop=blockedReason()
  if(stop)return stop
  if(session.requestId){
   const web=webStatus()
   if(web.id!==session.requestId||web.phase!=='writing')return {stop:'expired'}
  }
  if(session.direct&&pendingTicket(sql)?.id!==session.direct)return {stop:'expired'}
  if(op==='claim')return claim(sql,session)
  if(op==='guard'){
   const j=sql.get("SELECT id,action,note,at,value FROM jobs WHERE seq=? AND status='running'",seq)
   if(!j||seq>session.limit)throw Error('操作已失效')
   if(input.send){
    if(j.action==='reply'&&(now()-j.at>=lifetimeMs||now()<j.at))return {stop:'expired_reply'}
    if(session.direct&&(now()-j.at>=lifetimeMs||now()<j.at))return {stop:'expired_action'}
    if(session.direct&&j.action==='reply'&&sql.get('SELECT draft FROM cards WHERE id=?',j.id)?.draft!==j.value)
     return {stop:'changed_draft'}
    if(j.note!==checking)throw Error('操作已開始')
    sql.run('UPDATE jobs SET note=? WHERE seq=?',sending,seq)
   }
   return {ready:true}
  }
  throw Error('未知寫入步驟')
 })
}
