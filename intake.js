// Run in Codex with the native desktop tools. Read-only cloud operations.
async ({call,shell,sleep,save,mode='resume',max=Infinity,interval=5000,batch=false})=>{
 const base='"$HOME/Library/Application Support/ChatInbox"'
 if(batch&&Number(await shell('cat '+base+'/backoff 2>/dev/null || true'))>Date.now())return 'cooldown'
 const {start,end}=JSON.parse(await shell('node candidates.mjs window'))
 const wait=async fn=>{
  for(let attempt=0;;attempt++){
   try{return await fn()}catch(e){
    if(/rate.limit|too many requests|429/i.test(e.message)){
     const sec=Number(e.message.match(/retry.after\D{0,8}(\d+)/i)?.[1]||0)
     await shell('echo '+(Date.now()+1000*Math.max(sec,batch?1800:300))+' > '+base+'/backoff')
     if(batch)throw Error('rate limited; cooldown saved')
    }
    if(batch||attempt>=3||/unauthorized|forbidden|sign in|login|403|401/i.test(e.message))throw e
    const hint=Number(e.message.match(/retry.after\D{0,8}(\d+)/i)?.[1]||0)
    await sleep(Math.max(hint,(/rate.limit|too many requests|429/i.test(e.message)?300:30)*2**attempt)*1000)
    if(await shell('test ! -f '+base+'/pause || echo paused'))throw Error('paused')
   }
  }
 }
 if(mode==='index'||mode==='refresh'){
  const recent=await wait(()=>call('list_threads',{limit:1}))
  const sections=recent.sections.filter(s=>s.sectionId==='pinned'||['已看完','已看完2'].includes(s.name)).map(s=>({...s,itemKeys:s.itemKeys.filter(x=>x.startsWith('chatgpt:conversation:')).map(x=>x.split(':').pop())}))
  if(sections.length!==3||recent.unavailableSources?.length)throw Error('請先核對分區及登入狀態')
  const projects=(await wait(()=>call('list_projects',{}))).projects.filter(x=>x.projectKind==='chatgpt').map(({label,projectId})=>({label,projectId}))
  const folder=mode==='index'?'pages':'recent'
  if(mode==='index'&&await shell('test ! -f '+base+'/source.json || echo exists'))throw Error('已存在，請使用 refresh')
  await shell('umask 077; mkdir -p '+base+'/{turns,'+folder+'}')
  let cursor,page=0,last=Infinity,ordered=true
  do{
   const h=await wait(()=>call('list_threads',{source:'chatgpt',mode:'history',archived:false,limit:50,cursor}))
   if(!Array.isArray(h.threads)||h.nextCursor&&h.nextCursor===cursor)throw Error('游標異常')
   for(const t of h.threads){if(t.updatedAt>last)ordered=false;last=t.updatedAt}
   await save(folder+'/'+page+'.json',h);page++
   cursor=h.nextCursor
   if(ordered&&last<(mode==='index'?start:end))break
   await sleep(2000)
  }while(cursor)
  await save(mode==='index'?'source.json':'refresh.json',{sections,projects,page,at:Date.now()})
 }
 let count=0
 while(count<max){
  const ids=(await shell('node candidates.mjs list')).trim().split(/\s+/).filter(Boolean)
  if(!ids.length)break
  for(const id of ids){
   if(count>=max||await shell('test ! -f '+base+'/pause || echo paused'))return count
   if(!/^[a-f0-9-]{36}$/.test(id))throw Error('ID')
   if(await shell('test ! -f '+base+'/turns/'+id+'.json || echo loaded'))continue
   const live=(await shell('node candidates.mjs live '+id)).trim()==='yes'
   let cursor,data,t
   do{
    const began=Date.now()
    data=await wait(()=>call('read_thread',{threadId:id,cursor,turnLimit:1,includeOutputs:false,maxOutputCharsPerItem:6500}))
    if(data.thread.id!==id||data.thread.kind!=='chatgpt')throw Error('來源錯誤')
    t=data.turns[0];cursor=data.page.nextCursor
    await sleep(Math.max(10,interval-(Date.now()-began)))
   }while(!live&&cursor&&t?.startedAt>end)
   const items=t?.items||[],a=items.filter(i=>i.type==='agentMessage').at(-1),q=items.filter(i=>i.type==='userMessage').map(i=>i.content.map(x=>x.text??'〔附件〕').join('\n')).join('\n')
   await save('turns/'+id+'.json',{id,turn:t?.id,time:t?.startedAt,finish:t?.completedAt,status:t?.status,q,a:a?.text||'',truncated:!!a?.truncated||q.length>=6500,types:[...new Set(items.map(i=>i.type))],live})
   if(count===0||count%10===0)await shell('node bridge.mjs resumed')
   count++
  }
 }
 return count
}
