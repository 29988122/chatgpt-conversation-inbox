import {claim,receipt} from './store.mjs'
import {root} from './candidates.mjs'
import fs from 'node:fs'
import path from 'node:path'
const [cmd,n,status,note]=process.argv.slice(2)
if(cmd==='resumed')fs.rmSync(path.join(root,'backoff'),{force:true})
else if(cmd==='claim')console.log(JSON.stringify(claim(n===undefined?undefined:Number(n))))
else if(cmd==='ack')receipt(Number(n),status,note)
else if(cmd==='stop')fs.rmSync(path.join(root,'bridge'),{force:true})
else if(cmd==='import'&&/^[a-f0-9-]{36}$/.test(n)){
 const file=path.join(root,n+'.part'),out=path.join(root,'turns',n+'.json')
 const d=JSON.parse(decodeURIComponent(fs.readFileSync(file,'utf8')))
 if(d.id!==n)throw Error('ID mismatch')
 fs.writeFileSync(out+'.new',JSON.stringify(d),{mode:0o600})
 fs.renameSync(out+'.new',out)
 fs.unlinkSync(file)
}
else throw Error('claim | ack seq status [note] | stop')
