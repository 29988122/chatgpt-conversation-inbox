// Evaluate in functions.exec. This adapter only moves explicitly queued done jobs.
async (tools,end,sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms)))=>{
 if(!Number.isSafeInteger(end)||end<1)throw Error('cutoff')
 const sh=async cmd=>{
  const r=await tools.exec_command({cmd})
  if(r.exit_code!==0)throw Error('local check failed')
  return r.output.trim()
 }
 const queue=async()=>JSON.parse(await sh('node done-queue.mjs list '+end))
 const {section,batch,left}=await queue()
 const result={ok:0,left,pages:0,reads:0,writes:0,status:'ok'}
 if(!left)return result
 const limited=r=>/too many requests|rate.limit|\b429\b/i.test(JSON.stringify(r.content))
 async function list(args){
  const r=await tools.mcp__codex_app__list_threads(args)
  if(r.isError)throw Error(limited(r)?'limited':'list')
  const d=r.structuredContent??JSON.parse(r.content[0].text)
  if(d.unavailableSources?.length)throw Error('offline')
  return d
 }
 async function sidebar(){
  result.reads++
  const s=(await list({limit:1})).sections
  if(!s.some(x=>x.sectionId===section&&x.name==='已看完2'))throw Error('section')
  return s
 }
 let sections=await sidebar(),cursor
 const rows=new Map()
 do{
  const page=await list({source:'chatgpt',mode:'history',archived:false,limit:50,cursor})
  result.pages++
  for(const row of page.threads)rows.set(row.id,row)
  if(batch.every(j=>rows.has(j.id))||!page.nextCursor)break
  if(cursor===page.nextCursor||result.pages>=40)throw Error('pagination')
  cursor=page.nextCursor
  await sleep(1200)
 }while(cursor)
 for(const j of batch){
  const t=rows.get(j.id)
  if(!/^[a-f0-9-]{36}$/.test(j.id)||!t||t.kind!=='chatgpt'||t.projectId)throw Error('changed')
 }
 for(const j of batch){
  if(result.ok){await sleep(31000);sections=await sidebar()}
  const key='chatgpt:conversation:'+j.id
  const found=()=>sections.find(s=>s.sectionId===section).itemKeys.includes(key)
  if(sections.some(s=>s.sectionId!=='chats'&&s.sectionId!==section&&s.itemKeys.includes(key)))throw Error('section changed')
  if(!JSON.parse(await sh('node done-queue.mjs take '+end+' '+j.seq+' '+j.id))){result.status='queue changed';break}
  let verified=found(),rate=false
  if(!verified){
   try{
    result.writes++
    const r=await tools.mcp__codex_app__move_thread_to_sidebar_section({threadId:j.id,source:'chatgpt',sectionId:section})
    rate=r.isError&&limited(r)
    sections=await sidebar()
    verified=found()
   }catch{rate=false}
  }
  await sh('node bridge.mjs ack '+j.seq+(verified?' ok 已讀回':rate?' unknown 限流拒絕':' unknown 待核對'))
  if(verified){result.ok++;result.left--}
  if(rate||!verified){result.status=rate?'limited':'unknown';break}
 }
 return result
}
