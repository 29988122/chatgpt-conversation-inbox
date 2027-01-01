// Native envelopes are simulated. Exercise the actual runner, SQLite state
// transitions, cooldown file and preflight/readback against isolated data.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {randomUUID} from 'node:crypto'
const root=process.env.INBOX_HOME=fs.mkdtempSync(path.join(os.tmpdir(),'inbox-workflow-'))
const file=name=>path.join(root,name)
const save=(name,v)=>fs.writeFileSync(file(name),JSON.stringify(v))
try{
 const {fixture}=await import('./fixture.mjs')
 fixture()
 const {end}=await import('./candidates.mjs')
 const {act,snapshot,queueInfo,withQueue,reconcileProjects}=await import('./store.mjs')
 const {writer}=await import('./writer.mjs')
 const {requestSync}=await import('./web-sync.mjs')
 const run=eval(fs.readFileSync('runner.js','utf8'))
 const rows=Array.from({length:12},(_,i)=>({id:randomUUID(),title:'sample',kind:'chatgpt',updatedAt:end-i,projectId:null}))
 save('pages/0.json',{threads:rows})
 for(const {id} of rows)save('turns/'+id+'.json',{id,turn:'original',time:end-1,status:'completed',q:'q',a:'a'})
 const card=i=>snapshot().cards.find(c=>c.id===rows[i].id)
 const submit=(i,action,value='')=>act({id:rows[i].id,action,value,requestId:randomUUID()})
 const history=seq=>snapshot().history.find(h=>h.seq===seq)
 const keys=[]
 const sections=[{name:'已看完2',sectionId:'b',itemKeys:keys},{name:'Pinned',sectionId:'pinned',itemKeys:[]}]
 const wrap=structuredContent=>({structuredContent})
 let mode='deep',pageCalls=0,calls=0,sends=0,moves=0
 const sent=new Map()
 const tools={
  exec_command:async({cmd})=>{assert.equal(cmd,'cat native.js');return {exit_code:0,output:fs.readFileSync('native.js','utf8')}},
  mcp__codex_app__list_threads:async a=>{
   calls++
   if(mode==='throttle')return {isError:true,content:[{text:'429'}],_meta:{retryAfter:4200}}
   if(mode==='auth')throw Object.assign(Error('denied'),{status:403})
   if(mode==='bad')return {structuredContent:{sections:[]}}
   if(!a.mode)return wrap({sections})
   pageCalls++
   if(mode==='cycle')return wrap({threads:[{...rows[0],id:randomUUID()}],nextCursor:'same'})
   if(mode==='deep'){
    const n=Number(a.cursor||1)
    if(n<30)return wrap({threads:[{...rows[0],id:randomUUID()}],nextCursor:String(n+1)})
    if(moves===1)rows[1].projectId='external'
   }
   return wrap({threads:rows.map(t=>({...t}))})
  },
  mcp__codex_app__move_thread_to_sidebar_section:async({threadId})=>{
   moves++;keys.push('chatgpt:conversation:'+threadId)
   return wrap({ok:true})
  },
  mcp__codex_app__read_thread:async({threadId})=>{
   const message=sent.get(threadId)
   if(message&&mode==='lost')throw Error('lost readback')
   const turn={id:message?'new':'original',status:'completed',items:[
    {type:'userMessage',content:[{text:message||'quoted 429 Retry-After: 8000'}]}]}
   return wrap({thread:rows.find(t=>t.id===threadId),turns:[turn]})
  },
  mcp__codex_app__send_message_to_thread:async({threadId,prompt})=>{
   sends++
   sent.set(threadId,prompt)
   return wrap({ok:true})
  },
  mcp__codex_app__navigate_to_codex_page:async()=>({content:[]})
 }
 const execute=()=>run(tools,'sync',{once:true,sleep:async()=>{},control:writer})
 const seqs=[0,1,2,3].map(i=>submit(i,'done'))
 const batch=await execute()
 assert.equal(batch.pages,33)
 assert.equal(pageCalls,33)
 assert.equal(batch.resolved,1)
 assert.equal(batch.ok,3)
 assert.equal(moves,3)
 assert(!keys.includes('chatgpt:conversation:'+rows[1].id))
 assert.equal(card(1).state,'project')
 assert.throws(()=>act({id:rows[1].id,action:'undo',undo:seqs[1]}),/復原/)
 console.log('PASS deep-page simulation: 33 fresh history pages vs 120 independent scans, intervening project move preserved')

 mode='throttle'
 const retry=submit(4,'done')
 const start=Date.now(),throttle=await execute()
 assert.equal(throttle.stop,'cooldown')
 assert.equal(throttle.writes,0)
 assert(throttle.until>=start+4200000)
 assert.equal(history(retry).status,'queued')
 const before=calls
 assert.throws(()=>requestSync(()=>assert.fail()),/限流/)
 assert.equal((await execute()).stop,'cooldown')
 assert.equal(calls,before)
 fs.unlinkSync(file('backoff'))
 for(const [test,stop] of [['auth','auth'],['bad','unavailable'],['cycle','pagination']]){
  mode=test
  const result=await execute()
  assert.equal(result.stop,stop)
  assert.equal(result.writes,0)
 }
 assert.equal(history(retry).status,'error')
 const detached=rows[4]
 const assigned={...detached,projectId:'other'}
 const check=threads=>reconcileProjects(threads,Date.now(),retry)
 save('pages/0.json',{threads:rows.filter(t=>t!==detached)})
 const time=new Date(Date.now()+5000)
 fs.utimesSync(file('pages'),time,time)
 assert.match(card(4).note,/不在最新/)
 assert.equal(check([]),0)
 assert.equal(check([{...assigned,archived:true}]),0)
 assert.equal(check([{...assigned,kind:'codex'}]),0)
 assert.equal(reconcileProjects([assigned],Date.now(),retry-1),0)
 assert.equal(check([assigned]),1)
 assert.equal(check([assigned]),0)
 assert.equal(history(retry).status,'resolved')
 assert.match(history(retry).note,/原紀錄/)
 assert.equal(card(4),undefined)
 console.log('PASS preflight throttle, auth, malformed sidebar, cyclic cursor and detached error reconciliation by positive membership only')

 const reply=i=>{
  const {owner}=writer({op:'acquire',interactive:true})
  submit(i,'draft','draft')
  const seq=submit(i,'reply','draft')
  writer({op:'release',owner})
  return seq
 }
 mode='lost'
 const lost=reply(5)
 const after=submit(6,'done')
 assert.equal((await execute()).unknown,1)
 assert.equal(history(after).status,'queued')
 assert.equal(history(lost).status,'unknown')
 assert.equal(card(5).draft,'draft')
 assert.throws(()=>submit(5,'reply','draft'),/尚未確認/)
 mode='ok'
 assert.equal((await execute()).ok,1)
 assert.equal(sends,1)
 const expired=reply(7)
 withQueue(({run})=>run('UPDATE jobs SET at=? WHERE seq=?',Date.now()-91000,expired))
 assert.equal((await execute()).error,1)
 assert.equal(sends,1)
 const verified=reply(8)
 assert.equal((await execute()).ok,1)
 assert.equal(history(verified).status,'ok')
 assert.equal(card(8).draft,'')
 assert.equal(sends,2)
 const missing=submit(9,'open')
 assert.equal((await execute()).unknown,1)
 assert.equal(history(missing).status,'unknown')
 assert.equal(queueInfo().remaining,0)
 console.log('PASS missing readback stops batch, no reply replay, late reply blocked, confirmed draft cleared, empty navigation acknowledgement rejected')
}finally{fs.rmSync(root,{recursive:true,force:true})}
