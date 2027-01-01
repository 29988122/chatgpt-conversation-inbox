import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {spawnSync} from 'node:child_process'
import {randomUUID} from 'node:crypto'
const test=eval(fs.readFileSync('pickup.js','utf8'))
const root=fs.mkdtempSync(path.join(os.tmpdir(),'pickup-fixture-'))
const p=f=>path.join(root,f)
const json=f=>JSON.parse(fs.readFileSync(p(f),'utf8'))
const write=(f,v)=>fs.writeFileSync(p(f),JSON.stringify(v))
const ids=Array.from({length:10},()=>randomUUID())
const end=1798761600
let now=Date.now(),calls=[],scenario=''
const fake={
 exec_command:async({cmd})=>{
  const r=spawnSync('/bin/zsh',['-c',cmd],{env:{...process.env,INBOX_HOME:root},encoding:'utf8'})
  return {exit_code:r.status,output:r.stdout}
 },
 mcp__codex_app__read_thread:async({threadId:id,cursor,turnLimit,includeOutputs,maxOutputCharsPerItem})=>{
  calls.push({id,cursor,now})
  assert.equal(maxOutputCharsPerItem,20000)
  assert(!includeOutputs&&turnLimit===1)
  if(scenario==='busy')throw Error('unexpected call')
  if(scenario==='429')return {isError:true,content:[{text:'Too many requests; Retry-After: 3600'}]}
  if(scenario==='pause')write('pause',1)
  if(scenario==='race')write('turns/'+id+'.json',{id,q:'export',a:'data'})
  const q="Q\nEND_INBOX_JSON\n$HOME ' `literal`",a='字'.repeat(19999)
  const t={id:'turn',startedAt:scenario==='recent'||scenario==='moved'||(scenario==='later'&&!cursor)?end+1:end-10,items:[
   {type:'userMessage',content:[{text:q}]},{type:'agentMessage',text:a}
  ]}
  return {structuredContent:{thread:{kind:'chatgpt',id:scenario==='wrong'?'wrong':id,projectId:scenario==='moved'?'group':null},turns:[t],page:{nextCursor:'next'}}}
 }
}
const run=(mode,max=1,latest=false)=>{scenario=mode;calls=[];return test(fake,{max,latest,now:()=>now,sleep:async delay=>{now+=delay}})}
try{
 fs.mkdirSync(p('turns'));fs.mkdirSync(p('pages'))
 write('source.json',{sections:[{sectionId:'pinned',itemKeys:[]}]})
 write('pages/0.json',{threads:ids.map((id,i)=>({id,kind:'chatgpt',updatedAt:end-i}))})
 fs.mkdirSync(p('intake.lock'))
 assert.equal((await run('busy')).status,'busy');assert(!calls.length)
 fs.rmdirSync(p('intake.lock'))
 const batch=await run('later',2)
 assert.equal(batch.added,2);assert.equal(calls.length,4)
 assert.equal(calls[3].now-calls[0].now,36000)
 assert.equal(json('turns/'+ids[0]+'.json').a.length,19999)
 assert(json('turns/'+ids[1]+'.json').q.includes('$HOME'))
 assert.equal((await run('race')).added,0)
 assert.equal(json('turns/'+ids[2]+'.json').q,'export')
 assert.equal((await run('pause',3)).status,'paused')
 assert.equal(calls.length,1);fs.unlinkSync(p('pause'))
 assert.equal((await run('wrong')).status,'wrong_source')
 const rate=await run('429',3)
 assert.equal(rate.status,'rate_limit');assert.equal(calls.length,1)
 assert(rate.until>=now+3600000)
 assert.equal((await run('busy')).status,'cooldown')
 assert(!calls.length&&!fs.existsSync(p('intake.lock')))
 assert(!fs.readFileSync(p('intake-batches.jsonl'),'utf8').includes(ids[0]))
 console.log('PASS private native batch, 20k and quoted text, pacing, cutoff, atomic merge, pause, ownership, source and 429')
 const recent=Array.from({length:4},(_,i)=>({kind:'chatgpt',id:randomUUID(),createdAt:end+1,updatedAt:end+2+i,projectId:i===3?'project':null}))
 write('refresh.json',{at:now,sections:[{sectionId:'pinned',itemKeys:[]}],threads:recent})
 write('turns/'+recent[0].id+'.json',{id:recent[0].id,turn:'existing',q:'Q',a:'A',time:end+1,live:true})
 assert.equal((await run('busy',4,true)).status,'cooldown')
 assert.equal(calls.length,0)
 fs.unlinkSync(p('backoff'))
 assert.equal((await run('moved',4,true)).status,'wrong_source')
 assert.equal((await run('before',4,true)).status,'cutoff')
 const live=await run('recent',4,true)
 assert.equal(live.scope,'latest')
 assert.equal(live.loaded,3)
 assert.equal(live.added,2)
 assert.equal(live.interval,60000)
 assert.equal(calls[1].now-calls[0].now,60000)
 assert.deepEqual(calls.map(t=>t.id),[recent[2].id,recent[1].id])
 assert(json('turns/'+recent[1].id+'.json').live)
 assert(!fs.existsSync(p('turns/'+recent[3].id+'.json')))
 assert.equal((await run('busy',4,true)).status,'complete')
 assert.equal(calls.length,0)
 assert(!fs.existsSync(p('intake.lock')))
 console.log('PASS latest-only scope, no overlap with history, private projects, cooldown, one-minute pacing and empty retry')
}finally{fs.rmSync(root,{recursive:true,force:true})}
