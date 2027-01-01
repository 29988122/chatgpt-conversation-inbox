// Isolated desktop for the action tests. Only the local writer CLI is real.
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {spawnSync} from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import {root,end} from './candidates.mjs'

export function directFixture(size=24){
 if(!process.env.INBOX_HOME||fs.readdirSync(root).length)throw Error('require empty INBOX_HOME')
 const save=(name,value)=>fs.writeFileSync(path.join(root,name),JSON.stringify(value))
 for(const dir of ['pages','turns'])fs.mkdirSync(path.join(root,dir))
 const rows=Array.from({length:size},(_,i)=>({
  id:randomUUID(),title:['旅行路線','晚餐清單','攝影筆記','週末安排'][i]||'測試對話 '+(i+1),
  kind:'chatgpt',isWork:i%2===1,createdAt:end-1000-i,updatedAt:end-100-i,projectId:null
 }))
 const keys=[]
 const sections=[{name:'已看完',sectionId:'a',itemKeys:[]},{name:'已看完2',sectionId:'b',itemKeys:[]},{name:'Pinned',sectionId:'pinned',itemKeys:keys}]
 const projects=[{projectKind:'chatgpt',projectId:'abc',label:'閱讀計畫'}]
 save('source.json',{sections,projects})
 save('pages/0.json',{threads:rows,nextCursor:null})
 for(const {id,updatedAt} of rows)save('turns/'+id+'.json',{id,turn:'original',time:updatedAt,status:'completed',q:'還有什麼要準備？',a:'先確認時間，再整理清單。'})
 const calls=[],writes=[],messages=new Map()
 const wrap=structuredContent=>({structuredContent})
 const row=id=>{const r=rows.find(t=>t.id===id);assert(r);return r}
 const mock={
  list_threads:a=>a.mode?{threads:structuredClone(rows.filter(t=>!a.projectId||t.projectId===a.projectId))}:{sections:structuredClone(sections)},
  list_projects:()=>({projects}),
  read_thread:({threadId})=>{
   const text=messages.get(threadId)
   return {thread:{...row(threadId)},turns:[{id:text?'next':'original',status:'completed',startedAt:row(threadId).updatedAt,items:[
    {type:'userMessage',content:[{text:text||'還有什麼要準備？'}]}]}]}
  },
  move_thread_to_sidebar_section:({threadId,sectionId,source})=>{
   assert.equal(source,'chatgpt')
   const key='chatgpt:conversation:'+row(threadId).id
   if(sectionId==='pinned')keys.push(key)
   else{assert.equal(sectionId,null);assert(keys.includes(key));keys.splice(keys.indexOf(key),1)}
   return {ok:true}
  },
  move_thread_to_project:({threadId,projectId,source})=>{
   assert.equal(source,'chatgpt');row(threadId).projectId=projectId
   return {ok:true}
  },
  set_thread_title:({threadId,title,source})=>{
   assert.equal(source,'chatgpt');row(threadId).title=title
   return {ok:true}
  },
  send_message_to_thread:({threadId,prompt})=>{
   assert(!messages.has(threadId))
   messages.set(row(threadId).id,prompt)
   return {ok:true}
  }
 }
 const tools={exec_command:async({cmd})=>{
  assert.equal(process.env.INBOX_HOME,root)
  if(/^cat (?:runner|native|instant-worker|web-worker|auto-worker)\.js$/.test(cmd))
   return {exit_code:0,output:fs.readFileSync(cmd.slice(4),'utf8')}
  const writer=cmd.match(/^node bridge\.mjs writer <<'INBOX_WRITER'\n([^\n]+)\nINBOX_WRITER$/)
  const fail=cmd.match(/^node immediate\.mjs failed ([a-f0-9-]{36})$/)
  const update=cmd.match(/^node update-control\.mjs <<'INBOX_UPDATE'\n([^\n]+)\nINBOX_UPDATE$/)
  assert(writer||fail||update,'unexpected local command')
  const r=spawnSync(process.execPath,update?['update-control.mjs']:writer?['bridge.mjs','writer']:['immediate.mjs','failed',fail[1]],
   {input:writer?.[1]??update?.[1],encoding:'utf8',timeout:10000})
  assert.equal(r.status,0,r.stderr)
  return {exit_code:0,output:r.stdout}
 }}
 for(const [name,fn] of Object.entries(mock))tools['mcp__codex_app__'+name]=async a=>{
  calls.push(name)
  if(!/^(list_|read_)/.test(name))writes.push([name,a.threadId])
  return wrap(fn(a))
 }
 return {rows,tools,writes,calls,messages,keys,sections}
}
