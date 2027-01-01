import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'
const src=fs.readFileSync('app.js','utf8')
const writes=[]
const context={setTimeout,submit:async(c,k)=>writes.push([c.id,k]),node:tag=>({tag}),verbs:{chrome:'在 Chrome 開啟'},toast:()=>{}}
const link=vm.runInNewContext(src.slice(src.indexOf('function conversationLink'),src.indexOf('function actionRow'))+';conversationLink',context)
const a=link({id:'abc'})
assert.equal(a.tag,'a')
assert.equal(a.href,'https://chatgpt.com/c/abc')
assert.equal(a.rel,'noopener noreferrer')
assert.equal(a.target,'_blank')
for(const [keys,expected] of [[{},true],[{metaKey:true},false],[{ctrlKey:true},false],[{metaKey:true,shiftKey:true},true]]){
 let blocked=false
 a.onclick({...keys,stopPropagation(){},preventDefault(){blocked=true}})
 assert.equal(blocked,expected)
}
assert(!src.includes('sendMessage('))
assert(!fs.readFileSync('server.mjs','utf8').includes('openChat'))
console.log('PASS native link, modifier activation, no automatic foreground launch')

const click={isTrusted:true,stopPropagation(){},preventDefault(){this.defaultPrevented=true}}
const eligible={id:'abc',loaded:true,state:'inbox'}
const cmd=link(eligible)
cmd.onclick({...click,metaKey:true})
cmd.onclick({...click,metaKey:true})
link({...eligible,id:'middle'}).onauxclick({...click,button:1})
link({...eligible,id:'control'}).onclick({...click,ctrlKey:true})
link({...eligible,id:'unloaded',loaded:false}).onclick({...click,metaKey:true})
for(const skip of [{state:'kept'},{state:'done'},{state:'project'},{job:{status:'queued'}}])
 link({...eligible,...skip}).onclick({...click,metaKey:true})
link(eligible).onclick({...click})
link(eligible).onauxclick({...click,button:2})
link(eligible).onclick({...click,metaKey:true,isTrusted:false})
const cancelled={...click,metaKey:true}
link(eligible).onclick(cancelled)
cancelled.preventDefault()
await new Promise(resolve=>setTimeout(resolve,15))
assert.deepEqual(writes,[['abc','done'],['middle','done'],['control','done'],['unloaded','done']])
console.log('PASS Chrome activation queues done once, ignores blocked clicks and protected states')
