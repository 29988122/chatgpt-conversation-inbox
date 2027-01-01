// Merge only positive observations after the frozen snapshot. A page which
// happens not to contain a conversation is never evidence of its removal.
import fs from 'node:fs'
import {randomUUID} from 'node:crypto'
import {catalog,end,read} from './candidates.mjs'
import {isId} from './desktop.mjs'
import {needsTurn,mayUpdate,updateTurn,versionOf} from './live-cache.mjs'
import {exists,file,replace,fullAt,interval} from './update-state.mjs'

const cached=id=>'turns/'+id+'.json'
const index=()=>{
 const src=exists('refresh.json')?read('refresh.json'):read('source.json')
 const threads=Array.isArray(src.threads)?src.threads:catalog().rows.filter(t=>t.live)
 return {version:2,at:fullAt(),sections:src.sections,projects:src.projects,threads,routePages:src.routePages||[]}
}
function eligible(t){
 return isId(t.id)&&t.kind==='chatgpt'&&t.createdAt>end&&t.updatedAt>end&&!t.archived&&!t.isArchived&&!t.projectId
}
function needed(t,known){
 if(!eligible(t))return false
 if(!exists(cached(t.id)))return true
 const prior=known.get(t.id)
 if(prior&&!needsTurn({...prior,live:true})&&prior.updatedAt>=t.updatedAt)return false
 const d=read(cached(t.id))
 if(!d.live||d.id!==t.id)return false
 // Recovery after the content file was published but the index rename
 // was interrupted. The exact version can be indexed with no cloud read.
 if(d.listUpdatedAt===t.updatedAt&&(!prior||prior.updatedAt<t.updatedAt))return true
 return t.updatedAt>Math.max(d.listUpdatedAt||0,d.finish||0,d.time||0)
}
function metadata(t){
 const {id,kind,title,createdAt,updatedAt,isWork,projectId}=t
 return {id,kind,title,createdAt,updatedAt,isWork,projectId}
}
export function beginScan(s,now){
 // A complete manual inventory supersedes any unfinished automatic scan.
 const at=fullAt()
 if(at>(s.baseline||0)){
  delete s.scan
  delete s.received
  s.todo=[]
  s.baseline=at
  s.checked=at
 }
 if(s.scan&&now-s.scan.at>2*interval)delete s.scan
 if(!s.scan&&(!s.todo?.length||now-(s.checked||0)>=interval)){
  // Revalidate an interrupted backlog against the fresh list. Never
  // resume an old ID blindly after a long gap or a rate-limit pause.
  let since=Math.max(at,s.checked||0)/1000
  for(const t of [...(s.todo||[]),...index().threads.filter(t=>needsTurn({...t,live:true}))]){
   if(eligible(t))since=Math.min(since,t.updatedAt)
  }
  const floor=Math.max(end,since-120)
  s.scan={at:now,floor,entries:[],cursors:[],removed:[]}
 }
}
export function page(s,{threads,nextCursor}){
 const scan=s.scan
 if(!scan||!Array.isArray(threads)||threads.length>50||(!threads.length&&nextCursor)||
    nextCursor&&(typeof nextCursor!=='string'||scan.cursors.includes(nextCursor)))throw Error('pagination')
 const seen=new Set(scan.entries.map(t=>t.id))
 let last=scan.last??Infinity
 for(const t of threads){
  if(!isId(t.id)||t.kind!=='chatgpt'||!Number.isFinite(t.updatedAt)||!Number.isFinite(t.createdAt)||t.updatedAt>last)
   throw Error('pagination')
  last=t.updatedAt
  if(t.updatedAt<scan.floor||t.createdAt<=end||t.updatedAt>scan.at/1000)continue
  if(seen.has(t.id))throw Error('pagination')
  seen.add(t.id)
  if(!eligible(t)){scan.removed.push(t.id);continue}
  scan.entries.push({...metadata(t),cursor:scan.cursor,previous:scan.previous})
 }
 if(nextCursor&&last>=scan.floor){
  scan.cursors.push(nextCursor)
  scan.previous=scan.cursor
  scan.cursor=nextCursor
  scan.last=last
  return
 }
 scan.complete=true
 const {threads:live}=index()
 const known=new Map(live.map(t=>[t.id,t]))
 const skipped=new Map(s.excluded||[])
 scan.entries=scan.entries.filter(t=>skipped.get(t.id)!==t.updatedAt&&needed(t,known)&&mayUpdate(t.id))
 if(!scan.entries.length)acceptSections(s)
}
export function acceptSections(s,sections){
 const scan=s.scan
 if(!scan?.complete)throw Error('pagination')
 let pins=new Set()
 if(scan.entries.length){
  if(!Array.isArray(sections)||sections.length!==3||!sections.every(x=>Array.isArray(x.itemKeys)&&x.sectionId)||
    new Set(sections.map(x=>x.sectionId)).size!==3||!sections.some(x=>x.sectionId==='pinned')||
    !['已看完','已看完2'].every(name=>sections.some(x=>x.sectionId!=='pinned'&&x.name===name)))throw Error('invalid')
  pins=new Set(sections.find(x=>x.sectionId==='pinned').itemKeys)
  const done=new Set(sections.filter(x=>x.sectionId!=='pinned').flatMap(x=>x.itemKeys))
  for(const t of scan.entries)if(done.has(t.id))scan.removed.push(t.id)
 }
 const removed=new Set(scan.removed)
 // Retain the versions of positive exclusions only for the two-minute
 // overlap. This prevents a second sidebar lookup on an unchanged page.
 const skip=new Map(s.excluded||[])
 for(const t of scan.entries)if(removed.has(t.id))skip.set(t.id,t.updatedAt)
 s.excluded=[...skip].filter(([,at])=>at>=scan.at/1000-120)
 if(removed.size){
  const data=index()
  const kept=data.threads.filter(t=>!removed.has(t.id)||!mayUpdate(t.id))
  if(kept.length!==data.threads.length)replace('refresh.json',{...data,threads:kept})
 }
 s.todo=scan.entries.filter(t=>!removed.has(t.id)).map(t=>({...t,pinned:pins.has(t.id)}))
  .sort((a,b)=>b.updatedAt-a.updatedAt||a.id.localeCompare(b.id))
 if(s.received){
  const i=s.todo.findIndex(t=>t.id===s.received.id&&t.updatedAt===s.received.listUpdatedAt)
  if(i<0)delete s.received
  else if(i>0)s.todo.unshift(...s.todo.splice(i,1))
 }
 s.checked=scan.at
 delete s.scan
}
export function nextTurn(s){
 const known=new Map(index().threads.map(t=>[t.id,t]))
 while(s.todo?.length){
  const t=s.todo[0]
  if(needed(t,known)&&mayUpdate(t.id)){
   if(exists(cached(t.id))){
    const local=read(cached(t.id))
    if(local.listUpdatedAt===t.updatedAt&&local.live&&local.id===t.id)s.received=local
   }
   return t
  }
  if(s.received?.id===t.id)delete s.received
  s.todo.shift()
 }
}
export function validateTurn(s,d){
 const t=s.todo?.[0]
 if(!t||!eligible(t)||s.item!==t.id||d?.id!==t.id||!d.live||!d.turn||!Number.isFinite(d.time)||d.time<=end||
    typeof d.q!=='string'||!d.q.trim()||typeof d.a!=='string'||d.q.length>20000||d.a.length>20000)throw Error('invalid')
 return {...d,listUpdatedAt:t.updatedAt}
}
export function publishTurn(s,input){
 const d=validateTurn(s,input),t=s.todo[0]
 const data=index(),prior=data.threads.find(r=>r.id===t.id)
 if(!mayUpdate(t.id)||prior?.updatedAt>t.updatedAt)return 'protected'
 const dest=file(cached(t.id)),old=fs.existsSync(dest)
 const stage=file('update-'+randomUUID()+'.tmp')
 let reuse=false
 if(old){
  const original=read(cached(t.id))
  if(!original.live||original.id!==t.id||original.time>d.time)return 'protected'
  reuse=original.listUpdatedAt===t.updatedAt
 }
 if(!reuse){
  fs.writeFileSync(stage,JSON.stringify(d),{flag:'wx',mode:0o600})
  try{
   if(old){
    const r=updateTurn({...t,live:true,refreshFrom:versionOf(t.id)},stage,d)
    if(r!=='updated')return 'protected'
   }else fs.linkSync(stage,dest)
  }finally{if(fs.existsSync(stage))fs.unlinkSync(stage)}
 }
 data.threads=[metadata(t),...data.threads.filter(r=>r.id!==t.id)].sort((a,b)=>b.updatedAt-a.updatedAt)
 // Keep the manual inventory's time and project list. Only this id's
 // section membership was checked. Never reconcile the user's jobs here.
 for(const section of data.sections){
  section.itemKeys=section.itemKeys.filter(id=>id!==t.id)
  if(section.sectionId==='pinned'&&t.pinned)section.itemKeys.push(t.id)
 }
 data.routePages=data.routePages.map(p=>({...p,ids:p.ids.filter(id=>id!==t.id)})).filter(p=>p.ids.length)
 if(t.cursor)data.routePages.push({cursor:t.cursor,previous:t.previous,ids:[t.id]})
 replace('refresh.json',data)
 return prior?'updated':'added'
}
