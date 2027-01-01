// Desktop-side entry point. Only the ticket is passed through the CLI.
// Never use the manual sync path or fetch new conversations here.
async (tools,id,{linger=15000}={})=>{
 if(typeof id!=='string'||!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id))throw Error('invalid action ticket')
 if(!Number.isSafeInteger(linger)||linger<0||linger>30000)throw Error('invalid idle interval')
 const fail=async()=>tools.exec_command({cmd:'node immediate.mjs failed '+id})
 try{
  if(!tools.mcp__codex_app__list_threads||!tools.mcp__codex_app__read_thread)throw Error('desktop required')
  const source=await tools.exec_command({cmd:'cat runner.js'})
  if(source.exit_code!==0)throw Error('runner missing')
  const stats=await eval(source.output)(tools,'sync',{once:true,direct:id,minutes:3,linger})
  if(stats.stop==='expired')return 'ignored'
  if(stats.stop)await fail()
  return stats
 }catch{
  await fail()
  return {stop:'interrupted'}
 }
}
