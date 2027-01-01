// Synthetic load for the reader and its browser tests. Never writes to a real inbox.
import fs from 'node:fs'
import path from 'node:path'
import {end,root,start} from './candidates.mjs'

export function readerFixture(){
 if(!process.env.INBOX_HOME||fs.readdirSync(root).length)throw Error('require empty INBOX_HOME')
 for(const dir of ['pages','turns'])fs.mkdirSync(path.join(root,dir))
 const write=(name,data)=>fs.writeFileSync(path.join(root,name),JSON.stringify(data),{mode:0o600})
 write('source.json',{sections:[{sectionId:'pinned',itemKeys:[]},{sectionId:'a',name:'已看完',itemKeys:[]},{sectionId:'b',name:'已看完2',itemKeys:[]}],projects:[{projectId:'abc',label:'測試專案'}]})
 const variant={version:1,verified:1200,answers:{}}
 const threads=Array.from({length:1202},(_,i)=>{
  const id=i===0?'00000000-0000-0000-0000-000000000001':'sample-'+String(i+1).padStart(4,'0')
  const updatedAt=end-60-i*21000
  const time=i<1200?updatedAt:start-86400
  const t={id,kind:'chatgpt',isWork:i%17===0,updatedAt,projectId:null,
   title:['旅行路線與交通安排','下次讀書會要討論的重點','照片裡的小鳥','在家做番茄醬義大利麵','如何安排行程','週末的天氣','插畫練習方向','整理相簿','安排行事曆'][i]||'測試對話 '+(i+1)}
  const files=i===2||(i>=201&&i<210),noText=i===1||(i>=101&&i<117)
  const d={id,turn:'q-'+id,time,finish:time+1,live:false,truncated:false,source:'native',
   q:files?'[User attached 1 image: image content not included here]':'請幫我整理有什麼選項，以及需要先確認的事。',
   a:noText?'':'**建議先確認時間與地點。**\n\n1. 先預留一個上午。\n2. 整理手上的資料。\n\n'+'本文用來測試多頁顯示。'.repeat(150)}
  if(i===0){
   d.a=':::writing{mock}\n原生版示例，建議搭乘早班車。\uE200cite\uE202sample\uE201\n:::\n\n| 天數 | 地點 |\n| --- | --- |\n| 第一天 | 美術館 |\n\n'+'長文段落。'.repeat(7100)+'長文終點'
   variant.answers[id]={turn:d.turn,time:d.time,finish:d.finish,a:'匯出對照版示例，建議搭乘早班車。<img src="https://example.invalid/test">'}
  }
  if(i===3)d.a='加熱\uE200entity\uE202["food","番茄","測試"]\uE201和蒜末。\n\n<box><text>煮 15 分鐘。</text></box><Cite refs={["1"]} />'
  if(i===4)d.a='以下是測試用的程式碼。\n\x60\x60\x60html\n<strong>原始標籤</strong>\n\x60\x60\x60\n<img onerror=alert(1)>'
  write('turns/'+id+'.json',d)
  return t
 })
 for(let i=0;i<threads.length;i+=50)write('pages/'+(i/50)+'.json',{threads:threads.slice(i,i+50),nextCursor:i+50<threads.length?'next':null})
 write('answer-variants.json',variant)
 fs.writeFileSync(path.join(root,'backoff'),String(Date.now()+1800000))
}
if(process.argv[1]?.endsWith('/reader-fixture.mjs'))readerFixture()
