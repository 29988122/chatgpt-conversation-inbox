"""Read a ChatGPT export locally, without credentials or a desktop integration."""
import argparse
import hashlib
import json
import math
import os
from pathlib import Path
import subprocess
import tempfile
import time

def create(source, root):
    os.umask(0o077)
    if root.resolve().is_relative_to(Path(__file__).resolve().parent):
        raise ValueError('Choose a private folder outside the repository')
    if root.exists():
        raise FileExistsError('Destination exists. Choose a new folder or reopen it without an export.')
    root.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=root.parent) as temp:
        stage=Path(temp)
        os.environ['INBOX_HOME']=temp
        def save(name,value):
            (stage/name).write_text(json.dumps(value,ensure_ascii=False,allow_nan=False),encoding='utf-8')
        save('window.json',dict(start=0,end=time.time()))
        import import_export as ie
        (stage/'turns').mkdir()
        (stage/'pages').mkdir()
        rows={}
        skipped=0
        for stream in ie.parts(source):
            for c in ie.records(stream):
                key=c.get('conversation_id') or c.get('id')
                if not isinstance(key,str) or not key or any(c.get(k) for k in ('is_archived','archived','project_id','projectId')):
                    skipped+=1
                    continue
                d=ie.last_turn(c)
                if not d or not all(math.isfinite(d[k]) and 0<=d[k]<=ie.END for k in ('time','finish')):
                    skipped+=1
                    continue
                # Never use an untrusted export ID as a path or as a cloud action target.
                cid=hashlib.sha256(key.encode()).hexdigest()
                if cid in rows and rows[cid]['updatedAt']>=d['finish']:
                    skipped+=1
                    continue
                rows[cid]=dict(id=cid,title=str(c.get('title') or '無標題'),kind='chatgpt',updatedAt=d['finish'])
                save('turns/'+cid+'.json',dict(d,id=cid))
        if not rows:
            raise ValueError('No supported conversations found in this export')
        save('pages/0.json',dict(threads=sorted(rows.values(),key=lambda r:-r['updatedAt'])))
        save('source.json',dict(sections=[dict(sectionId='pinned',itemKeys=[])],projects=[]))
        save('offline',True)
        stage.rename(root)
        print(f'Imported {len(rows)} conversations. Skipped {skipped} records.',flush=True)

if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('export',nargs='?',type=Path)
    parser.add_argument('--folder',type=Path,default=Path.home()/'.chatgpt-conversation-inbox')
    parser.add_argument('--port',type=int,default=8798)
    parser.add_argument('--import-only',action='store_true')
    args=parser.parse_args()
    root=args.folder.expanduser().absolute()
    if args.export:
        create(args.export,root)
    if not (root/'offline').is_file():
        parser.error('Provide a ChatGPT export ZIP or an existing offline folder')
    if not args.import_only:
        env=dict(os.environ,INBOX_HOME=str(root),PORT=str(args.port))
        os.execvpe('node',['node',str(Path(__file__).with_name('server.mjs').resolve())],env)
