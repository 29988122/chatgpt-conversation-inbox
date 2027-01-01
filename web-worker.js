// Called in this project's Codex desktop thread, never from untrusted browser input.
async (tools,id)=>{
 if(!/^[a-f0-9-]{36}$/.test(id))throw Error('invalid sync ID')
 const shell=async cmd=>{
  const r=await tools.exec_command({cmd})
  if(r.exit_code!==0)throw Error('local sync operation failed')
  return r.output
 }
 const stage=async (op,data={})=>JSON.parse(await shell('node web-sync.mjs '+id+' '+op+" <<'SYNC_END'\n"+JSON.stringify(data)+'\nSYNC_END'))
 const job=await stage('begin')
 if(job.phase!=='writing')return 'ignored'
 try{
  if(!tools.mcp__codex_app__list_threads||!tools.mcp__codex_app__read_thread)throw Error('desktop required')
  const run=eval(await shell('cat runner.js'))
  const writes=await run(tools,'sync',{once:true,limit:job.limit})
  const summary={written:writes.ok,errors:writes.error+writes.unknown}
  if(writes.unknown)return stage('finish',{...summary,partial:true})
  await stage('fetching',summary)
  let total=0,changed=0,listed=false
  for(;;){
   const result=await run(tools,'refresh',{max:10,interval:60000})
   const meta=result.metadata||result,turns=result.turns
   if(meta.status==='ready')listed=true
   total+=turns?.added||0
   changed+=turns?.updated||0
   const info={...summary,added:total,updated:changed,missing:turns?.missing??meta.missing,reason:turns?.status||meta.status}
   if(!['ready','resume'].includes(meta.status)||turns&&!['ok','complete'].includes(turns.status))
    return stage('finish',{...info,partial:true})
   if(!turns?.missing&&listed)return stage('finish',{...info,partial:!!summary.errors})
   if(turns?.missing&&!turns.added&&!turns.updated)return stage('finish',{...info,partial:true})
   if((await stage('fetching',info)).phase!=='fetching')return 'ignored'
  }
 }catch{
  return stage('failed')
 }
}
