// Desktop entry point for the updates mode of runner.js. Its only two
// native capabilities are list_threads and read_thread.
async ({id,shell,call,control})=>{
 const valid=v=>typeof v==='string'&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(v)
 if(!valid(id))throw Error('invalid request')
 let owner
 const step=async(op,data)=>{
  const input={id,owner,op,data}
  if(control)return control(input)
  const cmd="node update-control.mjs <<'INBOX_UPDATE'\n"+JSON.stringify(input)+"\nINBOX_UPDATE"
  return JSON.parse(await shell(cmd))
 }
 const start=await step('begin')
 if(!valid(start.owner))return start
 owner=start.owner
 try{
  for(;;){
   const task=await step('next')
   if(task.status)return task
   if(task.again)continue
   let payload
   if(task.read==='page'){
    const r=await call('list_threads',{source:'chatgpt',mode:'history',archived:false,limit:50,cursor:task.cursor})
    if(r.unavailableSources?.length||!Array.isArray(r.threads))throw Error('page')
    const threads=r.threads.map(({id,kind,createdAt,updatedAt,title,projectId,isWork,archived,isArchived})=>
     ({id,kind,createdAt,updatedAt,title,projectId,isWork,archived,isArchived}))
    payload={threads,nextCursor:r.nextCursor}
   }else if(task.read==='sections'){
    const r=await call('list_threads',{limit:1})
    if(r.unavailableSources?.length||!Array.isArray(r.sections))throw Error('sections')
    payload=r.sections.filter(s=>s.sectionId==='pinned'||['已看完','已看完2'].includes(s.name))
     .map(({sectionId,name,itemKeys})=>({sectionId,name,itemKeys:itemKeys.filter(k=>k.startsWith('chatgpt:conversation:')).map(k=>k.split(':').pop())}))
   }else if(task.read==='turn'&&valid(task.threadId)){
    const r=await call('read_thread',{threadId:task.threadId,turnLimit:1,includeOutputs:false,maxOutputCharsPerItem:20000})
    const t=r.turns?.[0],thread=r.thread
    if(r.unavailableSources?.length||thread?.id!==task.threadId||thread.kind!=='chatgpt'||!Array.isArray(r.turns))
     return step('stop',{reason:'no_progress'})
    const items=t?.items||[],a=items.filter(i=>i.type==='agentMessage').at(-1)
    const users=items.filter(i=>i.type==='userMessage')
    const q=users.flatMap(i=>i.content.map(x=>x.text??'〔附件〕')).join('\n')
    if(thread.projectId||thread.archived||thread.isArchived||!t?.id||!Number.isFinite(t.startedAt)||!q.trim())
     payload={id:task.threadId,skip:true}
    else payload={id:task.threadId,turn:t.id,time:t.startedAt,finish:t.completedAt,status:t.status,
     q:q.slice(0,20000),a:(a?.text||'').slice(0,20000),
     truncated:!!a?.truncated||users.some(i=>i.truncated)||q.length>=20000||(a?.text?.length||0)>=20000,
     types:[...new Set(items.map(i=>i.type))],live:true,source:'native'}
   }else throw Error('unknown step')
   const result=await step(task.read,payload)
   if(!result.ready)return result
  }
 }catch(error){
  return step('stop',{reason:error.stop||'unavailable',until:error.until})
 }
}
