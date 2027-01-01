import {createHash} from 'node:crypto'
import {DatabaseSync} from 'node:sqlite'
import {root,catalog,read,start,end} from './candidates.mjs'
import {pendingTicket} from './direct-state.mjs'
import fs from 'node:fs'
import path from 'node:path'
process.umask(0o077)
const readMode=fs.statSync(path.join(root,'offline'),{throwIfNoEntry:false})?.isFile()
const db=new DatabaseSync(path.join(root,'inbox.sqlite'))
db.exec(`PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL;
CREATE TABLE IF NOT EXISTS cards(id TEXT PRIMARY KEY, meta TEXT, detail TEXT, state TEXT, draft TEXT DEFAULT '',title TEXT);
CREATE TABLE IF NOT EXISTS jobs(seq INTEGER PRIMARY KEY, id TEXT, action TEXT, value TEXT, before TEXT, status TEXT, note TEXT, at INTEGER, undo INTEGER);
CREATE TABLE IF NOT EXISTS prefs(k TEXT PRIMARY KEY,v TEXT);`)
const get=(sql,...p)=>db.prepare(sql).get(...p),all=(sql,...p)=>db.prepare(sql).all(...p),run=(sql,...p)=>db.prepare(sql).run(...p)
const transaction=fn=>{db.exec('BEGIN IMMEDIATE');try{let x=fn();db.exec('COMMIT');return x}catch(e){db.exec('ROLLBACK');throw e}}
let known=new Map(),cache,stamp=''
const fileStamp=f=>fs.statSync(path.join(root,f),{throwIfNoEntry:false})?.mtimeMs||0
const sourceStamp=()=>['source.json','pages','turns','refresh.json'].map(fileStamp).join()
const dbVersion=db.prepare('PRAGMA data_version')
const localChanges=db.prepare('SELECT total_changes() AS n')
// Source files are published by rename. Track both this connection and external bridge writes.
export function stateStamp(){
 const now=Date.now(),bridge=fileStamp('bridge'),turns=fileStamp('turns')
 const backoff=fileStamp('backoff')?Number(fs.readFileSync(path.join(root,'backoff'),'utf8')):0
 return [sourceStamp(),fileStamp('answer-variants.json'),fileStamp('pause'),backoff>now?backoff:0,
  now-bridge<45000,now-turns<45000,dbVersion.get().data_version,localChanges.get().n].join(':')
}
let variantIndex={},variantStamp=0,variantError=false
function variantFor(id,d){
 if(!d?.a||d.live||d.truncated||d.id!==id||d.source&&d.source!=='native')return
 const time=fileStamp('answer-variants.json')
 if(variantStamp!==time){
  let data=null
  try{if(time)data=read('answer-variants.json')}catch{}
  variantError=!!time&&!(data?.version===1&&data.answers&&typeof data.answers==='object'&&!Array.isArray(data.answers))
  variantIndex=variantError?{}:data?.answers||{}
  variantStamp=time
 }
 const v=variantIndex[id]
 if(v&&v.turn===d.turn&&v.time===d.time&&v.finish===d.finish&&typeof v.a==='string'&&v.a&&v.a!==d.a)return v
}
export function alternateAnswer(id){
 const {rows}=sync()
 if(!rows.some(t=>t.id===id&&!t.live))return
 const d=JSON.parse(get('SELECT detail FROM cards WHERE id=?',id)?.detail??'null')
 if(!d||d.time<start||d.time>end||d.finish>end)return
 return variantFor(id,d)?.a
}
export function sync(){
 const version=sourceStamp()
 if(stamp===version)return cache
 const data=catalog()
 const updated=new Map(known)
 transaction(()=>{
  for(const t of data.rows){
   let file='turns/'+t.id+'.json',mtime=fs.statSync(path.join(root,file),{throwIfNoEntry:false})?.mtimeMs||0
   let meta=JSON.stringify(t),key=meta+mtime
   if(known.get(t.id)===key)continue
   const detail=mtime?read(file):null
   if(detail&&detail.id!==t.id)throw Error('對話 ID 不一致')
   run('INSERT INTO cards(id,meta,detail,state) VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET meta=excluded.meta,detail=excluded.detail WHERE cards.meta IS NOT excluded.meta OR cards.detail IS NOT excluded.detail',t.id,meta,detail?JSON.stringify(detail):null,t.pinned?'later':t.live?'new':'inbox')
   updated.set(t.id,key)
  }
 })
 known=updated;cache=data;stamp=version;return data
}
// Bind the browser action to the version the person actually saw. Draft
// edits and unrelated cards do not invalidate that last-question snapshot.
const basisFor=(c,t,d)=>createHash('sha256').update(JSON.stringify([
 c.id,c.state,c.title??t.title,t.updatedAt,d?.turn,d?.time,d?.finish,d?.status
])).digest('hex')
export function snapshot(){
 const {stats,projects,rows,currentDone}=sync(),ids=new Set(rows.map(t=>t.id))
 const jobs=all('SELECT * FROM jobs ORDER BY seq DESC')
 const pending=new Map(jobs.filter(j=>['queued','running','unknown','error'].includes(j.status)).map(j=>[j.id,j]))
 const requests=new Map()
 for(const j of jobs)if(j.status==='ok'&&['reply','check'].includes(j.action)&&!requests.has(j.id))requests.set(j.id,j)
 const newerActions=new Set(jobs.filter(j=>j.status==='ok'&&j.at>=(stats.refreshAt||0)).map(j=>j.id))
 const cards=[]
 let excluded=0,outside=0
 for(let c of all('SELECT * FROM cards')){
  if(!ids.has(c.id)&&!pending.has(c.id))continue
  const t=JSON.parse(c.meta),d=JSON.parse(c.detail),time=d?.time||t.updatedAt
  let state=c.state,note=''
  if(!d?.live&&d?.time&&time<start)state='outside'
  else if(!t.live&&!d?.live&&(time>end||d?.finish>end))note='超出快照時間，待核對'
  else if(!d)note='尚待取得'
  else if(!d.q&&!d.a)note='未取得文字，請開啟原對話'
  else if(!d.a)note='沒有文字回答'
  if(state==='outside'&&!pending.has(c.id)){outside++;continue}
  let job=pending.get(t.id)
  if(job&&!ids.has(c.id))note='這篇已不在最新待整理清單。保留原操作紀錄，未自動重送。'
  if(currentDone.has(t.id)&&!newerActions.has(t.id)&&!job&&!['project','done'].includes(state)){excluded++;continue}
  const last=requests.get(c.id)
  const waiting=state==='waiting'||state==='later'&&last?.action==='reply'&&JSON.parse(last.before).turn===d?.turn
  cards.push({id:t.id,basis:basisFor(c,t,d),title:c.title??t.title,work:t.isWork,live:!!t.live,time,state,waiting,note,loaded:!!d,q:d?.q||'',a:d?.a||'',
   attachments:d?.attachments,attachmentOnly:d?.attachmentOnly,alternate:!!variantFor(t.id,d),
   source:d?.source||'native',cut:d?.truncated,job:job&&{seq:job.seq,action:job.action,status:job.status,note:job.note,direct:!!JSON.parse(job.before).direct},draft:c.draft})
 }
 cards.sort((a,b)=>b.time-a.time||a.id.localeCompare(b.id))
 let online=false
 try{online=Date.now()-fileStamp('bridge')<45000&&read('bridge').interactive===true}catch{}
 const pendingCount=cards.filter(c=>!c.loaded).length
 const latest=fs.statSync(path.join(root,'turns')).mtimeMs
 const until=fileStamp('backoff')?Number(fs.readFileSync(path.join(root,'backoff'),'utf8')):0
 const syncRetryAt=until>Date.now()?until:0
 const retryAt=pendingCount?syncRetryAt:0
 const intake=!pendingCount?'內容已取得':fs.existsSync(path.join(root,'pause'))?'已暫停':retryAt?'限流等待中':Date.now()-latest<45000?'取得中':'等候續抓'
 const history=jobs.slice(0,50).map(({seq,id,action,status,at,note,undo,before})=>
  ({seq,id,action,status,at,note,undo,direct:!!JSON.parse(before||'{}').direct}))
 return {demo:process.env.INBOX_DEMO==='1',local:!!readMode,stats:{...stats,intake,retryAt,syncRetryAt,variantError,excluded,outside},projects,cards,online,paused:fs.existsSync(path.join(root,'pause')),prefs:Object.fromEntries(all("SELECT * FROM prefs WHERE k='view'").map(p=>[p.k,JSON.parse(p.v)])),history}
}
export function knownConversation(id){
 if(readMode)return false
 const card=get('SELECT meta FROM cards WHERE id=?',id)
 if(!card)return false
 const t=JSON.parse(card.meta)
 return t.id===id&&t.kind==='chatgpt'&&!t.archived&&!t.isArchived
}
export function act({id,action,value='',undo=null,requestId,basis,expectedDraft},admit){
 const data=sync()
 if(action==='prefs'){run('INSERT OR REPLACE INTO prefs VALUES(?,?)','view',JSON.stringify(value));return}
 if(action==='pause'){let f=path.join(root,'pause');if(value)fs.writeFileSync(f,'');else fs.rmSync(f,{force:true});return}
 if(typeof value!=='string'||value.length>30000)throw Error('內容長度錯誤')
 return transaction(()=>{
  let c=get('SELECT * FROM cards WHERE id=?',id)
  if(!c)throw Error('找不到對話')
  if(action==='cancel'&&!readMode){
   const changed=run("UPDATE jobs SET status='cancelled' WHERE id=? AND seq=? AND status IN ('queued','error')",id,Number(value))
   if(!changed.changes)throw Error('操作已開始或已結束，無法撤回')
   pendingTicket({get,run})
   return
  }
  if((action==='undo'&&(!Number.isSafeInteger(undo)||undo<1))||(action!=='undo'&&undo!==null))throw Error('無效的復原序號')
  if(requestId!==undefined){
   if(typeof requestId!=='string'||!/^[a-f0-9-]{36}$/.test(requestId))throw Error('操作識別碼錯誤')
   const prior=get("SELECT * FROM jobs WHERE json_extract(before,'$.requestId')=?",requestId)
   if(prior){
    if(prior.id!==id||prior.undo!==undo||(!undo&&(prior.action!==action||prior.value!==value)))throw Error('操作識別碼重複')
    return prior.seq
   }
  }
  if(!data.rows.some(t=>t.id===id)&&!(action==='undo'&&c.state==='project'))throw Error('對話已不在清單中，未送出')
  if(basis!==undefined&&['rename','project','reply','pin','unpin','undo'].includes(action)&&
   basis!==basisFor(c,JSON.parse(c.meta),JSON.parse(c.detail)))throw Error('內容或分類已變更，請重整後再確認')
  if(readMode){
   if(action==='undo'){
    const prev=get("SELECT * FROM jobs WHERE id=? AND status='ok' AND undo IS NULL ORDER BY seq DESC LIMIT 1",id)
    if(!prev||prev.seq!==undo||c.state!=='done')throw Error('無法復原')
    run('UPDATE cards SET state=? WHERE id=?',JSON.parse(prev.before).state,id)
    run("UPDATE jobs SET status='cancelled' WHERE seq=?",undo)
    return
   }
   if(action!=='done'||c.state==='done')throw Error('離線版僅支援看完與復原')
   run("UPDATE cards SET state='done' WHERE id=?",id)
   return run("INSERT INTO jobs(id,action,before,status,at,note) VALUES(?,?,?,'ok',?,?)",id,'done',JSON.stringify({state:c.state,requestId}),Date.now(),'僅本機').lastInsertRowid
  }
  if(action==='draft'){
   if(expectedDraft!==undefined&&c.draft!==expectedDraft&&c.draft!==value)
    throw Error('另一個分頁已變更草稿，未覆蓋。請先保留目前文字，再重新開啟對話。')
   run('UPDATE cards SET draft=? WHERE id=?',value,id);return
  }
  const job=get("SELECT * FROM jobs WHERE id=? AND status IN ('queued','running','error','unknown')",id)
  if(job)throw Error('已有操作尚未確認')
  if(action==='keep'||action==='unkeep'){
   const keep=action==='keep'
   if(keep?(!['inbox','new'].includes(c.state)||!c.detail):c.state!=='kept')throw Error('狀態已變更，請重整')
   const next=keep?'kept':JSON.parse(c.meta).live?'new':'inbox'
   run('UPDATE cards SET state=? WHERE id=?',next,id)
   return run("INSERT INTO jobs(id,action,value,before,status,at,note) VALUES(?,?,?,?, 'local',?,?)",id,action,'',JSON.stringify({state:c.state,requestId}),Date.now(),'僅本機').lastInsertRowid
  }
  if(c.state==='kept'&&action!=='open')throw Error('請先取消保留')
  if(undo){
   const prev=get("SELECT * FROM jobs WHERE id=? AND status IN ('ok','resolved') AND action NOT IN ('open','check','expand') ORDER BY seq DESC LIMIT 1",id)
   if(!prev||prev.status!=='ok'||prev.seq!==undo||!['done','pin','unpin','project','rename'].includes(prev.action))throw Error('無法復原')
   const b=JSON.parse(prev.before)
   action=prev.action==='rename'?'rename':prev.action==='project'?'unproject':b.state==='later'?'pin':'unpin'
   value=action==='rename'?b.title:''
  }else if(!['done','pin','unpin','project','rename','reply','open','expand','check'].includes(action))throw Error('未知操作')
  if(action==='project'&&!data.projects.some(p=>p.projectId===value))throw Error('目的地須為雲端專案')
  if(action==='rename'&&(!value.trim()||value.length>200))throw Error('請輸入有效標題')
  if(action==='reply'){
   let ready=false
   try{ready=Date.now()-fileStamp('bridge')<45000&&read('bridge').interactive===true}catch{}
   if(!value.trim()||value.length>20000)throw Error('請輸入 1 到 20,000 字的回覆')
   if(admit&&c.draft!==value)throw Error('草稿已變更，未送出')
   if(!admit&&!ready)throw Error('即時回覆未連線，請保留草稿')
  }
  if(action==='check'&&c.state!=='waiting'){
   const last=get("SELECT action,before FROM jobs WHERE id=? AND status='ok' AND action IN ('reply','check') ORDER BY seq DESC LIMIT 1",id)
   if(c.state!=='later'||last?.action!=='reply'||JSON.parse(last.before).turn!==JSON.parse(c.detail)?.turn)
    throw Error('目前沒有等候中的回答')
  }
  if(!undo&&['done','project'].includes(c.state)&&!['open','expand'].includes(action))throw Error('這篇已整理')
  const detail=JSON.parse(c.detail)
  const direct=admit?.({get,run})
  const before=JSON.stringify({requestId,direct,state:c.state,turn:detail?.turn,live:detail?.live,exportTime:detail?.source==='export'?detail.time:null,project:c.state==='project'?get("SELECT value FROM jobs WHERE id=? AND action='project' AND status='ok' ORDER BY seq DESC LIMIT 1",id)?.value:null,title:c.title??JSON.parse(c.meta).title})
  return run("INSERT INTO jobs(id,action,value,before,status,at,undo,note) VALUES(?,?,?,?,'queued',?,?,?)",
   id,action,value,before,Date.now(),undo,direct?'已要求桌面立即處理，尚未送出':null).lastInsertRowid
 })
}
export function queueInfo(limit=Number.MAX_SAFE_INTEGER){
 return get(`SELECT coalesce(max(seq),0) AS "limit",count(*) FILTER(WHERE status='queued') remaining,
 count(*) FILTER(WHERE status='running') running,count(*) FILTER(WHERE status IN ('unknown','error')) review FROM jobs WHERE seq<=?`,limit)
}

// Both the desktop CLI and the loopback server use the same SQLite writer
// lock. A callback must never wait for network I/O while holding this lock.
export const inspectQueue=fn=>fn({get})
export const withQueue=fn=>transaction(()=>fn({get,run}))

// A positive native project match supersedes a failed "done" intent. Absence
// from a page is never evidence. Unknown effects must be checked separately.
export function reconcileProjects(threads,observedAt,limit=Number.MAX_SAFE_INTEGER){
 if(!Number.isSafeInteger(observedAt)||observedAt>Date.now()||!Number.isSafeInteger(limit))throw Error('無效的核對範圍')
 const assigned=new Set(threads.filter(t=>t.kind==='chatgpt'&&!t.archived&&!t.isArchived&&
  typeof t.projectId==='string'&&t.projectId.trim()).map(t=>t.id))
 if(!assigned.size||readMode||process.env.INBOX_DEMO==='1')return 0
 return transaction(()=>{
  let resolved=0
  for(const j of all(`SELECT seq,id,note FROM jobs AS j WHERE status='error' AND action='done'
    AND undo IS NULL AND seq<=? AND at<=? AND NOT EXISTS
    (SELECT 1 FROM jobs WHERE id=j.id AND seq>j.seq)`,limit,observedAt)){
   if(!assigned.has(j.id))continue
   const c=get('SELECT state,meta FROM cards WHERE id=?',j.id)
   if(!c||!['inbox','new','later','waiting'].includes(c.state)||JSON.parse(c.meta).kind!=='chatgpt')continue
   run("UPDATE jobs SET status='resolved',note=? WHERE seq=?",
    '已確認在 ChatGPT 專案中，保留原分類，未重送。原紀錄：'+(j.note||''),j.seq)
   run("UPDATE cards SET state='project' WHERE id=?",j.id)
   resolved++
  }
  return resolved
 })
}
