import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {randomUUID} from 'node:crypto'
import {execSync} from 'node:child_process'
const temp=fs.mkdtempSync(path.join(os.tmpdir(),'latest-fixture-'))
process.env.INBOX_HOME=temp
try{
 const {fixture}=await import('./fixture.mjs')
 const {read,root,end,catalog}=await import('./candidates.mjs')
 const {publish}=await import('./publish-latest.mjs')
 const {snapshot,act}=await import('./store.mjs')
 fixture()
 const fixed=catalog().rows.map(t=>t.id)
 assert.equal(snapshot().cards.length,14)
 const seq=act({id:'t0',action:'done'})
 const {writer}=await import('./writer.mjs')
 const {owner}=writer({op:'acquire'})
 writer({op:'claim',owner});writer({op:'guard',owner,seq,send:true})
 writer({op:'ack',owner,seq,status:'ok',note:'tested'});writer({op:'release',owner})
 act({id:'t1',action:'keep'})
 act({id:'t2',action:'draft',value:'本機草稿'})
 const ids=Array.from({length:5},()=>randomUUID())
 const [a,b,c,d,e]=ids,key=randomUUID()
 const now=Date.now()/1000
 const threads=ids.map((id,i)=>({id,title:'範例 '+i,updatedAt:now-i*300-5,createdAt:now-i*300-100,kind:'chatgpt',isWork:true,projectId:id===c?'abc':null}))
 const lock=path.join(root,'intake.lock')
 const stage=(f,v)=>fs.writeFileSync(path.join(lock,f),JSON.stringify(v))
 const stagePage=()=>{
  fs.mkdirSync(lock)
  fs.writeFileSync(path.join(lock,'latest'),key)
  const {projects,sections}=read('source.json')
  sections.at(-1).itemKeys.push('t0',d)
  sections[0].itemKeys.push(e)
  stage('projects.json',projects)
  stage('sections.json',sections)
  stage('latest-0.json',{threads:[...threads,{id:'t0',createdAt:end-10,updatedAt:end,kind:'chatgpt'}],nextCursor:'more'})
  stage('requested.json',{ids:[a,b,e],until:now})
 }
 stagePage()
 const detail={id:a,turn:'q',time:now-10,finish:now-1,live:true,q:'新問題',a:'新回答',truncated:false}
 stage('turn-'+a+'.json',detail)
 assert.throws(()=>publish('bad',true))
 stage('requested.json',{ids:[a,b,c,d,e],until:now})
 assert.throws(()=>publish(key,true))
 stage('requested.json',{ids:[a,b,e],until:now})
 stage('turn-'+a+'.json',{...detail,time:end-1})
 assert.throws(()=>publish(key,true))
 assert(!fs.existsSync(path.join(root,'refresh.json')))
 stage('turn-'+a+'.json',detail)
 assert.deepEqual(publish(key),{scanned:5,pages:1,project:1,done:1,selected:3,work:3,added:1,reused:0,changed:0,protectedCount:0,missing:2,unanswered:0,cut:0})
 assert(!fs.existsSync(path.join(root,'turns',a+'.json')))
 publish(key,true)
 assert(!fs.existsSync(lock))
 const s=snapshot()
 assert.equal(s.stats.newCount,3)
 assert.equal(s.stats.candidates,fixed.length)
 assert.equal(s.stats.excluded,0)
 assert.equal(s.stats.outside,1)
 assert(s.stats.refreshAt>1000*end)
 assert.equal(s.cards.length,17)
 assert.equal(s.cards[0].state,'new')
 assert.equal(s.cards[0].id,a)
 assert.equal(s.cards[0].note,'')
 assert.equal(s.cards.find(v=>v.id===b).loaded,false)
 assert.equal(s.cards.find(v=>v.id===e).state,'later')
 assert(!s.cards.find(v=>[c,d].includes(v.id)))
 assert.equal(s.cards.find(v=>v.id==='t0').state,'done')
 assert.equal(s.cards.find(v=>v.id==='t1').state,'kept')
 assert.equal(s.cards.find(v=>v.id==='t2').draft,'本機草稿')
 assert.deepEqual(catalog().rows.filter(t=>!t.live).map(t=>t.id),fixed)
 act({action:'keep',id:a})
 assert.equal(snapshot().cards[0].state,'kept')
 act({action:'unkeep',id:a})
 assert.equal(snapshot().cards[0].state,'new')
 stagePage()
 assert.equal(publish(key,true).reused,1)
 assert.equal(snapshot().cards.filter(v=>v.id===a).length,1)
 console.log('PASS incremental history, immutable snapshot, keep/done/draft preservation, deduplication, pending and pin')
 const refresh=eval(fs.readFileSync('latest.js','utf8'))
 let calls=0,mode='ok'
 const shell=async cmd=>execSync(cmd,{encoding:'utf8',stdio:['pipe','pipe','pipe']}).trim()
 const call=async(k,p)=>{
  calls++
  if(mode==='limited')throw Error('429 Retry-After: 3600')
  if(k==='list_projects')return {projects:[{label:'測試',projectKind:'chatgpt',projectId:'abc'},{label:'本機',projectKind:'codex'}]}
  assert.equal(k,'list_threads')
  if(!p.mode)return {sections:read('refresh.json').sections.map(s=>({...s,itemKeys:s.itemKeys.map(id=>'chatgpt:conversation:'+id)}))}
  assert.equal(p.archived,false)
  assert.equal(p.source,'chatgpt')
  if(mode==='bad')return {threads:threads.slice().reverse()}
  if(!p.cursor)return {threads:threads.slice(0,3),nextCursor:'next'}
  return {threads:[...threads.slice(3),{id:randomUUID(),updatedAt:end-1,createdAt:end-200,kind:'chatgpt'}],nextCursor:'older'}
 }
 const pull=()=>refresh({shell,call,sleep:async()=>{}})
 assert.equal((await pull()).status,'resume')
 assert.equal(calls,0)
 for(const id of [b,e])fs.writeFileSync(path.join(root,'turns',id+'.json'),JSON.stringify({...detail,id}))
 const result=await pull()
 assert.equal(result.status,'ready')
 assert.equal(result.pages,2)
 assert.equal(catalog().routes.get(e).cursor,'next')
 assert.equal(catalog().routes.has(a),false)
 assert.equal(catalog().routes.has(d),false)
 assert(!JSON.stringify(snapshot()).includes('routePages'))
 assert.equal(result.reused,3)
 assert.equal(result.missing,0)
 assert.equal(calls,4)
 assert.equal(read('refresh.json').projects.length,1)
 assert(!fs.existsSync(lock))
 // Only one changed row is eligible. An active draft must survive a newer cloud timestamp.
 act({id:b,action:'draft',value:'不要覆寫'})
 threads[0].updatedAt+=1
 threads[1].updatedAt+=1
 const updated=await pull()
 assert.equal(updated.changed,1)
 assert.equal(updated.protectedCount,1)
 assert.equal(updated.missing,1)
 const pickup=eval(fs.readFileSync('pickup.js','utf8'))
 let reads=0
 const tools={
  exec_command:async({cmd})=>({exit_code:0,output:await shell(cmd)}),
  mcp__codex_app__read_thread:async({threadId})=>{
   reads++
   assert.equal(threadId,a)
   return {structuredContent:{thread:{kind:'chatgpt',id:a},turns:[{
    id:'latest',startedAt:now-3,completedAt:now-2,status:'completed',
    items:[{type:'userMessage',content:[{text:'最新一題'}]},{type:'agentMessage',text:'最新回答'}]
   }]}}
  }
 }
 const latest=await pickup(tools,{latest:true,sleep:async()=>{}})
 assert.equal(latest.updated,1)
 assert.equal(latest.added,0)
 assert.equal(latest.missing,0)
 assert.equal(reads,1)
 assert.equal(read('turns/'+a+'.json').a,'最新回答')
 assert.equal(read('turns/'+b+'.json').a,'新回答')
 assert.equal(snapshot().cards.find(v=>v.id===b).draft,'不要覆寫')
 const backup=fs.readdirSync(path.join(root,'prior-live'))
 assert.equal(backup.length,1)
 assert.equal(read('prior-live/'+backup[0]).a,'新回答')
 assert.equal((await pickup(tools,{latest:true})).status,'complete')
 assert.equal(reads,1)
 assert.equal((await pull()).changed,0)
 console.log('PASS refresh changed post-cutoff turn once, preserves draft and old answer without duplicate reads')
 const before=read('refresh.json')
 mode='bad'
 await assert.rejects(pull(),/保留原清單/)
 assert.deepEqual(read('refresh.json'),before)
 assert(!fs.existsSync(lock))
 mode='limited'
 assert.equal((await pull()).status,'cooldown')
 assert(Number(fs.readFileSync(path.join(root,'backoff'),'utf8'))>Date.now()+3500000)
 const blockedCalls=calls
 assert.equal((await pull()).status,'cooldown')
 assert.equal(calls,blockedCalls)
 assert(!fs.existsSync(lock))
 console.log('PASS paged native refresh, excludes local projects, reuses cached turns, stops on incomplete list or 429')
}finally{fs.rmSync(temp,{recursive:true,force:true})}
