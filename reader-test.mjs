import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {DatabaseSync} from 'node:sqlite'
import {once} from 'node:events'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {currentPage,matchesContent,prepareCard,readable,readState} from './reading.mjs'

assert.equal(readable('上\uE200entity\uE202["person","小林","工程師"]\uE201下'),'上小林下')
assert.equal(readable('\uE200entity\uE202["台北","城市"]\uE201'),'台北')
assert.equal(readable('\uE200cite\uE202abc\uE201\uE200cite\uE202def\uE201').trim(),'⁽來源⁾')
assert.equal(readable('\uE200memcite\uE201'),'⁽記憶⁾')
assert.equal(readable('<Cite refs={["mock"]} />'),'⁽來源⁾')
assert.equal(readable(':::writing{"id":111}\n內文\n:::\n\n結尾').trim(),'內文\n\n結尾')
assert.equal(readable(':::writing{not-closed}\n內文'),':::writing{not-closed}\n內文')
assert.equal(readable('<box><row><text>文字</text></row></box>').trim(),'文字')
assert.equal(readable('<img onerror=alert(1)>'),'<img onerror=alert(1)>')
assert.equal(prepareCard({q:'句子 [User attached 2 images: image content not included here]'}).question,'句子')
assert.equal(prepareCard({q:'[User attached 1 file: test]'}).attachmentOnly,true)
assert.equal(prepareCard({q:'這是文件內的一段 [User attached 2 images] 還有下文'}).attachments,0)
console.log('PASS text-only rendering, source tags, entities, writing blocks and attachments')
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'inbox-reader-test-'))
process.env.INBOX_HOME=tmp
let server
try{
 const {readerFixture}=await import('./reader-fixture.mjs')
 readerFixture()
 const sock=net.createServer()
 sock.listen(0,'127.0.0.1')
 await once(sock,'listening')
 const port=sock.address().port
 await new Promise(resolve=>sock.close(resolve))
 const url='http://127.0.0.1:'+port
 server=spawn(process.execPath,['server.mjs'],{env:{...process.env,PORT:String(port)},stdio:['ignore','pipe','inherit']})
 fs.mkdirSync(path.join(tmp,'demo'),{recursive:true})
 await once(server.stdout,'data',{signal:AbortSignal.timeout(10000)})
 const html=await (await fetch(url)).text()
 const nonce=html.match(/name="nonce" content="([^"]+)"/)[1]
 const headers={'X-Inbox':nonce}
 const get=path=>fetch(url+path,{headers})
 const action=payload=>fetch(url+'/action',{method:'POST',headers,body:JSON.stringify(payload)})
 for(const route of ['/state','/alternate?id=sample-0001']){
  assert.equal((await fetch(url+route)).status,403)
  assert.equal((await fetch(url+route,{headers:{...headers,Origin:'https://example.invalid'}})).status,403)
 }
 assert.equal((await get('/reading.mjs')).status,200)
 assert.equal((await get('/sync')).status,200)
 const started=performance.now()
 const htmlResponse=await get('/state?rev=')
 assert.equal(htmlResponse.headers.get('cache-control'),'no-store')
 const full=await htmlResponse.text(),first=readState(JSON.parse(full))
 assert.equal(first.demo,false)
 const fullTime=performance.now()-started
 assert.equal(first.cards.length,1200)
 assert.equal(first.stats.outside,2)
 assert.equal(first.stats.retryAt,0)
 assert.equal(first.stats.syncRetryAt,Number(fs.readFileSync(path.join(tmp,'backoff'),'utf8')))
 const blocked=await fetch(url+'/sync',{method:'POST',headers})
 assert.equal(blocked.status,400)
 assert.match((await blocked.json()).error,/限流/)
 assert.equal(first.stats.intake,'內容已取得')
 assert.equal(first.cards.filter(c=>matchesContent(c,'unanswered')).length,17)
 assert.equal(first.cards.filter(c=>matchesContent(c,'files')).length,10)
 assert.equal(first.cards.filter(c=>matchesContent(c,'compare')).length,1)
 assert.equal(first.cards[0].a.endsWith('長文終點'),true)
 const id=first.cards[0].id,alternate='/alternate?id='+id
 assert.equal((await (await get(alternate)).json()).answer.startsWith('匯出對照版'),true)
 assert.equal((await get('/alternate?id=sample-0002')).status,404)
 assert.equal((await get('/alternate?id=../source.json')).status,404)
 for(let i=0;i<first.cards.length-1;i++)assert(first.cards[i].time>first.cards[i+1].time)
 const last=currentPage(first.cards,9,1197)
 assert.equal(last.slots.length,3)
 assert.deepEqual(currentPage(first.cards,9,1200),last)
 const ids=[]
 for(let i=0;i<1200;i+=9)ids.push(...currentPage(first.cards,9,i).slots.map(x=>x.id))
 assert.deepEqual(ids,first.cards.map(c=>c.id))
 const update=rev=>get('/state?changes=1&rev='+rev)
 assert.equal((await update(first.rev)).status,204)
 const hasNoChanges=performance.now()
 for(let i=0;i<5;i++)assert.equal((await update(first.rev)).status,204)
 const unchanged=(performance.now()-hasNoChanges)/5
 assert.equal((await action({id,action:'keep'})).status,200)
 const patch=await (await update(first.rev)).text(),changes=JSON.parse(patch)
 assert.equal(changes.changes.length,1)
 assert(Buffer.byteLength(patch)<Buffer.byteLength(full)/10)
 const updated=readState(changes,first)
 assert.equal(updated.cards[0].state,'kept')
 assert.equal(updated.cards[1],first.cards[1])
 assert.equal(readState(changes,updated),null)
 assert.equal(readState({...changes,changes:[{id:'missing',q:''}]},first),null)
 assert.equal((await (await get('/state?rev='+first.rev)).json()).cards.length,1200)
 assert.equal((await action({id,action:'unkeep'})).status,200)
 const back=await (await update(updated.rev)).json()
 const restored=readState(back,updated)
 assert.equal(restored.cards[0].state,'inbox')
 assert.equal((await (await update(first.rev)).json()).cards.length,1200)
 const external=new DatabaseSync(path.join(tmp,'inbox.sqlite'))
 external.prepare("UPDATE cards SET draft='本機草稿' WHERE id=?").run(id)
 external.close()
 const ext=readState(await (await update(restored.rev)).json(),restored)
 assert.equal(ext.cards[0].draft,'本機草稿')
 const source=path.join(tmp,'turns',id+'.json')
 const d=JSON.parse(fs.readFileSync(source,'utf8'))
 const rewrite=async data=>{
  await delay(5)
  fs.writeFileSync(source+'.tmp',JSON.stringify(data))
  fs.renameSync(source+'.tmp',source)
 }
 await rewrite({...d,q:'這是新問題',a:d.a.replace('示例','測試'),turn:'different'})
 const modified=readState(await (await update(ext.rev)).json(),ext)
 assert.equal(modified.cards[0].question,'這是新問題')
 assert.equal(modified.cards[0].alternate,false)
 assert.notEqual(modified.cards[0].basis,ext.cards[0].basis)
 const oldIntent={id,action:'rename',value:'new',basis:ext.cards[0].basis,requestId:crypto.randomUUID()}
 assert.match((await (await action(oldIntent)).json()).error,/內容或分類已變更/)
 assert.equal((await action({...oldIntent,basis:undefined})).status,400)
 const request={...oldIntent,basis:modified.cards[0].basis}
 assert.match((await (await action(request)).json()).error,/限流/)
 fs.unlinkSync(path.join(tmp,'backoff'))
 fs.writeFileSync(path.join(tmp,'web-listener'),crypto.randomUUID())
 assert.match((await (await action({...request,action:'reply'})).json()).error,/確認送出/)
 const {seq,direct,status}=await (await action(request)).json()
 assert.equal(direct,true)
 assert.equal(status,'queued')
 assert(Number.isInteger(seq))
 assert.equal((await (await action(request)).json()).seq,seq)
 const pending=await (await get('/state')).json()
 assert.equal(pending.cards[0].job.direct,true)
 assert.equal(pending.history[0].direct,true)
 assert(!JSON.stringify(pending).includes('desktop-dispatch'))
 assert.equal((await (await get('/sync')).json()).direct,true)
 assert.equal((await fetch(url+'/sync',{method:'POST',headers})).status,400)
 assert.equal((await action({id,action:'cancel',value:String(seq)})).status,200)
 assert.equal((await (await get('/sync')).json()).direct,false)
 console.log('PASS independent write cooldown, HTTP revision fence and deduplicated click')
 assert.equal(modified.cards[0].a.includes('原生版測試'),true)
 assert.equal((await get(alternate)).status,404)
 await rewrite({...d,time:d.time-60000})
 const newOrder=await (await update(modified.rev)).json()
 assert.equal(newOrder.cards[2].id,id)
 assert.equal(newOrder.cards[2].draft,'本機草稿')
 await delay(5)
 fs.writeFileSync(path.join(tmp,'answer-variants.json'),'{')
 const degraded=readState(await (await update(newOrder.rev)).json(),readState(newOrder))
 assert.equal(degraded.stats.variantError,true)
 assert.equal(degraded.cards.length,1200)
 console.log('PASS 1,202 candidates, 1,200 sorted cards, 17 unanswered, 10 files, no missing pages')
 console.log('PASS authenticated local preview, external writes, same-length changes, patches and fallback')
 console.log({fullBytes:Buffer.byteLength(full),patchBytes:Buffer.byteLength(patch),fullMs:Math.round(fullTime),unchangedMs:Number(unchanged.toFixed(2))})
}finally{
 if(server&&server.exitCode===null){server.kill();await once(server,'exit')}
 fs.rmSync(tmp,{recursive:true,force:true})
}

const {placeCards}=await import('./reading.mjs')
const sample=ids=>Array.from(ids,id=>({id}))
assert.equal(placeCards(sample('bcd'),sample('abc')).map(c=>c.id).join(''),'dbc')
assert.equal(placeCards(sample('ac'),sample('abc')).map(c=>c.id).join(''),'ac')
assert.equal(placeCards(sample('xyz'),sample('abc')).map(c=>c.id).join(''),'xyz')
