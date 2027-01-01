import fs from 'node:fs'
import assert from 'node:assert/strict'
const intake=eval(fs.readFileSync('intake.js','utf8'))
const id='00000000-0000-0000-0000-000000000000'
let times=0,delays=[],saved
const call=async(k,p)=>{
 assert.equal(k,'read_thread');assert.equal(p.threadId,id)
 if(times++===0)throw Error('rate limited 429, retry-after: 325')
 return {thread:{id,kind:'chatgpt'},page:{nextCursor:p.cursor?null:'next'},turns:[{startedAt:p.cursor?1798600000:1798700000,items:[{type:'userMessage',content:[{text:'問題'}]},{type:'agentMessage',text:'回答'}]}]}
}
const shell=async cmd=>cmd==='node candidates.mjs window'?JSON.stringify({start:1767225600,end:1798650000}):cmd==='node candidates.mjs list'&&!saved?id:''
const save=async(f,d)=>{assert.equal(f,'turns/'+id+'.json');saved=d}
assert.equal(await intake({call,shell,save,sleep:async ms=>delays.push(ms)}),1)
assert.equal(delays[0],325000)
assert.equal(times,3)
assert.equal(saved.time,1798600000)
assert.equal(saved.q,'問題');assert.equal(saved.a,'回答')
console.log('PASS rate limit, delayed retry, cutoff traversal, persisted turn')
let blocked=false
await assert.rejects(intake({batch:true,call:async()=>{throw Error('Too many requests')},shell:async cmd=>{
 if(cmd.startsWith('echo ')&&cmd.includes('/backoff'))blocked=true
 return cmd==='node candidates.mjs list'?id:shell(cmd)
},sleep:async()=>{throw Error('unexpected retry')}}),/cooldown saved/)
assert(blocked)
assert.equal(await intake({batch:true,shell:async()=>String(Date.now()+30000)}),'cooldown')
console.log('PASS native throttle stops batch and prevents early restart')
