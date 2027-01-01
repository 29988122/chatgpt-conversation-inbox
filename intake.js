// First-run, metadata-only index. All subsequent reads go through pickup.js
// or latest.js so there is only one historical turn reader and pacing policy.
async ({call,shell,sleep,mode})=>{
 if(mode!=='index')throw Error('use runner.js for resume')
 const cli=async(op,data)=>JSON.parse(await shell('node publish-latest.mjs '+op+
  (data===undefined?'':" <<'INBOX_INDEX'\n"+JSON.stringify(data)+'\nINBOX_INDEX')))
 const session=await cli('index')
 if(session.status)return session
 const {key,start}=session
 const stage=(name,data)=>cli('stage',{key,name,data})
 let until=0,complete=false
 try{
  const recent=await call('list_threads',{limit:1})
  const sections=recent.sections.filter(s=>s.sectionId==='pinned'||['已看完','已看完2'].includes(s.name))
   .map(({sectionId,name,itemKeys})=>({sectionId,name,itemKeys:itemKeys.filter(x=>x.startsWith('chatgpt:conversation:')).map(x=>x.split(':').pop())}))
  if(recent.unavailableSources?.length||!sections.some(s=>s.sectionId==='pinned')||
     !['已看完','已看完2'].every(name=>sections.some(s=>s.name===name))||sections.length!==3)throw Error('請先核對分區及登入狀態')
  await stage('sections.json',sections)
  await sleep(2000)
  const projects=await call('list_projects',{})
  if(projects.unavailableSources?.length)throw Error('專案清單不完整')
  await stage('projects.json',projects.projects.filter(x=>x.projectKind==='chatgpt').map(({label,projectId})=>({label,projectId})))
  const cursors=new Set()
  let cursor,page=0,last=Infinity
  do{
   await sleep(2000)
   const result=await call('list_threads',{source:'chatgpt',mode:'history',archived:false,limit:50,cursor})
   if(result.unavailableSources?.length||!Array.isArray(result.threads)||!result.threads.length&&result.nextCursor)throw Error('來源清單不完整')
   const threads=result.threads.map(({id,kind,title,createdAt,updatedAt,isWork,projectId,archived,isArchived})=>{
    if(!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id)||kind!=='chatgpt'||archived||isArchived||
      !Number.isFinite(updatedAt)||updatedAt>last)throw Error('清單來源或時間異常')
    last=updatedAt
    return {id,kind,title,createdAt,updatedAt,isWork,projectId}
   })
   cursor=result.nextCursor
   if(cursor&&cursors.has(cursor))throw Error('游標重複')
   cursors.add(cursor)
   await stage('latest-'+page+'.json',{threads,nextCursor:cursor||null})
   page++
  }while(cursor&&last>=start)
  const result=await cli('index-commit',{key,page})
  complete=true
  return result
 }catch(error){
  if(error.stop!=='cooldown')throw error
  until=error.until||Date.now()+1800000
  return {status:'cooldown',until}
 }finally{if(!complete)await cli('abort',{key,until})}
}
