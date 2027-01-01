"""End-to-end local recovery with synthetic files, no account or network connection."""
import json
import os
import pathlib
import sqlite3
import subprocess
import tempfile
import zipfile

with tempfile.TemporaryDirectory() as tmp:
    os.environ['INBOX_HOME']=tmp
    import local_restore as recovery
    from import_export import last_turn, END
    root=pathlib.Path(tmp)
    (root/'turns').mkdir()
    (root/'pages').mkdir()
    def msg(role,text,parent,at,uid):
        return dict(parent=parent,message=dict(id=uid,author={'role':role},create_time=at,
                    content={'content_type':'text','parts':[text]}))
    conversations=[]
    for i in range(1,6):
        cid=f'00000000-0000-0000-0000-{i:012d}'
        at=int(END)-i*100
        conversations.append(dict(id=cid,current_node='b' if i!=4 else 'a',
            mapping={'a':msg('user','私人測試問題',None,at,'turn-'+str(i)),
                     'b':msg('assistant','私人測試答案','a',at+1,'answer-'+str(i))}))
    ids=[c['id'] for c in conversations]
    def turn(i):return root/'turns'/(ids[i]+'.json')
    (root/'source.json').write_text(json.dumps({'sections':[dict(sectionId='pinned',itemKeys=[])]}))
    def pages(n):
        data=[dict(id=ids[i],kind='chatgpt',updatedAt=END-i*100) for i in range(n)]
        (root/'pages'/'0.json').write_text(json.dumps({'threads':data}))
    pages(4)
    archive=root/'test.zip'
    with zipfile.ZipFile(archive,'w') as z:
        z.writestr('conversations-1.json',json.dumps(conversations[:2]))
        z.writestr('not-a-turn.json','invalid')
        z.writestr('folder/conversations-2.json',json.dumps(conversations[2:]))
    for i,c in enumerate(conversations[:4]):
        d=dict(last_turn(c),id=c['id'])
        if i==0:d.update(source='native',a='原始版本')
        turn(i).write_text(json.dumps(d))
    a=recovery.create_index(archive,set(ids[:4]),root)
    assert a=={'verified':4,'parts':2,'records':5}
    idx=root/recovery.INDEX
    assert not idx.stat().st_mode&0o077
    assert '私人' not in idx.read_text() and '原始' not in idx.read_text() and '\\u79c1' not in idx.read_text()
    old=idx.read_bytes()
    try:recovery.create_index(archive,set(ids),root)
    except ValueError:pass
    else:raise AssertionError('bad snapshot published')
    assert old==idx.read_bytes()
    db=sqlite3.connect(root/'inbox.sqlite')
    db.execute('CREATE TABLE cards(id TEXT PRIMARY KEY,detail TEXT,state TEXT)')
    db.execute('INSERT INTO cards VALUES(?, ?, ?)',(ids[0],turn(0).read_text(),'inbox'))
    db.commit()
    def take():
        result=subprocess.check_output(['node','pickup-cache.mjs','take'],cwd=recovery.HERE)
        assert b'private' not in result
        return json.loads(result)
    def no_lock():assert not (root/'intake.lock').exists()
    (root/'backoff').write_text(str(2000000000000))
    turn(0).unlink()
    assert take()=={'status':'complete','left':0,'database':1,'export':0,'parts':0,'unindexed':0,'restored':1}
    assert json.loads(turn(0).read_text())['a']=='原始版本'
    assert turn(0).stat().st_mode&0o077==0
    no_lock()
    print('PASS native cache restored exactly during cooldown using SQLite, no ZIP read')
    turn(1).unlink()
    r=take()
    assert r['status']=='complete' and r['parts']==1 and r['restored']==r['export']==1
    assert json.loads(turn(1).read_text())['a']=='私人測試答案'
    assert (root/'backoff').read_text()=='2000000000000'
    no_lock()
    pages(5)
    turn(2).unlink();turn(3).unlink()
    r=take()
    assert r['status']=='cooldown' and r['parts']==1 and r['restored']==2 and r['left']==r['unindexed']==1
    assert json.loads(turn(3).read_text())['userOnly'] and not turn(4).exists()
    no_lock()
    print('PASS two absent turns in one shard, unanswered preserved, other IDs remain throttled')
    pages(4)
    db.execute("UPDATE cards SET state='waiting'")
    db.commit()
    turn(0).unlink()
    assert take()['status']=='local_review' and not turn(0).exists()
    no_lock()
    db.execute("UPDATE cards SET state='inbox',detail=?",(json.dumps({'id':ids[0],'a':'新回覆'}),))
    db.commit()
    assert take()['status']=='local_review' and not turn(0).exists()
    no_lock()
    db.execute('DELETE FROM cards')
    db.commit()
    db.close()
    (root/'pause').touch()
    assert take()['status']=='paused' and not turn(0).exists()
    (root/'pause').unlink()
    (root/'intake.lock').mkdir()
    assert take()['status']=='busy' and not turn(0).exists()
    (root/'intake.lock').rmdir()
    with archive.open('ab') as f:f.write(b'changed')
    assert take()['status']=='local_review' and not turn(0).exists()
    no_lock()
    assert not recovery.write_private(turn(1),{'a':'不得覆寫'})
    assert json.loads(turn(1).read_text())['a']=='私人測試答案'
    assert not (root/'last-read-ms').exists()
    print('PASS pause, shared lock, changed ZIP, changed turn, waiting reply and write collision')
