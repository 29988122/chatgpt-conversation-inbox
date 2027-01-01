import assert from 'node:assert/strict'
import fs from 'node:fs'
const sync=eval(fs.readFileSync('native.js','utf8'))
const shell=async()=>{}
function mock(getJob,ack){
 let sent=false
 return ({op,send,...data})=>{
  if(op==='acquire')return {owner:'test'}
  if(op==='claim')return getJob()
  if(op==='guard'){
   if(send){assert(!sent);sent=true}
   return {ready:true}
  }
  if(op==='ack'){
   assert.equal(sent,['unknown','ok'].includes(data.status))
   ack(data.status)
   return {}
  }
  if(op!=='release')throw Error(op)
  return {released:true}
 }
}
const id='00000000-0000-0000-0000-000000000000'
for(const [action,value,expect] of [['done',''],['pin',''],['unpin',''],['project','p'],['unproject',''],['rename','新標題'],['reply','回答'],['open',''],['expand',''],['check',''],['rename','已過期','error'],['reply','失聯','unknown']]){
 let title='原標題',sectionId=action==='unpin'?'pinned':null,projectId=action==='unproject'?'p':null,turn='t',sent=0,claimed=false,ack
 const control=mock(()=>{
  if(!claimed){
   claimed=true
   return {known:true,present:true,seq:2,id,action,value,section:'done',at:Date.now(),undo:action==='unproject'?1:null,before:JSON.stringify({exportTime:action==='done'?100:null,state:projectId?'project':sectionId?'later':'inbox',title:value==='已過期'?'舊標題':title,turn:['check','done'].includes(action)?'other':turn,project:projectId})}
  }
 },status=>ack=status)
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
 const result=await sync({control,shell,call,sleep:async()=>{},once:true})
 assert.equal(ack,expect||'ok',action)
 assert.equal(result[ack],1);assert(sent<=1)
 if(action==='open')assert.equal(result.reads,0)
}
console.log('PASS native adapter with 12 simulated operations including stale state and lost acknowledgement')
for(const [action,turn,startedAt,expected] of [['rename','different',100,'error'],['pin','same',undefined,'error'],['rename','same',110,'error'],['check','new',120,'ok']]){
 let claimed=false,ack,reads=0
 const control=mock(()=>{
  if(!claimed){
   claimed=true
   return {known:true,present:true,seq:1,id,action,value:'測試',before:JSON.stringify({turn:'same',exportTime:100,title:'同標題'})}
  }
 },status=>ack=status)
 const call=async k=>{
  if(k==='list_threads')return {sections:[{sectionId:'pinned',itemKeys:[]}],threads:[{id,kind:'chatgpt'}]}
  assert.equal(k,'read_thread');reads++
  return {thread:{id,title:'同標題',kind:'chatgpt'},turns:[{id:turn,startedAt,status:'completed',items:[{type:'agentMessage',text:'OK'}]}]}
 }
 await sync({control,shell,call,sleep:async()=>{},once:true})
 assert.equal(ack,expected)
 assert.equal(reads,1)
}
console.log('PASS no mutation after export identity or time mismatch, new response can be checked')

// The saved cursor selects a page, never the actual target. A fresh native row
// is mandatory, and each find uses a private four-page budget.
for(const [at,expected] of [
 ['p25',['p25']],['p26',['p25','p26']],['p24',['p25','p24']],
 ['head',['p25','p26','head']],['missing',['p25','p26','head','p2']]
]){
 let claimed=false,receipt
 const pages=[]
 const control=mock(()=>{
  if(claimed)return
  claimed=true
  return {known:true,present:true,seq:1,id,action:'rename',value:'same',at:Date.now(),
   route:{cursor:'p25',previous:'p24',updatedAt:100},before:JSON.stringify({state:'inbox',title:'same',turn:'original'})}
 },status=>receipt=status)
 const call=async(k,p)=>{
  assert.equal(k,'list_threads')
  if(!p.mode)return {sections:[{sectionId:'pinned',itemKeys:[]}]}
  const name=p.cursor||'head'
  pages.push(name)
  return {threads:[{id:name===at?id:'other',title:'same',kind:'chatgpt',updatedAt:at==='p24'?90:120}],
   nextCursor:({p25:'p26',head:'p2',p2:'p3'})[name]}
 }
 const result=await sync({control,call,direct:'sample',sleep:async()=>{},once:true})
 assert.deepEqual(pages,expected)
 assert.equal(result.writes,0)
 assert.equal(receipt,at==='missing'?'error':'resolved')
 if(at==='missing')assert.equal(result.stop,'pagination')
}
console.log('PASS page 25 in one lookup, both drift directions, return to head and four-page ceiling')

for(const mode of ['lag','conflict','throttle','unchanged']){
 let claimed=false,writes=0,reads=0,receipt
 const control=mock(()=>{
  if(claimed)return
  claimed=true
  return {known:true,present:true,seq:1,id,action:'rename',value:'new',at:Date.now(),
   before:JSON.stringify({state:'inbox',title:'previous',turn:'original'})}
 },status=>receipt=status)
 const call=async k=>{
  if(k==='list_threads')return {sections:[{sectionId:'pinned',itemKeys:[]}],threads:[{id,title:'previous',kind:'chatgpt'}]}
  if(k==='set_thread_title'){writes++;return {ok:true}}
  assert.equal(k,'read_thread')
  if(writes)reads++
  if(reads&&mode==='throttle')throw Object.assign(Error('429'),{stop:'cooldown'})
  const title=reads&&mode==='conflict'?'other':reads===2&&mode==='lag'?'new':'previous'
  return {thread:{id,title,kind:'chatgpt'},turns:[{id:'original',status:'completed'}]}
 }
 const result=await sync({control,call,direct:'sample',sleep:async()=>{},once:true})
 assert.equal(writes,1)
 assert.equal(reads,['lag','unchanged'].includes(mode)?2:1)
 assert.equal(receipt,mode==='lag'?'ok':'unknown')
 if(mode==='throttle')assert.equal(result.stop,'cooldown')
}
console.log('PASS one delayed read only for exact prior state, no retry on conflict or throttle, never two writes')
