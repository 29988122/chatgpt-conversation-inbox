"""Read-only comparison of an official export with the fixed incoming list and native samples."""
import argparse
import collections
import datetime
import json
import os
import pathlib
import subprocess
import tempfile

from import_export import HERE, ROOT, END, aligned, last_turn, same_question, norm, parts, records

from import_export import START


def compare_visible_turn(current, d, counts, variants):
    """Compare only the current, visible final turn. Keep the native cache untouched."""
    if not current or current.get('id')!=d['id'] or current.get('live'):
        counts['current_unverified']+=1
        return
    if current.get('source') in ('export','verified-export'):
        if not all(current.get(k)==d.get(k) for k in
                   ('turn','time','finish','exportQuestion','exportMessage','a')):
            counts['current_unverified']+=1
            return
        if current.get('q')!=d['q'] and not aligned(current,d):
            counts['current_unverified']+=1
            return
        counts['current_export']+=1
    elif aligned(current,d):
        counts['current_native']+=1
        if current.get('a')!=d['a']:
            counts['answer_variants']+=1
            if variants is not None:
                variants[d['id']]={k:d[k] for k in ('turn','time','finish','exportMessage','a')}
    else:
        counts['current_unverified']+=1
        return
    counts['current_verified']+=1
    if current.get('truncated'):counts['current_cut']+=1
    return True


def audit(archive, allowed, root=ROOT, *, variants=None, on_verified=None):
    counts=collections.Counter()
    seen=set()
    for fp in parts(archive):
        counts['files']+=1
        for c in records(fp):
            counts['records']+=1
            cid=c.get('conversation_id') or c.get('id')
            if cid not in allowed:
                continue
            if cid in seen:
                counts['duplicate']+=1
                continue
            seen.add(cid)
            if c.get('is_archived') or c.get('project_id'):
                counts['status_changed']+=1
                continue
            path=root/'turns'/(cid+'.json')
            current=json.loads(path.read_text()) if path.exists() else None
            old=current
            original=root/'originals'/path.name
            if original.exists():
                old=json.loads(original.read_text())
            if old and old.get('id')!=cid:
                counts['wrong_id']+=1
                continue
            if old and old.get('source')!='export':
                counts['native']+=1
            d=last_turn(c)
            if not d:
                counts['unresolved_existing' if old else 'unresolved_missing']+=1
                continue
            d['id']=cid
            in_range=START<=d['time']<=END and d['finish']<=END
            verified=compare_visible_turn(current,d,counts if in_range else collections.Counter(),variants if in_range else None)
            if verified and on_verified is not None:
                on_verified(counts['files']-1,current,d)
            if not in_range:
                counts['out_of_range']+=1
                continue
            if d.get('clockSkew'):counts['clock_skew']+=1
            if d.get('userOnly'):counts['without_text_answer']+=1
            if d.get('attachmentOnly'):counts['attachment_only']+=1
            if not old:
                counts['new']+=1
                if d['truncated']:counts['new_cut']+=1
                continue
            if old.get('source')=='export':
                counts['export_verified' if all(old.get(k)==d.get(k) for k in
                  ('q','a','time','finish','exportQuestion','exportMessage')) else 'export_diff']+=1
                continue
            if aligned(old,d):counts['same_branch']+=1
            elif same_question(old,d):counts['answer_recoverable']+=1
            else:counts['unverified_branch']+=1
            same_time=isinstance(old.get('time'),(float,int)) and abs(d['time']-old['time'])<5
            same_q=bool(old.get('q')) and norm(d['q']).startswith(norm(old['q']))
            same_a=bool(old.get('a')) and norm(d['a']).startswith(norm(old['a']))
            if d.get('exportQuestion')==old.get('turn'):counts['same_question_id']+=1
            if d.get('exportMessage')==old.get('turn'):counts['same_answer_id']+=1
            if same_time and same_q and same_a:
                counts['matched_native']+=1
            else:
                counts['native_diff']+=1
                if not same_time:counts['time_diff']+=1
                if not same_q:counts['question_diff']+=1
                if not same_a:counts['answer_diff']+=1
    counts.update({'candidates':len(allowed),'in_export':len(seen),'absent':len(allowed-seen)})
    return dict(counts)


def build_variants(archive, allowed, root=ROOT):
    """Opt-in local index for a complete, verified snapshot. Never save message bodies in logs."""
    variants={}
    counts=audit(archive,allowed,root,variants=variants)
    verified=counts.get('current_verified',0)
    if (not verified or counts.get('duplicate') or counts.get('current_cut')
        or verified+counts.get('out_of_range',0)!=len(allowed)):
        raise ValueError('清單未完整核對，保留原有對照檔')
    target=root/'answer-variants.json'
    # Publish only after checking the whole export. A failed rebuild keeps the prior version.
    data={'version':1,'verified':verified,'answers':variants}
    tmp=None
    try:
        with tempfile.NamedTemporaryFile(mode='w',dir=root,encoding='utf-8',delete=False) as f:
            tmp=pathlib.Path(f.name)
            json.dump(data,f,ensure_ascii=False,separators=(',',':'))
            f.flush()
            os.fsync(f.fileno())
        if not target.exists() or tmp.read_bytes()!=target.read_bytes():
            os.replace(tmp,target)
    finally:
        if tmp is not None:tmp.unlink(missing_ok=True)
    stamp=datetime.datetime.now().strftime('%Y%m%d-%H%M%S-%f')
    (root/('audit-'+stamp+'.json')).write_text(json.dumps(counts,indent=2))
    return counts


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('archive',type=pathlib.Path)
    parser.add_argument('--index-variants',action='store_true',
                        help='核對全部卡片後，另外保留同一輪的官方回答與統計回執')
    args=parser.parse_args()
    ids=json.loads(subprocess.check_output(['node','candidates.mjs','ids'],cwd=HERE))
    operation=build_variants if args.index_variants else audit
    print(json.dumps(operation(args.archive,set(ids)),indent=2))
