import {currentPage,placeCards,matchesContent,readState,readable,holdIncoming} from './reading.mjs'
const $=s=>document.querySelector(s),main=$('main'),dlg=$('dialog'),body=$('#body')
const token=$('meta[name=nonce]').content
const paths={
book:'M12 6C8 3 6 3 2 4v15c4-1 6-1 10 2 4-3 6-3 10-2V4c-4-1-6-1-10 2v15',
search:'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0Zm-2 5 6 6',
undo:'M9 5 3 11l6 6m-6-6h12q6 0 6 8',
out:'M14 3h7v7m0-7L10 14M9 5H4v15h15v-5',
expand:'M4 10V4h6m4 0h6v6M4 14v6h6m4 0h6v-6',
check:'m4 12 5 5L20 6'}
const icon=k=>'<svg viewBox="0 0 24 24"><path d="'+paths[k]+'"/></svg>'
document.querySelectorAll('i').forEach(i=>i.innerHTML=icon(i.dataset.i))
function glyph(name){
 const i=node('i');i.innerHTML=icon(name);return i
}
const labels={inbox:'待整理',queue:'待同步',done:'已處理'}
const verbs={chrome:'Chrome 開啟',done:'看完',pin:'釘選',unpin:'取消釘選',project:'移至專案',unproject:'移出專案',reply:'回覆',rename:'重新命名',open:'Codex 開啟',expand:'補取長文',check:'檢查回答'}
const statusText={queued:'排隊中',running:'執行中',unknown:'結果未確認',error:'未送出',resolved:'不需重複操作',ok:'已確認',cancelled:'已撤回',local:'本機'}
const inFlight=j=>j?.direct&&['queued','running'].includes(j.status)
const liveAction=()=>data?.cards.some(c=>inFlight(c.job))
function receipt(j){
 const verb=verbs[j.action]||'操作'
 if(inFlight(j))return verb+(j.status==='queued'?' · 等待 Codex 接手':' · 正在處理')
 if(j.status==='error'||j.status==='unknown')return verb+' · '+(j.note||statusText[j.status])
 return verb+' · '+(j.status==='ok'?'已確認':j.note||statusText[j.status])
}
const fields=['order','search','size']
let held=new Map(),touched=false,lastInput=0,updates
const opened=Date.now()
for(const name of ['pointerdown','keydown','input','wheel','touchstart'])document.addEventListener(name,()=>{
 touched=true
 lastInput=Date.now()
},{capture:true,passive:true})
let data,tab='inbox',slots=[],offset=0,focus=0,list=[],limit=9,selection=null,rev='',busy=false,timer,saveTimer
const date=t=>new Date((t+28800)*1000).toISOString().slice(0,16).replace('T',' ')
function node(tag,text,cls){const el=document.createElement(tag);if(cls)el.className=cls;if(text!=null)el.textContent=text;return el}
function button(txt,fn,cls){const b=node('button',txt,cls);b.onclick=e=>{e.stopPropagation();Promise.resolve(fn()).catch(err=>toast(err.message))};return b}
function toast(msg){let el=$('#toast');(dlg.open?dlg:document.body).append(el);el.hidden=false;el.textContent=msg;clearTimeout(timer);timer=setTimeout(()=>el.hidden=true,4200)}
function modal(title){$('.heading strong').textContent=title;body.replaceChildren();if(!dlg.open)dlg.showModal();dlg.scrollTop=0}
$('#close').onclick=()=>dlg.close()
async function request(url,payload){
 const r=await fetch(url,{signal:AbortSignal.timeout(15000),method:payload?'POST':'GET',headers:{'X-Inbox':token,'Content-Type':'application/json'},body:payload?JSON.stringify(payload):undefined})
 if(r.status===204)return
 if(r.status===403)throw Error('閱讀器已重新啟動，請重整頁面')
 const v=await r.json();if(!r.ok)throw Error(v.error);return v
}
// A lost HTTP acknowledgement must not create a second native effect.
const submitting=new Map()
async function post(action,id,value,undo,basis,confirmReply){
 const input={action,id,value,undo,basis}
 if(action==='reply'&&confirmReply===true)input.confirmReply=true
 if(data?.local||['prefs','pause','draft','cancel'].includes(action))return request('/action',input)
 if(submitting.has(id))throw Error('這篇正在提交，請稍候')
 const requestId=crypto.randomUUID()
 submitting.set(id,requestId)
 try{
  try{return await request('/action',{...input,requestId})}
  catch(e){
   if(!(e instanceof TypeError)&&!['SyntaxError','TimeoutError'].includes(e.name))throw e
   // This retries the loopback insert only. SQLite checks the same request ID
   // even if the original operation has already been confirmed.
   try{return await request('/action',{...input,requestId})}
   catch{throw Error('無法確認操作是否已排入。請先查看待同步和最近操作，勿重送')}
  }
 }finally{submitting.delete(id)}
}
function remember(){
 clearTimeout(saveTimer)
 saveTimer=setTimeout(()=>post('prefs',null,{tab,offset,...Object.fromEntries(fields.map(k=>[k,$('#'+k).value]))}).catch(e=>toast(e.message)),220)
}
async function refresh(force=false){
 if(busy){if(force)setTimeout(()=>refresh(true),300);return}
 busy=true
 try{
  const update=await request('/state?changes=2&rev='+rev)
  if(!update)return
  const res=readState(update,data)||readState(await request('/state'))
  if(!data){
   let v=res.prefs.view||{};tab=Object.hasOwn(labels,v.tab)&&!(res.local&&v.tab==='queue')?v.tab:'inbox';offset=v.tab===tab&&!v.kind&&!v.content&&!v.from&&!v.to?v.offset||0:0
   fields.forEach(k=>{if(v[k]!=null)$('#'+k).value=v[k]})
  }
  // Saving the current view must not replace controls or text the user is selecting.
  const redraw=force||!data||!!update.order||update.changes?.length!==0||update.base!==rev||
   data.online!==res.online||JSON.stringify(data.stats)!==JSON.stringify(res.stats)
  const finished=data&&res.history.filter(j=>j.direct&&!inFlight(j)&&j.status!=='cancelled'&&
   data.history.some(old=>old.seq===j.seq&&inFlight(old)))
  if(data&&!res.local&&!res.demo){
   const reading=touched||offset>0||selection||dlg.open||Date.now()-opened>=30000
   held=holdIncoming(held,data.cards,res.cards,new Set(slots.map(c=>c.id)),reading)
   if(!reading&&update.order)slots=[]
  }
  data=res;rev=res.rev
  if(data.local){$('#sync').hidden=true;$('#syncNote').hidden=true}
  if(redraw)render(!force&&held.size>0)
  if(finished?.length){
   const attention=finished.find(j=>j.status==='error'||j.status==='unknown')
   toast(receipt(attention||finished[0])+(finished.length>1?' · 本次 '+finished.length+' 筆詳見盤點':''))
  }
 }catch(e){toast(e.message)}finally{busy=false}
}
function group(c){
 if(c.job&&!inFlight(c.job))return 'queue'
 return ['done','project','kept'].includes(c.state)?'done':'inbox'
}
function matches(c){
 const q=$('#search').value.trim().toLowerCase()
 return !q||[c.title,c.question,c.a].some(x=>x?.toLowerCase().includes(q))
}
function reset(){held.clear();main.replaceChildren();slots=[];focus=offset=0;selection=null;render();remember()}
$('#incoming').onclick=()=>{tab='inbox';$('#search').value='';$('#order').value='desc';reset()}
function render(preserve=false){
 if(!data)return
 const counts={},pending=data.cards.filter(c=>!c.loaded).length
 for(const c of data.cards)counts[group(c)]=(counts[group(c)]||0)+1
 $('nav').replaceChildren(...Object.entries(labels).filter(([k])=>!data.local||k!=='queue').map(([key,label])=>{
  let b=button(label,()=>{tab=key;reset()},tab===key?'active':'')
  b.append(node('b',counts[key]||0));return b
 }))
 const progress=data.stats.intake+' · '+(data.cards.length-pending)+' / '+data.cards.length
 $('#report').textContent='盤點 ↗'
 $('#report').title=progress
 $('#incoming').hidden=!held.size
 $('#incoming').textContent='查看 '+held.size+' 篇更新 ↑'
 $('#incoming').title='回到最新對話，顯示本次新增與更新的內容'
 list=data.cards.map(c=>held.has(c.id)?held.get(c.id):c).filter(c=>c&&group(c)===tab&&matches(c))
 if(held.size)list.sort((a,b)=>b.time-a.time||a.id.localeCompare(b.id))
 if($('#order').value==='asc')list.reverse()
 const capacity=main.clientWidth>=1230?3:main.clientWidth>=820?2:1
 limit=Number($('#size').value)||capacity
 const pageState=currentPage(list,limit,offset)
 const previous=offset===pageState.offset?slots:[]
 offset=pageState.offset
 slots=placeCards(pageState.slots,previous)
 $('#prev').disabled=offset===0;$('#next').disabled=offset+limit>=list.length
 $('#range').textContent=(list.length?offset+1:0)+'–'+Math.min(offset+limit,list.length)+' / '+list.length
 $('#batch').textContent=selection?'選取 '+selection.size+' 篇 ▾':'選取'
 // A background arrival may change the counters, but it must not tear
 // down any unchanged article, text selection or focused action.
 if(preserve===true&&slots.length&&previous.length===slots.length&&slots.every((c,i)=>c===previous[i]))return
 main.classList.toggle('multi',slots.length>capacity)
 const cols=Math.min(slots.length,capacity,[6,9].includes(limit)?3:4)
 focus=Math.max(0,Math.min(focus,slots.length-1))
 const scroll=new Map([...main.querySelectorAll('article')].map(el=>[el.dataset.id,el.querySelector('.read').scrollTop]))
 const anchors=new Map()
 for(const lane of main.children){
  if(!lane.scrollTop)continue
  for(const el of lane.children){
   const top=el.offsetTop-lane.scrollTop
   if(top+el.offsetHeight>0&&top<lane.clientHeight)anchors.set(el.dataset.id,top)
  }
 }
 main.replaceChildren()
 if(cols){
  layout(cols,anchors)
  for(const el of main.querySelectorAll('article')){
   const read=el.querySelector('.read')
   if(slots.length<=capacity&&read.scrollHeight<=read.clientHeight){
    read.classList.add('fit')
    if(read.scrollHeight>read.clientHeight)read.classList.remove('fit')
   }
   read.scrollTop=scroll.get(el.dataset.id)||0
  }
 }
 $('#batch').hidden=tab!=='inbox'
 if(!slots.length){
  const empty=node('div','這裡目前沒有符合條件的對話','empty')
  if($('#search').value)empty.append(button('清除搜尋',()=>{$('#search').value='';reset()}))
  main.append(empty)
 }
}
function rich(text){
 const el=node('div',null,'answer')
 const inline=(parent,raw)=>{
  for(const p of raw.split(/(\*\*[^*]+\*\*|`[^`]+`)/g)){
   if(p.startsWith('**')&&p.endsWith('**'))parent.append(node('strong',p.slice(2,-2)))
   else if(p.startsWith('`')&&p.endsWith('`'))parent.append(node('code',p.slice(1,-1)))
   else parent.append(document.createTextNode(p.replace(/^#{1,6} /gm,'')))
  }
 }
 for(const [i,part] of text.split('```').entries()){
  if(i%2){el.append(node('pre',part));continue}
  let bullets=null
  const lines=readable(part).split('\n')
  for(let n=0;n<lines.length;n++){
   const line=lines[n]
   if(!/^[-*] /.test(line))bullets=null
   if(!line.trim())continue
   if(/^[-*] /.test(line)){
    if(!bullets){bullets=node('ul');el.append(bullets)}
    const li=node('li');inline(li,line.slice(2));bullets.append(li);continue
   }
   if(/^\d+\. /.test(line)){
    const ol=node('ol')
    for(;n<lines.length&&/^\d+\. /.test(lines[n]);n++){
     const li=node('li');li.value=parseInt(lines[n],10)
     inline(li,lines[n].replace(/^\d+\. /,''));ol.append(li)
    }
    el.append(ol);n--;continue
   }
   if(lines[n].trim().startsWith('|')&&/^\s*\|[ :|\-]+\|\s*$/.test(lines[n+1]||'')){
    const table=node('table')
    for(let head=true;n<lines.length&&lines[n].trim().startsWith('|');n++){
     const row=node('tr')
     for(const cell of lines[n].trim().replace(/^\||\|$/g,'').split('|')){
      const td=node(head?'th':'td');inline(td,cell.trim());row.append(td)
     }
     table.append(row)
     if(head){head=false;n++}
    }
    el.append(table);n--
   }else{
    const tag=/^#{1,6} /.test(line)?'h3':/^> /.test(line)?'blockquote':'p'
    const block=node(tag,null,/^\s+/.test(line)?'nested':'')
    inline(block,line.replace(/^> /,''));el.append(block)
   }
  }
 }
 return el
}
// Measure once at the actual column width, then place each next card at the
// highest free position. Each column has one scrollbar, even for long answers.
function layout(cols,anchors){
 const lanes=Array.from({length:cols},()=>node('div',null,'lane'))
 main.append(...lanes)
 const cards=slots.map(card)
 lanes[0].append(...cards)
 const heights=cards.map(el=>el.offsetHeight)
 const bottom=lanes.map(()=>0)
 cards.forEach((el,i)=>{
  const col=cards.length===cols?i:bottom.indexOf(Math.min(...bottom))
  el.dataset.index=i
  lanes[col].append(el)
  bottom[col]+=heights[i]+8
 })
 for(const lane of lanes){
  const anchor=[...lane.children].find(el=>anchors.has(el.dataset.id))
  if(anchor)lane.scrollTop=anchor.offsetTop-anchors.get(anchor.dataset.id)
 }
}
function select(i){
 focus=i
 for(const el of main.querySelectorAll('article'))el.classList.toggle('focus',Number(el.dataset.index)===i)
}
function conversationLink(c){
 const a=node('a',verbs.chrome,'chrome-link')
 a.href='https://chatgpt.com/c/'+encodeURIComponent(c.id)
 a.target='_blank';a.rel='noopener noreferrer'
 const markDone=!c.job&&['inbox','new','later','waiting'].includes(c.state)
 a.title='在 Chrome 按住 ⌘ 點擊或用滑鼠中鍵背景開啟'+(markDone?'，同時標為看完':'，維持目前分類')
 let submitted=false
 function opened(e){
  if(!markDone||submitted||!e.isTrusted||e.defaultPrevented)return
  submitted=true
  // Leave the link in place until Chrome has processed the native navigation.
  setTimeout(async()=>{
   if(!e.defaultPrevented)await submit(c,'done')
   submitted=false
  },0)
 }
 a.onauxclick=e=>{
  if(e.button===1&&!e.altKey)opened(e)
 }
 a.onmousedown=e=>{if(e.button===0)e.preventDefault()}
 a.onclick=e=>{
  e.stopPropagation()
  if((e.metaKey||e.ctrlKey)&&!e.shiftKey&&!e.altKey)return opened(e)
  e.preventDefault()
  toast('請在 Chrome 按住 ⌘ 點擊或用滑鼠中鍵，原分頁會留在前景。')
 }
 return a
}
function actionRow(c,container){
 let actions
 if(data.local)actions=tab==='inbox'?['done']:[]
 else if(c.job)actions=['chrome','open']
 else if(!c.loaded&&tab==='inbox')actions=['done','chrome','open']
 else if(tab==='done')actions=['chrome','open']
 else actions=['done','chrome',c.state==='later'?'unpin':'pin','project','rename','reply','open']
 if(!c.job&&c.waiting)actions.push('check')
 if(!data.local&&!c.job&&c.cut&&tab==='inbox')actions.push('expand')
 for(const key of actions){
  if(key==='chrome'){
   const link=conversationLink(c)
   if(data.demo){
    link.removeAttribute('href')
    link.onclick=e=>{e.preventDefault();if(!c.job&&tab==='inbox')submit(c,'done')}
    link.onauxclick=null
    link.title='範例僅模擬看完'
   }
   link.prepend(glyph('out'));container.append(link);continue
  }
  const b=button(verbs[key],()=>operate(c,key),key==='done'?'primary':'')
  if(key==='open')b.title='直接在桌面開啟原對話，不變更已讀狀態'
  if(key==='done')b.prepend(glyph('check'))
  container.append(b)
 }
}
function card(c,i){
 const el=node('article',null,focus===i?'focus':'');el.dataset.id=c.id
 const meta=node('div',null,'meta'),title=node('h2',c.title||'無標題'),copy=node('div',null,'copy read'),tools=node('div',null,'tools actions')
 if(selection){
  let box=node('input');box.type='checkbox';box.checked=selection.has(c.id);box.disabled=!!c.job
  box.onchange=()=>{if(box.checked)selection.add(c.id);else selection.delete(c.id);render()};meta.append(box)
 }
 const stamp=node('time',date(c.time).slice(5));stamp.title=date(c.time)
 meta.append(stamp)
 if(c.state==='later')meta.append(node('b','已釘選'))
 if(c.attachments)meta.append(node('span',c.attachmentOnly?'僅附件':'附件 × '+c.attachments,'attachment'))
 if(c.draft)meta.append(node('em','草稿'))
 if(c.cut)meta.append(node('em','節錄'))
 const zoom=button('專讀',()=>detail(c));zoom.prepend(glyph('expand'));meta.append(zoom)
 title.title=c.title;title.onclick=()=>detail(c)
 el.onpointerdown=()=>select(i)
 copy.onclick=()=>{if(!window.getSelection().toString())detail(c)}
 if(c.job?.note)copy.append(node('div','第 '+c.job.seq+' 筆 · '+c.job.note,'job-note'))
 if(c.waiting)copy.append(node('div','回覆已送出。下方仍顯示前一輪，可在 Codex 查看新回答。','job-note'))
 if(c.note)copy.append(node('div',c.loaded?c.note:'尚未下載內文，可直接開啟原對話。','warn'))
 if(c.question){const q=node('div',null,'question');q.append(node('b','我'),node('span',c.question));copy.append(q)}
 if(c.a)copy.append(rich(c.a))
 if(c.job){
  tools.append(node('span',inFlight(c.job)?receipt(c.job):verbs[c.job.action]+' · '+statusText[c.job.status]))
  if(['queued','error'].includes(c.job.status))tools.append(button(c.job.status==='error'?'移回待整理':'撤回',()=>submit(c,'cancel',String(c.job.seq))))
 }
 actionRow(c,tools)
 const head=node('div',null,'card-head cap');head.append(title,meta);if(meta.children.length>3)head.classList.add('extra')
 el.append(head,copy,tools);return el
}
async function submit(c,action,value='',undo,confirmReply){
 try{
  const result=await post(action,c.id,value,undo,c.basis,confirmReply);dlg.close();selection=null
  if(action==='cancel'||action==='undo'){
   tab='inbox';slots=[];offset=0
  }
  await refresh(true);remember()
  if(result.direct){
   const j=data.history.find(j=>j.seq===result.seq)||{action,...result}
   toast(receipt(j));syncStatus();return
  }
  toast(data.local?(action==='done'?'已在本機標為看完':'已復原'):action==='done'?'已標為看完，等待同步至「已看完2」':action==='cancel'?'已撤回':data.online?'已排入同步':'已存到本機待同步，尚未寫回 Codex')
 }catch(e){toast(e.message)}
}
function detail(c){
 modal(c.title)
 const row=node('div',null,'row')
 actionRow(c,row)
 const source=c.source==='verified-export'?'原生核對後補全':c.source==='export'?'官方匯出':'Codex 原生'
 const info=node('div',date(c.time)+'　'+(c.work?'Work':'Chat')+(c.loaded?'　'+source:'')+(c.attachments?'　附件 × '+c.attachments:''),'origin')
 body.append(row,info)
 if(c.job)body.append(node('p',c.job.note||'操作尚未完成，請至同步面板查看。','warn'))
 if(c.note||c.cut)body.append(node('p',!c.loaded?'尚未下載內文，可直接開啟原對話。':c.note||'這是原文節錄，可補取長文或開啟原對話。','warn'))
 if(c.question)body.append(node('div',c.question,'q'))
 if(!c.a)return
 const original=rich(c.a)
 body.append(original)
 if(!c.alternate)return
 let alt,showing=false
 const compare=button('查看官方匯出版',async()=>{
  compare.disabled=true
  try{
   if(!alt)alt=rich((await request('/alternate?id='+encodeURIComponent(c.id))).answer)
   if(!info.isConnected||!dlg.open)return
   if(showing)alt.replaceWith(original)
   else original.replaceWith(alt)
   showing=!showing
   compare.textContent=showing?'返回原生版':'查看官方匯出版'
   info.firstChild.textContent=date(c.time)+'　'+(c.work?'Work':'Chat')+'　'+(showing?'官方匯出':source)+(c.attachments?'　附件 × '+c.attachments:'')
  }finally{compare.disabled=false}
 })
 info.append(compare)
}
function operate(c,k){
 if(k==='open'){
  if(data.demo)return toast('範例模式不會開啟桌面對話')
  toast('正在開啟 Codex…')
  return post('open',c.id).then(()=>toast('已交給 Codex 開啟'))
 }
 if(held.get(c.id)===c&&['reply','rename','project','pin','unpin'].includes(k)){
  const fresh=data.cards.find(x=>x.id===c.id)
  if(!fresh)return toast('這篇已離開清單，請重新整理')
  c=fresh
  if(k==='pin'||k==='unpin'){
   detail(c)
   return toast('這篇剛更新，請確認新內容後再點一次')
  }
 }
 if(k==='project')return projects([c])
 if(k!=='reply'&&k!=='rename')return submit(c,k)
 modal(verbs[k]+' · '+c.title)
 const reply=k==='reply',input=node(reply?'textarea':'input')
 if(reply){
  if(c.question)body.append(node('div',c.question,'q'))
  if(c.a)body.append(rich(c.a))
  input.maxLength=20000;input.value=c.draft;input.placeholder='回覆原對話，草稿只存在本機'
  let saving=Promise.resolve(),saved=c.draft,conflict
  input.oninput=()=>{
   const value=input.value
   saving=saving.then(async()=>{
    if(conflict)return
    await request('/action',{action:'draft',id:c.id,value,expectedDraft:saved})
    saved=c.draft=value
   }).catch(e=>{conflict=e;toast('草稿未存入。'+e.message)})
  }
  input.flush=async()=>{await saving;if(conflict)throw conflict}
 }else input.value=c.title
 let send=button(reply?'送出至原對話':'儲存名稱',async()=>{
  const value=input.value
  if(!value.trim()||send.disabled)return
  send.disabled=true;input.disabled=true
  try{
   if(reply)await input.flush()
   await submit(c,k,value,undefined,reply)
  }finally{input.disabled=false;send.disabled=false}
 },'primary')
 body.append(input,send)
 if(reply&&data.demo){send.disabled=true;body.append(node('p','範例模式只儲存草稿。','warn'))}
 else if(!data.demo)body.append(node('p',reply?'按下送出就會回覆原對話，不需再按同步。未送出時會保留草稿。':'儲存後立即請 Codex 改名，不需再按同步。','origin'))
 input.focus();input.scrollIntoView({block:'center'})
}
function projects(cards){
 modal('移至雲端專案 · '+cards.length+' 篇')
 if(!data.projects.length)body.append(node('p','清單裡沒有可用的雲端專案。'))
 else if(!data.demo)body.append(node('p','選擇專案後就會立即移動，不需再按同步。','origin'))
 for(const p of data.projects)body.append(button(p.label,()=>cards.length===1?submit(cards[0],'project',p.projectId):batch(cards,'project',p.projectId)))
}
let batching=false
async function batch(cards,action,value=''){
 if(batching)return
 batching=true
 let n=0
 try{
  for(const b of body.querySelectorAll('button'))b.disabled=true
  for(const c of cards){await post(action,c.id,value,undefined,c.basis);n++}
  toast(data.local?'已在本機標為看完 '+n+' 篇':action==='project'&&!data.demo?'已請 Codex 處理 '+n+' 篇，確認結果請見盤點':'已排入 '+n+' 篇，請查看待同步')
 }catch(e){toast('已提交 '+n+' / '+cards.length+' 篇，已停止。'+e.message)}
 finally{batching=false;selection=null;dlg.close();document.body.append($('#toast'));await refresh(true);remember();syncStatus()}
}
$('#batch').onclick=()=>{
 if(!selection){selection=new Set();render();return}
 const cards=list.filter(c=>selection.has(c.id)&&!c.job)
 modal('已選 '+cards.length+' 篇')
 body.append(button('選取本頁',()=>{slots.filter(c=>!c.job).forEach(c=>selection.add(c.id));dlg.close();render()}),button('結束選取',()=>{selection=null;dlg.close();render()}))
 if(cards.length&&tab==='inbox'){
  body.append(button('全部標為看完',()=>batch(cards,'done')))
  if(!data.local&&cards.every(c=>c.loaded))body.append(button('全部移至專案',()=>projects(cards)))
 }
}
function page(d){offset=Math.max(0,offset+d*limit);slots=[];focus=0;main.replaceChildren();render();remember()}
$('#prev').onclick=()=>page(-1);$('#next').onclick=()=>page(1)
fields.forEach(k=>$('#'+k).oninput=reset)
let resizeFrame
window.onresize=()=>{cancelAnimationFrame(resizeFrame);resizeFrame=requestAnimationFrame(render)}
$('#undo').onclick=async()=>{
 let j=data.history.find(j=>j.status==='queued'||(j.status==='ok'&&!j.undo&&['done','pin','unpin','project','rename'].includes(j.action)&&!data.history.some(x=>(x.undo===j.seq&&x.status!=='cancelled')||(x.id===j.id&&x.seq>j.seq&&x.status==='resolved'))))
 if(!j)return toast('沒有可復原的操作')
 const c=data.cards.find(c=>c.id===j.id)
 if(!c)return toast('這篇已離開目前清單，請查看原對話')
 modal('復原 '+verbs[j.action]);body.append(node('p',c.title),button('確認復原',()=>j.status==='queued'?submit(c,'cancel',String(j.seq)):submit(c,'undo','',j.seq),'primary'))
}
function report(){
 if(data.local){modal('本機清單');body.append(node('p','共 '+data.cards.length+' 篇。看完與復原只影響本機資料。'));return}
 modal('同步與來源盤點')
 const s=data.stats
 const loaded=data.cards.filter(c=>c.loaded),waiting=data.cards.length-loaded.length
 const number=which=>loaded.filter(c=>matchesContent(c,which)).length
 for(const t of [
  '原始清單 '+date(s.start)+' 至 '+date(s.end)+'（臺北）。'+(s.refreshAt?'另已更新至 '+date(s.refreshAt/1000)+'，截止後新增 '+s.newCount+' 筆。':''),
  s.intake+(s.retryAt?'，最快於 '+date(s.retryAt/1000)+' 再試。':'。')+' 未下載的對話會先顯示標題。',
  '已掃描 '+s.pages+' 頁，共 '+s.count+' 筆，去重後 '+s.unique+' 筆。'+(s.complete?'已到來源末頁。':s.boundary?'已跨過年初一。':'來源尚未掃完。'),
  '原始期間內 '+s.period+' 筆。專案 '+s.project+'、已看完 '+s.done+'，其中 '+s.both+' 筆重疊。候選 '+s.candidates+'，最後一輪在區間前 '+s.outside+'。'+(s.excluded?'目前已另在分區整理 '+s.excluded+' 筆。':''),
  '清單內已取得 '+loaded.length+'，尚待取得 '+waiting+'。其中 Chat '+loaded.filter(c=>!c.work).length+'，Work '+loaded.filter(c=>c.work).length+'。',
  'Chat 和 Work 皆為 ChatGPT 雲端對話，依原生清單的 isWork 欄位區分。這裡不含本機 Codex 專案。',
  '沒有文字回答 '+number('unanswered')+'，僅附件提問 '+number('files')+'，仍有截斷 '+number('cut')+'。僅保留最後一輪，缺答時不挪用上一輪的回答。',
  s.variantError?'本機對照檔無法讀取。已保留目前版本，請重新核對匯出檔。':'有 '+number('compare')+' 筆同一輪的兩個版本可比對。展開後可切換原生與官方匯出版，文字差異可能來自引文、格式或內文。',
  '改名、回覆、移至專案和釘選會立即請 Codex 處理，可能使用 Codex 額度。「同步」用於看完、其他待同步操作與新對話。未送出或結果未確認的操作不會自動重送。'
 ])body.append(node('p',t))
 if(updates?.reason==='checkpoint')body.append(node('p','自動更新進度無法讀取，已停止背景擷取。請檢查本機進度檔。','warn'))
 else if(updates&&!data.demo){
  body.append(node('h3','自動更新新對話'))
  const last=updates.lastAt?'上次檢查 '+date(updates.lastAt/1000)+'。':'尚未完成首次檢查。'
  const reason={desktop:'尚未設定桌面連線。',failed:'桌面未接收。',expired:'桌面接手逾時。',auth:'請檢查登入與權限。',unavailable:'來源暫時無法使用。',invalid:'清單或分區未通過核對。',pagination:'分頁順序異常，已保留原清單。',no_progress:'無法核對來源對話。',cooldown:'已依限流要求暫停。'}[updates.reason]
  const plan=updates.disabled?'自動更新已關閉。':data.paused?'已暫停內容取得。':updates.active?'背景檢查中。':
   (reason||'')+(updates.reason==='desktop'?'':updates.nextAt>Date.now()?'最快 '+date(updates.nextAt/1000)+' 再檢查。':'回到清單後會檢查新對話。')
  const result=updates.added||updates.updated||updates.skipped?' 這批新增 '+updates.added+' 篇，更新 '+updates.updated+' 篇。'+(updates.skipped?' 略過 '+updates.skipped+' 篇不符條件或沒有可讀內容的對話。':''):''
  body.append(node('p',last+plan+result+(updates.pending?' 尚有 '+updates.pending+' 篇等候讀取。':'')),
   node('p','開啟或返回頁面時檢查，頁面可見時每 15 分鐘更新。只讀新對話和變更的最後一輪，不提交待同步項目。桌面接手可能使用 Codex 額度。'),
   button(updates.disabled?'啟用自動更新':'暫停自動更新',async()=>{
    updates=await request(updates.disabled?'/updates/enable':'/updates/disable',{})
    report()
   }))
 }
 if($('#syncNote').textContent&&$('#syncNote').title)body.append(node('p',$('#syncNote').title))
 if(syncPhase==='waiting'||syncPhase==='expired'||syncPhase==='failed'){
  body.append(node('p','如果桌面對話沒有自動接手，可複製指令貼到拾頁的 Codex 對話。接手後的 15 分鐘內，每次按同步都會直接處理。'))
  body.append(button('複製同步指令',async()=>{
   await navigator.clipboard.writeText('請依本專案 README 的「網頁同步」，啟動拾頁按鍵接收 15 分鐘，處理目前仍有效的請求。')
   toast('已複製，請貼至拾頁的 Codex 對話')
  }))
 }
 if(waiting)body.append(button(data.paused?'解除暫停':'暫停內容取得',async()=>{await post('pause',null,!data.paused);await refresh(true);report()}))
 body.append(node('h3','最近操作'))
 for(const j of data.history.slice(0,15))body.append(node('div','第 '+j.seq+' 筆 · '+verbs[j.action]+' · '+(statusText[j.status]||j.status)+'　'+(data.cards.find(c=>c.id===j.id)?.title||'')+(j.note?'　'+j.note:'')))
}
$('#report').onclick=report
$('#help').onclick=()=>{
 modal('拾頁 · 快捷操作')
 if(data.local){body.append(node('p','方向鍵切換，空白鍵專讀，Esc 返回。D 看完，⌘Z 復原。這份清單只存在本機。'));return}
 for(let t of ['方向鍵選取，空白鍵展開，Esc 返回。','D 看完　P 釘選或取消　M 移至專案　R 回覆　⌘Z 復原','請在 Chrome 的拾頁分頁上按住 ⌘ 點「在 Chrome 開啟」，或用滑鼠中鍵。開啟時會一併標為看完。一般單擊只提示操作方式，不會標記。','「Codex 開啟」直接跳到桌面原對話，不改拾頁分類。看完會在同步時移入「已看完2」，不會封存。','改名、釘選、移至專案和送出回覆會直接交給桌面處理，可能使用 Codex 額度。請保持 Codex 開啟並登入。草稿只存在本機，未確認時請先查看原對話。','內容採最後一輪原文，長文可捲動。點選標題或內文展開。'])body.append(node('p',t))
}
document.onkeydown=e=>{
 if(dlg.open||e.isComposing||/INPUT|TEXTAREA|SELECT/.test(e.target.tagName)||!data)return
 const c=slots[focus],k=e.key.toLowerCase()
 if(e.metaKey&&k==='z'){e.preventDefault();$('#undo').click();return}
 if(!c||e.metaKey||e.ctrlKey||e.altKey||e.repeat)return
 if(k.startsWith('arrow')){
  e.preventDefault()
  const el=main.querySelector('[data-index="'+focus+'"]'),lane=el.parentElement
  let target=k==='arrowup'?el.previousElementSibling:k==='arrowdown'?el.nextElementSibling:null
  if(k==='arrowright'||k==='arrowleft'){
   const side=k==='arrowright'?lane.nextElementSibling:lane.previousElementSibling
   const dist=x=>Math.abs(x.offsetTop-side.scrollTop-Math.max(0,el.offsetTop-lane.scrollTop))
   if(side)target=[...side.children].sort((a,b)=>dist(a)-dist(b))[0]
  }
  if(target){select(Number(target.dataset.index));target.scrollIntoView({block:'start'})}
  return
 }
 if(k===' '){e.preventDefault();detail(c);return}
 const action={d:'done',p:c.state==='later'?'unpin':'pin',m:'project',r:'reply'}[k]
 if(action&&(!data.local||k==='d')&&!c.job&&tab==='inbox'&&(c.loaded||k==='d')){e.preventDefault();operate(c,action)}
}
await refresh()
// The receipt loop only polls local revisions. Cloud checks use the
// independent, server-gated updates endpoint below.
let lastRead=Date.now()
function checkReceipts(){
 if(document.hidden||dlg.open||busy||!liveAction()&&window.getSelection()?.toString())return
 if(liveAction()||Date.now()-lastRead>=5000){lastRead=Date.now();refresh()}
}
setInterval(checkReceipts,750)
document.addEventListener('visibilitychange',checkReceipts)

const syncButton=$('#sync'),syncNote=$('#syncNote')
let syncPhase='',checking=false
let asking=false,askAfter=0
async function checkUpdates(){
 const now=Date.now()
 if(!updates||updates.disabled||updates.reason==='desktop'||data?.local||data?.demo||data?.paused||document.hidden||!navigator.onLine||
    asking||now<askAfter||now-lastInput<1500||dlg.open||selection||submitting.size||batching||liveAction()||
    ['waiting','writing','fetching'].includes(syncPhase)||data?.stats.syncRetryAt>now||
    !updates.active&&updates.nextAt>now)return
 asking=true
 askAfter=now+12000
 try{updates=await request('/updates',{})}
 catch{askAfter=Date.now()+60000}
 finally{asking=false}
}
function updateNote(u){
 if(u?.reason==='checkpoint')return '自動更新已暫停 · 查看盤點'
 if(!u||u.disabled)return ''
 if(u.reason==='desktop')return '自動更新未連線 · 查看盤點'
 if(u.active)return u.phase==='fetching'?'正在讀取新對話':'正在檢查新對話'
 if(u.phase==='failed'||u.phase==='expired')return '自動更新暫停 · 稍後再試'
 if(u.pending)return '待取得 '+u.pending+' 篇新對話'
 return u.lastAt?'已檢查新對話 · '+date(u.lastAt/1000).slice(5):''
}
async function syncStatus(start=false){
 if(data?.local||checking&&!start)return
 if(start&&syncButton.disabled)return
 checking=true
 if(start)syncButton.disabled=true
 try{
  const r=await request('/sync',start?{}:undefined)
  if(r.demo){syncButton.disabled=true;syncButton.textContent='範例模式';syncButton.title='不會寫入雲端';return}
  updates=r.updates
  const phases={idle:'',waiting:'等待 Codex 接手',writing:'正在寫回 Codex',fetching:'正在取得新對話',
   done:'同步完成',partial:'部分完成，請查看盤點',expired:r.interrupted?'同步中斷，請查看盤點':'Codex 未接手，請查看盤點',failed:'同步中斷，請查看盤點'}
  const active=['waiting','writing','fetching'].includes(r.phase)
  syncButton.disabled=active||r.direct
  syncButton.textContent=active?'同步中…':r.listening?'● 同步':'↻ 同步'
  const counts=['確認 '+(r.written||0),r.resolved&&'免重做 '+r.resolved,r.opened&&'開啟要求 '+r.opened,r.local&&'更新本機 '+r.local,
   r.added!=null&&'新增 '+r.added,r.updated!=null&&'更新 '+r.updated,r.remaining&&'未執行 '+r.remaining].filter(Boolean).join(' · ')
  const reason={auth:'請檢查登入與權限',paused:'已暫停',busy:'已有工作執行中',unknown:'操作結果不明，勿重送',
   unavailable:'來源暫時無法使用',pagination:'無法確認清單分頁',expired_reply:'回覆已逾時，未送出',ambiguous:'分區不一致',
   no_progress:'已暫停重複讀取',invalid_cooldown:'冷卻紀錄異常',cooldown:'限流暫停',rate_limit:'限流暫停'}[r.reason]
  const until=Math.max(data?.stats.syncRetryAt||0,r.until||0)
  const cooling=until>Date.now()
  if(cooling&&!active)syncButton.disabled=true
  const count=status=>data?.cards.filter(c=>c.job?.status===status).length||0
  const errors=count('error'),unknown=count('unknown')
  const review=(errors?' · 未送出 '+errors:'')+(unknown?' · 結果未確認 '+unknown:'')
  const last=['done','partial'].includes(r.phase)
  const settled=r.phase==='partial'&&r.review>0&&r.remaining===0&&r.missing===0&&['ready','ok','complete'].includes(r.reason)&&!errors&&!unknown
  const label=settled?'未完成項目已處理':r.manual&&r.phase==='waiting'&&!r.listening?'請在 Codex 接手 · 查看盤點':phases[r.phase]||''
  const summary=(last?'上次'+label+' · '+counts:label)+review
  const auto=!active&&!errors&&!unknown&&!r.direct&&!cooling&&(!syncPhase||syncPhase===r.phase)&&
   (r.phase==='idle'||r.phase==='done'||settled)&&updateNote(updates)
  const desc=auto||(cooling?'限流等待至 '+date(until/1000)+' · '+counts:
   r.direct?(liveAction()?'正在處理即時操作':'即時操作連線中')+review:([reason,summary].filter(Boolean).join(' · ')))
  syncNote.textContent=desc
  syncButton.title=r.direct?'即時操作連線結束後即可同步':'寫回看完與待同步操作，再取得新對話。草稿與上次失敗的操作不會送出。'
  syncNote.title=r.at?date(r.at/1000)+'　'+(auto?summary:desc):''
  syncNote.hidden=!desc
  if(syncPhase&&syncPhase!==r.phase&&!active){await refresh(true);toast(desc)}
  syncPhase=r.phase
  if(!start&&!active&&!r.direct&&!cooling)checkUpdates()
 }catch(e){syncButton.disabled=false;if(start)toast(e.message)}
 finally{checking=false}
}
syncButton.onclick=()=>syncStatus(true)
syncNote.onclick=report
await syncStatus()
setInterval(()=>{if(!document.hidden)syncStatus()},3000)
document.addEventListener('visibilitychange',()=>{if(!document.hidden)syncStatus()})
window.addEventListener('online',()=>syncStatus())
