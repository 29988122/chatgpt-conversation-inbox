// Load this expression inside functions.exec after reviewing the adapter in the active repository.
async (tools,mode='resume',opts={})=>{
 const sleep=ms=>new Promise(r=>setTimeout(r,ms))
 const shell=async cmd=>{
  const r=await tools.exec_command({cmd,max_output_tokens:20000})
  if(r.exit_code!==0)throw Error('Local command failed')
  return r.output.trim()
 }
 const call=async(name,args)=>{
  const r=await tools['mcp__codex_app__'+name](args)
  let d=r.structuredContent??r.content[0]?.text
  try{d=JSON.parse(d)}catch{}
  if(r.isError||d?.error||typeof d==='string'&&/rate.limit|too many requests|429/i.test(d))throw Error(typeof d==='string'?d.slice(0,150):JSON.stringify(d).slice(0,200))
  return d
 }
 const save=async(file,data)=>{
  if(!/^[a-z0-9/-]+\.json$/.test(file))throw Error('invalid path')
  await shell('umask 077; cd "$HOME/Library/Application Support/ChatInbox" && cat > '+file+'.tmp <<\'INBOX_EOF\'\n'+JSON.stringify(data)+'\nINBOX_EOF\nmv '+file+'.tmp '+file)
 }
 if(mode==='refresh'){
  const refresh=eval(await shell('cat latest.js'))
  const metadata=await refresh({call,shell,sleep})
  if(!['ready','resume'].includes(metadata.status)||metadata.missing===0)return metadata
  const fetchLatest=eval(await shell('cat pickup.js'))
  return {metadata,turns:await fetchLatest(tools,{...opts,latest:true})}
 }
 const adapter=eval(await shell(mode==='sync'?'cat native.js':'cat intake.js'))
 return adapter({call,shell,sleep,save,mode,...opts})
}
