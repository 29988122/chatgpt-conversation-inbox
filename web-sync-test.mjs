import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import assert from 'node:assert/strict'
import {execSync} from 'node:child_process'
import {randomUUID} from 'node:crypto'
const root=process.env.INBOX_HOME=fs.mkdtempSync(path.join(os.tmpdir(),'inbox-click-'))
try{
 const {end}=await import('./candidates.mjs')
 const ids=[randomUUID(),randomUUID(),randomUUID()]
 const sections=[{sectionId:'pinned',itemKeys:[]},{name:'已看完',sectionId:'a',itemKeys:[]},{name:'已看完2',sectionId:'b',itemKeys:[]}]
 const rows=ids.map((id,i)=>({id,kind:'chatgpt',title:'test',createdAt:end-100,updatedAt:end-i}))
 fs.mkdirSync(root+'/turns');fs.mkdirSync(root+'/pages')
 const save=(f,d)=>fs.writeFileSync(root+'/'+f,JSON.stringify(d))
 save('pages/0.json',{threads:rows});save('source.json',{sections,projects:[]})
 for(const id of ids)save('turns/'+id+'.json',{id,turn:'turn',time:end-1,q:'q',a:'a'})
 const {requestSync,status,listen,listening}=await import('./web-sync.mjs')
 const {act,snapshot}=await import('./store.mjs')
 const worker=eval(fs.readFileSync('web-worker.js','utf8'))
 act({id:ids[0],action:'done'})
 act({id:ids[2],action:'keep'})
 let dispatched=0
 const job=requestSync(()=>dispatched++)
 assert.equal(requestSync(()=>dispatched++).id,job.id)
 assert.equal(dispatched,1)
 act({id:ids[1],action:'pin'})
 const latest={...rows[0],id:randomUUID(),createdAt:end+1,updatedAt:end+5}
 const response=structuredContent=>({structuredContent})
 const tools={
  exec_command:async({cmd})=>({exit_code:0,output:execSync(cmd,{encoding:'utf8'})}),
  mcp__codex_app__list_threads:async p=>response(p.mode?{threads:[latest,...rows]}:{sections}),
  mcp__codex_app__list_projects:async()=>response({projects:[]}),
  mcp__codex_app__read_thread:async p=>response({thread:{id:p.threadId,kind:'chatgpt',title:'test'},turns:[{id:'turn',startedAt:end+4,items:[{type:'userMessage',content:[{text:'hello'}]},{type:'agentMessage',text:'yes'}]}]}),
  mcp__codex_app__move_thread_to_sidebar_section:async p=>{
   assert.equal(p.threadId,ids[0]);assert.equal(p.sectionId,'b')
   sections[2].itemKeys.push('chatgpt:conversation:'+p.threadId);return response({})
  }
 }
 const result=await worker(tools,job.id)
 assert.equal(result.phase,'done')
 assert.equal(result.written,1)
 assert.equal(result.added,1)
 assert.equal(await worker(tools,job.id),'ignored')
 const s=snapshot()
 assert.equal(s.cards.find(c=>c.id===latest.id).a,'yes')
 assert.equal(s.cards.find(c=>c.id===ids[0]).state,'done')
 assert.equal(s.cards.find(c=>c.id===ids[1]).job.status,'queued')
 assert.equal(s.cards.find(c=>c.id===ids[2]).state,'kept')
 requestSync((id,fail)=>fail())
 assert.equal(status().phase,'failed')
 const {key}=listen('listen')
 assert(listening())
 assert(listen('listen').busy)
 const next=requestSync(()=>dispatched++)
 assert.equal(dispatched,1)
 assert.deepEqual(listen('tick',key),{id:next.id})
 assert.equal(listen('close','wrong').closed,true)
 assert(listening())
 listen('close',key)
 assert(!listening())
 save('web-sync.json',{...next,at:Date.now()-190000})
 assert.equal(await worker(tools,next.id),'ignored')
 save('backoff',Date.now()+5000)
 assert.throws(()=>requestSync(()=>{}),/限流/)
 fs.rmSync(root+'/backoff')
 const rate=requestSync(()=>{})
 let historyReads=0,writes=0
 const limited={...tools,
  mcp__codex_app__list_threads:async a=>{if(a.mode)historyReads++;return tools.mcp__codex_app__list_threads(a)},
  mcp__codex_app__move_thread_to_sidebar_section:async()=>{
   writes++
   return {isError:true,content:[{text:'Too many requests'}],_meta:{retryAfter:3900}}
  }}
 const stopped=await worker(limited,rate.id)
 assert.equal(stopped.phase,'partial')
 assert.equal(stopped.reason,'cooldown')
 assert.equal(stopped.unknown,1)
 assert.equal(stopped.written,0)
 assert.equal(historyReads,1)
 assert.equal(writes,1)
 assert(stopped.until>=Date.now()+3800000)
 assert.equal(await worker(limited,rate.id),'ignored')
 assert.throws(()=>requestSync(()=>{}),/限流/)
 assert.equal(writes,1)
 assert.equal(snapshot().cards.find(c=>c.id===ids[1]).job.status,'unknown')
 console.log('PASS web worker stops before refresh after uncertain write, respects Retry-After and ignores reused request')
 console.log('PASS click > verified write > new turn, single claim, cutoff, keep, failed dispatch, cooldown')
}finally{fs.rmSync(root,{recursive:true,force:true})}
