// Nightly approval is bounded by both sequence number and action type. Use
// exactly the same lock, source checks, readback and cooldown as web sync.
async (tools,end,sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms)))=>{
 if(!Number.isSafeInteger(end)||end<1)throw Error('cutoff')
 const src=await tools.exec_command({cmd:'cat runner.js'})
 if(src.exit_code!==0)throw Error('runner unavailable')
 const stats=await eval(src.output)(tools,'sync',{once:true,limit:end,doneOnly:true,sleep})
 return {...stats,status:stats.stop||(stats.unknown?'unknown':stats.error?'partial':'ok')}
}
