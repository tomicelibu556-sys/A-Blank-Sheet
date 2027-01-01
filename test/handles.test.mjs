import test from 'node:test';
import assert from 'node:assert/strict';
import { curvePath, curveKnots, curvePage, curvePatch, curvePreview } from '../src/assets/handles.js';
import { appendTurn, paintingRuns, resolveScene } from '../src/assets/scene.js';
import { formatAction, parseTurnDsl, validateHumanStrokes } from '../src/dsl.mjs';

const size = {width:1000,height:700};
const clip = {x:83,y:24,width:550,height:300};
const style = {width:8,color:'#1d3f7a'};
const ink = {...style,kind:'vector',commands:[['M',10,40],['Q',25,100,150,40],['L',380,80]]};
const edit = patch => ({kind:'edit',targets:[1],patch});
const shown = (path,spacing=36,page=0) => curvePage(path,curveKnots(path,spacing),page);

test('Q 控制点和端点分别修改，整条路径只平移一次，保持后续命令、渐变和旧历史',()=>{
  const stroke = {...ink,clip,closed:true,fill:{type:'linear',coords:[12,45,380,99],
    colors:['#ffffff','#001122'],opacity:.75}};
  const history = appendTurn([],[stroke],'xiaolong');
  const before = structuredClone(history);
  const path = curvePath(stroke);
  const [origin,control,anchor,bend] = shown(path);
  assert.deepEqual([origin.point,control.point,anchor.point,bend.point],[[93,64],[108,124],[233,64],[348,84]]);
  assert.equal(curvePatch(path,control,control.point),undefined);
  const action = edit(curvePatch(path,control,[132.5,195]));
  assert.deepEqual(action.patch.commands,[['M',93,64],['Q',132.5,195,233,64],['L',463,104]]);
  assert.deepEqual(parseTurnDsl(formatAction(action)).strokes,[action]);
  const changed = resolveScene(appendTurn(history,[action],'xiaolong'),size).strokes[0];
  assert.equal(changed.clip,undefined);
  assert.deepEqual(changed.fill,{...stroke.fill,coords:[95,69,463,123]});
  const moved = curvePatch(path,anchor,[265.75,57]);
  assert.deepEqual(moved.commands,[['M',93,64],['Q',108,124,265.75,57],['L',463,104]]);
  assert.equal(curvePreview(path,anchor,[265.75,57]),'M93,64 Q108,124 265.75,57 L 463 104');
  assert.deepEqual(history,before);
});

test('拖动手绘重复端点保留采样数，拉弯指定线段后仍可继续调 Q 和撤销',()=>{
  const points = [[10.125,40,0],[95,70,50],[230,100,90],[230,100,124]];
  const stroke = {...style,kind:'freehand',start_ms:0,points,clip};
  const history = appendTurn([],[stroke],'human');
  const path = curvePath(stroke), handles = shown(path);
  assert.equal(handles.length,5);
  const moved = edit(curvePatch(path,handles.at(-1),[321,121]));
  assert.deepEqual(moved.patch.points,[[93.125,64],[178,94],[321,121],[321,121]]);
  assert.ok(validateHumanStrokes([moved],size).ok);
  const bend = edit(curvePatch(path,handles[1],[130,72.25]));
  assert.ok(validateHumanStrokes([bend],size).ok);
  assert.equal(curvePreview(path,handles[1],[130,72.25]),'M93.125,64 Q130,72.25 178,94');
  const result = resolveScene(appendTurn(history,[bend],'human'),size).strokes[0];
  assert.equal(result.kind,'vector');
  assert.deepEqual(result.commands,[['M',93.125,64],['Q',130,72.25,178,94],['L',313,124],['L',313,124]]);
  const after = curvePath(result);
  assert.deepEqual(curvePatch(after,shown(after)[1],[125,180]).commands[1],['Q',125,180,178,94]);
  assert.deepEqual(resolveScene(history,size).strokes[0].points,points);
  assert.deepEqual(points.at(-1),[230,100,124]);
});

test('闭合边可以转成曲线，重合的首尾锚点在连接处一起移动',()=>{
  const path = curvePath({...ink,closed:true});
  const last = shown(path).at(-1);
  assert.equal(last.type,'bend');
  const patch = curvePatch(path,last,[60,230]);
  assert.deepEqual(patch.commands,[...ink.commands,['Q',60,230,10,40]]);
  const closed = curvePath({...ink,closed:true,...patch});
  const handles = shown(closed);
  assert.equal(handles.filter(h=>h.type==='anchor').length,3);
  assert.deepEqual(curvePatch(closed,handles[0],[20,70]).commands,
    [['M',20,70],['Q',25,100,150,40],['L',380,80],['Q',60,230,20,70]]);
  assert.equal(curvePreview(closed,handles[0],[20,70]),'M380,80 Q60,230 20,70 Q 25 100 150 40');
  const loop = curvePath({closed:true,commands:[['M',30,40],['Q',10,20,30,40]]});
  assert.equal(curvePreview(loop,shown(loop)[0],[22,55]),'M22,55 Q10,20 22,55');
});

test('密集手绘线只减少显示点，保留转折和原始坐标，单点也能移动',()=>{
  const points = Array.from({length:5001},(_,i)=>[i/10,60,i]);
  points.push([500,62,5001],[480,62,5002]);
  const path = curvePath({points});
  const sparse = curveKnots(path,50), dense = curveKnots(path,5);
  assert.ok(sparse.length<16 && dense.length>90);
  assert.deepEqual(sparse.slice(-3),[5000,5001,5002]);
  const moved = curvePatch(path,shown(path,50)[2],[50,40]);
  assert.equal(moved.points.length,points.length);
  assert.deepEqual(moved.points[499],[49.9,60]);
  assert.deepEqual(moved.points[500],[50,40]);
  assert.deepEqual(moved.points[501],[50.1,60]);
  const dot = curvePath({points:[[33,44,0]]});
  assert.equal(shown(dot).length,1);
  assert.deepEqual(curvePatch(dot,shown(dot)[0],[22,11]),{points:[[22,11]]});
});

test('长路径逐页覆盖每一个 Q，前后页衔接，能直接修改最后的控制点',()=>{
  const commands = [['M',10,30],...Array.from({length:1033},(_,i)=>['Q',i%510,40,i%516,80])];
  const path = curvePath({commands});
  const knots = curveKnots(path,200);
  const ids = [];
  for (let i=0; i<65; i++) {
    const handles = curvePage(path,knots,i);
    assert.ok(handles.length<=33);
    assert.equal(handles[0].index,i*16);
    for (const h of handles) if (h.type==='control') ids.push(h.to);
  }
  assert.deepEqual(ids,commands.slice(1).map((_,i)=>i+1));
  const tail = curvePage(path,knots,64).at(-2);
  const changed = curvePatch(path,tail,[391,28]);
  assert.deepEqual(changed.commands.slice(0,-1),commands.slice(0,-1));
  assert.deepEqual(changed.commands.at(-1),['Q',391,28,0,80]);
});

test('局部改形保留原擦除位置，整体移动仍带着缺口，可恢复且受作者及层锁保护',()=>{
  const start = appendTurn([],[ink,{kind:'vector',erase:true,width:18,commands:[['M',250,55]]}],'xiaolong');
  const path = curvePath(ink);
  const curve = edit(curvePatch(path,shown(path)[1],[40,180]));
  const reshape = appendTurn(start,[curve],'xiaolong');
  assert.equal(paintingRuns(reshape)[0].mask.stroke.seq,2);
  const moved = appendTurn(reshape,[edit({dx:20,dy:10})],'xiaolong');
  const mask = paintingRuns(moved)[0].mask;
  assert.equal(mask.stroke.seq,2);
  assert.deepEqual(mask.matrix.slice(-2),[270,65]);
  const restored = appendTurn(moved,[{kind:'restore',target:2}],'xiaolong');
  assert.ok(!paintingRuns(restored)[0].mask);
  assert.throws(()=>resolveScene(appendTurn(start,[curve],'human'),size),/自己/);
  const locked = appendTurn(start,[{kind:'layer',op:'new',layer:'雾'},edit({layer:'雾'}),
    {kind:'layer',op:'locked',layer:'雾',value:true}],'xiaolong');
  assert.throws(()=>resolveScene(appendTurn(locked,[curve],'xiaolong'),size),/解锁/);
});
