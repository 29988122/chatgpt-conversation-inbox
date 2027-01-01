import fs from 'node:fs'
import os from 'node:os'
import assert from 'node:assert/strict'
import {execSync} from 'node:child_process'
import {DatabaseSync} from 'node:sqlite'
const run=eval(fs.readFileSync('done-batch.js','utf8'))
const root=fs.mkdtempSync(os.tmpdir()+'/done-test-')
try{
const exec=cmd=>execSync(cmd,{env:{...process.env,INBOX_HOME:root},encoding:'utf8'})
exec('node fixture.mjs')
exec('node --input-type=module -e "import {sync} from \'./store.mjs\';sync()"')
const db=new DatabaseSync(root+'/inbox.sqlite')
const rows=Array.from({length:7},(_,i)=>({id:String(i).padStart(36,'0'),updatedAt:100-i,title:'title',kind:'chatgpt'}))
for(const row of rows){
 db.prepare('insert into cards(id,meta,detail,state) values(?,?,?,?)').run(row.id,JSON.stringify(row),'{"turn":"a"}','inbox')
 db.prepare("insert into jobs(id,action,status,before) values(?,'done','queued',?)").run(row.id,'{"turn":"a","title":"title"}')
}
let keys=[],mode='ok'
const tools={
 exec_command:async({cmd})=>({output:exec(cmd),exit_code:0}),
 mcp__codex_app__list_threads:async a=>({structuredContent:a.mode?{threads:a.cursor?rows.slice(2):rows.slice(0,2),nextCursor:a.cursor?null:'next'}:{sections:[{name:'已看完2',sectionId:'b',itemKeys:keys}]}}),
 mcp__codex_app__move_thread_to_sidebar_section:async a=>{
 if(mode==='limited')return {isError:true,content:['Too many requests']}
 if(mode==='ok')keys.push('chatgpt:conversation:'+a.threadId)
 return {}
 }}
const batch=()=>run(tools,6,async()=>{})
rows[0].projectId='other'
await assert.rejects(batch,/changed/)
delete rows[0].projectId
rows[0].updatedAt+=500
rows[0].title='updated'
db.prepare("update cards set detail=? where id=?").run('{"turn":"new"}',rows[0].id)
assert.deepEqual(await batch(),{ok:4,left:2,pages:2,reads:8,writes:4,status:'ok'})
mode='limited'
assert.equal((await batch()).status,'limited')
keys.push('chatgpt:conversation:'+rows[4].id)
mode='unconfirmed'
const result=await batch()
assert.equal(result.writes,1)
assert.equal(result.ok,1)
assert.equal(result.status,'unknown')
assert.equal(db.prepare('select status from jobs where seq=7').get().status,'queued')
assert.equal(db.prepare('select status from jobs where seq=6').get().status,'unknown')
db.close()
console.log('done batch OK')
}finally{fs.rmSync(root,{recursive:true,force:true})}
