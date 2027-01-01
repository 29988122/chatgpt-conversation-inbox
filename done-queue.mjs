import {DatabaseSync} from 'node:sqlite'
import fs from 'node:fs'
import {root,catalog} from './candidates.mjs'
const [op,limit,seq,id]=process.argv.slice(2)
const end=Number(limit)
if(!Number.isSafeInteger(end)||end<1)throw Error('invalid cutoff')
const db=new DatabaseSync(root+'/inbox.sqlite',{readOnly:op==='list'})
db.exec('PRAGMA busy_timeout=5000')
if(op!=='list')db.exec('BEGIN IMMEDIATE')
if(fs.existsSync(root+'/bridge')||db.prepare("SELECT 1 FROM jobs WHERE status='running'").get())throw Error('busy')
const jobs=db.prepare(`SELECT seq,j.id,action,status,note,state
 FROM jobs j JOIN cards c ON c.id=j.id WHERE seq<=? AND status NOT IN ('ok','cancelled','local') ORDER BY seq`).all(end)
const section=catalog().sections.find(s=>s.name==='已看完2')?.sectionId
if(!section)throw Error('missing section')
const valid=j=>j&&j.action==='done'&&['inbox','new'].includes(j.state)&&
 (j.status==='queued'||(j.status==='unknown'&&j.note==='限流拒絕'))
if(op==='list'){
 const batch=jobs.slice(0,4)
 if(!batch.every(valid))throw Error('review queue')
 console.log(JSON.stringify({section,batch,left:jobs.length}))
}else if(op==='take'){
 const j=jobs[0]
 const ok=!!(valid(j)&&j.seq===Number(seq)&&j.id===id)
 if(ok)db.prepare("UPDATE jobs SET status='running' WHERE seq=?").run(j.seq)
 db.exec('COMMIT')
 console.log(JSON.stringify(ok))
}else throw Error('invalid operation')
