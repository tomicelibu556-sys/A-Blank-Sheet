import test from 'node:test';
import assert from 'node:assert/strict';
import { appendTurn, paintLayers } from '../src/assets/scene.js';
import { makeHitTest } from '../src/assets/inspector.js';
import { makeTurnFrames } from '../src/assets/turn-frames.js';

const size = { width:400, height:300 };
const human = (a,...ops) => appendTurn(a,ops,'human');
const dragon = (a,...ops) => appendTurn(a,ops,'xiaolong');
const layer = (layer,op='new',value) => ({kind:'layer',layer,op,value});
const dot = (x,y,props) => ({kind:'freehand',color:'#3153ac',width:32,points:[[x,y,0]],...props});
const cut = (x,y,props) => ({kind:'freehand',erase:true,width:8,points:[[x,y,0]],...props});
const edit = (seq,patch) => ({kind:'edit',targets:[seq],patch});
const copy = (seq,patch) => ({kind:'copy',targets:[seq],patch});
const restore = target => ({kind:'restore',target});
const hit = history => makeHitTest(paintLayers(history),{});
const project = (history,first) => JSON.parse(JSON.stringify(makeTurnFrames(history,first,size)));

test('旋转、缩放后按擦痕穿透选择下方的笔，恢复后重新命中原笔和副本',()=>{
  const clip = {x:20,y:15,width:200,height:150};
  const source = human([],dot(90,80,{clip}),cut(99,80,{clip}));
  const other = dragon(source,dot(205,193));
  const moved = human(other,copy(1,{dx:95,dy:80,rotate:90,scale:2}));
  const pick = hit(moved);
  assert.equal(pick([119,95]),undefined);
  assert.equal(pick([205,193]).seq,3);
  assert.equal(pick([205,199],'human','base',10),undefined);
  assert.equal(pick([205,202]).seq,4);
  assert.equal(pick([205,175]).seq,4);
  const second = human(moved,cut(205,175),edit(4,{dx:50}),restore(2));
  const again = hit(second);
  assert.equal(again([119,95]).seq,1);
  assert.equal(again([255,193]).seq,4);
  assert.equal(again([255,175]),undefined);
  assert.equal(hit(human(second,restore(5)))([255,175]).seq,4);
});

test('扩纸前的橡皮受旧纸边缘裁剪，副本旋转后仍只能穿过实际擦掉的一侧',()=>{
  const clip = {x:80,y:55,width:100,height:90};
  const source = human([],dot(1,20,{clip}),cut(0,20,{clip,width:18}));
  const pick = hit(human(source,copy(1,{dx:70,rotate:90})));
  assert.equal(pick([151,70]).seq,3);
  assert.equal(pick([151,79]),undefined);
});

test('扩纸前后各复制一次，回放让同一擦痕在两份副本上保留各自的裁剪方式',()=>{
  const clip = {x:80,y:55,width:100,height:90};
  const old = human([],dot(1,20),cut(0,20,{width:18}),copy(1,{dx:40})).map(s=>({...s,clip}));
  const both = human(old,copy(1,{dx:80}),{kind:'delete',target:1});
  const pick = hit(both);
  assert.equal(pick([115,75]),undefined);
  assert.equal(pick([155,75]).seq,4);
  const data = project(dragon(both,dot(290,155)),both.length+1);
  const [before,after] = data.base.filter(c=>c.cuts).map(c=>c.cuts[0]);
  assert.equal(before.slot,after.slot);
  assert.equal(before.unclipped,true);
  assert.equal(after.unclipped,undefined);
});

test('接棒回放只带可见笔所需的局部擦痕，隐藏旧位置、目标层旧橡皮及历史笔号',()=>{
  const before = human([],layer('私密'),dot(71,82,{layer:'私密',color:'#fedcba'}),
    cut(78,82,{layer:'私密',points:[[78,82,456789]],start_ms:765432}),
    layer('私密','visible',false),layer('新层'),cut(171,82,{layer:'新层'}),
    edit(2,{dx:100,dy:70,layer:'新层',color:'#112233'}));
  const history = human(before,copy(2,{dx:100}),restore(3));
  const saved = structuredClone(history);
  const result = project(history,before.length+1);
  assert.deepEqual(history,saved);
  assert.doesNotMatch(JSON.stringify(result),/私密|新层|fedcba|human|seq|turn_no|start_ms|456789|765432|\[78,82\]|\[171,82\]/);
  const cuts = result.base.filter(c=>c.erase);
  assert.equal(cuts.length,1);
  assert.equal(cuts[0].cutOnly,true);
  const mark = result.base.find(c=>c.color);
  assert.equal(mark.cuts[0].slot,cuts[0].slot);
  assert.equal(result.steps[0][0].cuts[0].slot,cuts[0].slot);
  assert.deepEqual(result.steps[1],[{slot:cuts[0].slot}]);
  assert.equal(result.paths.length,3);
  assert.deepEqual(result.base.map(c=>c.slot).sort(),[1,2,3]);
  assert.ok(mark.cutAfter < result.steps[0][0].slot);
  const next = project(dragon(history,dot(355,220)),history.length+1);
  assert.ok(next.base.every(c=>!c.erase && !c.cuts));
});

test('显示剪切来源时复用原路径，隐藏与恢复过程中不重复序列化手绘采样',()=>{
  const points = [[70,80,0],[75,80,111111],[80,80,222222]];
  const before = human([],layer('暗纹'),dot(75,80,{layer:'暗纹'}),
    cut(70,80,{layer:'暗纹',points}),layer('暗纹','visible',false),
    copy(2,{dx:90,layer:'base'}));
  const history = human(before,layer('暗纹','visible',true),layer('暗纹','visible',false),restore(3));
  const data = project(history,before.length+1);
  const detached = data.base.find(c=>c.erase);
  const shown = data.steps[0].find(c=>c.erase);
  assert.equal(detached.cutOnly,true);
  assert.equal(shown.cutOnly,undefined);
  assert.equal(shown.slot,detached.slot);
  assert.equal(shown.path,detached.path);
  assert.deepEqual(data.paths[shown.path],[[70,80],[75,80],[80,80]]);
  assert.deepEqual(data.steps.at(-1),[{slot:shown.slot}]);
  assert.doesNotMatch(JSON.stringify(data),/暗纹|111111|222222/);
});
