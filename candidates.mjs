import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
export const root=process.env.INBOX_HOME || path.join(os.homedir(),'Library/Application Support/ChatInbox')
// Fixtures use a fixed calendar year. New native indexes save their own bounds.
const bounds=path.join(root,'window.json')
export const {start,end}=fs.existsSync(bounds)?JSON.parse(fs.readFileSync(bounds,'utf8')):{start:1767225600,end:1798761600}
if(!Number.isFinite(start)||!Number.isFinite(end)||start>=end)throw Error('Invalid inbox window')
export const read=f=>JSON.parse(fs.readFileSync(path.join(root,f),'utf8'))
export function catalog(){
 const original=read('source.json'),fresh=fs.existsSync(path.join(root,'refresh.json'))?read('refresh.json'):null
 const {projects,sections}=fresh||original
 // Refreshing the sidebar must not shrink the verified historical snapshot or its receipts.
 const completed=items=>new Set(items.filter(s=>s.sectionId!=='pinned').flatMap(s=>s.itemKeys))
 const done=completed(original.sections),currentDone=completed(sections)
 const pins=new Set(sections.find(s=>s.sectionId==='pinned').itemKeys)
 const seen=new Map(),routes=new Map()
 let cursor,previous,i=0,count=0,complete=false,orderErrors=0,last=Infinity
 while(fs.existsSync(path.join(root,'pages',i+'.json'))){
  const page=read('pages/'+i+'.json'); i++
  for(const t of page.threads){
   count++
   if(t.updatedAt>last)orderErrors++
   last=t.updatedAt
   if(!seen.has(t.id)){
    seen.set(t.id,t)
    if(typeof cursor==='string')routes.set(t.id,{cursor,previous,updatedAt:t.updatedAt})
   }
  }
  if(!page.nextCursor){complete=true;break}
  previous=typeof cursor==='string'?cursor:undefined
  cursor=page.nextCursor
 }
 const all=[...seen.values()],period=all.filter(t=>t.updatedAt>=start&&t.kind==='chatgpt')
 const rows=period.filter(t=>!t.projectId&&!done.has(t.id)).map(t=>({...t,pinned:pins.has(t.id)})).sort((a,b)=>b.updatedAt-a.updatedAt)
 if(fresh){
  const pages=Array.isArray(fresh.threads)?[fresh.threads]:Array.from({length:fresh.page},(_,n)=>read('recent/'+n+'.json').threads)
  for(const threads of pages)for(const t of threads){
   if(t.kind!=='chatgpt'||!(t.createdAt>end)||seen.has(t.id)||t.projectId||t.archived||t.isArchived||currentDone.has(t.id))continue
   seen.set(t.id,t);rows.push({...t,pinned:pins.has(t.id),live:true})
  }
  for(const {cursor,previous,ids} of fresh.routePages||[]){
   if(typeof cursor!=='string'||!Array.isArray(ids))continue
   for(const id of ids)if(seen.has(id))routes.set(id,{cursor,previous,updatedAt:seen.get(id).updatedAt})
  }
 }
 const stats={start,end,pages:i,count,complete,boundary:orderErrors===0&&last<start,unique:all.length,orderErrors,period:period.length,project:period.filter(t=>t.projectId).length,done:period.filter(t=>done.has(t.id)).length,both:period.filter(t=>done.has(t.id)&&t.projectId).length,candidates:rows.filter(t=>!t.live).length,newCount:rows.filter(t=>t.live).length,pins:rows.filter(t=>t.pinned).length}
 if(fresh?.at)stats.refreshAt=fresh.at
 return {rows,stats,projects,sections,currentDone,routes}
}
if(process.argv[1]?.endsWith('/candidates.mjs')){
 if(process.argv[2]==='window'){console.log(JSON.stringify({start,end}));process.exit(0)}
 const {rows,stats}=catalog()
 console.log(process.argv[2]==='ids'?JSON.stringify(rows.filter(t=>!t.live).map(t=>t.id)):process.argv[2]==='live'?(rows.find(t=>t.id===process.argv[3])?.live?'yes':'no'):process.argv[2]==='list'?rows.filter(t=>!fs.existsSync(path.join(root,'turns',t.id+'.json'))).slice(0,60).map(t=>t.id).join(' '):JSON.stringify(stats))
}
