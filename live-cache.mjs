// A newly changed post-cutoff conversation is refreshed only if the old copy is untouched.
import fs from 'node:fs'
import path from 'node:path'
import {createHash} from 'node:crypto'
import {DatabaseSync} from 'node:sqlite'
import {root} from './candidates.mjs'
const turnFile=id=>path.join(root,'turns',id+'.json')
export const versionOf=id=>createHash('sha256').update(fs.readFileSync(turnFile(id))).digest('hex')
export function needsTurn(t){
 if(!fs.existsSync(turnFile(t.id)))return true
 return !!(t.live&&t.refreshFrom&&versionOf(t.id)===t.refreshFrom)
}
export function mayUpdate(id){
 const file=path.join(root,'inbox.sqlite')
 if(!fs.existsSync(file))return true
 const db=new DatabaseSync(file,{readOnly:true})
 try{
  const card=db.prepare('SELECT state,length(draft) AS draft FROM cards WHERE id=?').get(id)
  if(card&&(!['new','inbox'].includes(card.state)||card.draft))return false
  return !db.prepare("SELECT 1 FROM jobs WHERE id=? AND status IN ('queued','running','unknown','error')").get(id)
 }finally{db.close()}
}
export function updateTurn(t,stage,data){
 if(!t.live||!data.live||!t.refreshFrom||!mayUpdate(t.id)||!needsTurn(t))return 'already'
 const dest=turnFile(t.id),old=JSON.parse(fs.readFileSync(dest,'utf8'))
 if(!old.live||old.id!==t.id||data.id!==t.id||data.time<old.time)return 'changed'
 if(data.turn===old.turn&&((!data.a&&old.a)||(data.truncated&&!old.truncated)))return 'changed'
 const dir=path.join(root,'prior-live')
 fs.mkdirSync(dir,{recursive:true,mode:0o700})
 const backup=path.join(dir,t.id+'-'+t.refreshFrom+'.json')
 try{fs.linkSync(dest,backup)}catch(e){
  if(e.code!=='EEXIST'||!fs.readFileSync(backup).equals(fs.readFileSync(dest)))throw e
 }
 if(!mayUpdate(t.id)||versionOf(t.id)!==t.refreshFrom)return 'changed'
 fs.renameSync(stage,dest)
 return 'updated'
}
