// Run inside an explicitly activated desktop sync session. No cloud calls while idle.
async (tools,{minutes=15,sleep=ms=>new Promise(r=>setTimeout(r,ms)),now=Date.now}={})=>{
 if(!Number.isFinite(minutes)||minutes<=0||minutes>60)throw Error('invalid duration')
 const sh=async cmd=>{
  const r=await tools.exec_command({cmd})
  if(r.exit_code!==0)throw Error('desktop listener unavailable')
  return r.output.trim()
 }
 const worker=eval(await sh('cat web-worker.js'))
 const tick=async (op,key='')=>JSON.parse(await sh('node web-sync.mjs '+op+' '+key))
 const {key}=await tick('listen')
 if(!key)return 'busy'
 const until=now()+minutes*60000
 let runs=0
 try{
  while(now()<until){
   const state=await tick('tick',key)
   if(state.closed)break
   if(state.id){
    const result=await worker(tools,state.id)
    if(result!=='ignored')runs++
   }
   await sleep(3000)
  }
 }finally{await tick('close',key)}
 return {runs}
}
