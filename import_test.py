import os, pathlib, tempfile, zipfile, json
with tempfile.TemporaryDirectory() as tmp:
    os.environ['INBOX_HOME']=tmp
    import import_export as ie
    root=pathlib.Path(tmp)
    (root/'turns').mkdir()
    def conv(i):
        def msg(role,text,at,parent):
            return dict(parent=parent,message=dict(author=dict(role=role),content=dict(content_type='text',parts=[text]),create_time=at))
        return dict(id=str(i)*36,current_node='b',mapping={'a':msg('user','問題',1798000000,None),'b':msg('assistant','選到的答案',1798000001,'a'),'c':msg('assistant','別的分支',1798000002,'a')})
    allowed={str(i)*36 for i in [1,2,4]}
    native=root/'turns'/('2'*36+'.json')
    native.write_text(json.dumps(dict(turn='abc',q='問題',a='選到',time=1798000000,truncated=True)))
    p=root/'export.zip'
    with zipfile.ZipFile(p,'w') as z:
        z.writestr('conversations-000.json',json.dumps([conv(1),conv(2),conv(3)]))
        z.writestr('folder/conversations-001.json',json.dumps([dict(conv(4),is_archived=True),conv(1)]))
        z.writestr('../excluded.txt','no')
    from export_audit import audit
    original=json.loads(native.read_text())
    original['id']='2'*36
    native.write_text(json.dumps(original))
    before=audit(p,allowed|{'5'*36},root)
    assert before['new']==before['matched_native']==before['status_changed']==1
    assert before['absent']==before['duplicate']==1 and before['records']==5
    r=ie.ingest(p,allowed)
    assert r['added']==r['extended']==r['matched_native']==r['duplicate']==r['missing']==1
    assert r['files']==2 and r['records']==5 and len(list((root/'turns').iterdir()))==2
    assert json.loads(native.read_text())['a']=='選到的答案'
    assert (root/'originals'/native.name).exists()
    assert not ie.ingest(p,allowed).get('added')
    after=audit(p,allowed,root)
    assert after['export_verified']==after['matched_native']==1
    corrupt=root/'turns'/('1'*36+'.json')
    restored=corrupt.read_text()
    corrupt.write_text(json.dumps(dict(json.loads(restored),a='changed')))
    assert audit(p,allowed,root)['export_diff']==1
    corrupt.write_text(restored)
    print('PASS read-only preflight and post-import comparison')
    print('PASS numbered ZIP, selected branch, ID filter, native backup, overlap, repeat import')
    # Match the observed 6,500-character question cap independently from the answer.
    cases=[]
    for i in (5,6,7,8,9):
        c=conv(i)
        msg=c['mapping']['a']['message']
        msg['content']['parts']=['問'*6500+'後段']
        if i==6:msg['create_time']-=30
        if i==7:c['current_node']='a'
        old=dict(turn='turn',q='問'*6500,a='選到的答案',time=1798000000,truncated=True)
        if i==8:old['a']=''
        if i==9:old['a']+='原文'
        (root/'turns'/(c['id']+'.json')).write_text(json.dumps(old))
        cases.append(c)
    source=root/'conversations.json'
    source.write_text(json.dumps(cases))
    ids={c['id'] for c in cases}
    r=ie.ingest(source,ids)
    # The current user-only turn is now explicitly represented. It may not replace an existing answer.
    assert r['extended_questions']==r['extended']==1 and r['mismatch']==4 and not r.get('unresolved')
    assert ie.last_turn(cases[2])['userOnly'] and not ie.last_turn(cases[2])['a']
    assert not r.get('extended_answers')
    for c in cases:
        d=json.loads((root/'turns'/(c['id']+'.json')).read_text())
        assert len(d['q'])==(6502 if c==cases[0] else 6500)
        if c==cases[3]:assert d['a']==''
    assert not ie.ingest(source,ids).get('extended')
    print('PASS question-only truncation, timestamp drift, unanswered turn, missing answer, no shortening')
    import io
    # One user-only native turn may be repaired only with the very same question node.
    qid='1a2b3c4d-0000-0000-0000-abcd12345678'
    repairs=[]
    for i,case in enumerate(('ok','other-turn','other-question','different-time','edited')):
        c=conv('a')
        c['id']='b'*35+str(i)
        c['mapping']['a']['message']['id']=qid
        old=dict(id=c['id'],turn=qid,time=1798000000,q='問題',a='',types=['userMessage'])
        if case=='other-turn':old['turn']='other'
        if case=='other-question':old['q']='另一題'
        if case=='different-time':old['time']-=60
        if case=='edited':old['live']=True
        (root/'turns'/(c['id']+'.json')).write_text(json.dumps(old))
        repairs.append(c)
    source.write_text(json.dumps(repairs))
    r=ie.ingest(source,{c['id'] for c in repairs})
    assert r['recovered_answers']==1 and r['identity_unverified']==4 and r['mismatch']==5
    for i,c in enumerate(repairs):
        d=json.loads((root/'turns'/(c['id']+'.json')).read_text())
        assert d['a']==('選到的答案' if i==0 else '')
    assert json.loads((root/'originals'/(repairs[0]['id']+'.json')).read_text())['a']==''
    large={'text':'漢'*1200000}
    assert list(ie.records(io.StringIO(json.dumps([{},large,{}],ensure_ascii=False))))==[{},large,{}]
    for x in ('[{},]','[{','[{} {}]','[{}] [{}]'):
        try:list(ie.records(io.StringIO(x)))
        except ValueError:pass
        else:raise AssertionError('invalid array accepted')
    print('PASS verified node-only repair, mismatches preserved, large records and malformed arrays')
    # A prompt after an earlier answer is not paired with the previous answer.
    single=conv('d')
    single['mapping']['last']={'parent':'b','message':{'author':{'role':'user'},'id':qid,
      'content':{'content_type':'text','parts':['未回答的問題']},'create_time':1798000002}}
    single['current_node']='last'
    one=ie.last_turn(single)
    assert one['userOnly'] and one['q']=='未回答的問題' and one['a']=='' and one['turn']==qid
    test=conv('f')
    test['mapping']['a']['message']['content']={'content_type':'multimodal_text','parts':[{'asset_pointer':'private'}]}
    test['mapping']['b']['message']['create_time']=1797999999
    check=ie.last_turn(test)
    assert check['attachmentOnly'] and check['attachments']==1 and check['clockSkew'] and check['a']=='選到的答案'
    assert 'private' not in str(check)
    test['mapping']['b']['message']['create_time']=1797000000
    assert ie.last_turn(test) is None
    branch=conv('e')
    branch['mapping']['a']['message']['id']=qid
    branch['mapping']['b']['message']['content']['parts']=['字'*35000]
    new=ie.last_turn(branch)
    new['id']=branch['id']
    old=dict(id=branch['id'],q='問題',a='字'*20000,turn=qid,time=1798000000,finish=1798000001,truncated=True)
    assert ie.replacement(old,new)=='branch'
    assert ie.replacement(dict(old,turn='other'),new) is None
    assert ie.replacement(dict(old,finish=1798000010),new) is None
    assert ie.replacement(dict(old,live=True),new) is None
    assert len(new['a'])==35000 and not new['truncated']
    print('PASS no answer substitution, attachment-only, clock skew, branch proof and full response')
    from export_audit import build_variants
    # Different wordings on the same turn remain available separately, including after a retry.
    fresh=conv('a')
    fresh['mapping']['a']['message']['id']='user-node'
    fresh['mapping']['b']['message']['id']='answer-node'
    other=conv('b')
    other['mapping']['a']['message']['id']='second'
    other['mapping']['b']['message']['id']='second-answer'
    fixed={c['id'] for c in (fresh,other)}
    paths=[root/'turns'/(c['id']+'.json') for c in (fresh,other)]
    raw=dict(id=fresh['id'],turn='user-node',time=1798000000,finish=1798000001,
             q='問題',a='原生版回答',truncated=False)
    paths[0].write_text(json.dumps(raw))
    paths[1].write_text(json.dumps(dict(ie.last_turn(other),id=other['id'])))
    source.write_text(json.dumps([fresh,other]))
    r=build_variants(source,fixed,root)
    assert r['current_verified']==2 and r['current_native']==r['current_export']==r['answer_variants']==1
    assert json.loads(paths[0].read_text())==raw
    idx=root/'answer-variants.json'
    assert not idx.stat().st_mode&0o077
    saved=idx.read_text()
    assert set(json.loads(saved)['answers'])=={fresh['id']}
    assert json.loads(saved)['answers'][fresh['id']]['a']=='選到的答案'
    ts=idx.stat().st_mtime_ns
    build_variants(source,fixed,root)
    assert idx.stat().st_mtime_ns==ts
    for bad in (dict(raw,turn='different'),dict(raw,finish=0),dict(raw,live=True),
                dict(raw,truncated=True),dict(raw,q='別的問題')):
        paths[0].write_text(json.dumps(bad))
        try:build_variants(source,fixed,root)
        except ValueError:pass
        else:raise AssertionError('unverified alternate text published')
        assert idx.read_text()==saved
    paths[0].write_text(json.dumps(raw))
    for wrong in ([fresh],[fresh,other,other],[fresh,dict(other,is_archived=True)]):
        source.write_text(json.dumps(wrong))
        try:build_variants(source,fixed,root)
        except ValueError:pass
        else:raise AssertionError('partial alternate text published')
        assert idx.read_text()==saved
    print('PASS complete branch-verified answer comparisons, private files, no overwrite on partial inputs')
