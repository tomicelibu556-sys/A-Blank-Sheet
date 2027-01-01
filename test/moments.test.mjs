import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {openStore} from '../src/store.mjs';
import {parseTurnDsl} from '../src/dsl.mjs';
import {resolveScene} from '../src/assets/scene.js';
import {renderCanvasSvg} from '../src/svg.mjs';

const dot = {kind:'freehand',color:'#b34152',width:10,points:[[40,40,0],[45,50,100]],start_ms:0};
const request = s=>({sheet_id:s.id,op_id:randomUUID(),expected_revision:s.revision,author:s.current_turn});
const note = (s,seq)=>({sheet_id:s.id,note_id:randomUUID(),author:'xiaolong',version:0,text:'看到啦',revision:s.revision,seq});
const fork = (s,seq)=>({sheet_id:s.id,seq,revision:s.revision,op_id:randomUUID()});
function fixture(t) {
  const db = openStore({filePath:':memory:'});
  t.after(()=>db.close());
  const pass = (s,ink,action='commitTurn')=>{
    const strokes = typeof ink==='string' ? parseTurnDsl(ink,undefined,s).strokes : ink;
    return db.applyOperation({...request(s),action,strokes});
  };
  return {db,pass};
}

test('从结画中途任一笔另画，保留扩纸、作者、剪贴、擦痕和笔号，不复制便签或后续历史', t=>{
  const {db,pass} = fixture(t);
  let s = db.createSheet({first_turn:'human',width:900,height:600});
  s = pass(s,[dot,{...dot,start_ms:150}]);
  s = db.expandSheet({...request(s),left:12,top:8});
  s = pass(s,'LAYER NEW 湖\n\nON 湖\nPEN #12a9cb 15\nM 0,60\nL 200,60\n\nON 湖\nERASE 12\nM 45,30\nL 45,80\n\nEDIT 4\nMOVE 2,2\n\nLAYER NEW 光\n\nLAYER CLIP 光 湖');
  s = db.expandSheet({...request(s),left:9,bottom:14});
  s = pass(s,[{kind:'edit',targets:[1],patch:{dx:40}},{kind:'delete',target:2}]);
  s = db.expandSheet({...request(s),top:10,right:60});
  s = pass(s,'ON 光\nM 50 50\nL 100 100','commitAndFinish');
  db.setCover({sheet_id:s.id,hidden:true,version:0});
  db.saveNote(note(s,1));
  db.saveNote(note(s));
  const original = db.getReplay(s.id);
  for (let n=1;n<=s.stroke_count;n++) {
    const req = fork(s,n), child = db.forkSheet(req), last = original.strokes[n-1];
    assert.deepEqual(db.forkSheet(req),child);
    assert.throws(()=>db.forkSheet({...req,title:'另一次'}),{code:'OP_CONFLICT'});
    assert.deepEqual(child.origin,{id:s.id,sheet_no:s.sheet_no,seq:n});
    assert.equal(child.turn_count,last.turn_no);
    assert.equal(child.current_turn,last.author==='human'?'xiaolong':'human');
    assert.equal(child.stroke_count,n);
    assert.equal(db.album().find(c=>c.id===child.id).hidden,true);
    assert.equal(db.lastTurn(child.id).last_seq,n);
    assert.deepEqual(db.notes(child.id),[]);
    assert.deepEqual(db.strokeNotes(child.id,child.revision),[]);
    const frame = db.getFrame(child.id), source = db.getFrame(s.id,n);
    assert.deepEqual(frame.strokes,source.strokes);
    assert.equal(renderCanvasSvg(frame),renderCanvasSvg(source));
    assert.throws(()=>pass(child,[{kind:'edit',targets:[last.seq],patch:{opacity:.2}}]),{statusCode:422});
    if (n===6) {
      const next = pass(child,[{kind:'edit',targets:[1],patch:{opacity:.4}}],'commitAndFinish');
      const {strokes,turns} = db.getReplay(next.id);
      assert.equal(turns.at(-1).first_seq,7);
      assert.equal(resolveScene(strokes,next).strokes.find(s=>s.seq===1).opacity,.4);
    }
  }
  assert.throws(()=>pass({...s,current_turn:'human'},[],'finish'),{code:'FINISHED'});
  assert.deepEqual(db.getReplay(s.id),original);
  assert.equal(db.listSheets().length,s.stroke_count+1);
});

test('只向本人开放便签编辑，版本冲突和改换笔序均保留原稿，未结画仅能看最近一轮',t=>{
  const {db,pass} = fixture(t);
  let s = pass(db.createSheet(),[dot,{...dot,start_ms:150}]);
  const n = note(s,1);
  db.saveNote(n);
  db.saveNote(n);
  assert.throws(()=>db.forkSheet(fork(s,1)),{code:'NOT_FINISHED'});
  assert.throws(()=>db.saveNote({...n,author:'human'}),{code:'NOT_AUTHOR'});
  assert.throws(()=>db.saveNote({...n,seq:2}),{code:'INVALID_INPUT'});
  const update = {...n,text:'看到两颗',version:1};
  db.saveNote(update);
  assert.throws(()=>db.saveNote({...update,text:'看到一颗'}),{code:'STALE_NOTE'});
  assert.equal(db.strokeNotes(s.id,s.revision,1)[0].version,2);
  assert.deepEqual(db.getSheet(s.id),s);
  s = pass(s,'M 10 10\nL 40 40');
  assert.throws(()=>db.saveNote(update),{code:'STALE_REVISION'});
  assert.throws(()=>db.moment(s.id,1,s.revision),{code:'NOT_FINISHED'});
  assert.deepEqual(db.strokeNotes(s.id,s.revision),[]);
  s = pass(s,[],'finish');
  assert.deepEqual(db.strokeNotes(s.id,s.revision).map(n=>n.text),['看到两颗']);
  assert.ok(!JSON.stringify(db.getReplay(s.id)).includes('看到两颗'));
  for (const seq of [0,-1,4,1.5]) assert.throws(()=>db.forkSheet(fork(s,seq)),{code:'INVALID_INPUT'});
});

test('先看落笔未揭晓前不能走便签、单帧或另画入口，接棒后新纸独立',t=>{
  const {db,pass} = fixture(t);
  db.setWatch({author:'xiaolong',version:0,enabled:true});
  const s = pass(db.createSheet(),[dot],'commitAndFinish');
  const req = fork(s,1);
  assert.throws(()=>db.moment(s.id,1,s.revision),{code:'NOT_REVEALED'});
  assert.throws(()=>db.saveNote(note(s,1)),{code:'NOT_REVEALED'});
  assert.throws(()=>db.forkSheet(req),{code:'NOT_REVEALED'});
  db.reveal({sheet_id:s.id,revision:s.revision,turn_no:1});
  const child = db.forkSheet(req);
  assert.equal(db.lastTurn(child.id).pending,false);
  assert.equal(db.getSheet(s.id).status,'finished');
});
