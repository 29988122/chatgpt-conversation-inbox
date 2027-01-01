// Local half of the cloud reader. No SQL transaction or intake directory
// is held across a network request, timer or desktop handoff.
import fs from 'node:fs'
import {randomUUID} from 'node:crypto'
import {setTimeout as delay} from 'node:timers/promises'
import {withQueue,inspectQueue} from './store.mjs'
import {isId} from './desktop.mjs'
import {cooldown} from './writer.mjs'
import {beginScan,page,acceptSections,nextTurn,publishTurn,validateTurn} from './update-feed.mjs'
import {attended,checkpoint,exists,file,finish,foreground,fresh,fullAt,off,replace,save,spacing} from './update-state.mjs'

const ignored={status:'ignored'}
const errors=['auth','unavailable','invalid','pagination','cooldown','no_progress']
function blocked(s,sql,now){
 if(s.disabled||off())return 'disabled'
 if(!fresh(s,now))return 'expired'
 if(!attended(s,now))return 'hidden'
 return foreground(sql)||((s.baseline||0)<fullAt()?'foreground':null)
}
function acceptTurn(s,data){
 const t=s.todo[0]
 if(data?.skip===true&&data.id===t.id&&s.item===t.id){
  s.skipped++
  s.excluded=[...(s.excluded||[]),[t.id,t.updatedAt]]
 }else{
  const result=publishTurn(s,data)
  if(result==='added'||result==='updated')s[result]++
 }
 s.todo.shift()
 delete s.received
 delete s.item
}
function plan(s,now){
 if(s.scan){
  if(s.scan.complete)return {read:'sections'}
  if(s.pages>=4)return finish(s,'more',now)
  return {read:'page',cursor:s.scan.cursor}
 }
 if(!s.todo?.length)return finish(s,'complete',now)
 if(s.turns>=3)return finish(s,'more',now)
 const t=nextTurn(s)
 if(!t)return finish(s,'complete',now)
 if(s.received?.id===t.id&&s.received.listUpdatedAt===t.updatedAt){
  s.item=t.id
  acceptTurn(s,s.received)
  return s.todo.length?{again:true}:finish(s,'complete',now)
 }
 const last=exists('last-read-ms')?Number(fs.readFileSync(file('last-read-ms'),'utf8')):0
 if(!Number.isSafeInteger(last)||last<0||last>now+1000)throw Error('invalid')
 if(last+spacing>now)return {wait:Math.min(last+spacing-now,5000)}
 replace('last-read-ms',now)
 s.item=t.id
 s.turns++
 return {read:'turn',threadId:t.id}
}
function step(input,now){
 const {op,id,owner,data}=input
 if(!isId(id)||off())return ignored
 return withQueue(sql=>{
  const s=checkpoint()
  if(s.id!==id||s.disabled)return ignored
  if(op==='begin'){
   if(s.phase!=='waiting'||s.owner)return ignored
   if(!fresh(s,now))return finish(s,'expired',now)
   const stop=foreground(sql)
   if(stop||!attended(s,now))return finish(s,stop||'hidden',now)
   beginScan(s,now)
   Object.assign(s,{owner:randomUUID(),phase:'checking',touched:now,pages:0,turns:0,notBefore:0})
   delete s.read
   save(s)
   return {owner:s.owner}
  }
  if(!isId(owner)||s.owner!==owner)return ignored
  if(op==='stop'){
   const reason=errors.includes(data?.reason)?data.reason:'unavailable'
   if(reason==='pagination'||reason==='invalid')delete s.scan
   if(reason==='cooldown'){
    const until=cooldown(data?.until)
    const result=finish(s,'cooldown',now)
    s.nextAt=until
    save(s)
    return {...result,until}
   }
   return finish(s,reason,now)
  }
  const stop=blocked(s,sql,now)
  // A foreground click can arrive during a native read. Keep just that
  // response in the private checkpoint. Recheck eligibility and version
  // before publishing it on the next pass, without another read_thread.
  if((stop==='foreground'||stop==='hidden')&&op==='turn'&&s.read==='turn'&&fresh(s,now)&&!data?.skip)
   s.received=validateTurn(s,data)
  if(stop)return finish(s,stop,now)
  s.touched=now
  if(op==='next'&&!s.read){
   if(s.notBefore>now)return {wait:Math.min(5000,s.notBefore-now)}
   const step=plan(s,now)
   if(step.status)return step
   if(step.read){
    s.read=step.read
    s.phase=step.read==='turn'?'fetching':'checking'
   }
   save(s)
   return step
  }
  if(op!==s.read||!['page','sections','turn'].includes(op))return ignored
  if(op==='page'){page(s,data);s.pages++}
  if(op==='sections')acceptSections(s,data)
  if(op==='turn')acceptTurn(s,data)
  delete s.read
  s.notBefore=now+2000
  if(!s.scan&&!s.todo?.length)return finish(s,'complete',now)
  if((s.scan&&!s.scan.complete&&s.pages>=4)||s.turns>=3)return finish(s,'more',now)
  save(s)
  return {ready:true}
 })
}

export function advanceUpdate(input,now=Date.now()){
 try{return step(input,now)}
 catch(error){
  if(!errors.includes(error.message)||input.op==='stop')throw error
  return step({...input,op:'stop',data:{reason:error.message}},now)
 }
}

// Wait locally in short, interruptible chunks, not inside a desktop
// call that would occupy the thread until the next minute.
export async function nextStep(input){
 const result=advanceUpdate(input)
 if(!result.wait)return result
 const until=Date.now()+result.wait
 while(Date.now()<until){
  await delay(Math.min(200,until-Date.now()))
  const s=checkpoint()
  if(s.id!==input.id||s.owner!==input.owner||inspectQueue(sql=>blocked(s,sql,Date.now())))break
 }
 return {again:true}
}
if(process.argv[1]?.endsWith('/update-control.mjs')){
 const input=JSON.parse(fs.readFileSync(0,'utf8'))
 try{console.log(JSON.stringify(await nextStep(input)))}
 catch(error){
  const reason=errors.includes(error.message)?error.message:'invalid'
  console.log(JSON.stringify(advanceUpdate({...input,op:'stop',data:{reason}})))
 }
}
