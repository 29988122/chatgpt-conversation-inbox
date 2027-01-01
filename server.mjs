import {directActions,ticket} from './direct-state.mjs'
import {submitDirect,maintainDirect} from './immediate.mjs'
import {desktopOpener} from './desktop.mjs'
import {requestUpdate,setUpdates,updateStatus} from './updates.mjs'
import {root} from './candidates.mjs'
import {requestSync,status,listening} from './web-sync.mjs'
import http from 'node:http'
import fs from 'node:fs'
import {randomUUID} from 'node:crypto'
import {snapshot,act,stateStamp,alternateAnswer,inspectQueue} from './store.mjs'
const navigate=desktopOpener()
const port=Number(process.env.PORT||8797),host='127.0.0.1:'+port,token=randomUUID()
const files={'/':['index.html','text/html'],'/app.js':['app.js','text/javascript'],'/reading.mjs':['reading.mjs','text/javascript'],'/style.css':['style.css','text/css']}
let state,metadata,stamp,cached,delta
// A second tab may be a few local changes behind. Retain only IDs, never
// old bodies. Reconstruct a patch from the latest snapshot on demand.
const trail=[]
function since(rev){
 if(!rev)return
 const start=trail.findIndex(r=>r.base===rev)
 if(start<0)return
 const steps=trail.slice(start)
 const ids=new Set(steps.flatMap(s=>s.ids))
 const {cards,...info}=state
 const order=steps.some(s=>s.reordered)?cards.map(c=>c.id):undefined
 return {...info,base:rev,changes:cards.filter(c=>ids.has(c.id)),order}
}
function sameCard(a,b){
 return Object.keys(a).every(k=>a[k]===b[k]||(k==='job'&&JSON.stringify(a[k])===JSON.stringify(b[k])))
}
function updateState(){
 const version=stateStamp()
 if(state&&stamp===version)return
 const {cards,...info}=snapshot(),meta=JSON.stringify(info)
 // An external writer may have committed during the read. Recheck on the next request.
 stamp=stateStamp()===version?version:null
 const stable=state&&cards.length===state.cards.length&&cards.every((c,i)=>c.id===state.cards[i].id)
 const previous=state&&!stable?new Map(state.cards.map(c=>[c.id,c])):null
 const changes=stable?cards.filter((c,i)=>!sameCard(c,state.cards[i])):
  previous?cards.filter(c=>!previous.has(c.id)||!sameCard(c,previous.get(c.id))):null
 if(stable&&!changes.length&&metadata===meta)return
 const rev=randomUUID()
 delta=state?{...info,base:state.rev,rev,changes,...(!stable?{order:cards.map(c=>c.id)}:{})}:null
 if(delta){
  trail.push({base:delta.base,ids:changes.map(c=>c.id),reordered:!stable})
  if(trail.length>8)trail.shift()
 }
 state={...info,cards,rev}
 metadata=meta
 cached=null
}
http.createServer(async(req,res)=>{
 res.setHeader('Cache-Control','no-store')
 res.setHeader('Content-Security-Policy',"default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'")
 res.setHeader('X-Content-Type-Options','nosniff')
 const end=(code,v)=>{res.statusCode=code;res.end(v)}
 if(req.headers.host!==host||req.headers.origin&&req.headers.origin!=='http://'+host||req.headers['sec-fetch-site']==='cross-site')return end(403)
 try{
  let url=new URL(req.url,'http://'+host)
  if(req.method==='GET'&&Object.hasOwn(files,url.pathname)){
   let [name,type]=files[url.pathname]
   res.setHeader('Content-Type',type+'; charset=utf-8')
   return end(200,fs.readFileSync(new URL(name,import.meta.url),'utf8').replace('INBOX_NONCE',token))
  }
  if(req.url==='/favicon.ico')return end(204)
  if(req.headers['x-inbox']!==token)return end(403)
  res.setHeader('Content-Type','application/json')
  if(req.method==='GET'&&url.pathname==='/state'){
   maintainDirect()
   updateState()
   const rev=url.searchParams.get('rev')
   if(rev===state.rev)return end(204)
   const diff=url.searchParams.get('changes')
   if(delta&&rev===delta.base&&(diff==='2'||diff==='1'&&!delta.order))return end(200,JSON.stringify(delta))
   if(diff==='2'){
    const patch=since(rev)
    if(patch)return end(200,JSON.stringify(patch))
   }
   cached??=JSON.stringify(state)
   return end(200,cached)
  }
  if(req.method==='GET'&&url.pathname==='/alternate'){
   const answer=alternateAnswer(url.searchParams.get('id'))
   return answer?end(200,JSON.stringify({answer})):end(404,JSON.stringify({error:'查無同一輪的匯出版本，請重整清單'}))
  }
  if(req.url==='/sync'&&['GET','POST'].includes(req.method)){
   if(process.env.INBOX_DEMO==='1')return end(200,JSON.stringify({phase:'idle',demo:true}))
   if(fs.statSync(root+'/offline',{throwIfNoEntry:false})?.isFile())return end(403)
   const {id,...result}=req.method==='GET'?status():requestSync()
   return end(200,JSON.stringify({...result,listening:listening(),direct:!!inspectQueue(ticket),updates:updateStatus()}))
  }
  if(req.method==='POST'&&req.url==='/updates')return end(200,JSON.stringify(requestUpdate()))
  if(req.method==='POST'&&['/updates/enable','/updates/disable'].includes(req.url))
   return end(200,JSON.stringify(setUpdates(req.url==='/updates/enable')))
  if(req.method==='POST'&&req.url==='/action'){
   let body='';req.setEncoding('utf8')
   for await(let chunk of req){body+=chunk;if(body.length>200000)return end(413)}
   const input=JSON.parse(body)
   if(input.action==='open')return end(200,JSON.stringify(await navigate(input)))
   if(directActions.includes(input.action)&&process.env.INBOX_DEMO!=='1'&&!fs.existsSync(root+'/offline'))
    return end(200,JSON.stringify(submitDirect(input)))
   let seq=act(input);return end(200,JSON.stringify({seq}))
  }
  end(404)
 }catch(e){end(400,JSON.stringify({error:e.message}))}
}).listen(port,'127.0.0.1',()=>console.log('http://'+host))
