import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {execSync} from 'node:child_process'
import {randomUUID} from 'node:crypto'
const root=process.env.INBOX_HOME=fs.mkdtempSync(path.join(os.tmpdir(),'inbox-index-'))
try{
 const file=f=>path.join(root,f)
 const {read,start,end}=await import('./candidates.mjs')
 const run=eval(fs.readFileSync('runner.js','utf8'))
 const id=randomUUID(),calls=[]
 let mode='throttle'
 const wrap=structuredContent=>({structuredContent})
 const tools={
  exec_command:async({cmd})=>({exit_code:0,output:execSync(cmd,{encoding:'utf8'})}),
  mcp__codex_app__list_threads:async a=>{
   calls.push(a)
   if(mode==='throttle')throw Object.assign(Error('rate limit'),{status:429,headers:{'retry-after':3700}})
   if(!a.mode)return wrap({sections:[{sectionId:'pinned',itemKeys:[]},{sectionId:'a',name:'已看完',itemKeys:[]},{sectionId:'b',name:'已看完2',itemKeys:[]}]})
   const t={id:a.cursor?randomUUID():id,kind:'chatgpt',updatedAt:a.cursor?start-1:end-10}
   if(mode==='bad'&&a.cursor)t.kind='codex'
   return wrap({threads:[t],nextCursor:'older'+calls.length})
  },
  mcp__codex_app__list_projects:async()=>wrap({projects:[]}),
  mcp__codex_app__read_thread:async a=>{
   calls.push(a)
   if(mode==='read-throttle')throw Object.assign(Error('limit'),{status:429,retryAfter:4800})
   assert.equal(a.threadId,id)
   const turn={id:'turn',startedAt:a.cursor?end-10:end+10,items:[
    {type:'userMessage',content:[{text:'問題'}]},{type:'agentMessage',text:'429 是這篇的內容'}]}
   return wrap({thread:{id,kind:'chatgpt'},page:{nextCursor:a.cursor?null:'next'},turns:[turn]})
  }
 }
 const index=()=>run(tools,'index',{max:0,sleep:async()=>{}})
 const resume=()=>run(tools,'resume',{max:1,sleep:async()=>{}})
 const startTime=Date.now()
 assert.equal((await index()).status,'cooldown')
 assert(Number(fs.readFileSync(file('backoff')))>=startTime+3700000)
 assert.equal((await index()).status,'cooldown')
 assert.equal(calls.length,1)
 assert(!fs.existsSync(file('source.json')))
 assert(!fs.existsSync(file('intake.lock')))
 fs.rmSync(file('backoff'))
 mode='bad'
 await assert.rejects(index(),/來源/)
 assert(!fs.existsSync(file('source.json')))
 assert(!fs.existsSync(file('intake.lock')))
 mode='ok'
 const result=await index()
 assert.deepEqual(result,{status:'indexed',pages:2})
 assert.equal((await index()).status,'exists')
 assert.equal(read('pages/0.json').threads[0].id,id)
 assert(!fs.existsSync(file('pages/2.json')))
 assert(!fs.existsSync(file('turns/'+id+'.json')))
 console.log('PASS first index stops on 429 or bad source, publishes only complete history metadata, refuses replacement')
 mode='read-throttle'
 const throttle=await resume()
 assert.equal(throttle.status,'rate_limit')
 assert(throttle.until>=Date.now()+4700000)
 const n=calls.length
 assert.equal((await resume()).status,'cooldown')
 assert.equal(calls.length,n)
 fs.rmSync(file('backoff'))
 mode='ok'
 const resumed=await resume()
 assert.equal(resumed.added,1)
 assert.equal(resumed.requests,2)
 const d=read('turns/'+id+'.json')
 assert.equal(d.time,end-10)
 assert.equal(d.q,'問題')
 assert.equal(d.a,'429 是這篇的內容')
 assert.equal((await resume()).status,'complete')
 assert.equal(calls.length,n+2)
 console.log('PASS shared resume cooldown, cross-cutoff traversal, no retry or reread of a completed turn')
}finally{fs.rmSync(root,{recursive:true,force:true})}
