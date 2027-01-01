// Codex functions.exec adapter. All arguments and tool responses are data.
// The caller supplies shell(), call() and sleep(). No browser session is required.
async ({shell,call,sleep,minutes=15,once=false,limit})=>{
 const cli=async args=>JSON.parse((await shell('node bridge.mjs '+args))||'null')
 const read=async(id,size=1)=>call('read_thread',{threadId:id,includeOutputs:false,turnLimit:1,maxOutputCharsPerItem:size})
 const recent=async()=> (await call('list_threads',{limit:1})).sections
 const section=(s,id)=>s.find(t=>t.sectionId!=='chats'&&t.itemKeys.includes('chatgpt:conversation:'+id))?.sectionId||null
 const find=async(id,projectId)=>{
  let cursor,seen=new Set()
  do{
   const page=await call('list_threads',{source:'chatgpt',mode:'history',archived:false,limit:50,...(projectId?{projectId}:{}),cursor})
   const t=page.threads.find(t=>t.id===id)
   if(t)return t
   if(!page.nextCursor||seen.has(page.nextCursor))return null
   cursor=page.nextCursor;seen.add(cursor)
   if(!projectId&&page.threads.at(-1)?.updatedAt<JSON.parse(await shell('node candidates.mjs window')).start)return null
   await sleep(1000)
  }while(true)
 }
 async function saveTurn(id,data,live){
  const t=data.turns[0],items=t?.items||[],a=items.filter(i=>i.type==='agentMessage').at(-1)
  const q=items.filter(i=>i.type==='userMessage').map(i=>i.content.map(x=>x.text||'〔附件〕').join('\n')).join('\n')
  if(!t||data.thread.id!==id||!a?.text)return false
  const payload={id,turn:t.id,time:t.startedAt,finish:t.completedAt,status:t.status,q,a:a.text,truncated:!!a.truncated||q.length>=20000,live}
  const encoded=encodeURIComponent(JSON.stringify(payload)).replaceAll("'","%27")
  for(let i=0;i<encoded.length;i+=20000)await shell("printf %s '"+encoded.slice(i,i+20000)+"' "+(i?'>>':'>')+' "$HOME/Library/Application Support/ChatInbox/'+id+'.part"')
  await shell('node bridge.mjs import '+id)
  return true
 }
 async function execute(j){
  const {id,action:k,value:v}=j
  if(!/^[a-f\d-]{36}$/.test(id))return 'error'
  const arg={threadId:id,source:'chatgpt'},b=JSON.parse(j.before)
  if(k!=='done'){
   const first=await read(id,100)
   if(first.thread.id!==id||first.thread.kind!=='chatgpt')return 'error'
   if(k==='open'){await call('navigate_to_codex_page',{threadId:id});return 'ok'}
   if(b.exportTime&&k!=='check'){
    const current=first.turns[0]
    if(!current||!Number.isFinite(current.startedAt)||Math.abs(current.startedAt-b.exportTime)>5)return 'error'
    if(b.turn&&b.turn!==current.id)return 'error'
    b.turn=current.id
   }
   if(k==='expand'){
    const detail=await read(id,20000)
    if(b.turn&&detail.turns[0]?.id!==b.turn)return 'error'
    return await saveTurn(id,detail,b.live)?'ok':'error'
   }
   if(k==='check'){
    const detail=await read(id,20000)
    if(detail.turns[0]?.id===b.turn||detail.turns[0]?.status!=='completed')return 'error'
    return await saveTurn(id,detail,true)?'ok':'error'
   }
   if(!b.turn||first.turns[0]?.id!==b.turn||first.thread.title!==b.title)return 'error'
  }
  const s=await recent()
  if(!s.some(t=>t.sectionId===j.section&&t.name==='已看完2'))return 'error'
  const current=section(s,id)
  if(k==='done'&&current===j.section)return 'ok'
  if(current!==(b.state==='later'?'pinned':b.state==='done'?j.section:null)&&b.state!=='project')return 'error'
  const row=await find(id,b.project)
  if(!row||(k==='done'&&row.kind!=='chatgpt')||(row.projectId||null)!==(b.project||null))return 'error'
  if(['done','pin','unpin'].includes(k)){
   const dest=k==='done'?j.section:k==='pin'?'pinned':null
   await call('move_thread_to_sidebar_section',{...arg,sectionId:dest})
   return section(await recent(),id)===dest?'ok':'unknown'
  }
  if(k==='project'||k==='unproject'){
   if(k==='project'&&!(await call('list_projects',{})).projects.some(p=>p.projectKind==='chatgpt'&&p.projectId===v))return 'error'
   const dest=k==='project'?v:null
   await call('move_thread_to_project',{...arg,projectId:dest})
   const after=await find(id,dest)
   if(!after||(after.projectId||null)!==dest)return 'unknown'
   if(!dest&&j.restorePin&&section(await recent(),id)!=='pinned'){
    await call('move_thread_to_sidebar_section',{...arg,sectionId:'pinned'})
    if(section(await recent(),id)!=='pinned')return 'unknown'
   }
   return 'ok'
  }
  if(k==='rename'){
   await call('set_thread_title',{...arg,title:v})
   return (await read(id)).thread.title===v?'ok':'unknown'
  }
  if(k==='reply'&&Date.now()-j.at<90000){
   await call('send_message_to_thread',{threadId:id,prompt:v})
   await sleep(2000)
   const t=(await read(id,20000)).turns[0]
   const text=t?.items.find(i=>i.type==='userMessage')?.content.map(x=>x.text).join('')
   return t?.id!==b.turn&&text===v?'ok':'unknown'
  }
  return 'error'
 }
 let stop=Date.now()+minutes*60000,counts={ok:0,error:0,unknown:0}
 try{
  do{
   const j=await cli(limit===undefined?'claim':'claim '+limit)
   if(!j){if(once)break;await sleep(2500);continue}
   let status='unknown'
   try{status=await execute(j)}catch{}
   const msg={error:'來源已變更、回答未完成或操作已過期，請核對原對話',unknown:'未能確認結果，請勿重送',ok:'已讀回'}[status]
   await cli("ack "+j.seq+" "+status+" '"+msg+"'")
   counts[status]++
   if(status==='unknown')break
   await sleep(1200)
  }while(Date.now()<stop)
 }finally{await cli('stop')}
 return counts
}
