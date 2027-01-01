// Run only when creating a new, empty native catalog.
import fs from 'node:fs'
import {root} from './candidates.mjs'
const start=Date.parse(process.argv[2]||'')/1000,end=Date.now()/1000
if(!Number.isFinite(start)||start>=end)throw Error('Pass a starting date before today, e.g. 2025-01-01')
fs.mkdirSync(root,{recursive:true,mode:0o700})
if(fs.existsSync(root+'/source.json')||fs.existsSync(root+'/offline'))throw Error('Existing inbox')
fs.writeFileSync(root+'/window.json',JSON.stringify({start,end}),{flag:'wx',mode:0o600})
