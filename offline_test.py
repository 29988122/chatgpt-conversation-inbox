import json, os, pathlib, subprocess, sys, tempfile, zipfile
with tempfile.TemporaryDirectory() as tmp:
    path=pathlib.Path(tmp)
    root=path/'library'
    def message(role,text,parent=None):
        return dict(parent=parent,message=dict(author=dict(role=role),content=dict(content_type='text',parts=[text]),create_time=1700000000))
    conv=dict(id='../../outside',current_node='b',mapping={'a':message('user','question'),'b':message('assistant','answer','a')})
    with zipfile.ZipFile(path/'demo.zip','w') as z:
        z.writestr('conversations-001.json',json.dumps([conv,dict(conv,id='archived',is_archived=True),dict(conv,id='project',project_id='demo')]))
    cmd=[sys.executable,'-B','offline.py',str(path/'demo.zip'),'--folder',str(root),'--import-only']
    subprocess.run(cmd,check=True)
    assert subprocess.run(cmd,capture_output=True).returncode!=0
    assert len(list((root/'turns').iterdir()))==1
    subprocess.run(['node','--input-type=module','-e',"""
import assert from 'node:assert/strict'
import {act,snapshot} from './store.mjs'
const {cards,local}=snapshot()
assert(local);assert.equal(cards.length,1)
const {id,q,a}=cards[0]
assert.equal(q,'question');assert.equal(a,'answer')
assert.throws(()=>act({action:'reply',id,value:'blocked'}))
const undo=act({id,action:'done'})
assert.equal(snapshot().cards[0].state,'done')
act({id,action:'undo',undo})
assert.equal(snapshot().cards[0].state,'inbox')
"""],env=dict(os.environ,INBOX_HOME=str(root)),check=True)
print('PASS isolated export, path handling, exclusion, overwrite refusal and offline undo')
