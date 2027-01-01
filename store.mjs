import {DatabaseSync} from 'node:sqlite'
import {root,catalog,read,start,end} from './candidates.mjs'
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
export function snapshot(){
 const {stats,projects,rows,currentDone}=sync(),ids=new Set(rows.map(t=>t.id))
 const jobs=all('SELECT * FROM jobs ORDER BY seq DESC')
 const pending=new Map(jobs.filter(j=>['queued','running','unknown','error'].includes(j.status)).map(j=>[j.id,j]))
 const newerActions=new Set(jobs.filter(j=>j.status==='ok'&&j.at>=(stats.refreshAt||0)).map(j=>j.id))
 const cards=[]
 let excluded=0
 for(let c of all('SELECT * FROM cards')){
  if(!ids.has(c.id))continue
  const t=JSON.parse(c.meta),d=JSON.parse(c.detail),time=d?.time||t.updatedAt
  let state=c.state,note=''
  if(!d?.live&&d?.time&&time<start)state='outside'
  else if(!t.live&&!d?.live&&(time>end||d?.finish>end))note='超出快照時間，待核對'
  else if(!d)note='尚待取得'
  else if(!d.q&&!d.a)note='未取得文字，請開啟原對話'
  else if(!d.a)note='沒有文字回答'
  if(state==='outside')continue
  let job=pending.get(t.id)
  if(currentDone.has(t.id)&&!newerActions.has(t.id)&&!job&&!['project','done'].includes(state)){excluded++;continue}
  cards.push({id:t.id,title:c.title??t.title,work:t.isWork,time,state,note,loaded:!!d,q:d?.q||'',a:d?.a||'',
   attachments:d?.attachments,attachmentOnly:d?.attachmentOnly,alternate:!!variantFor(t.id,d),
   source:d?.source||'native',cut:d?.truncated,job:job&&{seq:job.seq,action:job.action,status:job.status,note:job.note},draft:c.draft})
 }
 cards.sort((a,b)=>b.time-a.time||a.id.localeCompare(b.id))
 const heartbeat=fs.statSync(path.join(root,'bridge'),{throwIfNoEntry:false})
 const pendingCount=cards.filter(c=>!c.loaded).length
 const latest=fs.statSync(path.join(root,'turns')).mtimeMs
 const until=pendingCount&&fileStamp('backoff')?Number(fs.readFileSync(path.join(root,'backoff'),'utf8')):0
 const retryAt=until>Date.now()?until:0
 const intake=!pendingCount?'內容已取得':fs.existsSync(path.join(root,'pause'))?'已暫停':retryAt?'限流等待中':Date.now()-latest<45000?'取得中':'等候續抓'
 return {demo:process.env.INBOX_DEMO==='1',local:!!readMode,stats:{...stats,intake,retryAt,variantError,excluded,outside:rows.length-cards.length-excluded},projects,cards,online:!!heartbeat&&Date.now()-heartbeat.mtimeMs<45000,paused:fs.existsSync(path.join(root,'pause')),prefs:Object.fromEntries(all('SELECT * FROM prefs').map(p=>[p.k,JSON.parse(p.v)])),history:jobs.slice(0,50).map(({seq,id,action,status,at,note,undo})=>({seq,id,action,status,at,note,undo}))}
}
export function act({id,action,value='',undo=null}){
 const data=sync()
 if(action==='prefs'){run('INSERT OR REPLACE INTO prefs VALUES(?,?)','view',JSON.stringify(value));return}
 if(action==='pause'){let f=path.join(root,'pause');if(value)fs.writeFileSync(f,'');else fs.rmSync(f,{force:true});return}
 if(typeof value!=='string'||value.length>30000)throw Error('內容長度錯誤')
 return transaction(()=>{
  let c=get('SELECT * FROM cards WHERE id=?',id)
  if(!c||!data.rows.some(t=>t.id===id))throw Error('找不到對話')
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
   return run("INSERT INTO jobs(id,action,before,status,at,note) VALUES(?,?,?,'ok',?,?)",id,'done',JSON.stringify({state:c.state}),Date.now(),'僅本機').lastInsertRowid
  }
  if(action==='draft'){run('UPDATE cards SET draft=? WHERE id=?',value,id);return}
  const job=get("SELECT * FROM jobs WHERE id=? AND status IN ('queued','running','error','unknown')",id)
  if(action==='cancel'&&job&&['queued','error'].includes(job.status)&&String(job.seq)===value){run("UPDATE jobs SET status='cancelled' WHERE seq=?",job.seq);return}
  if(job)throw Error('已有操作尚未確認')
  if(action==='keep'||action==='unkeep'){
   const keep=action==='keep'
   if(keep?(!['inbox','new'].includes(c.state)||!c.detail):c.state!=='kept')throw Error('狀態已變更，請重整')
   const next=keep?'kept':JSON.parse(c.meta).live?'new':'inbox'
   run('UPDATE cards SET state=? WHERE id=?',next,id)
   return run("INSERT INTO jobs(id,action,value,before,status,at,note) VALUES(?,?,?,?, 'local',?,?)",id,action,'',JSON.stringify({state:c.state}),Date.now(),'僅本機').lastInsertRowid
  }
  if(c.state==='kept'&&action!=='open')throw Error('請先取消保留')
  if(undo){
   const prev=get("SELECT * FROM jobs WHERE id=? AND status='ok' ORDER BY seq DESC LIMIT 1",id)
   if(!prev||prev.seq!==undo||!['done','pin','unpin','project','rename'].includes(prev.action))throw Error('無法復原')
   const b=JSON.parse(prev.before)
   action=prev.action==='rename'?'rename':prev.action==='project'?'unproject':b.state==='later'?'pin':'unpin'
   value=action==='rename'?b.title:''
  }else if(!['done','pin','unpin','project','rename','reply','open','expand','check'].includes(action))throw Error('未知操作')
  if(action==='project'&&!data.projects.some(p=>p.projectId===value))throw Error('目的地須為雲端專案')
  if(action==='rename'&&(!value.trim()||value.length>200))throw Error('請輸入有效標題')
  if(action==='reply'&&(!value.trim()||value.length>20000||!snapshot().online))throw Error('同步未啟動，已保留草稿')
  if(action==='check'&&c.state!=='waiting')throw Error('目前沒有等候中的回答')
  if(!undo&&['done','project'].includes(c.state)&&!['open','expand'].includes(action))throw Error('這篇已整理')
  const detail=JSON.parse(c.detail)
  const before=JSON.stringify({state:c.state,turn:detail?.turn,live:detail?.live,exportTime:detail?.source==='export'?detail.time:null,project:c.state==='project'?get("SELECT value FROM jobs WHERE id=? AND action='project' AND status='ok' ORDER BY seq DESC LIMIT 1",id)?.value:null,title:c.title??JSON.parse(c.meta).title})
  return run("INSERT INTO jobs(id,action,value,before,status,at,undo) VALUES(?,?,?,?,'queued',?,?)",id,action,value,before,Date.now(),undo).lastInsertRowid
 })
}
export function queueInfo(limit=Number.MAX_SAFE_INTEGER){
 return get(`SELECT coalesce(max(seq),0) AS "limit",count(*) FILTER(WHERE status='queued') remaining,
 count(*) FILTER(WHERE status='running') running,count(*) FILTER(WHERE status IN ('unknown','error')) review FROM jobs WHERE seq<=?`,limit)
}
export function claim(limit=Number.MAX_SAFE_INTEGER){
 if(!Number.isSafeInteger(limit)||limit<0)throw Error('無效的同步範圍')
 const data=sync()
 fs.writeFileSync(path.join(root,'bridge'),'')
 return transaction(()=>{
  const job=get("SELECT * FROM jobs WHERE status='queued' AND seq<=? ORDER BY seq LIMIT 1",limit)
  if(!job)return null
  if(!data.rows.some(t=>t.id===job.id))throw Error('來源已變更')
  run("UPDATE jobs SET status='running' WHERE seq=?",job.seq)
  return {...job,restorePin:job.undo&&JSON.parse(get('SELECT before FROM jobs WHERE seq=?',job.undo).before).state==='later',section:data.sections.find(s=>s.name==='已看完2')?.sectionId}
 })
}
export function receipt(seq,status,note=''){
 transaction(()=>{
  let j=get("SELECT * FROM jobs WHERE seq=? AND status IN ('running','unknown')",seq)
  if(!j||!['ok','unknown','error'].includes(status))throw Error('回執錯誤')
  run('UPDATE jobs SET status=?,note=? WHERE seq=?',status,note,seq)
  if(status!=='ok')return
  let state={done:'done',pin:'later',unpin:'inbox',project:'project',unproject:JSON.parse(get('SELECT before FROM jobs WHERE seq=?',j.undo||0)?.before||'{}').state,reply:'waiting',check:'inbox'}[j.action]
  if(state)run('UPDATE cards SET state=? WHERE id=?',state,j.id)
  if(j.action==='rename')run('UPDATE cards SET title=? WHERE id=?',j.value,j.id)
  if(j.action==='reply')run("UPDATE cards SET draft='' WHERE id=?",j.id)
 })
}
