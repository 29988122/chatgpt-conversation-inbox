// Launch Services sends the existing ChatGPT URL to the installed desktop
// bundle. This is navigation only. It never joins or drains the write queue.
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import fs from 'node:fs'
import path from 'node:path'
import {root} from './candidates.mjs'
import {knownConversation} from './store.mjs'

const exec=promisify(execFile)
export const isId=s=>typeof s==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(s)
const disabled=()=>process.env.INBOX_DEMO==='1'||fs.existsSync(path.join(root,'offline'))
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
