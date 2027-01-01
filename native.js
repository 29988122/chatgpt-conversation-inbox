// Desktop-only effects. The caller supplies the native tool boundary; no
// conversation text, titles or native error payloads go into receipts.
async ({shell,call,sleep,minutes=15,once=false,limit,requestId,direct,linger=0,doneOnly=false,now=Date.now,control,canCall=()=>true})=>{
 if(!Number.isFinite(minutes)||minutes<=0||minutes>60)throw Error('invalid duration')
 const local=control|| (async input=>JSON.parse(await shell("node bridge.mjs writer <<'INBOX_WRITER'\n"+JSON.stringify(input)+'\nINBOX_WRITER')))
 const session=await local({op:'acquire',limit,requestId,direct,doneOnly,interactive:!once&&!doneOnly})
 const counts={ok:0,error:0,unknown:0,resolved:0,queued:0,opened:0,local:0,reads:0,pages:0,writes:0}
 if(session.stop)return {...counts,...session}
 const {owner,start}=session
 if(!owner)throw Error('missing writer')
 const step=(op,data={})=>local({op,owner,...data})
 const stopAt=now()+minutes*60000
 const hints=new Map()
 let seq,attempted,guardAt
 const result=(status,note,resolution)=>({status,note,resolution})
 const invalid=note=>result('error','未送出：'+note)
 const confirmed=note=>result('ok',note)
 const resolved=(note,reason)=>result('resolved',note,reason)
 const unconfirmed=()=>result('unknown','已嘗試執行，讀回未能確認。請查看原對話，勿重送')
 const interrupt=stop=>{throw Object.assign(Error(stop),{stop})}
 async function guard(send=false){
  const r=await step('guard',{seq,send})
  if(!r.ready)interrupt(r.stop||'busy')
  guardAt=now()
 }
 async function query(name,args){
  if(now()-guardAt>=15000)await guard()
  counts.reads++
  const d=await call(name,args)
  if(!d||typeof d!=='object'||d.unavailableSources?.length)interrupt('unavailable')
  return d
 }
 async function effect(name,args){
  // Persist the uncertain boundary before leaving the process. A second step
  // of a compound undo must keep the first step in the uncertain state.
  if(!canCall(name))interrupt('unavailable')
  await guard(!attempted)
  attempted=true
  counts.writes++
  const reply=await call(name,args)
  if(reply?.error||reply?.success===false||reply?.ok===false)interrupt('rejected')
 }
 const read=(id,size=1)=>query('read_thread',{threadId:id,includeOutputs:false,turnLimit:1,maxOutputCharsPerItem:size})
 // When the service acknowledges a write but serves the exact prior state,
 // allow one delayed read. Never repeat a mutation or retry an error.
 async function readBack(fetch,stillPrior){
  const first=await fetch()
  if(!direct||!stillPrior(first))return first
  await sleep(1800)
  await guard()
  return fetch()
 }
 async function sidebar(){
  const {sections}=await query('list_threads',{limit:1})
  if(!Array.isArray(sections)||!sections.length||sections.some(s=>!s.sectionId||!Array.isArray(s.itemKeys))||new Set(sections.map(s=>s.sectionId)).size!==sections.length)interrupt('unavailable')
  return sections
 }
 function section(sections,id){
  const memberships=sections.filter(s=>s.sectionId!=='chats'&&s.itemKeys.includes('chatgpt:conversation:'+id))
  if(memberships.length>1)interrupt('ambiguous')
  return memberships[0]?.sectionId||null
 }

 // A cursor is a routing hint only. Fetch a new page for every decision,
 // including readback. Never reuse another operation's project membership.
 async function find(id,projectId,route){
  const scope=projectId||''
  if(!hints.has(scope))hints.set(scope,new Map())
  const positions=hints.get(scope)
  const hint=positions.has(id)?positions.get(id):!projectId&&route?.cursor
  const pages=new Map()
  let budget=direct?4:102
  async function page(cursor){
   if(pages.has(cursor))return pages.get(cursor)
   if(--budget<0)interrupt('pagination')
   if(pages.size)await sleep(1200)
   counts.pages++
   const params={source:'chatgpt',mode:'history',archived:false,limit:50,...(projectId?{projectId}:{}),cursor}
   const data=await query('list_threads',params)
   if(!Array.isArray(data.threads)||(!data.threads.length&&data.nextCursor))interrupt('pagination')
   pages.set(cursor,data)
   for(const row of data.threads)if(row.kind==='chatgpt')positions.set(row.id,cursor)
   return data
  }
  if(hint){
   const cached=await page(hint)
   const match=cached.threads.find(t=>t.id===id)
   if(match)return match
   positions.delete(id)
   // History shifts when newer conversations are inserted. Check the
   // adjacent page first, then the head for recently changed chats.
   if(route&&hint===route.cursor){
    const older=route.updatedAt<=cached.threads.at(-1)?.updatedAt
    const neighbor=older?cached.nextCursor:route.previous
    if(neighbor&&!pages.has(neighbor)){
     const next=await page(neighbor)
     const row=next.threads.find(t=>t.id===id)
     if(row)return row
    }
   }
  }
  const seen=new Set()
  let cursor
  for(;;){
   if(seen.has(cursor))interrupt('pagination')
   seen.add(cursor)
   const data=await page(cursor)
   const row=data.threads.find(t=>t.id===id)
   if(row)return row
   if(!data.nextCursor||(!projectId&&data.threads.at(-1)?.updatedAt<start))return null
   cursor=data.nextCursor
  }
 }
 const active=(t,id)=>t?.kind==='chatgpt'&&t.id===id&&!t.archived&&!t.isArchived
 async function saveTurn(id,data,live){
  const t=data.turns[0],items=t?.items||[],a=items.filter(i=>i.type==='agentMessage').at(-1)
  const q=items.filter(i=>i.type==='userMessage').map(i=>i.content.map(x=>x.text||'〔附件〕').join('\n')).join('\n')
  if(!t||!active(data.thread,id)||!a?.text)return false
  const payload={id,turn:t.id,time:t.startedAt,finish:t.completedAt,status:t.status,q,a:a.text,truncated:!!a.truncated||q.length>=20000,live}
  const encoded=encodeURIComponent(JSON.stringify(payload)).replaceAll("'","%27")
  await guard(true)
  attempted=true
  for(let i=0;i<encoded.length;i+=20000)await shell("printf %s '"+encoded.slice(i,i+20000)+"' "+(i?'>>':'>')+' "$HOME/Library/Application Support/ChatInbox/'+id+'.part"')
  await shell('node bridge.mjs import '+id)
  return true
 }
 async function execute(j){
  const {id,action:k,value:v}=j
  if(!/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/.test(id)||!j.known)return invalid('無法辨識 ChatGPT 對話')
  const arg={threadId:id,source:'chatgpt'},b=JSON.parse(j.before)
  if(direct&&(now()-j.at>=90000||now()<j.at))return invalid('操作已逾時，請重新確認')
  if(k==='open'){
   await effect('navigate_to_codex_page',{threadId:id})
   return confirmed('已向 Codex 提出開啟要求')
  }
  if(k==='reply'&&(now()-j.at>=90000||now()<j.at))return invalid('回覆已逾時，請重新確認草稿')
  if(k==='expand'||k==='check'){
   if(!j.present)return invalid('對話已離開清單')
   const detail=await read(id,20000),turn=detail.turns?.[0]
   if(!active(detail.thread,id)||!turn?.id)return invalid('找不到最新問答')
   if(k==='check'){
    if(turn.id===b.turn||turn.status!=='completed')return invalid('尚無已完成的新回答')
   }else if((b.turn&&turn.id!==b.turn)||(b.exportTime&&(!Number.isFinite(turn.startedAt)||Math.abs(turn.startedAt-b.exportTime)>5))){
    return invalid('對話版本已變更，未覆蓋舊內容')
   }
   return await saveTurn(id,detail,k==='check'||b.live)?confirmed('已更新本機內容'):invalid('尚無文字回答')
  }
  const s=await sidebar(),current=section(s,id)
  if((k==='pin'||k==='unpin'&&b.state==='later')&&!s.some(t=>t.sectionId==='pinned'))return invalid('無法確認釘選區')
  if(k==='done'){
   if(!j.section||!s.some(t=>t.sectionId===j.section&&t.name==='已看完2'))return invalid('找不到原本的已看完2分區')
   if(s.some(t=>t.sectionId===current&&['已看完','已看完2'].includes(t.name)))return resolved('已在看完分區，未重複移動')
  }
  if(k==='pin'&&current==='pinned'&&!j.undo)return resolved('已釘選，未重複寫入')
  if(k==='unpin'&&!current&&!j.undo&&b.state==='later')return resolved('已取消釘選，未重複寫入')
  const expected=b.state==='later'?'pinned':b.state==='done'?j.section:null
  if(b.state==='done'&&!j.section)return invalid('原本的看完分區已不存在')
  if(b.state!=='project'&&current!==expected)return invalid('側欄分區或釘選狀態已變更')
  if(b.state==='project'&&current&&current!=='pinned')return invalid('已移至其他分區')
  if(k==='project'){
   const catalog=await query('list_projects',{})
   if(!catalog.projects?.some(p=>p.projectKind==='chatgpt'&&p.projectId===v))return invalid('目的專案已不存在或無法存取')
  }
  const row=await find(id,b.project,j.route)
  if(!active(row,id))return invalid('在可用的未封存對話中找不到這一篇')
  if(k==='done'&&row.projectId)return resolved('已在 ChatGPT 專案中，保留原分類，未移動','in_project')
  if(k==='project'&&row.projectId===v)return resolved('已在指定專案中，未重複移動')
  if((row.projectId||null)!==(b.project||null))return invalid('所屬專案已變更，保留現有分類')
  if(!j.present&&k!=='unproject')return invalid('對話已離開最新清單')
  if(k==='unproject'&&(!j.undo||!b.project||b.state!=='project'))return invalid('找不到原本移入專案的紀錄')
  if(k!=='done'){
   if(k==='rename'&&row.title===v)return resolved('目前已是指定名稱，未重複改名')
   const first=await read(id,100),turn=first.turns?.[0]
   if(!active(first.thread,id))return invalid('對話來源不符')
   if(first.thread.title!==b.title)return invalid('標題已變更，請先查看原對話')
   if(!turn?.id||(!b.turn&&!b.exportTime)||(b.turn&&turn.id!==b.turn))return invalid('最新一輪已變更，請先查看原對話')
   if(b.exportTime&&(!Number.isFinite(turn.startedAt)||Math.abs(turn.startedAt-b.exportTime)>5))return invalid('匯出時間與目前對話不符')
   if(k==='reply'&&turn.status!=='completed')return invalid('上一輪尚未完成，草稿未送出')
   b.turn=turn.id
  }
  if(['done','pin','unpin'].includes(k)){
   const dest=k==='done'?j.section:k==='pin'?'pinned':null
   await effect('move_thread_to_sidebar_section',{...arg,sectionId:dest})
   const after=await readBack(sidebar,ss=>ss.some(t=>t.sectionId===(dest||expected))&&section(ss,id)===current)
   if(dest&&!after.some(t=>t.sectionId===dest))return unconfirmed()
   if(!dest&&!after.some(t=>t.sectionId===expected))return unconfirmed()
   return section(after,id)===dest?confirmed('已讀回側欄分區'):unconfirmed()
  }
  if(k==='project'||k==='unproject'){
   const dest=k==='project'?v:null
   await effect('move_thread_to_project',{...arg,projectId:dest})
   const pageStart=counts.pages
   const after=await readBack(()=>find(id,dest,dest?undefined:j.route),t=>
    counts.pages-pageStart===1&&active(t,id)&&(t.projectId||null)===(b.project||null))
   if(!active(after,id)||(after.projectId||null)!==dest)return unconfirmed()
   if(!dest&&j.restorePin){
    const actual=section(await sidebar(),id)
    if(actual&&actual!=='pinned')return unconfirmed()
    if(!actual){
     await effect('move_thread_to_sidebar_section',{...arg,sectionId:'pinned'})
     if(section(await sidebar(),id)!=='pinned')return unconfirmed()
    }
   }
   return confirmed('已讀回專案歸屬')
  }
  if(k==='rename'){
   await effect('set_thread_title',{...arg,title:v})
   const after=await readBack(()=>read(id),t=>active(t.thread,id)&&t.thread.title===b.title)
   return active(after.thread,id)&&after.thread.title===v?confirmed('已讀回新標題'):unconfirmed()
  }
  if(k==='reply'){
   await effect('send_message_to_thread',{threadId:id,prompt:v})
   await sleep(2000)
   const detail=await readBack(()=>read(id,20000),d=>active(d.thread,id)&&d.turns?.[0]?.id===b.turn)
   const turn=detail.turns?.[0],message=turn?.items?.find(i=>i.type==='userMessage')
   const text=message?.content?.map(x=>x.text).join('')
   return active(detail.thread,id)&&turn?.id&&turn.id!==b.turn&&!message?.truncated&&text===v?
    confirmed('已讀回新一輪的回覆文字'):unconfirmed()
  }
  return invalid('不支援的操作')
 }

 function failure(error,k){
  const reason=error.stop||'unavailable'
  const label={cooldown:'服務限流',auth:'登入或權限失效',paused:'已暫停',busy:'其他工作執行中',
   pagination:'清單分頁無法確認',ambiguous:'對話同時出現在多個分區',expired_reply:'回覆已逾時',expired_action:'操作已逾時',
   changed_draft:'草稿已變更，請重新確認',unavailable:'Codex 或來源暫時無法使用'}[reason]||'操作中斷'
  counts.stop=reason
  if(reason==='cooldown')counts.until=error.until||now()+1800000
  if(attempted)return result('unknown',label+'，已嘗試執行但無法確認，請勿重送')
  if(direct||['open','reply'].includes(k)||['ambiguous','pagination'].includes(reason))return invalid(label)
  return result('queued',label+'，尚未送出，留待下次同步')
 }
 let released=false
 try{
  let processed=0,idleUntil=0
  while(now()<stopAt){
   const wait=direct?Math.max(0,Math.min(5000,idleUntil-now())):0
   const j=await step('claim',wait?{wait}:{})
   if(j?.stop){Object.assign(counts,j);break}
   if(!j&&direct){
    if(wait&&now()<idleUntil)continue
    const done=await step('release',{ifEmpty:true})
    if(done.more)continue
    released=true
    break
   }
   if(!j){if(once||doneOnly)break;await sleep(2500);continue}
   seq=j.seq;attempted=false;guardAt=now()
   let outcome
   try{outcome=await execute(j)}catch(error){outcome=failure(error,j.action)}
   const ack=await step('ack',{seq,...outcome,until:counts.until})
   if(ack.retryAt)counts.until=ack.retryAt
   counts[outcome.status]++
   if(outcome.status==='ok'&&j.action==='open')counts.opened++
   if(outcome.status==='ok'&&['expand','check'].includes(j.action))counts.local++
   processed++
   if(outcome.status==='unknown'||counts.stop||doneOnly&&processed>=4)break
   if(direct)idleUntil=now()+linger
   if(!direct||outcome.status==='ok')await sleep(doneOnly?31000:1200)
  }
 }finally{if(!released)await step('release')}
 return counts
}
