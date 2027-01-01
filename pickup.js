// Evaluate only in an authenticated Codex functions.exec session. Cloud reads only.
async (tools,{max=10,latest=false,interval=latest?60000:12000,sleep=ms=>new Promise(r=>setTimeout(r,ms)),now=Date.now}={})=>{
 if(typeof latest!=='boolean')throw Error('invalid scope')
 if(!Number.isSafeInteger(max)||max<1||max>60||!Number.isSafeInteger(interval)||interval<10000)throw Error('invalid bounds')
 const valid=s=>/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(s)
 async function cli(args,data){
  // JSON.stringify escapes all CR/LF in the text. Never interpolate the content in shell syntax.
  const input=data?" <<'END_INBOX_JSON'\n"+JSON.stringify(data)+"\nEND_INBOX_JSON":''
  const r=await tools.exec_command({cmd:'node pickup-cache.mjs '+args+input,max_output_tokens:6000})
  if(r.exit_code!==0)throw Error('cache operation failed')
  return JSON.parse(r.output)
 }
 const b=await cli(latest?'take latest':'take')
 if(b.status)return b
 if(!valid(b.key))throw Error('lock mismatch')
 const started=now()
 const log={before:b.before,interval,requests:0,added:0,updated:0,status:'ok',restored:b.recovered?.restored||0}
 let next=Math.max(started,b.lastRead+interval)
 async function fetch(id,cursor){
  const delay=next-now()
  if(delay>0)await sleep(delay)
  const state=await cli('check '+b.key+' '+id)
  if(state!=='ready')return {stop:state}
  next=now()+interval
  log.requests++
  let result
  try{
   result=await tools.mcp__codex_app__read_thread({threadId:id,cursor,turnLimit:1,includeOutputs:false,maxOutputCharsPerItem:20000})
  }catch(e){
   result={isError:true,error:{message:String(e?.message),status:e?.status,code:e?.code,
    retryAfter:e?.retryAfter??e?.headers?.get?.('retry-after'),headers:e?.headers}}
  }
  if(!result)return {stop:'unavailable'}
  let d=result.structuredContent??result.content?.[0]?.text
  if(typeof d==='string'){try{d=JSON.parse(d)}catch{}}
  if(result.isError||result.error||d?.error||d?.success===false||d?.ok===false||!d?.thread){
   const msg=JSON.stringify([d,result.error,result.status,result._meta,result.content])
   if(/too many requests|rate.?limit|\b429\b/i.test(msg)){
    const sec=Number(msg.match(/retry[-_ ]?after(?:[-_ ]?seconds)?\D{0,8}(\d+)/i)?.[1]||0)
    const httpDate=Date.parse(msg.match(/retry[-_ ]?after.{0,8}?([A-Za-z]{3}, [^"]{18,30}GMT)/i)?.[1]||'')||0
    await cli('cooldown '+b.key+' '+Math.max(httpDate,Math.ceil(now()+(Number.isSafeInteger(sec*1000)?sec:0)*1000)))
    return {stop:'rate_limit'}
   }
   return {stop:/unauthorized|sign in|forbidden|\b40[13]\b/i.test(msg)?'auth':'unavailable'}
  }
  if(d.thread.id!==id||d.thread.kind!=='chatgpt'||d.thread.projectId||d.thread.archived||d.thread.isArchived||!Array.isArray(d.turns))return {stop:'wrong_source'}
  return {data:d}
 }
 try{
  outer: for(const id of b.ids.slice(0,max)){
   if(!valid(id))throw Error('bad candidate')
   const seen=new Set()
   let cursor
   while(true){
    const {data,stop}=await fetch(id,cursor)
    if(stop==='already')continue outer
    if(stop){log.status=stop;break outer}
    const t=data.turns[0]
    if(!t?.id||!Number.isFinite(t.startedAt)){log.status='no_turn';break outer}
    if(b.live&&t.startedAt<=b.end){log.status='cutoff';break outer}
    if(!b.live&&t.startedAt>b.end){
     cursor=data.page?.nextCursor
     if(!cursor||seen.has(cursor)||seen.size>=10){log.status='cutoff';break outer}
     seen.add(cursor);continue
    }
    const items=t.items||[],a=items.filter(i=>i.type==='agentMessage').at(-1)
    const users=items.filter(i=>i.type==='userMessage')
    const q=users.flatMap(i=>i.content.map(x=>x.text??'〔附件〕')).join('\n')
    if(!q.trim()){log.status='no_question';break outer}
    const d={id,turn:t.id,time:t.startedAt,finish:t.completedAt,status:t.status,
     q:q.slice(0,20000),a:(a?.text||'').slice(0,20000),
     truncated:!!a?.truncated||users.some(i=>i.truncated)||q.length>=20000||(a?.text?.length||0)>=20000,
     types:[...new Set(items.map(i=>i.type))],live:b.live,source:'native'}
    const saved=await cli('store '+b.key+' '+id,d)
    if(saved==='added')log.added++
    if(saved==='updated')log.updated++
    if(saved==='changed'){log.status='changed';break outer}
    break
   }
  }
  log.elapsed=now()-started
  return await cli('log '+b.key,log)
 }finally{await cli('release '+b.key)}
}
