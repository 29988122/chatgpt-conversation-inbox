"""Recover missing fixed-snapshot turns without contacting ChatGPT or extracting ZIP attachments."""
import argparse
import hashlib
import io
import json
import os
import pathlib
import sqlite3
import subprocess
import sys
import tempfile
import zipfile

from export_audit import audit
from import_export import HERE, ROOT, PART, last_turn, records

INDEX='verified-parts.json'


def fingerprint(turn):
    # Node serializes whole-valued timestamps as integers.
    data={k:int(v) if isinstance(v,float) and v.is_integer() else v for k,v in turn.items()}
    raw=json.dumps(data,sort_keys=True,separators=(',',':')).encode('utf-8')
    return hashlib.sha256(raw).hexdigest()


def local_zip(root,p):
    if p.parent.resolve()!=root.resolve() or p.suffix.lower()!='.zip' or p.is_symlink() or not p.is_file():
        raise ValueError('僅支援拾頁私人資料夾內的官方 ZIP')
    s=p.stat()
    return [p.name,s.st_dev,s.st_ino,s.st_size,s.st_mtime_ns]


def write_private(dest,value,*,replace=False):
    tmp=None
    try:
        with tempfile.NamedTemporaryFile(dir=dest.parent,mode='w',delete=False) as out:
            tmp=pathlib.Path(out.name)
            json.dump(value,out,separators=(',',':'))
            out.flush()
            os.fsync(out.fileno())
        if replace:
            os.replace(tmp,dest)
        else:
            try:os.link(tmp,dest)
            except FileExistsError:return False
        return True
    finally:
        if tmp is not None:tmp.unlink(missing_ok=True)


def create_index(archive,allowed,root=ROOT):
    ref=local_zip(root,archive)
    rows={}
    def verified(n,current,exported):
        if not current.get('truncated'):
            rows[current['id']]=[n,fingerprint(current),fingerprint(exported)]
    counts=audit(archive,allowed,root,on_verified=verified)
    if (not allowed or rows.keys()!=allowed or counts.get('duplicate') or local_zip(root,archive)!=ref):
        raise ValueError('無法完整核對固定清單，已保留原索引')
    payload={'version':1,'archive':ref,'rows':rows}
    write_private(root/INDEX,payload,replace=True)
    return {'verified':len(rows),'parts':counts['files'],'records':counts['records']}


def fetch_local(root,requested,*,skip_database=False):
    manifest=json.loads((root/INDEX).read_text())
    if manifest.get('version')!=1:raise ValueError('未支援的索引版本')
    rows=manifest['rows']
    wanted=requested & rows.keys()
    found={}
    db_path=root/'inbox.sqlite'
    if wanted and not skip_database and db_path.is_file():
        db=sqlite3.connect(db_path.resolve().as_uri()+'?mode=ro',uri=True)
        try:
            for cid in wanted:
                item=db.execute('SELECT detail,state FROM cards WHERE id=?',(cid,)).fetchone()
                if not item:continue
                if item[1]=='waiting':raise ValueError('新回答尚待確認，保留現況')
                if not item[0]:continue
                data=json.loads(item[0])
                if data.get('id')!=cid or fingerprint(data) not in rows[cid][1:]:
                    raise ValueError('本機問答已變更，保留現況')
                found[cid]=data
        finally:db.close()
    db_count=len(found)
    missing=wanted-found.keys()
    parts_read=0
    if missing:
        ref=manifest['archive']
        p=root/ref[0]
        if local_zip(root,p)!=ref:raise ValueError('官方檔案已變更，請重新核對')
        with zipfile.ZipFile(p) as z:
            parts=[x for x in z.infolist() if PART.fullmatch(pathlib.PurePosixPath(x.filename).name)]
            for n in sorted({rows[cid][0] for cid in missing}):
                parts_read+=1
                with z.open(parts[n]) as raw,io.TextIOWrapper(raw,encoding='utf-8-sig') as src:
                    for c in records(src):
                        cid=c.get('conversation_id') or c.get('id')
                        if cid not in missing:continue
                        if cid in found or c.get('is_archived') or c.get('project_id'):
                            raise ValueError('來源狀態已變更')
                        data=last_turn(c)
                        if not data:raise ValueError('目前缺少可核對的最後一輪')
                        data['id']=cid
                        if fingerprint(data)!=rows[cid][2]:
                            raise ValueError('回答與核對當時不符')
                        found[cid]=data
        if found.keys()!=wanted or local_zip(root,p)!=ref:raise ValueError('缺少原始資料')
    return found,{'database':db_count,'export':len(found)-db_count,'parts':parts_read,'unindexed':len(requested-wanted)}


def restore(root,requested,key):
    def guard():
        if not key or (root/'intake.lock'/'pickup').read_text()!=key:
            raise ValueError('未持有擷取鎖')
        if (root/'pause').exists() or (root/'bridge').exists():
            raise ValueError('暫停或寫回中')
    guard()
    if not (root/INDEX).is_file():return {'restored':0}
    missing={cid for cid in requested if len(cid)==36 and all(c in '0123456789abcdef-' for c in cid)
             and not (root/'turns'/(cid+'.json')).exists()}
    data,counts=fetch_local(root,missing)
    recovered=0
    for cid,turn in data.items():
        guard()
        if write_private(root/'turns'/(cid+'.json'),turn):recovered+=1
    return {**counts,'restored':recovered}


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('command',choices=('index','restore','check'))
    parser.add_argument('archive',nargs='?',type=pathlib.Path)
    parser.add_argument('--zip-only',action='store_true')
    args=parser.parse_args()
    allowed=set(json.loads(subprocess.check_output(['node','candidates.mjs','ids'],cwd=HERE)))
    if args.command=='index':
        if not args.archive:parser.error('請指定已核對的本機 ZIP')
        return create_index(args.archive,allowed)
    if args.command=='check':
        data,counts=fetch_local(ROOT,allowed,skip_database=args.zip_only)
        return {**counts,'verified':len(data)}
    request=json.load(sys.stdin)
    return restore(ROOT,set(request['ids'])&allowed,request['key'])


if __name__=='__main__':
    try:print(json.dumps(main()))
    except (OSError,sqlite3.Error,ValueError,KeyError,TypeError,IndexError,zipfile.BadZipFile):
        print('本機還原核對未通過，未向雲端請求。請檢查索引、擷取鎖和來源版本。',file=sys.stderr)
        raise SystemExit(1)
