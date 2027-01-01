// Launch Services sends the existing ChatGPT URL to the installed desktop
// bundle. This is navigation only. It never joins or drains the write queue.
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import fs from 'node:fs'
import path from 'node:path'
import {root,read} from './candidates.mjs'
import {knownConversation} from './store.mjs'

const exec=promisify(execFile)
export const isId=s=>typeof s==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(s)
const disabled=()=>process.env.INBOX_DEMO==='1'||fs.existsSync(path.join(root,'offline'))
export function desktopConfig(worker){
 if(!fs.existsSync(path.join(root,'desktop.json')))throw Error('尚未設定桌面對話，未送出')
 const {cli,thread,project}=read('desktop.json')
 if(!isId(thread)||!path.isAbsolute(project)||!path.isAbsolute(cli)||
  !fs.existsSync(path.join(project,worker))||!fs.existsSync(cli))throw Error('拾頁桌面設定無效，未送出')
 return {cli,thread,project}
}
// Launch the registered project in the background. Only a matching CLI
// receipt and an unclaimed local ticket can cause the second step.
export async function signalDesktop(worker,message,pending,{run=exec,launch=launchDesktop}={}){
 if(disabled())throw Error('目前模式不會啟動桌面操作')
 const {cli,thread,project}=desktopConfig(worker)
 const {stdout}=await run(cli,['queue','--thread',thread,'--message',message],{cwd:project,timeout:12000,maxBuffer:65536})
 const ack=stdout?.match(/^Queued message ([a-f0-9-]{36}) for thread ([a-f0-9-]{36})\.?\s*$/m)
 if(!ack||!isId(ack[1])||ack[2]!==thread)throw Error('桌面未確認接收指定對話')
 if(pending())await launch('codex://threads/wake/'+thread,true)
}
export async function launchDesktop(url,background=false){
 if(process.platform!=='darwin')throw Error('此功能需要 macOS 的 ChatGPT 桌面版')
 const args=[...(background?['-g']:[]),'-b','com.openai.codex',url]
 try{await exec('/usr/bin/open',args,{timeout:6000,maxBuffer:8192})}
 catch{throw Error('無法開啟 ChatGPT 桌面版，請確認已安裝並可啟動')}
}
export function desktopOpener(launch=launchDesktop,now=Date.now){
 const recent=new Map()
 let last
 return async({id,requestId})=>{
  if(disabled())throw Error('目前模式不會開啟桌面對話')
  if(!isId(id)||!isId(requestId)||!knownConversation(id))throw Error('找不到這篇 ChatGPT 對話')
  const at=now()
  for(const [key,r] of recent)if(at-r.at>60000)recent.delete(key)
  const cached=recent.get(requestId)
  if(cached&&cached.id!==id)throw Error('操作識別碼重複')
  if(cached)return cached.promise
  const promise=last?.id===id&&at-last.at<750?last.promise:
   launch('https://chatgpt.com/c/'+id).then(()=>({opened:true}))
  recent.set(requestId,{id,promise,at})
  last={id,promise,at}
  return promise
 }
}
