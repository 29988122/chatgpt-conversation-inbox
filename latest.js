// Codex native read-only list refresh. Stage only metadata needed by the local reader.
async ({call,shell,sleep})=>{
 const cli=async(op,value)=>JSON.parse(await shell('node publish-latest.mjs '+op+
  (value===undefined?'':" <<'INBOX_STAGE_EOF'\n"+(typeof value==='string'?value:JSON.stringify(value))+'\nINBOX_STAGE_EOF')))
 const session=await cli('begin')
 if(session.status)return session
 const {key,end}=session
 const stage=(name,data)=>cli('stage',{key,name,data})
 let published=false,until=0
 try{
  const recent=await call('list_threads',{limit:1})
  const sections=recent.sections.filter(s=>s.sectionId==='pinned'||['已看完','已看完2'].includes(s.name))
   .map(({sectionId,name,itemKeys})=>({sectionId,name,itemKeys:itemKeys.filter(x=>x.startsWith('chatgpt:conversation:')).map(x=>x.split(':').pop())}))
  if(recent.unavailableSources?.length||sections.length!==3)throw Error('section')
  await stage('sections.json',sections)
  const done=new Set(sections.filter(s=>s.sectionId!=='pinned').flatMap(s=>s.itemKeys))
  await sleep(2000)
  const projectList=await call('list_projects',{})
  if(projectList.unavailableSources?.length)throw Error('projects')
  const projects=projectList.projects.filter(p=>p.projectKind==='chatgpt').map(({label,projectId})=>({label,projectId}))
  await stage('projects.json',projects)
  const ids=[],cursors=new Set()
  let cursor,index=0,last=Infinity,observed
  do{
   await sleep(2000)
   const page=await call('list_threads',{source:'chatgpt',mode:'history',archived:false,limit:50,cursor})
   if(page.unavailableSources?.length||!Array.isArray(page.threads))throw Error('list')
   observed??=Date.now()/1000
   const threads=page.threads.map(t=>{
    const {id,kind,title,createdAt,updatedAt,isWork,projectId,archived,isArchived}=t
    if(kind!=='chatgpt'||!Number.isFinite(updatedAt)||updatedAt>last)throw Error('order')
    last=updatedAt
    if(!archived&&!isArchived&&!projectId&&!done.has(id)&&createdAt>end&&updatedAt>end&&updatedAt<=observed)ids.push(id)
    return {id,kind,title,createdAt,updatedAt,isWork,projectId,archived,isArchived}
   })
   cursor=page.nextCursor
   if(cursor&&(cursors.has(cursor)||!threads.length))throw Error('cursor')
   if(cursor)cursors.add(cursor)
   await stage('latest-'+index+'.json',{threads,nextCursor:cursor||null})
   index++
  }while(cursor&&last>end)
  await stage('requested.json',{ids,until:observed})
  const result=await cli('commit',key)
  published=true
  return {status:'ready',...result}
 }catch(e){
  if(/rate.?limit|too many requests|\b429\b/i.test(e.message)){
   const sec=Number(e.message.match(/retry[-_ ]?after(?:[-_ ]?seconds)?\D{0,8}(\d+)/i)?.[1]||0)
   const hint=Date.parse(e.message.match(/retry[-_ ]?after.{0,8}?([A-Za-z]{3}, [^"]{18,30}GMT)/i)?.[1]||'')||0
   until=Math.max(hint,e.until||0,Date.now()+1000*Math.max(1800,Number.isSafeInteger(sec*1000)?sec:0))
   return {status:'cooldown',until}
  }
  throw Error('新增清單無法核對，已保留原清單')
 }finally{
  if(!published)await cli('abort',{key,until})
 }
}
