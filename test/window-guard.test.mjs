import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { acknowledgeDraft, earlierVersions, tabDraft } from '../src/assets/drafts.js';
import { announceRevision, watchRevision, draftFile } from '../src/assets/window-guard.js';

function tab(t) {
  const items = new Map(), handlers = {}, channels = [], sent = [];
  globalThis.window = {
    addEventListener(type,fn) { handlers[type] = fn; },
    sessionStorage: {
      get length() { return items.size; },
      key: i => [...items.keys()][i],
      setItem: (k,v) => items.set(k,v),
      getItem: k => items.get(k),
      removeItem: k => items.delete(k),
    },
    BroadcastChannel:class {
      constructor() { channels.push(this); }
      postMessage(data) { sent.push(data); }
      close() { this.closed = true; }
    },
  };
  t.after(() => { delete globalThis.window; });
  return {handlers, channels, sent};
}

test('广播只发画纸和正式版本，忽略他纸、旧消息和非整数，页面恢复时重新通报',t=>{
  const {handlers,channels,sent} = tab(t);
  const sheetId = randomUUID(), revision = 3, current = {sheetId,revision};
  let stale = false;
  watchRevision(sheetId,String(revision),()=>{stale=true;});
  assert.deepEqual(sent,[current]);
  const incoming = data => channels[0].onmessage({data});
  for (const data of [null,{},current,{sheetId:randomUUID(),revision:9},{sheetId,revision:'9'},
    {sheetId,revision:Infinity},{sheetId,revision:-1},{sheetId,revision:4.2}]) incoming(data);
  assert.deepEqual(sent,[current]);
  incoming({sheetId,revision:1});
  assert.equal(stale,false);
  assert.deepEqual(sent,[current,current]);
  incoming({sheetId,revision:4});
  assert.equal(stale,true);
  handlers.pagehide();
  assert.ok(channels[0].closed);
  handlers.pageshow({persisted:true});
  assert.equal(channels.length,2);
  assert.deepEqual(sent,[current,current,current]);
  announceRevision(sheetId,4);
  assert.deepEqual(sent.at(-1),{sheetId,revision:4});
  assert.ok(channels[2].closed);
});

test('浏览器未提供跨窗口通知和暂存时仍可进入画室',t=>{
  tab(t);
  delete window.BroadcastChannel;
  delete window.sessionStorage;
  const id = randomUUID();
  watchRevision(id,0,()=>assert.fail());
  announceRevision(id,1);
  assert.deepEqual(earlierVersions(id,'human',8),[]);
  assert.equal(tabDraft(id,'human',1).save({steps:[[]]}),false);
});

test('只有同一画纸的成功回执能清理该页签对应旧稿，未交棒的其他版本仍可找回',t=>{
  tab(t);
  const id = randomUUID(), otherId = randomUUID(), receipt = randomUUID();
  const x = n => tabDraft(id,'xiaolong',n);
  const human = tabDraft(id,'human',1), other = tabDraft(otherId,'xiaolong',1);
  const pending = {text:'M 0,0',batch:'L 5,0',receipt};
  for (const draft of [x(1),human,other]) draft.save(pending);
  x(2).save({text:'M 2,2'});
  x(4).save({text:'M 4,4'});
  acknowledgeDraft(id,1,receipt);
  acknowledgeDraft(id,3,randomUUID());
  assert.deepEqual(x(1).load(),pending);
  assert.deepEqual(earlierVersions(id,'xiaolong',3),[2,1]);
  acknowledgeDraft(id,3,receipt);
  assert.equal(x(1).load(),undefined);
  assert.deepEqual(earlierVersions(id,'xiaolong',5),[4,2]);
  for (const draft of [human,other]) assert.deepEqual(draft.load(),pending);
  x(1).save({text:'POST 后仍在编辑'});
  acknowledgeDraft(id,3,receipt);
  assert.deepEqual(x(1).load(),{text:'POST 后仍在编辑'});
});

test('旧稿另存含原始动作、撤销分组或待合入指令，不带凭证和操作号',()=>{
  const id = randomUUID(), internal = {csrf:'secret',opId:randomUUID(),receipt:randomUUID(),attempted:'commitTurn'};
  const raw = {steps:[[{points:[[1,2,0]]}],[{kind:'layer'},{kind:'copy'}]],redo:[[{kind:'edit'}]]};
  const human = draftFile(id,'human','3',{...raw,...internal});
  assert.deepEqual(human.strokes,raw.steps.flat());
  assert.deepEqual(human.stepSizes,[1,2]);
  assert.deepEqual(human.redo,raw.redo);
  const old = {text:'M 1,2',batch:'M 9,8\nQ ',style:{color:'#be185d',width:12,opacity:.5}};
  const commands = draftFile(id,'xiaolong','3',{...old,...internal});
  for (const [key,value] of Object.entries(old)) assert.deepEqual(commands[key],value);
  for (const data of [human,commands]) {
    assert.equal(data.sheetId,id);
    assert.equal(data.revision,3);
    for (const key of Object.keys(internal)) assert.ok(!Object.hasOwn(data,key));
  }
});
