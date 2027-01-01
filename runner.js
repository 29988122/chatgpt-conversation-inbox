// Load this expression inside functions.exec after reviewing the adapter in the active repository.
async (tools,mode='resume',opts={})=>{
 const sleep=opts.sleep|| (ms=>new Promise(r=>setTimeout(r,ms)))
 const shell=async cmd=>{
  const r=await tools.exec_command({cmd,max_output_tokens:80000})
  if(r.exit_code!==0)throw Error('Local command failed')
  return r.output.trim()
 }
 // Inspect only failed tool envelopes. A successful conversation can mention
 // "429", contain headers, or even include a quoted error as message text.
 function failed(raw){
  const text=typeof raw==='string'?raw:JSON.stringify(raw||{})
  if(/too many requests|rate.?limit|\b429\b/i.test(text)){
   const delay=Number(text.match(/retry[-_ ]?after(?:[-_ ]?seconds)?\D{0,9}(\d+)/i)?.[1]||0)
   const absolute=Date.parse(text.match(/retry[-_ ]?after.{0,10}?([A-Za-z]{3}, [^"]{18,30}GMT)/i)?.[1]||'')||0
   const until=Math.max(absolute,Date.now()+Math.max(1800,Number.isSafeInteger(delay*1000)?delay:0)*1000)
   return Object.assign(Error('429 Retry-After: '+Math.ceil((until-Date.now())/1000)),{stop:'cooldown',until})
  }
  const auth=/unauthorized|forbidden|sign.?in|login|\b40[13]\b/i.test(text)
  return Object.assign(Error(auth?'unauthorized':'desktop unavailable'),{stop:auth?'auth':'unavailable'})
 }
 const call=async(name,args)=>{
  let r
  try{r=await tools['mcp__codex_app__'+name](args)}catch(e){throw failed([e?.message,e?.status,e?.code,e?.retryAfter&&{retryAfter:e.retryAfter},e?.headers,e?.headers?.get?.('retry-after')&&{retryAfter:e.headers.get('retry-after')}])}
  let d=r?.structuredContent??r?.content?.[0]?.text
  try{d=JSON.parse(d)}catch{}
  if(!r||d==null||d===''||r.isError||r.error||d?.isError||d?.error||d?.success===false||d?.ok===false||
     [401,403,429].includes(Number(d?.status??r.status))||
     typeof d==='string'&&/rate.?limit|too many requests|\b429\b|unauthorized|forbidden/i.test(d)){
   throw failed([d,r?.error,r?.status,r?._meta,r?.content])
  }
  return d
 }
 if(mode==='updates'){
  const update=eval(await shell('cat auto-worker.js'))
  const read=(name,args)=>{
   if(!['list_threads','read_thread'].includes(name))throw Error('read-only update')
   return call(name,args)
  }
  return update({id:opts.id,shell,call:read,control:opts.control})
 }
 if(mode==='refresh'){
  const refresh=eval(await shell('cat latest.js'))
  const metadata=await refresh({call,shell,sleep})
  if(!['ready','resume'].includes(metadata.status)||metadata.missing===0)return metadata
  const fetchLatest=eval(await shell('cat pickup.js'))
  return {metadata,turns:await fetchLatest(tools,{...opts,latest:true})}
 }
 if(mode==='resume'){
  const pickup=eval(await shell('cat pickup.js'))
  return pickup(tools,{...opts,latest:false})
 }
 if(!['sync','index'].includes(mode))throw Error('unsupported operation')
 const adapter=eval(await shell(mode==='sync'?'cat native.js':'cat intake.js'))
 return adapter({call,shell,sleep,canCall:name=>typeof tools['mcp__codex_app__'+name]==='function',...opts,mode})
}
