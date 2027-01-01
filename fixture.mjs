import fs from 'node:fs'
import path from 'node:path'
import {root,end,start} from './candidates.mjs'
export function fixture(){
 if(!process.env.INBOX_HOME||fs.existsSync(path.join(root,'source.json')))throw Error('require empty INBOX_HOME')
 for(const f of ['pages','turns'])fs.mkdirSync(path.join(root,f),{recursive:true})
 const write=(f,o)=>fs.writeFileSync(path.join(root,f),JSON.stringify(o))
 write('source.json',{sections:[{sectionId:'pinned',itemKeys:['t13']},{sectionId:'a',name:'已看完',itemKeys:['t14']},{sectionId:'b',name:'已看完2',itemKeys:['t15']}],projects:[{projectId:'abc',label:'測試專案'}]})
 const threads=Array.from({length:20},(_,i)=>({id:'t'+i,kind:i===18?'codex':'chatgpt',isWork:i%2===1,updatedAt:i===19?start-1:end-i*7200,projectId:[14,16].includes(i)?'abc':null,title:['出發前的最後一段行程','週末的攝影計畫','夏天的登山路線','文件的版本確認','這週有哪些待辦事項','如何安排閱讀時間','筆記分類的準則','回來之後再整理','來自海邊的明信片'][i]||'測試對話 '+i}))
 write('pages/0.json',{threads,nextCursor:null})
 for(const [i,t] of threads.entries())if(i!==12)write('turns/'+t.id+'.json',{id:t.id,time:i===17?start-1:t.updatedAt,q:'幫我整理一下目前的選項，哪些需要優先確認？',a:'**建議先確認時間與地點。**\n\n1. 從這週開始，保留一個完整的上午。\n2. 把剩下的事情排到下週，再一起檢查。\n\n'+(i%3?'':'這是一個超長的回答。'.repeat(100))+'<img onerror=alert(1)>',truncated:i===1})
}
if(process.argv[1]?.endsWith('fixture.mjs'))fixture()
