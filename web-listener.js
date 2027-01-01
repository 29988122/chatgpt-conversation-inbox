// Run inside an explicitly activated desktop sync session. No cloud calls while idle.
async (tools,{minutes=15,sleep=ms=>new Promise(r=>setTimeout(r,ms)),now=Date.now}={})=>{
 if(!Number.isFinite(minutes)||minutes<=0||minutes>60)throw Error('invalid duration')
 const sh=async cmd=>{
  const r=await tools.exec_command({cmd})
  if(r.exit_code!==0)throw Error('desktop listener unavailable')
  return r.output.trim()
 }
 const worker=eval(await sh('cat web-worker.js'))
 const direct=eval(await sh('cat instant-worker.js'))
 const tick=async (op,key='')=>JSON.parse(await sh('node web-sync.mjs '+op+' '+key+(op==='tick'?' wait':'')))
 const {key}=await tick('listen')
 if(!key)return 'busy'
 const until=now()+minutes*60000
 let runs=0
 try{
  while(now()<until){
   const state=await tick('tick',key)
   if(state.closed)break
   if(state.direct){
    await direct(tools,state.direct,{linger:0})
    runs++
   }else if(state.id){
    const result=await worker(tools,state.id)
    if(result!=='ignored')runs++
   }else if(state.updates){
    const run=eval(await sh('cat runner.js'))
    await run(tools,'updates',{id:state.updates})
    runs++
   }
   await sleep(50)
  }
 }finally{await tick('close',key)}
 return {runs}
}
