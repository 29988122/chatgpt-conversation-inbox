// Display helpers only. The native and exported question/answer strings stay untouched.
export function prepareCard(card){
 const suffix=card.q.match(/\[User attached (\d{1,5}) (?:image|file)s?[^\n\]]{0,110}\]\s*$/)
 const question=suffix?card.q.slice(0,suffix.index).trimEnd():card.q
 const attachments=Math.max(Number(card.attachments)||0,Number(suffix?.[1])||0)
 const attachmentOnly=!!card.attachmentOnly||!!(suffix&&!question.trim())
 return {...card,attachments,attachmentOnly,question:attachmentOnly?'〔僅附件〕':question}
}

export function matchesContent(card,filter){
 if(!filter)return true
 if(!card.loaded)return false
 switch(filter){
  case 'unanswered':return !card.a
  case 'files':return !!card.attachmentOnly
  case 'compare':return !!card.alternate
  case 'cut':return !!card.cut
  default:return true
 }
}

export function readState(next,previous){
 if(Array.isArray(next.cards))return {...next,cards:next.cards.map(prepareCard)}
 const {base,changes,...info}=next
 if(!previous||base!==previous.rev||!Array.isArray(changes))return null
 const patch=new Map(changes.map(c=>[c.id,prepareCard(c)]))
 if(patch.size!==changes.length)return null
 const cards=previous.cards.map(c=>{
  const newer=patch.get(c.id)
  if(!newer)return c
  patch.delete(c.id)
  return newer
 })
 return patch.size?null:{...info,cards}
}

export function currentPage(list,limit,offset){
 const last=Math.max(0,Math.floor((list.length-1)/limit))*limit
 const start=Math.min(last,Number.isSafeInteger(offset)?Math.max(0,Math.floor(offset/limit)*limit):0)
 return {offset:start,slots:list.slice(start,start+limit)}
}

function marker(_,raw){
 const [kind,first]=raw.split('\uE202')
 if(kind==='url')return first||'⁽連結⁾'
 if(kind==='entity'){
  try{
   const value=JSON.parse(first)
   if(Array.isArray(value)){
    const name=value[value.length>=3?1:0]
    if(typeof name==='string')return name
   }
  }catch{if(first&&!/^\s*[[{]/.test(first))return first}
  return '〔名稱〕'
 }
 if(kind==='entity_metadata')return ''
 if(kind==='cite')return '⁽來源⁾'
 if(kind==='filecite')return '⁽附件⁾'
 if(kind==='memcite')return '⁽記憶⁾'
 if(kind==='image_group'||kind==='i')return '〔圖片〕'
 if(kind==='video')return '〔影片〕'
 if(kind==='genui'){
  try{if(JSON.parse(first).citation)return '⁽來源⁾'}catch{}
 }
 return '〔互動內容〕'
}

export function readable(text){
 let s=text.replace(/\uE200([^\uE201]*)\uE201/g,marker)
  .replace(/:chatgpt-content-reference\{[^}]*\}/g,'⁽來源⁾')
  .replace(/<Cite\s+[a-zA-Z]+\s*=[^<>\n]*\/>/g,'⁽來源⁾')
  .replace(/(?:⁽來源⁾[ \t]*){2,}/g,'⁽來源⁾ ')
  .replace(/<svg\b[^>]*>[\s\S]*?<\/svg>/gi,'〔圖示〕')
  .replace(/^[ \t]*:::writing\{[^\n]*\}[ \t]*\r?\n([\s\S]*?)^[ \t]*:::[ \t]*\r?$/gm,'$1')
 if(/<(?:box|row|grid|card)\b/.test(s)&&/<\/(?:box|row|grid|card)>/.test(s)){
  s=s.replace(/<AsyncImage\b[^>]*\/>/g,'〔圖片〕')
   .replace(/<\/(?:row|card|grid|box|text)>/g,'\n')
   .replace(/<(?:row|card|grid|box|text)\b[^>]*>/g,'')
 }
 return s.replace(/\\([.*_])/g,'$1').replace(/\n{3,}/g,'\n\n')
}

// Keep surviving conversations in their physical slots. Never pull a stale
// card back into a new page or a filtered result.
export function placeCards(page,previous){
 const fresh=new Map(page.map(c=>[c.id,c]))
 const slots=page.map((_,i)=>{
  const id=previous[i]?.id,card=fresh.get(id)
  if(card)fresh.delete(id)
  return card
 })
 const next=fresh.values()
 return slots.map(card=>card||next.next().value)
}
