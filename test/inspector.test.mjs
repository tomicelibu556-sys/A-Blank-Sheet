import test from 'node:test';
import assert from 'node:assert/strict';
import { fillAxis, makeHitTest, pathText, readPath, strokeBounds } from '../src/assets/inspector.js';
import { paintLayers } from '../src/assets/scene.js';
import { hitStroke } from '../src/assets/draw.js';

const size = {width:800, height:500};
const vector = {kind:'vector',width:2,commands:[['M',0,1],['Q',15,22,30,48],['L',8,12]]};
const clip = {x:123,y:17,width:200,height:175};

test('路径编辑以当前纸面坐标往返，保留原始笔迹',()=>{
  const stroke = {...vector,clip};
  assert.equal(pathText(stroke),'M 123,18\nQ 138,39 153,65\nL 131,29');
  const edit = readPath(pathText(stroke),false,size);
  assert.deepEqual(edit.commands,[['M',123,18],['Q',138,39,153,65],['L',131,29]]);
  assert.deepEqual(vector.commands[0],['M',0,1]);
  const free = {points:[[.125,0,0],[1.5,2,45],[1.5,2,58]],clip};
  assert.deepEqual(readPath(pathText(free),true,size),{points:[[123.125,17],[124.5,19],[124.5,19]]});
  assert.deepEqual(free.points.at(-1),[1.5,2,58]);
});

test('编辑器可读写长路径并拒绝错误行',()=>{
  const long = {commands:[['M',0,0],...Array.from({length:300},(_,i)=>['L',i,i+1])]};
  assert.deepEqual(readPath(pathText(long),false,size),long);
  for(const input of ['M 0,0\nQ 5,6 3','M 1,2\nM 1,4','M 1,0\nL 801,0','M 1,0\nL 1,501'])
    assert.throws(()=>readPath(input,false,size),/第 2 行/);
  for(const input of ['','0,','-1,0','0,0,0','1e999,0','NaN,5'])
    assert.throws(()=>readPath(input,true,size));
});

test('渐变方向和组合中心按实际外框计算，计入控制点和扩纸偏移',()=>{
  const box = strokeBounds([{...vector,clip},{points:[[13,98],[45,48]]}]);
  assert.deepEqual(box,{left:13,top:18,right:153,bottom:98});
  assert.deepEqual(fillAxis('linear',box),[83,18,83,98]);
  assert.deepEqual(fillAxis('linear',box,'horizontal'),[13,58,153,58]);
  assert.deepEqual(fillAxis('linear',box,'diagonal'),[13,18,153,98]);
  assert.deepEqual(fillAxis('radial',box),[83,58,70]);
  assert.deepEqual(fillAxis('solid',box),[]);
});

test('命中选择遵循图层顺序、擦除蒙版、作者过滤和隐藏状态',()=>{
  const context = {};
  const dot = {author:'human',kind:'freehand',points:[[10,10]],width:24};
  const history = [
    {kind:'layer',author:'human',layer:'月亮',op:'new',seq:1},
    {...dot,seq:2,layer:'月亮',clip},
    {...dot,author:'xiaolong',seq:3,clip},
  ];
  let hit = makeHitTest(paintLayers(history),context);
  assert.equal(hit([133,27]).seq,2);
  assert.equal(hit([133,27],'xiaolong').seq,3);
  assert.equal(hit([133,27],'human','base'),undefined);
  assert.equal(hit([122,27]),undefined);
  assert.equal(hit([146,27]),undefined);
  assert.equal(hit([144,38]),undefined);
  assert.equal(makeHitTest(paintLayers([{...dot,cap:'square',clip}]),context)([144,38]).seq,1);
  history.push({...dot,points:[[133,27]],width:4,erase:true,layer:'月亮',seq:4});
  hit = makeHitTest(paintLayers(history),context);
  assert.equal(hit([133,27]).seq,3);
  assert.equal(hit([136,27]).seq,2);
  history.push({kind:'layer',author:'human',layer:'月亮',op:'visible',value:false,seq:5});
  assert.equal(makeHitTest(paintLayers(history),context)([136,27]).seq,3);
});

test('光层选取遵循下方图层边缘和擦痕，选取容差不会放大蒙版',()=>{
  const layer=(layer,op='new',value)=>({kind:'layer',layer,op,value});
  const dot={kind:'freehand',points:[[100,100]],width:100};
  const entries=[{...dot,author:'xiaolong'},layer('底'),{...dot,layer:'底',width:40},
    {...dot,erase:true,layer:'底',width:8},layer('光'),layer('光','clip','底'),
    layer('光','blend','screen'),{...dot,layer:'光'}];
  const history=entries.map((s,i)=>({author:'human',seq:i+1,...s}));
  const hit=makeHitTest(paintLayers(history),{});
  assert.equal(hit([100,100],null,null,8).seq,1);
  assert.equal(hit([121,100],null,null,8).seq,1);
  assert.equal(hit([115,100]).seq,8);
  assert.equal(hit([115,100],'human','底').seq,3);
  assert.equal(hit([100,100],'human','光',8),undefined);
  assert.equal(hitStroke(history,[100,100],8,'光'),undefined);
  assert.equal(hitStroke(history,[115,100],8,'光'),8);
});
