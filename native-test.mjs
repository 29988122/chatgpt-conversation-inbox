import assert from 'node:assert/strict'
import fs from 'node:fs'
const sync=eval(fs.readFileSync('native.js','utf8'))
const id='00000000-0000-0000-0000-000000000000'
for(const [action,value,expect] of [['done',''],['pin',''],['unpin',''],['project','p'],['unproject',''],['rename','新標題'],['reply','回答'],['open',''],['expand',''],['check',''],['rename','已過期','error'],['reply','失聯','unknown']]){
 let title='原標題',sectionId=action==='unpin'?'pinned':null,projectId=action==='unproject'?'p':null,turn='t',sent=0,claimed=false,ack
 const shell=async cmd=>{
  if(cmd.endsWith(' claim')&&!claimed){
   claimed=true
   return JSON.stringify({seq:2,id,action,value,section:'done',at:Date.now(),before:JSON.stringify({exportTime:action==='done'?100:null,state:sectionId?'later':'inbox',title:value==='已過期'?'舊標題':title,turn:['check','done'].includes(action)?'other':turn,project:projectId})})
  }
  if(cmd.includes(' ack '))ack=cmd.split(' ')[4]
  return ''
 }
 const call=async(k,p)=>{
  switch(k){
   case 'list_projects':return {projects:[{projectId:'p',projectKind:'chatgpt'}]}
   case 'list_threads':return {threads:[{id,projectId,kind:'chatgpt'}],sections:['done','pinned'].map(s=>({sectionId:s,name:s==='done'?'已看完2':'Pinned',itemKeys:s===sectionId?['chatgpt:conversation:'+id]:[]}))}
   case 'read_thread':assert.notEqual(action,'done');return {thread:{kind:'chatgpt',title,id},turns:[{id:turn,status:'completed',items:[{type:'userMessage',content:[{text:'回答'}]},{type:'agentMessage',text:'好的'}]}]}
   case 'move_thread_to_sidebar_section':sectionId=p.sectionId;break
   case 'move_thread_to_project':projectId=p.projectId;break
   case 'set_thread_title':title=p.title;break
   case 'send_message_to_thread':sent++;if(p.prompt==='失聯')throw Error('network');turn='reply';break
   case 'navigate_to_codex_page':break
   default:throw Error(k)
  }
 }
 const result=await sync({shell,call,sleep:async()=>{},once:true})
 assert.equal(ack,expect||'ok',action)
 assert.equal(result[ack],1);assert(sent<=1)
}
console.log('PASS native adapter with 12 simulated operations including stale state and lost acknowledgement')
for(const [action,turn,startedAt,expected] of [['rename','different',100,'error'],['pin','same',undefined,'error'],['rename','same',110,'error'],['check','new',120,'ok']]){
 let claimed=false,ack,reads=0
 const shell=async cmd=>{
  if(cmd.endsWith(' claim')&&!claimed){
   claimed=true
   return JSON.stringify({seq:1,id,action,value:'測試',before:JSON.stringify({turn:'same',exportTime:100,title:'同標題'})})
  }
  if(cmd.includes(' ack '))ack=cmd.split(' ')[4]
  return ''
 }
 const call=async k=>{
  assert.equal(k,'read_thread');reads++
  return {thread:{id,title:'同標題',kind:'chatgpt'},turns:[{id:turn,startedAt,status:'completed',items:[{type:'agentMessage',text:'OK'}]}]}
 }
 await sync({shell,call,sleep:async()=>{},once:true})
 assert.equal(ack,expected)
 assert.equal(reads,action==='check'?2:1)
}
console.log('PASS no mutation after export identity or time mismatch, new response can be checked')
