import assert from 'node:assert/strict';
import test from 'node:test';
import {parseTurnDsl,formatAction,validateHumanStrokes} from '../src/dsl.mjs';
import {resolveScene,appendTurn,editingHistory} from '../src/assets/scene.js';
import {makeTurnFrames} from '../src/assets/turn-frames.js';
import {CANVAS} from '../src/protocol.mjs';

const path = 'PEN #113344 8\nM 0,100\nL 300,100';
const parse = raw=>{
  const result = parseTurnDsl(raw);
  assert.ok(result.ok,JSON.stringify(result.error));
  return result.strokes;
};
const add = (raw,previous=[])=>appendTurn(previous,parse(raw),'xiaolong');
const shape = events=>resolveScene(events,CANVAS).strokes;
test('SOFTEN 画笔、修改和移除往返，位于画内，重复和橡皮参数标到具体行',()=>{
  const strokes=parse('SOFTEN 25,100 48 .25\n'+path+'\n\nEDIT 1\nSOFTEN 95,100 24.5 6\n\nCOPY 1\nSOFTEN NONE');
  assert.deepEqual(parse(strokes.map(formatAction).join('\n\n')),strokes);
  const events=appendTurn([],strokes,'xiaolong');
  const [a,b]=shape(events);
  assert.deepEqual(a.soft,{x:95,y:100,radius:24.5,blur:6});
  assert.equal(b.soft,undefined);
  assert.equal(shape(events.slice(0,1))[0].soft.blur,.25);
  assert.equal(shape(add('EDIT 1,3\nSOFTEN NONE',events))[0].soft,undefined);
  for(const cmd of ['1,1 0 2','1,1 1025 2','1,1 8 .1','-1,0 50 2','1001,20 1 5','1,1 2 49','4,2 NaN 2']) {
    const result=parseTurnDsl(path+'\n\nEDIT 1\nSOFTEN '+cmd);
    assert.equal(result.ok,false);
    assert.equal(result.error.line,6);
  }
  for(const cmd of ['SOFTEN NONE','SOFTEN 2,3 20 2\nSOFTEN 2,3 40 6','ERASE 3\nSOFTEN 2,3 20 2'])
    assert.equal(parseTurnDsl(cmd+'\nM 1,1\nL 3,3').ok,false);
  const human = {kind:'freehand',color:'#222222',width:3,start_ms:0,points:[[1,2,0]],soft:{...a.soft,label:'不保留'}};
  assert.deepEqual(validateHumanStrokes([human]).strokes[0].soft,a.soft);
  assert.equal(validateHumanStrokes([{...human,soft:{...a.soft,x:Infinity}}]).ok,false);
});
test('扩纸后仅柔化不揭开旧纸边缘，复制、旋转和缩放会带走柔化中心与强度',()=>{
  const clip = {x:100,y:50,width:420,height:310};
  const old = add(path);
  old[0].clip=clip;
  const current=add('EDIT 1\nSOFTEN 95,150 32 4',old);
  const [ink]=shape(current);
  assert.deepEqual(ink.clip,clip);
  assert.deepEqual(ink.soft,{x:-5,y:100,radius:32,blur:4});
  const edited = add('COPY 1\nPIVOT 100,150\nROTATE 90\nSCALE 1.5\nMOVE 50,30',current);
  const [,copy]=shape(edited);
  assert.deepEqual(copy.soft,{x:150,y:172.5,radius:48,blur:6});
  assert.deepEqual(copy.commands,[['M',150,180],['L',150,630]]);
  assert.deepEqual(shape(edited)[0],ink);
  assert.deepEqual(resolveScene(editingHistory(edited,'human')).strokes.map(s=>s.soft),[ink.soft,copy.soft]);
  const steps=makeTurnFrames(edited.map(s=>s.seq===3?{...s,turn_no:2}:s),2,CANVAS).steps;
  assert.deepEqual(steps[0].find(s=>s.soft).soft,ink.soft);
  assert.deepEqual(steps[1].find(s=>s.soft).soft,copy.soft);
  assert.throws(()=>shape(add('EDIT 1\nSOFTEN 100,150 1024 8\nSCALE 1.1',current)),/局部柔化/);
});
test('局部柔化只在自己的未锁定笔迹上生效，锁定、删除和跨作者都拒绝',()=>{
  const prior=add('LAYER NEW 月影\n\nON 月影\n'+path);
  const edit=parse('EDIT 2\nSOFTEN 55,100 20 3');
  const apply=(strokes,author)=>shape(appendTurn(strokes,edit,author));
  assert.throws(()=>apply(prior,'human'),/自己/);
  assert.throws(()=>apply(add('LAYER LOCKED 月影 on',prior),'xiaolong'),/锁/);
  assert.throws(()=>apply(add('DELETE 2',prior),'xiaolong'),/删除/);
  assert.equal(apply(prior,'xiaolong')[0].soft.blur,3);
});
