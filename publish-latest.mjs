// Publish a native metadata page and any completed turns together. Never touch the frozen archive.
import fs from 'node:fs'
import path from 'node:path'
import {randomUUID} from 'node:crypto'
import {isDeepStrictEqual} from 'node:util'
import {catalog,root,start,end,read} from './candidates.mjs'
import {reconcileProjects} from './store.mjs'
import {mayUpdate,needsTurn,versionOf} from './live-cache.mjs'
process.umask(0o077)
const file=name=>path.join(root,name)
const stage=name=>file('intake.lock/'+name)
const staged=name=>JSON.parse(fs.readFileSync(stage(name),'utf8'))
const uuid=v=>typeof v==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(v)
const exists=f=>fs.existsSync(file(f))
const metaName=f=>/^(?:sections|projects|requested|latest-\d+)\.json$/.test(f)
function begin(initial=false){
 if(exists('pause'))return {status:'paused'}
 if(exists('intake.lock')||exists('bridge'))return {status:'busy'}
 const until=exists('backoff')?Number(fs.readFileSync(file('backoff'),'utf8')):0
 if(!Number.isFinite(until)||until>Date.now())return {status:'cooldown',until}
 if(initial){
  if(exists('source.json')||exists('offline'))return {status:'exists'}
 }else if(catalog().rows.some(t=>t.live&&needsTurn(t)))return {status:'resume'}
 const key=randomUUID()
 try{fs.mkdirSync(file('intake.lock'))}catch(e){if(e.code==='EEXIST')return {status:'busy'};throw e}
 if(exists('pause')||exists('bridge')){
  fs.rmdirSync(file('intake.lock'))
  return {status:exists('pause')?'paused':'busy'}
 }
 try{fs.writeFileSync(stage('latest'),key,{flag:'wx'})}
 catch(e){fs.rmdirSync(file('intake.lock'));throw e}
 return {key,start,end}
}
function metadata(op,{key,name,data,until,page}){
 if(!uuid(key)||fs.readFileSync(stage('latest'),'utf8')!==key)throw Error('非本次擷取鎖')
 if(op==='abort'){
  if(until){
   if(!Number.isSafeInteger(until)||until<0)throw Error('冷卻時間格式無效')
   const old=exists('backoff')?Number(fs.readFileSync(file('backoff'),'utf8')):0
   fs.writeFileSync(file('backoff'),String(Math.max(old,Date.now()+1800000,until)))
  }
  const names=fs.readdirSync(stage(''))
  if(names.some(n=>n!=='latest'&&!metaName(n)))throw Error('保留尚未發布的擷取檔')
  for(const n of names)if(metaName(n))fs.unlinkSync(stage(n))
  fs.unlinkSync(stage('latest'))
  fs.rmdirSync(file('intake.lock'))
  return {status:'stopped'}
 }
 if(exists('pause')||exists('bridge'))throw Error('無法暫存清單')
 if(op==='index-commit'){
  if(exists('source.json')||exists('offline')||!Number.isSafeInteger(page)||page<1)throw Error('拒絕覆寫既有索引')
  const projects=staged('projects.json'),sections=staged('sections.json')
  for(const dir of ['turns','pages'])fs.mkdirSync(file(dir),{recursive:true})
  for(let i=0;i<page;i++)fs.renameSync(stage('latest-'+i+'.json'),file('pages/'+i+'.json'))
  // The source marker is the last file published. A partial staging area
  // never becomes a usable inbox, and cannot replace an existing source.
  fs.writeFileSync(stage('requested.json'),JSON.stringify({sections,projects,page,at:Date.now()}),{flag:'wx'})
  fs.linkSync(stage('requested.json'),file('source.json'))
  metadata('abort',{key})
  return {status:'indexed',pages:page}
 }
 if(op!=='stage'||!metaName(name))throw Error('無法暫存清單')
 fs.writeFileSync(stage(name),JSON.stringify(data),{flag:'wx'})
 return {status:'ok'}
}

export function publish(key,commit=false){
 function guard(){
  if(!uuid(key)||fs.readFileSync(stage('latest'),'utf8')!==key)throw Error('本次擷取鎖不符')
  if(exists('pause')||exists('bridge'))throw Error('已有寫入中工作或擷取暫停')
 }
 guard()
 const {ids,until}=staged('requested.json')
 if(!Number.isFinite(until)||until<=end||until>Date.now()/1000+60)throw Error('截止時間錯誤')
 const sections=staged('sections.json'),projects=staged('projects.json')
 if(sections.length!==3||!sections.some(s=>s.sectionId==='pinned')||
    !['已看完','已看完2'].every(name=>sections.some(s=>s.name===name))||
    !sections.every(s=>Array.isArray(s.itemKeys))||!Array.isArray(projects))throw Error('分區或專案缺失')
 const done=new Set(sections.filter(s=>s.sectionId!=='pinned').flatMap(s=>s.itemKeys))
 const previous=catalog()
 const fixed=new Set(previous.rows.filter(t=>!t.live).map(t=>t.id))
 const known=new Map(previous.rows.filter(t=>t.live).map(t=>[t.id,t]))
 const baseline=previous.stats.refreshAt||0
 if(baseline>until*1000)throw Error('已經有較新的清單')
 const seen=new Map()
 let cursor=true,i=0,last=Infinity,previousCursor
 const routePages=[]
 const files=new Set(['latest','requested.json','projects.json','sections.json'])
 while(cursor&&last>end){
  const name='latest-'+i+'.json',page=staged(name)
  files.add(name);i++
  if(!Array.isArray(page.threads)||(!page.threads.length&&page.nextCursor))throw Error('來源清單不完整')
  if(typeof cursor==='string')routePages.push({cursor,previous:previousCursor,ids:page.threads.map(t=>t.id)})
  for(const t of page.threads){
   if(!Number.isFinite(t.updatedAt)||!Number.isFinite(t.createdAt)||t.updatedAt>last)throw Error('清單時間異常')
   last=t.updatedAt
   if(t.kind!=='chatgpt'||t.updatedAt<=end||t.updatedAt>until||t.archived||t.isArchived)continue
   if(!uuid(t.id)||seen.has(t.id))throw Error('來源 ID 重複或格式錯誤')
   seen.set(t.id,t)
  }
  previousCursor=typeof cursor==='string'?cursor:undefined
  cursor=page.nextCursor
 }
 const active=[...seen.values()].filter(t=>t.createdAt>end&&!fixed.has(t.id)&&!t.projectId&&!done.has(t.id))
 const eligible=active.map(t=>t.id)
 if(!Array.isArray(ids)||!isDeepStrictEqual([...ids].sort(),eligible.sort()))throw Error('本次選取與來源不符')
 const threads=[],ready=[]
 let reused=0,unanswered=0,cut=0,changed=0,protectedCount=0
 for(const t of active){
  const name='turn-'+t.id+'.json',dest=file('turns/'+t.id+'.json')
  const hasStage=fs.existsSync(stage(name)),hasCache=fs.existsSync(dest)
  const prior=known.get(t.id)
  const refresh=prior&&hasCache&&!hasStage&&(prior.updatedAt!==t.updatedAt||needsTurn(prior))
  const d=hasStage?staged(name):hasCache?read('turns/'+t.id+'.json'):null
  if(hasStage)files.add(name)
  if(d){
   if(d.id!==t.id||!d.turn||!d.live||!Number.isFinite(d.time)||d.time<=end||d.time>until||
      typeof d.q!=='string'||!d.q.trim()||typeof d.a!=='string')throw Error('新增問答與快照不符')
   if(hasCache){
    if(hasStage&&!isDeepStrictEqual(d,read('turns/'+t.id+'.json')))throw Error('既有對話已有新版本')
    reused++
   }else ready.push({name,dest})
   if(!d.a)unanswered++
   if(d.truncated)cut++
  }
  const {id,kind,title,createdAt,updatedAt,isWork,projectId}=t
  const meta={id,kind,title,createdAt,updatedAt,isWork,projectId}
  if(refresh){
   if(!mayUpdate(id)||t.updatedAt<prior.updatedAt){protectedCount++;threads.push(prior);continue}
   meta.refreshFrom=versionOf(id)
   changed++
   reused--
  }
  threads.push(meta)
 }
 const unexpected=fs.readdirSync(stage('')).some(name=>!files.has(name))
 if(unexpected)throw Error('存在尚未核對的暫存資料')
 const counts={scanned:seen.size,pages:i,project:[...seen.values()].filter(t=>t.projectId).length,
  done:[...seen.keys()].filter(id=>done.has(id)).length,selected:threads.length,work:threads.filter(t=>t.isWork).length,
  added:ready.length,reused,changed,protectedCount,missing:threads.length-ready.length-reused,unanswered,cut}
 if(!commit)return counts
 guard()
 for(const {name,dest} of ready)fs.linkSync(stage(name),dest)
 const output=stage('refresh.tmp')
 const activeSet=new Set(ids)
 for(const page of routePages)page.ids=page.ids.filter(id=>activeSet.has(id))
 fs.writeFileSync(output,JSON.stringify({version:2,at:Math.floor(until*1000),sections,projects,threads,routePages}),{flag:'wx'})
 guard()
 fs.renameSync(output,file('refresh.json'))
 const activeIds=new Set(catalog().rows.filter(t=>t.live).map(t=>t.id))
 if(!isDeepStrictEqual(activeIds,activeSet))throw Error('新增清單回讀失敗')
 counts.reconciled=reconcileProjects([...seen.values()],Math.floor(until*1000))
 for(const name of files)if(name!=='latest')fs.unlinkSync(stage(name))
 guard()
 fs.unlinkSync(stage('latest'))
 fs.rmdirSync(stage(''))
 return counts
}
if(process.argv[1]?.endsWith('/publish-latest.mjs')){
 const op=process.argv[2]
 if(op==='begin'||op==='index')console.log(JSON.stringify(begin(op==='index')))
 else{
  const input=fs.readFileSync(0,'utf8').trim()
  console.log(JSON.stringify(['stage','abort','index-commit'].includes(op)?metadata(op,JSON.parse(input)):publish(input,op==='commit')))
 }
}
