// Ephemeral, synthetic data only. No desktop binding or cloud worker.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {cards} from './sample.mjs'
const root=process.env.INBOX_HOME=fs.mkdtempSync(path.join(os.tmpdir(),'inbox-demo-'))
process.env.PORT ||= '8798'
const save=(f,d)=>fs.writeFileSync(path.join(root,f),JSON.stringify(d))
for(const dir of ['pages','turns'])fs.mkdirSync(path.join(root,dir))
save('source.json',{sections:[{sectionId:'pinned',itemKeys:[]}],projects:[{projectId:'sample',label:'範例專案'}]})
save('pages/0.json',{threads:cards.map(({id,title,time})=>({id,title,updatedAt:time,kind:'chatgpt'}))})
for(const card of cards)save('turns/'+card.id+'.json',{...card,turn:card.id})
process.env.INBOX_DEMO='1'
process.on('exit',()=>fs.rmSync(root,{recursive:true,force:true}))
process.on('SIGINT',()=>process.exit())
process.on('SIGTERM',()=>process.exit())
await import('./server.mjs')
