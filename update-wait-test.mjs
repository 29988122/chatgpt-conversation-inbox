// Exercise the real clock, subprocess boundary and cross-process queue mutex.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import {randomUUID} from 'node:crypto'
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {setTimeout as delay} from 'node:timers/promises'

const root=process.env.INBOX_HOME=fs.mkdtempSync(path.join(os.tmpdir(),'inbox-update-wait-'))
try{
 const {directFixture}=await import('./direct-fixture.mjs')
 const {rows,tools,calls,writes}=directFixture(4)
 const {requestUpdate}=await import('./updates.mjs')
 const {snapshot,act}=await import('./store.mjs')
 const {checkpoint,save}=await import('./update-state.mjs')
 const {submitDirect}=await import('./immediate.mjs')
 const {advanceUpdate}=await import('./update-control.mjs')
 const t=Date.now()/1000-10
 const newer={...rows[0],id:randomUUID(),title:'新的對話',createdAt:t-1,updatedAt:t}
 rows.unshift(newer)
 const id=rows[2].id
 act({action:'done',id:rows[3].id})
 const {listen}=await import('./web-sync.mjs')
 const {key}=listen('listen')
 requestUpdate()
 let batch=listen('tick',key).updates
 const run=eval(fs.readFileSync('runner.js','utf8'))
 const result=await run(tools,'updates',{id:batch})
 assert.equal(result.status,'complete')
 assert.equal(result.added,1)
 assert.deepEqual(calls,['list_threads','list_threads','read_thread'])
 assert.equal(snapshot().history[0].status,'queued')
 const before=snapshot().cards.find(c=>c.id===id)
 save({...checkpoint(),nextAt:0,todo:[{...newer,id:randomUUID()}]})
 requestUpdate()
 batch=listen('tick',key).updates
 const {owner}=advanceUpdate({id:batch,op:'begin'})
 assert(owner)
 const worker=spawn(process.execPath,['update-control.mjs'],{stdio:['pipe','pipe','inherit']})
 const done=once(worker,'exit')
 let out=''
 worker.stdout.on('data',chunk=>{out+=chunk})
 worker.stdin.end(JSON.stringify({op:'next',id:batch,owner}))
 await delay(400)
 assert.equal(worker.exitCode,null)
 const click=performance.now()
 const immediate=submitDirect({id,action:'pin',basis:before.basis,requestId:randomUUID()},()=>{})
 assert.equal(immediate.status,'queued')
 const [code]=await done
 assert.equal(code,0)
 assert.deepEqual(JSON.parse(out),{again:true})
 assert.equal(advanceUpdate({op:'next',id:batch,owner}).status,'foreground')
 const ms=Math.round(performance.now()-click)
 assert(ms<3000,'background sleep did not yield to foreground')
 assert.deepEqual(writes,[])
 assert(!fs.existsSync(path.join(root,'intake.lock')))
 console.log('PASS real worker CLI and foreground preemption during a one-minute wait', {ms})
}finally{fs.rmSync(root,{recursive:true,force:true})}
