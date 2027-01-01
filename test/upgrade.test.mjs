import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmSync, existsSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { openStore } from '../src/store.mjs';
import { createServer } from '../src/server.mjs';
import { indexLines } from '../src/assets/editor.js';
import { tabDraft } from '../src/assets/drafts.js';

for (const version of [2,3,4,5,6]) test(`v${version} 启动升级前拍下含 WAL 的备份，旧画与旧回执可用，端口占用时跳过升级`,async t=>{
  const root=mkdtempSync(join(tmpdir(),'sheet-migration-')), filePath=join(root,'simulated.sqlite');
  const dir=join(root,'backups'), db=openStore({filePath});
  const {id}=db.createSheet({title:'模拟纸张',first_turn:'xiaolong',width:900,height:600});
  const first={sheet_id:id,author:'xiaolong',op_id:randomUUID(),expected_revision:0,action:'commitTurn',
    strokes:[{kind:'vector',commands:[['M',10,10],['Q',85,55,105,10]],width:3,color:'#214799'}]};
  const receipt=db.applyOperation(first);
  const before=db.getFrame(id);
  db.close();
  const legacy=new DatabaseSync(filePath);
  legacy.exec(`DROP TABLE stroke_notes; DROP TABLE origins; ${version < 5 ? 'DROP TABLE studio;' : ''}
    ${version < 4 ? 'DROP TABLE unseen_turns; DROP TABLE watch_settings;' : ''}
    ${version < 3 ? 'DROP TABLE notes; DROP TABLE covers;' : ''} PRAGMA user_version=${version};`);
  const occupied=createServer({filePath:':memory:',port:0}), app=createServer({filePath,port:0});
  t.after(async()=>{
    await occupied.close();
    await app.close();
    legacy.close();
    rmSync(root,{force:true,recursive:true});
  });
  await occupied.start();
  await assert.rejects(createServer({filePath,port:occupied.port}).start(),{code:'EADDRINUSE'});
  assert.equal(legacy.prepare('PRAGMA user_version').get().user_version,version);
  assert.ok(!existsSync(dir));
  await app.start();
  await app.close();
  const copies=()=>readdirSync(dir).filter(s=>s.endsWith('.sqlite'));
  assert.equal(copies().length,1);
  assert.match(copies()[0], /^before-v7-/);
  const old=new DatabaseSync(join(dir,copies()[0]),{readOnly:true});
  try {
    assert.equal(old.prepare('PRAGMA user_version').get().user_version,version);
    assert.equal(old.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
    assert.equal(old.prepare('SELECT count(*) AS n FROM strokes').get().n,1);
    assert.equal(old.prepare('SELECT count(*) AS n FROM operations').get().n,2);
  } finally { old.close(); }
  assert.equal(legacy.prepare('PRAGMA user_version').get().user_version,7);
  const studio = legacy.prepare('SELECT id FROM studio').get().id;
  assert.match(studio,/^[a-f0-9]{32}$/);
  await app.start();
  await app.close();
  assert.equal(copies().length,1);
  const upgraded=openStore({filePath});
  try {
    assert.equal(upgraded.studioId,studio);
    if (version < 5) assert.notEqual(upgraded.studioId,db.studioId);
    else assert.equal(upgraded.studioId,db.studioId);
    assert.deepEqual(upgraded.getFrame(id),before);
    assert.deepEqual(upgraded.applyOperation(first),receipt);
    upgraded.applyOperation({sheet_id:id,op_id:randomUUID(),author:'human',expected_revision:1,
      action:'commitAndFinish',strokes:[{kind:'freehand',width:5.5,color:'#c12c44',start_ms:0,points:[[10,15,0]]}]});
    assert.deepEqual(upgraded.getFrame(id,1).strokes,before.strokes);
    assert.equal(upgraded.getReplay(id).turns.length,2);
  } finally { upgraded.close(); }
});

test('指令行号映射保留空行、缩进、Unicode 及未完成笔',()=>{
  const raw='\n PEN 松绿 1.5\nM 1,2\nL 8,9\n \n\nM 100,60\nQ 200\n';
  const {offsets,blocks}=indexLines(raw);
  assert.equal(blocks.length,2);
  assert.deepEqual(blocks.map(b=>b.first),[1,6]);
  assert.equal(raw.slice(blocks[1].start,blocks[1].end),'M 100,60\nQ 200');
  assert.equal(raw.slice(offsets[7]).trim(),'Q 200');
});

test('页签草稿按画纸、画者与版本隔离，禁用暂存会明确返回失败',t=>{
  const values=new Map();
  global.window={sessionStorage:{
    get length(){return values.size;}, key:i=>[...values.keys()][i],
    setItem:(k,v)=>values.set(k,v),getItem:k=>values.get(k),removeItem:k=>values.delete(k)
  }};
  t.after(()=>{delete global.window;});
  const a=tabDraft('a','human',0), b=tabDraft('b','human',1);
  assert.ok(a.save({steps:[123]}));
  assert.ok(b.save({steps:[456]}));
  assert.equal(tabDraft('a','xiaolong',0).load(),undefined);
  assert.deepEqual(a.load().steps,[123]);
  tabDraft('a','xiaolong',1);
  tabDraft('a','human',2);
  assert.deepEqual(a.load().steps,[123]);
  a.clear();
  assert.equal(a.load(),undefined);
  assert.deepEqual(b.load().steps,[456]);
  window.sessionStorage.setItem=()=>{throw Error('quota');};
  assert.equal(b.save({steps:[789]}),false);
  assert.deepEqual(b.load().steps,[456]);
  b.clear();
  assert.equal(b.load(),undefined);
});
