// Cloud reads are simulated. The real reader, local SQLite receipts, atomic
// checkpoint, reader/foreground arbitration and adapter run under a test clock.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import {randomUUID} from 'node:crypto'
import {setImmediate as flush} from 'node:timers/promises'
import {readState,holdIncoming} from './reading.mjs'
const root=process.env.INBOX_HOME=fs.mkdtempSync(path.join(os.tmpdir(),'inbox-updates-'))
const file=f=>path.join(root,f)
const clock=Date.now
let now=clock()
Date.now=()=>now
try{
 const {directFixture}=await import('./direct-fixture.mjs')
 const {rows,tools,writes,sections}=directFixture(12)
 const {read,end}=await import('./candidates.mjs')
 const {snapshot,act,queueInfo}=await import('./store.mjs')
 const {requestUpdate,setUpdates,updateStatus,wakeUpdate}=await import('./updates.mjs')
 const {interval,spacing,checkpoint,save}=await import('./update-state.mjs')
 const {advanceUpdate}=await import('./update-control.mjs')
 const {submitDirect}=await import('./immediate.mjs')
 const {requestSync,listen}=await import('./web-sync.mjs')
 const {writer}=await import('./writer.mjs')
 const run=eval(fs.readFileSync('runner.js','utf8'))
 const card=id=>snapshot().cards.find(c=>c.id===id)
 const call=(id,action,value='')=>({id,action,value,requestId:randomUUID(),basis:card(id).basis})
 for(const [i,t] of rows.slice(0,8).entries())act(call(t.id,i<5?'done':'project',i<5?'':'abc'))
 const legacy=snapshot().history
 const dispatches=[],reads=[],pages=[]
 let limit=50,mode='',onRead,sidebars=0
 const newThread=(i,extra={})=>({id:randomUUID(),title:'New '+i,kind:'chatgpt',isWork:i%2===0,
  createdAt:now/1000-100-i,updatedAt:now/1000-20-i,projectId:null,...extra})
 const history=[...rows]
 const d=newThread(3),a=newThread(0),b=newThread(1),e=newThread(4)
 history.unshift(a,b,newThread(2,{projectId:'elsewhere'}),d,e,newThread(5,{archived:true}))
 sections[0].itemKeys.push('chatgpt:conversation:'+d.id)
 sections[2].itemKeys.push('chatgpt:conversation:'+e.id)
 const mock={
  exec_command:tools.exec_command,
  mcp__codex_app__list_threads:async p=>{
   if(!p.mode){sidebars++;return {structuredContent:{sections}}}
   assert.equal(p.archived,false);assert.equal(p.source,'chatgpt');assert.equal(p.limit,50)
   pages.push(p.cursor||'head')
   if(mode==='429')return {isError:true,content:[{text:'429 Retry-After: 3900'}]}
   if(mode==='401')throw Object.assign(Error('denied'),{status:401})
   const start=Number(p.cursor||0)
   const threads=history.slice(start,start+limit)
   return {structuredContent:{threads,nextCursor:mode==='cycle'?'0':history.length>start+limit?String(start+limit):null}}
  },
  mcp__codex_app__read_thread:async p=>{
   const t=history.find(x=>x.id===p.threadId)
   assert.equal(p.turnLimit,1);assert.equal(p.includeOutputs,false)
   reads.push({id:p.threadId,at:now})
   if(onRead)onRead(t)
   if(t.empty)return {structuredContent:{thread:t,turns:[]}}
   if(mode==='limitedTurn')throw Object.assign(Error('rate limit'),{status:429,retryAfter:4500})
   return {structuredContent:{thread:t,turns:[{id:'turn-'+t.updatedAt,status:'completed',startedAt:t.updatedAt-1,
    completedAt:t.updatedAt,items:[{type:'userMessage',content:[{text:'q'}]},
     {type:'agentMessage',text:'Answer '+t.updatedAt+' 429 text is not an error'}]}]}}
  }
 }
 const trigger=()=>requestUpdate(id=>dispatches.push(id))
 const control=input=>{
  const result=advanceUpdate(input)
  if(result.wait){
   now+=result.wait
   if(now-checkpoint().visible>=12000)trigger()
   return {again:true}
  }
  return result
 }
 const receive=(id=checkpoint().id)=>run(mock,'updates',{id,control})
 const due=()=>{now=Math.max(now+1,updateStatus().nextAt+1);trigger();return checkpoint().id}
 const initial=trigger(),id=checkpoint().id
 assert.equal(initial.phase,'waiting')
 for(let i=0;i<12;i++)trigger()
 assert.equal(dispatches.length,1)
 assert(!JSON.stringify(initial).includes(id))
 assert.equal((await receive(randomUUID())).status,'ignored')
 const batch=await receive()
 assert.equal(batch.status,'complete',JSON.stringify(batch))
 assert.equal(batch.added,3)
 assert.deepEqual(reads.map(r=>r.id),[a.id,b.id,e.id])
 assert.equal(reads[1].at-reads[0].at,spacing)
 assert.equal(reads[2].at-reads[1].at,spacing)
 assert.equal(card(e.id).state,'later')
 assert.equal(card(b.id).work,false)
 assert.equal(card(a.id).work,true)
 assert.equal(card(d.id),undefined)
 assert.deepEqual(snapshot().history,legacy)
 assert.deepEqual(writes,[])
 assert.equal(queueInfo().remaining,8)
 assert.equal((await receive(id)).status,'ignored')
 trigger()
 assert.equal(dispatches.length,1)
 assert(!fs.existsSync(file('bridge'))&&!fs.existsSync(file('intake.lock')))
 console.log('PASS one ticket for 13 tabs, only 3 new Chat/Work turns, minute spacing, projects, sections, archives and 8 pending jobs preserved')

 const old=fs.readFileSync(file('refresh.json'),'utf8')
 const p0=pages.length,s0=sidebars
 const unchanged=await receive(due())
 assert.equal(unchanged.status,'complete')
 assert.equal(pages.length-p0,1)
 assert.equal(sidebars,s0)
 assert.equal(reads.length,3)
 assert.equal(fs.readFileSync(file('refresh.json'),'utf8'),old)
 assert.equal(unchanged.added+unchanged.updated,0)
 const previous=readState(snapshot())
 const changed=d=>{d.updatedAt=now/1000-1}
 const sort=()=>history.sort((a,b)=>b.updatedAt-a.updatedAt)
 const newer=due()
 changed(a);changed(b);changed(e);sort()
 act(call(b.id,'draft','protected'))
 const before=reads.length
 assert.equal((await receive(newer)).updated,1)
 assert.equal(reads.length,before+1)
 assert.equal(reads.at(-1).id,a.id)
 assert.equal(card(b.id).draft,'protected')
 assert.equal(card(e.id).state,'later')
 assert.equal(card(a.id).a,'Answer '+a.updatedAt+' 429 text is not an error')
 assert.equal(fs.readdirSync(file('prior-live')).length,1)
 const later=readState(snapshot())
 const held=holdIncoming(new Map(),previous.cards,later.cards,new Set([a.id]),true)
 assert.equal(held.size,1)
 assert.equal(held.get(a.id).a,previous.cards.find(c=>c.id===a.id).a)
 console.log('PASS unchanged check costs one page, no rewrites or content reads, changed turn fetched once, scroll version, draft and pin protection')

 const forced=due()
 const r=advanceUpdate({op:'begin',id:forced})
 assert(r.owner)
 assert.equal(advanceUpdate({op:'begin',id:forced}).status,'ignored')
 assert.equal(advanceUpdate({op:'next',id:forced,owner:r.owner}).read,'page')
 const direct=submitDirect(call(rows[9].id,'pin'),()=>{})
 assert.equal(direct.status,'queued')
 assert.equal(advanceUpdate({op:'page',id:forced,owner:r.owner,data:{threads:[]}}).status,'foreground')
 assert.equal(trigger().active,false)
 act(call(rows[9].id,'cancel',String(direct.seq)))
 assert.equal((await receive(forced)).status,'ignored')
 const auto=due()
 const started=advanceUpdate({id:auto,op:'begin'})
 const manual=requestSync(()=>{})
 assert.equal(manual.phase,'waiting')
 assert.equal(advanceUpdate({id:auto,op:'next',owner:started.owner}).status,'foreground')
 assert.equal(queueInfo().remaining,8)
 fs.unlinkSync(file('web-sync.json'))
 assert.equal((await receive(due())).status,'complete')
 console.log('PASS immediate clicks and manual sync both preempt an active reader without waiting for its lease or issuing any mutation')

 const collision=due(),incoming=newThread(11)
 history.unshift(incoming)
 let urgent
 onRead=()=>{urgent=submitDirect(call(rows[10].id,'pin'),()=>{})}
 assert.equal((await receive(collision)).status,'foreground')
 onRead=null
 assert.equal(checkpoint().received.id,incoming.id)
 assert(!JSON.stringify(updateStatus()).includes(incoming.id))
 assert(!card(incoming.id))
 act(call(rows[10].id,'cancel',String(urgent.seq)))
 assert.equal((await receive(due())).added,1)
 assert.equal(reads.filter(t=>t.id===incoming.id).length,1)
 assert(card(incoming.id)?.loaded)
 assert(!checkpoint().received)
 // Simulate a restart after the file rename but before indexing the ID.
 const index=read('refresh.json')
 index.threads=index.threads.filter(t=>t.id!==incoming.id)
 save({...checkpoint(),checked:incoming.updatedAt*1000})
 fs.writeFileSync(file('refresh.json'),JSON.stringify(index))
 assert.equal((await receive(due())).added,1)
 assert(card(incoming.id)?.loaded)
 assert.equal(reads.filter(t=>t.id===incoming.id).length,1)
 console.log('PASS click during read and interrupted index rename both reuse the received version with no second read')

 const skip=due(),empty=newThread(0,{empty:true}),next=newThread(1)
 history.unshift(empty,next)
 const skipped=await receive(skip)
 assert.equal(skipped.skipped,1)
 assert.equal(skipped.added,1)
 assert(!card(empty.id)&&card(next.id)?.loaded)
 await receive(due())
 assert.equal(reads.filter(t=>t.id===empty.id).length,1)
 console.log('PASS a conversation without a readable turn is skipped once and does not starve the next conversation')

 const fail=due()
 mode='429'
 const startedAt=now
 const result=await receive(fail)
 assert.equal(result.status,'cooldown')
 assert(result.until>=startedAt+3900000)
 assert.equal(Number(fs.readFileSync(file('backoff'))),result.until)
 assert.equal(writer({op:'acquire'}).stop,'cooldown')
 const blocked=dispatches.length
 now+=interval*3
 trigger()
 assert.equal(dispatches.length,blocked)
 now=result.until+1
 mode='limitedTurn'
 const f=newThread(6)
 history.unshift(f)
 const limited=await receive(due())
 assert.equal(limited.status,'cooldown')
 assert(limited.until>=now+4500000)
 assert(!card(f.id))
 mode=''
 const recovered=await receive(due())
 assert.equal(recovered.status,'complete')
 assert(card(f.id)?.loaded)
 assert.equal(reads.filter(t=>t.id===a.id).length,2)
 console.log('PASS both history and turn 429 respect the longer Retry-After, stop other work, and recover with no duplicate content')

 const unclaimed=due()
 now+=91000
 assert.equal((await receive(unclaimed)).status,'expired')
 assert.equal(trigger().active,false)
 const hidden=due()
 now+=41000
 assert.equal((await receive(hidden)).status,'hidden')
 const paused=due()
 setUpdates(false)
 assert.equal((await receive(paused)).status,'ignored')
 assert.equal(trigger().disabled,true)
 setUpdates(true)
 mode='401'
 const expired=await receive(due())
 assert.equal(expired.status,'auth')
 assert(updateStatus().nextAt>=now+interval)
 mode=''
 const draftCount=dispatches.length
 fs.writeFileSync(file('pause'),'')
 due()
 assert.equal(dispatches.length,draftCount)
 fs.unlinkSync(file('pause'))
 fs.writeFileSync(file('offline'),'')
 assert.equal(trigger().disabled,true)
 fs.unlinkSync(file('offline'))
 process.env.INBOX_DEMO='1'
 assert.equal(trigger().disabled,true)
 delete process.env.INBOX_DEMO
 assert.equal(dispatches.length,draftCount)
 console.log('PASS hidden tab, abandoned ticket, pause, auth backoff, demo and offline no-op')

 const {key}=listen('listen')
 fs.utimesSync(file('web-listener'),new Date(now),new Date(now))
 trigger()
 const ticket=checkpoint().id
 assert(ticket)
 assert.equal(dispatches.length,draftCount)
 assert.equal(listen('tick',key).updates,ticket)
 listen('close',key)
 trigger();trigger()
 assert.equal(dispatches.length,draftCount+1)
 assert.equal(dispatches.at(-1),ticket)
 const cfg={thread:randomUUID(),project:process.cwd(),cli:process.execPath}
 fs.writeFileSync(file('desktop.json'),JSON.stringify(cfg))
 let launched=0
 await wakeUpdate(ticket,{run:async(bin,args)=>{
  assert.equal(bin,process.execPath)
  assert.deepEqual(args.slice(0,4),['queue','--thread',cfg.thread,'--message'])
  assert(args[4].includes(ticket)&&args[4].includes('updates'))
  assert(!args[4].includes(a.id)&&!args[4].includes(a.title)&&!args[4].includes('protected'))
  return {stdout:'Queued message '+randomUUID()+' for thread '+cfg.thread+'.'}
 },launch:async(url,background)=>{
  launched++
  assert.equal(url,'codex://threads/wake/'+cfg.thread)
  assert(background)
 }})
 assert.equal(launched,1)
 assert.equal((await receive(ticket)).status,'complete')
 now=updateStatus().nextAt+1
 requestUpdate(async()=>{throw Error('transport offline')})
 await flush()
 assert.equal(updateStatus().phase,'failed')
 assert.equal(queueInfo().remaining,8)
 console.log('PASS listener and CLI handoff use only the one-time ID, delivery failure cools down without changing old jobs')

 const backlog=due()
 const fresh=Array.from({length:5},(_,i)=>newThread(20+i))
 history.unshift(...fresh)
 const firstPage=pages.length
 const firstBatch=await receive(backlog)
 assert.equal(firstBatch.status,'more')
 assert.equal(firstBatch.added,3)
 assert.equal(firstBatch.pending,2)
 const secondBatch=await receive(due())
 assert.equal(secondBatch.status,'complete')
 assert.equal(secondBatch.added,2)
 assert.equal(pages.length-firstPage,1)
 for(const t of fresh)assert.equal(reads.filter(item=>item.id===t.id).length,1)
 assert.equal(queueInfo().remaining,8)
 const overnight=due()
 now+=8*60*60*1000
 trigger()
 assert(checkpoint().id&&checkpoint().id!==overnight)
 assert.equal((await receive(overnight)).status,'ignored')
 assert.equal((await receive()).status,'complete')
 console.log('PASS 5 new conversations in two batches use a single metadata scan, an abandoned overnight ticket resumes on return')

 const pageId=due()
 history.unshift(...Array.from({length:6},(_,i)=>newThread(i,{projectId:'skip'})))
 limit=1
 const p1=pages.length
 const part=await receive(pageId)
 assert.equal(part.status,'more')
 assert.equal(pages.length-p1,4)
 assert.equal(checkpoint().scan.cursor,'4')
 const rest=await receive(due())
 assert.equal(rest.status,'complete')
 assert.equal(pages[p1+4],'4')
 assert.equal(checkpoint().scan,undefined)
 const bad=due()
 mode='cycle'
 history.unshift(newThread(1))
 const beforeBad=fs.readFileSync(file('refresh.json'),'utf8')
 assert.equal((await receive(bad)).status,'pagination')
 assert.equal(fs.readFileSync(file('refresh.json'),'utf8'),beforeBad)
 assert.equal(queueInfo().remaining,8)
 assert.deepEqual(writes,[])
 console.log('PASS four-page checkpoint resumes at the next cursor, corrupt pagination never replaces the existing feed')
 fs.writeFileSync(file('updates.json'),'{')
 assert.equal(updateStatus().reason,'checkpoint')
 const fallback=listen('listen')
 assert.deepEqual(listen('tick',fallback.key),{})
 listen('close',fallback.key)
 assert.equal(queueInfo().remaining,8)
 assert.deepEqual(writes,[])
 console.log('PASS damaged checkpoint fails closed without blocking the foreground receiver')
}finally{Date.now=clock;fs.rmSync(root,{recursive:true,force:true})}
