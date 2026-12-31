import test from 'node:test';
import assert from 'node:assert/strict';
import { appendTurn, editingHistory, paintLayers, resolveScene } from '../src/assets/scene.js';
import { paintScene, paintStroke } from '../src/assets/paint.js';
import { buildTimeline, vectorPrefix } from '../src/assets/animate.js';
import { renderCanvasSvg } from '../src/svg.mjs';

const paper = {width:1000, height:700};
const v = {kind:'vector', color:'#091018', width:3.5, opacity:.8,
  commands:[['M',100,100],['L',120,100],['Q',120,120,100,100]]};
const linear = {type:'linear', colors:['#3910ac','#042096','#ca826d'], opacity:.3, coords:[100,100,120,120]};
const radial = {type:'radial', colors:['#ffffcc','#ef9086'], opacity:.5, coords:[200,100,20]};
const free = {kind:'freehand', color:'#01020e', width:5, start_ms:0, points:[[190,90,0],[200,100,10],[210,110,20]]};
const cut = {kind:'vector', width:10, erase:true, commands:[['M',110,100]]};
const layer = (name,op='new',value) => ({kind:'layer',layer:name,op,value});
const edit = (targets,patch) => ({kind:'edit',targets,patch});
const copy = (seq,patch={}) => ({kind:'copy',targets:[seq],patch});
const human = (a,...ops) => appendTurn(a,ops,'human');
const dragon = (a,...ops) => appendTurn(a,ops,'xiaolong');
const resolved = history => resolveScene(history,paper).strokes;
const invalid = (history,re) => assert.throws(() => resolved(history), e =>
  e.seq === history.length && re.test(e.message));

test('同名图层按作者分开，改名保留层内路径和遮罩，负层序位于默认纸面之下',()=>{
  const a = human([],layer('雾'),{...free,layer:'雾'},free);
  const b = dragon(a,layer('雾'),{...v,layer:'雾'},v);
  const c = human(b,{...cut,layer:'雾'},layer('雾','rename','浮云'),layer('浮云','order',-1),
    layer('浮云','opacity',.25),layer('雾'),{...v,layer:'雾'});
  const plan = paintLayers(c).map(l=>[l.author,l.name,l.opacity,
    l.runs.map(r=>[r.strokes.map(s=>s.seq),r.mask?.stroke.seq])]);
  assert.deepEqual(plan,[
    ['human','浮云',.25,[[[2],7]]],
    [null,'base',1,[[[3,6],undefined]]],
    ['xiaolong','雾',1,[[[5],undefined]]],
    ['human','雾',1,[[[12],undefined]]],
  ]);
  const d = human(c,layer('雾','visible',false),layer('浮云','opacity',0));
  assert.deepEqual(paintLayers(d).map(l=>l.name),['base','雾']);
  assert.equal(resolved(d).length,6);
  assert.equal(resolved(c).find(s=>s.seq===7).layer,'浮云');
  assert.equal(resolved(b)[0].layer,'雾');
});

test('按操作时点校验归属、锁定、删除、恢复和跨层移动，报错定位到绝对笔序',()=>{
  const a = human([],layer('光'),{...free,layer:'光'},free,{...cut,layer:'光'});
  for (const op of [edit([2],{dx:1}),copy(2),{kind:'delete',target:2},{kind:'restore',target:4}])
    invalid(dragon(a,op),/自己/);
  invalid(dragon(a,layer('光','visible',false)),/自己/);
  invalid(dragon(a,v,edit([5,3],{color:'#123456'})),/自己/);
  invalid(human(a,layer('base','order',9)),/默认/);
  invalid(human(a,layer('光','opacity',2)),/图层/);
  invalid(human(a,layer('光','order',2.2)),/图层/);
  invalid(human(a,layer('光','rename','base')),/名称/);
  invalid(human(a,layer('光')),/同名/);
  invalid(human(a,edit([3],{layer:'远山'})),/图层/);
  const b = human(a,layer('光','locked',true));
  for (const op of [edit([2],{dx:1}),copy(2),edit([3],{layer:'光'}),copy(3,{layer:'光'}),
    {kind:'delete',target:2},{kind:'restore',target:4},layer('光','rename','月'),
    layer('光','visible',false),{...v,layer:'光'},{...cut,layer:'光'}])
    invalid(human(b,op),/解锁/);
  const c = human(b,layer('光','locked',false),{kind:'delete',target:2});
  invalid(human(c,edit([2],{dx:1})),/删除/);
  invalid(human(c,layer('光','locked',true),{kind:'restore',target:7}),/解锁/);
  const d = human(c,{kind:'restore',target:7},{kind:'restore',target:4},edit([2],{layer:'base'}));
  assert.deepEqual(resolved(d).map(s=>s.seq),[2,3]);
  for (const target of [7,4]) invalid(human(d,{kind:'restore',target}),/恢复/);
});

test('组合变换、独立填色、复制与跨轮改路径都不改写原笔或旧回放',()=>{
  const a = human([],{...v,fill:linear,blur:2},{...free,fill:radial,noStroke:true});
  const snapshot = structuredClone(a);
  const b = dragon(a,v);
  const c = human(b,edit([1,2],{group:'龙',scale:2,rotate:90,pivot:[100,100],dx:100,dy:10}));
  const [s,t] = resolved(c);
  assert.deepEqual(s.commands,[['M',200,110],['L',200,150],['Q',160,150,200,110]]);
  assert.deepEqual(s.fill.coords,[200,110,160,150]);
  assert.deepEqual([s.group,t.group,s.width,t.width,s.blur],['龙','龙',7,10,4]);
  assert.deepEqual(t.points,[[220,290,0],[200,310,10],[180,330,20]]);
  assert.deepEqual(t.fill.coords,[200,310,40]);
  const d = human(c,copy(2,{dx:5}),edit([5],{commands:v.commands,fill:null,noStroke:false,color:'#cdcdcd'}),
    edit([1],{points:[[55,100],[10,50]],group:null}),{kind:'delete',target:2});
  const [first,other,duplicate] = resolved(d);
  assert.deepEqual([first.seq,first.turn_no,first.group,first.kind,first.commands],[1,1,undefined,'freehand',undefined]);
  assert.deepEqual([other.seq,other.turn_no,other.author],[3,2,'xiaolong']);
  assert.deepEqual([duplicate.seq,duplicate.turn_no,duplicate.author],[5,4,'human']);
  assert.deepEqual([duplicate.kind,duplicate.group,duplicate.fill,duplicate.points],['vector',undefined,undefined,undefined]);
  assert.deepEqual(duplicate.commands,v.commands);
  assert.equal(duplicate.color,'#cdcdcd');
  assert.deepEqual(resolved(d.slice(0,4)),resolved(c));
  assert.deepEqual(a,snapshot);
});

test('未指定旋转中心时，对整组控制点包围盒取中心',()=>{
  const a = dragon([],v,{...v,commands:[['M',140,140],['L',200,200]]});
  const [s,t] = resolved(dragon(a,edit([1,2],{rotate:180})));
  assert.deepEqual(s.commands,[['M',200,200],['L',180,200],['Q',180,180,200,200]]);
  assert.deepEqual(t.commands,[['M',160,160],['L',100,100]]);
});

test('二次扩纸后按编辑发生时的原点转换路径、渐变与旋转中心',()=>{
  const old = {x:100,y:50,width:500,height:400}, next = {x:20,y:10,width:700,height:500};
  const a = dragon([],{...v,clip:old,fill:linear});
  const b = dragon(a,{...edit([1],{rotate:90,pivot:[180,140]}),clip:next});
  assert.deepEqual(resolved(b)[0].clip,next);
  assert.deepEqual(resolved(b)[0].commands,[['M',180,140],['L',180,160],['Q',160,160,180,140]]);
  const [s] = resolved(dragon(b,edit([1],{dx:10,dy:25})));
  assert.equal(s.clip,undefined);
  assert.deepEqual(s.commands,[['M',210,175],['L',210,195],['Q',190,195,210,175]]);
  assert.deepEqual(s.fill.coords,[210,175,190,195]);
  assert.deepEqual(resolved(dragon(a,edit([1],{color:'#010203'})))[0].clip,old);
  assert.deepEqual(resolved(dragon(a,edit([1],{fill:radial})))[0].fill.coords,radial.coords);
  assert.deepEqual(resolved(a)[0].commands,v.commands);
});

test('路径、渐变及样式在变换之后检查，不能复制或改写橡皮与多笔路径',()=>{
  const a = dragon([],{...v,fill:linear},cut,{...v,noStroke:true,fill:radial});
  for (const op of [edit([1],{dx:-101}),edit([1],{dy:601}),copy(1,{dx:881}),edit([3],{dx:810}),
    edit([1],{pivot:[1010,0],rotate:1}),edit([1],{width:222}),edit([3],{fill:null}),
    edit([1],{group:'有 空格'}),edit([1],{commands:[['M',1,1],['L',-1,2]]}),
    edit([1,1],{rotate:1}),edit([1,3],{commands:v.commands}),copy(2),
    {...copy(1),targets:[1,3]},edit([2],{noStroke:true})])
    invalid(dragon(a,op),/./);
});

test('私密投影只保留对方最终可见路径及必要的遮罩，仍可继续编辑本人原稿',()=>{
  const a = human([],free,layer('光'),{...v,layer:'光'});
  const b = dragon(a,layer('光'),{...v,layer:'光',color:'#a1b2c3'},{...cut,layer:'光'},
    copy(5,{dx:12,color:'#7c839a'}),edit([5],{color:'#ef1234'}),{kind:'delete',target:7},
    layer('光','opacity',.6),layer('光','locked',true),layer('秘密'),{...v,layer:'秘密',color:'#ea8d2b'},
    layer('秘密','visible',false));
  const projected = editingHistory(b,'human');
  const encoded = JSON.stringify(projected);
  assert.doesNotMatch(encoded,/a1b2c3|7c839a|ea8d2b|秘密/);
  assert.match(encoded,/ef1234/);
  assert.deepEqual(projected.at(-1),{kind:'hidden',seq:b.length,turn_no:2});
  const apply = history => human(history,layer('光','rename','虹'),copy(3,{dx:5}),edit([1],{layer:'虹'}));
  for (const [original,filtered] of [[b,projected],[apply(b),apply(projected)]])
    assert.equal(renderCanvasSvg({strokes:filtered}),renderCanvasSvg({strokes:original}));
  assert.equal(apply(projected).at(-1).turn_no,3);
  invalid(human(projected,edit([5],{dx:1})),/自己/);
});

test('长路径和大批普通笔不设旧段数笔数限制，按回合保护派生复制量',()=>{
  const many = dragon([], ...Array(127).fill({...v,commands:[v.commands[0],...Array(65).fill(v.commands[2])]}));
  assert.equal(resolved(many).length,127);
  const source = human([],{...free,points:Array(100000).fill([100,100,0])});
  const manyCopies = Array(40).fill(copy(1));
  const normal = human(source,...manyCopies);
  assert.equal(resolveScene(human(normal,...manyCopies)).strokes.length,81);
  assert.throws(()=>resolveScene(human(source,...manyCopies,copy(1))),e=>e.seq===42 && /分轮/.test(e.message));
});

test('回放保留原始二次曲线，长路径只按段缓存，填色与操作之间不重复计算停笔',()=>{
  const q = {...v,commands:[['M',0,0],['Q',100,0,0,0]]};
  const [a,b,c,d] = buildTimeline(human([],{...free,noStroke:true,fill:linear},layer('山'),{...free,start_ms:25},q));
  assert.equal(a.duration,320);
  assert.equal(c.start-b.end,5);
  const [, [op,x,...tail]] = vectorPrefix(q.commands,d.distances,.5);
  assert.deepEqual([op,...tail],['Q',0,50,0]);
  assert.ok(Math.abs(x-50)<1e-9);
  const path = {...q,commands:[q.commands[0],...Array(10000).fill(q.commands[1])]};
  const [frame] = buildTimeline([path]);
  assert.equal(frame.distances.byteLength,path.commands.length*8);
  assert.equal(vectorPrefix(path.commands,frame.distances,1).length,path.commands.length);
});

test('Canvas 的渐变、柔边和两种透明度彼此独立，图层透明度只应用一次',t=>{
  const calls = [];
  function context() {
    const ctx = {};
    for (const op of ['clearRect','fillRect','drawImage','moveTo','lineTo','quadraticCurveTo','closePath','beginPath','fill','stroke'])
      ctx[op] = ()=>calls.push([op,ctx.globalAlpha,ctx.filter]);
    for (const op of ['createLinearGradient','createRadialGradient']) ctx[op] = (...args)=>{
      calls.push([op,...args]);
      return { addColorStop:(...stop)=>calls.push(['stop',...stop]) };
    };
    return ctx;
  }
  const ctx = context();
  globalThis.document = { createElement:()=>{ const c=context(); return {getContext:()=>c}; } };
  t.after(()=>{delete globalThis.document;});
  paintStroke(ctx,{...v,fill:linear,cap:'square',blur:2});
  assert.deepEqual(calls.filter(c=>c[0]==='stop'),[['stop',0,'#3910ac'],['stop',.5,'#042096'],['stop',1,'#ca826d']]);
  assert.deepEqual(calls.slice(-2),[['fill',.3,'blur(2px)'],['stroke',.8,'blur(2px)']]);
  assert.deepEqual([ctx.globalAlpha,ctx.filter,ctx.lineCap],[1,'none','square']);
  calls.length=0;
  const item = {...v,fill:radial,layer:'霞',noStroke:true};
  paintScene(ctx,dragon([],layer('霞'),layer('霞','opacity',.4),item,item),paper);
  assert.deepEqual(calls.find(c=>c[0]==='createRadialGradient'),['createRadialGradient',200,100,0,200,100,20]);
  assert.equal(calls.filter(c=>c[0]==='stroke').length,0);
  assert.equal(calls.filter(c=>c[0]==='fill').length,2);
  assert.deepEqual(calls.filter(c=>c[0]==='drawImage'),[['drawImage',.4,'none']]);
});

test('大量交错擦除按作者分别累计遮罩，每条擦痕在一帧中只绘制一次',t=>{
  const cuts = [];
  function context() {
    const ctx = {};
    for (const op of ['save','restore','clip','rect','clearRect','fillRect','drawImage','moveTo','lineTo',
        'quadraticCurveTo','closePath','beginPath','fill','stroke']) ctx[op] = ()=>{};
    ctx.arc = x => cuts.push([ctx,x]);
    return ctx;
  }
  globalThis.document = { createElement:()=>{ const c=context(); return {getContext:()=>c}; } };
  t.after(()=>{delete globalThis.document;});
  let history = [];
  for (let i=0; i<100; i++) {
    history = human(history,v,{...cut,commands:[['M',10,10]]});
    history = dragon(history,v,{...cut,commands:[['M',20,10]]});
  }
  paintScene(context(),history,{width:800,height:600});
  assert.equal(cuts.length,200);
  assert.equal(new Set(cuts.map(([ctx])=>ctx)).size,2);
  for (const ctx of new Set(cuts.map(([ctx])=>ctx)))
    assert.equal(new Set(cuts.filter(([c])=>c===ctx).map(([,x])=>x)).size,1);
});
