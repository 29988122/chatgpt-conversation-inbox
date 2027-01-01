"""Stream conversation arrays from an official export, without extracting attachments."""
import collections, datetime, io, json, os, pathlib, re, subprocess, sys, tempfile, zipfile

ROOT = pathlib.Path(os.environ.get('INBOX_HOME', pathlib.Path.home()/'Library/Application Support/ChatInbox'))
HERE = pathlib.Path(__file__).resolve().parent
WINDOW = ROOT/'window.json'
BOUNDS = json.loads(WINDOW.read_text()) if WINDOW.exists() else dict(start=1767225600,end=1798761600)
START, END = BOUNDS['start'], BOUNDS['end']
PART = re.compile(r'conversations(?:[-_]?\d+)?\.json$', re.I)
os.umask(0o077)

def records(f):
    decoder = json.JSONDecoder()
    buf = ''
    first = True
    had_row = False
    need = False
    eof = False
    while True:
        if not eof and len(buf)<65536:
            extra=f.read(65536)
            eof=not extra
            buf+=extra
        buf=buf.lstrip()
        if not buf and not eof: continue
        if first:
            if not buf.startswith('['): raise ValueError('需要 JSON 陣列')
            first=False
            buf=buf[1:]
            continue
        if buf.startswith(']'):
            if not need and had_row:raise ValueError('多餘的分隔符號')
            if buf[1:].strip() or any(x.strip() for x in f): raise ValueError('陣列結尾異常')
            return
        if need:
            if not buf.startswith(','): raise ValueError('缺少分隔符號')
            buf=buf[1:]
            need=False
            continue
        try:
            row,n=decoder.raw_decode(buf)
        except json.JSONDecodeError:
            if eof or len(buf)>128*1024*1024: raise ValueError('資料不完整或單篇超過限制')
            # Retry at geometrically growing boundaries for large individual conversations.
            extra=f.read(min(max(262144,len(buf)),128*1024*1024-len(buf)+1))
            eof=not extra
            buf+=extra
            continue
        if n>128*1024*1024:raise ValueError('單篇超過限制')
        if not isinstance(row,dict): raise ValueError('對話格式錯誤')
        had_row=True
        yield row
        buf=buf[n:]
        need=True

def last_turn(c):
    mapping=c.get('mapping') or {}
    key=c.get('current_node')
    seen=set()
    answer=None
    while key and key not in seen and key in mapping:
        seen.add(key)
        node_id=key
        node=mapping[key]
        key=node.get('parent')
        m=node.get('message') or {}
        role=(m.get('author') or {}).get('role')
        at=m.get('create_time')
        if role not in ('assistant','user') or not isinstance(at,(int,float)) or at>END: continue
        if (m.get('metadata') or {}).get('is_visually_hidden_from_conversation'): continue
        if m.get('recipient') not in (None,'all') or m.get('channel') in ('analysis','commentary'):continue
        content=m.get('content') or {}
        if content.get('content_type') not in ('text','multimodal_text'):
            if role=='user':return None
            continue
        text='\n'.join(x for x in content.get('parts',[]) if isinstance(x,str)).strip()
        if role=='assistant' and answer is None and text:
            answer=(text,at,m.get('id'))
        if role=='user':
            attachments=(m.get('metadata') or {}).get('attachments') or []
            files=max(len(attachments),sum(isinstance(x,dict) for x in content.get('parts',[])))
            if not text and not files:return None
            qid=m.get('id') or node_id
            # A parent can be timestamped just after its child. The current branch,
            # not a lookup in a different branch, establishes their relationship.
            if answer and at-answer[1]>60:return None
            return dict(q=text or '〔僅附件〕',a=answer[0] if answer else '',time=at,
                        finish=answer[1] if answer else at,exportMessage=answer[2] if answer else None,
                        turn=qid,exportQuestion=qid,source='export',truncated=False,attachments=files,
                        attachmentOnly=not text,userOnly=not answer,clockSkew=bool(answer and at>answer[1]))

def parts(p):
    if p.is_dir():
        for f in sorted(p.iterdir()):
            if PART.fullmatch(f.name) and not f.is_symlink():
                with f.open(encoding='utf-8-sig') as h:yield h
    elif p.suffix.lower()=='.zip':
        with zipfile.ZipFile(p) as z:
            for item in z.infolist():
                if PART.fullmatch(pathlib.PurePosixPath(item.filename).name):
                    with z.open(item) as f,io.TextIOWrapper(f,encoding='utf-8-sig') as h:yield h
    elif PART.fullmatch(p.name):
        with p.open(encoding='utf-8-sig') as h:yield h

def norm(s):return ' '.join(s.split())

def same_question(old,d):
    # Only repair an unanswered latest turn if the exact native turn is the export user node.
    return bool(old.get('turn') and old['turn']==d.get('exportQuestion') and
                old.get('types')==['userMessage'] and old.get('q') and not old.get('a') and
                not old.get('truncated') and not old.get('live') and old.get('id')==d.get('id') and
                old['q'].strip()==d['q'].strip() and isinstance(old.get('time'),(int,float)) and
                abs(old['time']-d['time'])<1 and d['a'].strip())

def aligned(old,d):
    """Match a native turn to the same export branch independently of rich-text syntax."""
    if not old.get('turn') or old.get('live') or old.get('id')!=d.get('id'):return False
    if old['turn']!=d.get('exportQuestion') or old.get('time')!=d.get('time'):return False
    if old.get('finish')!=d.get('finish') or bool(old.get('a'))!=bool(d.get('a')):return False
    native=old.get('q','').strip()
    raw=d.get('q','').strip()
    if not native or not raw:return False
    if native==raw:return True
    if d.get('attachments'):
        if d.get('attachmentOnly'):
            suffix=native
        elif native.startswith(raw):
            suffix=native[len(raw):].strip()
        else:
            suffix=''
        if re.fullmatch(r'\[User attached [^\n]+\]',suffix):return True
    return bool(old.get('truncated') and len(native)>=6499 and raw.startswith(native))

def replacement(old,d):
    if same_question(old,d):return 'repair'
    if not old.get('truncated') or old.get('live') or not old.get('turn') or not d.get('a'):return None
    if aligned(old,d):return 'branch'
    # Native records with identifiers must not fall back to a mere text prefix
    # if the question identity or finish time disagrees.
    if old.get('id') and old.get('finish') is not None:return None
    if any(not old.get(k) or len(d[k])<len(old[k]) or not norm(d[k]).startswith(norm(old[k])) for k in ('q','a')):return None
    if abs(d['time']-old['time'])>=5:return None
    return 'prefix' if any(len(norm(d[k]))>len(norm(old[k])) for k in ('q','a')) else None

def ingest(p,allowed):
    report=collections.Counter()
    seen=set()
    mismatch=[]
    with tempfile.TemporaryDirectory(dir=ROOT) as stage:
        for f in parts(p):
            report['files']+=1
            for c in records(f):
                report['records']+=1
                i=c.get('conversation_id') or c.get('id')
                if i not in allowed or not re.fullmatch('[0-9a-f-]{36}',i):continue
                if i in seen:
                    report['duplicate']+=1
                    continue
                seen.add(i)
                if c.get('is_archived') or c.get('project_id'):
                    report['status_changed']+=1
                    continue
                d=last_turn(c)
                if not d:
                    report['unresolved']+=1
                    continue
                d['id']=i
                dest=ROOT/'turns'/(i+'.json')
                if dest.exists():
                    old=json.loads(dest.read_text())
                    if old.get('source') in ('export','verified-export'):
                        report['already_imported']+=1
                        continue
                    if aligned(old,d):
                        report['same_branch']+=1
                    elif same_question(old,d):
                        report['answer_recoverable']+=1
                    else:
                        report['identity_unverified']+=1
                    if all(old.get(k) and norm(d[k]).startswith(norm(old[k])) for k in ('q','a')) and abs(d['time']-old['time'])<5:
                        report['matched_native']+=1
                    else:
                        mismatch.append(i)
                    reason=replacement(old,d)
                    if reason:
                        d.update(turn=old['turn'],source='verified-export')
                        (pathlib.Path(stage)/(i+'.verified')).write_text(json.dumps(d))
                    continue
                (pathlib.Path(stage)/(i+'.json')).write_text(json.dumps(d))
        if not report['files'] or not seen:raise ValueError('找不到與本次清單相符的對話')
        for file in pathlib.Path(stage).iterdir():
            dest=ROOT/'turns'/(file.stem+'.json')
            if file.suffix=='.verified':
                # Retain the native original. Never replace a newer reply or a live read.
                backup=ROOT/'originals'
                backup.mkdir(exist_ok=True)
                old=json.loads(dest.read_text())
                update=json.loads(file.read_text())
                if old.get('live') or not old.get('turn') or old['turn']!=update['turn']: continue
                reason=replacement(old,update)
                if not reason:continue
                # Preserve the original question when only the answer needed recovering.
                if reason=='repair' or (reason=='branch' and not update['q'].startswith(old['q'])):
                    update['q']=old['q']
                    file.write_text(json.dumps(update))
                try:os.link(dest,backup/dest.name)
                except FileExistsError:continue
                os.replace(file,dest)
                if reason=='repair':
                    report['recovered_answers']+=1
                    continue
                if reason=='branch':report['verified_replacements']+=1
                if any(len(update[k])>len(old[k]) for k in ('q','a')):report['extended']+=1
                if len(update['q'])>len(old['q']):report['extended_questions']+=1
                if len(update['a'])>len(old['a']):report['extended_answers']+=1
            else:
                try:os.link(file,dest)
                except FileExistsError:continue
                report['added']+=1
                added=json.loads(dest.read_text())
                if added.get('userOnly'):report['added_without_text_answer']+=1
                if added.get('attachmentOnly'):report['added_attachment_only']+=1
                if added.get('clockSkew'):report['added_clock_skew']+=1
    report.update(dict(unique=len(seen),mismatch=len(mismatch),missing=sum(not (ROOT/'turns'/(x+'.json')).exists() for x in allowed)))
    stamp=datetime.datetime.now().strftime('%Y%m%d-%H%M%S-%f')
    (ROOT/('import-'+stamp+'.json')).write_text(json.dumps(dict(report=report,mismatch=mismatch)))
    return dict(report)

if __name__=='__main__':
    ids=json.loads(subprocess.check_output(['node','candidates.mjs','ids'],cwd=HERE))
    print(json.dumps(ingest(pathlib.Path(sys.argv[1]),set(ids)),indent=2))
