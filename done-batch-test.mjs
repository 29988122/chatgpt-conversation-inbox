import fs from 'node:fs'
import os from 'node:os'
import assert from 'node:assert/strict'
import {execSync} from 'node:child_process'
import {DatabaseSync} from 'node:sqlite'
import {randomUUID} from 'node:crypto'
const run=eval(fs.readFileSync('done-batch.js','utf8'))
const root=process.env.INBOX_HOME=fs.mkdtempSync(os.tmpdir()+'/done-test-')
try{
 const exec=cmd=>execSync(cmd,{encoding:'utf8'})
 exec('node fixture.mjs')
 const {end}=await import('./candidates.mjs')
 const {sync,act}=await import('./store.mjs')
 const rows=Array.from({length:8},(_,i)=>({id:randomUUID(),updatedAt:end-i,title:'title',kind:'chatgpt'}))
 fs.writeFileSync(root+'/pages/0.json',JSON.stringify({threads:rows}))
 sync()
 const db=new DatabaseSync(root+'/inbox.sqlite')
 for(const [i,row] of rows.entries())act({id:row.id,action:i===6?'pin':'done'})
 const keys=[],calls=[],delays=[]
 let mode='ok'
 const tools={
  exec_command:async({cmd})=>({output:exec(cmd),exit_code:0}),
  mcp__codex_app__list_threads:async a=>{
   if(a.mode)calls.push(a.cursor||'first')
   return {structuredContent:a.mode?{threads:a.cursor?rows.slice(2):rows.slice(0,2),nextCursor:a.cursor?null:'next'}:{sections:[{name:'已看完2',sectionId:'b',itemKeys:keys}]}}
  },
  mcp__codex_app__move_thread_to_sidebar_section:async a=>{
   if(mode==='limited')return {isError:true,content:[{text:'Too many requests'}],_meta:{retryAfter:3700}}
   if(mode==='ok')keys.push('chatgpt:conversation:'+a.threadId)
   return {structuredContent:{ok:true}}
  }
 }
 const batch=()=>run(tools,7,async ms=>delays.push(ms))
 rows[0].projectId='other'
 rows[1].title='updated'
 db.prepare("update cards set detail=? where id=?").run('{"turn":"new"}',rows[1].id)
 const result=await batch()
 assert.equal(result.resolved,1)
 assert.equal(result.writes,3)
 assert.equal(result.ok,3)
 assert.deepEqual(calls,['first','first','first','next','next'])
 assert.equal(delays.filter(ms=>ms===31000).length,3)
 assert.equal(db.prepare('select state from cards where id=?').get(rows[0].id).state,'project')
 assert(!keys.includes('chatgpt:conversation:'+rows[0].id))
 mode='limited'
 const hit=await batch()
 assert.equal(hit.status,'cooldown')
 assert.equal(hit.unknown,1)
 assert(hit.until>Date.now()+3600000)
 const cooling=await batch()
 assert.equal(cooling.stop,'cooldown')
 assert.equal(cooling.reads+cooling.writes,0)
 fs.rmSync(root+'/backoff')
 mode='unconfirmed'
 const unverified=await batch()
 assert.equal(unverified.writes,1)
 assert.equal(unverified.status,'unknown')
 assert.deepEqual(db.prepare('select status from jobs order by seq').all().map(j=>j.status),
  ['resolved','ok','ok','ok','unknown','unknown','queued','queued'])
 db.close()
 console.log('PASS bounded batch, original pacing, fresh cursor hints, safe project exclusion, shared throttle, no blind resend')
}finally{fs.rmSync(root,{recursive:true,force:true})}
