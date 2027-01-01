import test from 'node:test';
import assert from 'node:assert/strict';
import { bindDraw, hitStroke } from '../src/assets/draw.js';
import { buildTimeline } from '../src/assets/animate.js';
import { appendTurn, resolveScene } from '../src/assets/scene.js';
import { mayHaveCuts, mirrorBlock, mirrorBrushFill, reflectAcross } from '../src/assets/symmetry.js';
import { formatAction, parseTurnDsl, validateHumanStrokes, validateVectorStrokes } from '../src/dsl.mjs';
import { CANVAS } from '../src/protocol.mjs';

const axis = {x:500,y:350,angle:90};
const horn = 'PEN #6e455e 4 .6\nLINEAR 310,180 400,240 .8 red blue\nM 300,220\nQ 310,120 420,260\nL 380,280';
const mirror = 'MIRROR 500,350 90';
const line = 'M 10,20\nL 30,40';
const gradient = () => ({type:'linear',coords:[0,0,1000,700],colors:['#000000','#ffffff'],opacity:.6});

test('轴心可移，顺时针选择水平、垂直、斜轴，重复镜像还原',()=>{
  for (const [angle,expected] of [[0,[420,130]],[90,[380,270]],[45,[470,220]],[-45,[330,180]]])
    assert.deepEqual(reflectAcross({x:400,y:200,angle})(420,270),expected);
  for (const angle of [-36000,30.8,125,327.12]) {
    const r = reflectAcross({...axis,angle});
    assert.deepEqual(r(500,350),[500,350]);
    const [x,y] = r(...r(432.3456,125.6789));
    assert.ok(Math.abs(x-432.3456)<1e-9 && Math.abs(y-125.6789)<1e-9);
  }
});

test('每块一个笔号，控制点、渐变方向、闭合与轮廓随该笔镜像，往返为原生路径',()=>{
  const raw = [horn,mirror+'\n'+horn,line,'EDIT 2\nWIDTH 7'].join('\n\n');
  const parsed = parseTurnDsl(raw);
  assert.ok(parsed.ok);
  assert.deepEqual(parsed.locations,[1,7,14,17]);
  const [left,right,ordinary,edit] = parsed.strokes;
  assert.deepEqual(right.commands,[['M',700,220],['Q',690,120,580,260],['L',620,280]]);
  assert.deepEqual(right.fill.coords,[690,180,600,240]);
  assert.deepEqual(right.fill.colors,left.fill.colors);
  assert.equal(right.closed,true);
  assert.equal(right.opacity,.6);
  assert.ok(!Object.hasOwn(right,'mirror'));
  assert.deepEqual(ordinary,parseTurnDsl(line).strokes[0]);
  assert.deepEqual(edit.targets,[2]);
  const scene = resolveScene(appendTurn([],parsed.strokes,'xiaolong'),CANVAS);
  assert.deepEqual(scene.strokes.map(s=>s.width),[4,7,3]);
  assert.deepEqual(validateVectorStrokes(parsed.strokes).strokes,parsed.strokes);
  assert.deepEqual(parseTurnDsl(formatAction(right)).strokes,[right]);
  const radial = parseTurnDsl('MIRROR 0 0 45\nPEN NONE\nRADIAL 50,30 21 .7 red blue\n'+line).strokes[0];
  assert.deepEqual(radial.fill.coords,[30,50,21]);
  assert.equal(radial.noStroke,true);
  const solid = parseTurnDsl('MIRROR 0,150 0\nFILL red\n'+line+'\nZ').strokes[0];
  assert.deepEqual(solid.fill.coords,[]);
  assert.deepEqual(solid.commands,[['M',10,280],['L',30,260]]);
});

test('轴、路径、控制点和渐变原始或镜像越界均指向原文物理行，禁止隐式多笔和橡皮',()=>{
  for (const [block,offset] of [
    ['MIRROR 20, 90\n'+line,0],['MIRROR 0,0 36001\n'+line,0],['MIRROR -1,0 45\n'+line,0],
    ['MIRROR 1,1 1e999\n'+line,0],['MIRROR 501,0 45\n'+line,0],
    ['MIRROR 10,100 90\nM 10,0\nQ 21,1 15,0',2],
    ['MIRROR 10,100 90\nLINEAR 1,1 21,2 1 red blue\nM 1,1\nL 2,2',1],
    ['MIRROR 10,100 90\nM -10,0\nL 1,2',1],
    ['MIRROR 50,50 0\nMIRROR 0,0 0\n'+line,1],
    ['MIRROR 50,50 0\nERASE 8\n'+line,1],['ERASE 8\nMIRROR 0,0 0\n'+line,1],
    ['EDIT 1\nMIRROR 0,0 0\n'+line,1],['COPY 1\nMIRROR 0,0 0',1],
    [line+'\nMIRROR 0,0 0',2],
  ]) {
    const raw = (line+'\n\n\n'+block).replaceAll('\n','\r\n');
    const {ok,error} = parseTurnDsl(raw,undefined,{width:500,height:1450});
    assert.equal(ok,false,block);
    assert.deepEqual([error.stroke_no,error.line],[2,5+offset],block);
  }
});

test('面板追加独立的一笔，扩纸后的旧路径和填色转为当前纸面坐标，不携带组、擦痕或历史身份',()=>{
  const source = {...parseTurnDsl(horn).strokes[0],clip:{x:80,y:65},author:'xiaolong',seq:17,
    layer:'羽',group:'龙角',cuts:[{seq:22}],cutAfter:23};
  const before = structuredClone(source);
  const block = formatAction(mirrorBlock(source,axis));
  assert.ok(block.includes(mirror));
  const result = parseTurnDsl(block);
  assert.ok(result.ok);
  assert.equal(result.strokes.length,1);
  const [copy] = result.strokes;
  assert.equal(copy.layer,'羽');
  assert.deepEqual(copy.commands[1],['Q',610,185,500,325]);
  assert.deepEqual(copy.fill.coords,[610,245,520,305]);
  for (const key of ['clip','author','seq','group','cuts','cutAfter']) assert.ok(!Object.hasOwn(copy,key));
  assert.deepEqual(source,before);
});

test('镜像随笔移动柔化中心，保留半径和强度，明确拒绝镜像后越界的柔化',()=>{
  const source = parseTurnDsl('SOFTEN 320,180 51.5 7\n'+horn).strokes[0];
  const copy = mirrorBlock({...source,clip:{x:80,y:65}},axis);
  assert.deepEqual(copy.soft,{x:400,y:245,radius:51.5,blur:7});
  const mirrored = parseTurnDsl(formatAction(copy)).strokes[0];
  assert.deepEqual(mirrored.soft,{x:600,y:245,radius:51.5,blur:7});
  assert.deepEqual(source.soft,{x:320,y:180,radius:51.5,blur:7});
  const invalid = parseTurnDsl('MIRROR 50,50 90\nSOFTEN 160,30 12 1\n'+line);
  assert.equal(invalid.ok,false);
  assert.equal(invalid.error.line,2);
  assert.match(invalid.error.message,/镜像/);
});

test('面板排除活跃擦痕及移动旋转后的继承擦痕，保留无关图形和恢复后的路径',()=>{
  const dsl = [line,'M 240,220\nQ 300,220 310,280','ERASE 14\nM 20,30',
    'COPY 1\nMOVE 400,330\nROTATE 35','EDIT 1\nMOVE 200,90'].join('\n\n');
  const scene = appendTurn([],parseTurnDsl(dsl).strokes,'xiaolong');
  assert.equal(mayHaveCuts(scene.slice(0,3),1),true);
  assert.equal(mayHaveCuts(scene,1),true);
  assert.equal(mayHaveCuts(scene,2),false);
  assert.equal(mayHaveCuts(scene,4),true);
  const restored = appendTurn(scene,[{kind:'restore',target:3}],'xiaolong');
  assert.equal(mayHaveCuts(restored,1),false);
  assert.equal(mayHaveCuts(restored,4),false);
});

test('随图形渐变照顾偏轴首点与倾斜边界，但指定坐标越界时不擅改用户设置',()=>{
  const shifted = {...axis,x:300}, reflect = reflectAcross(shifted);
  const tap = {fill:gradient(),points:[[200,100,0]]};
  assert.equal(mirrorBrushFill(tap,shifted,reflect,CANVAS,false),undefined);
  assert.deepEqual(tap.fill,gradient());
  const fitted = mirrorBrushFill(tap,shifted,reflect,CANVAS,true);
  assert.deepEqual(fitted.coords,[400,100,300,350]);
  const shape = {fill:gradient(),points:[[130,150,0],[210,100,12],[180,210,20]]};
  const twin = mirrorBrushFill(shape,shifted,reflect,CANVAS,true);
  assert.deepEqual(twin.coords,[470,150,420,210]);
  assert.deepEqual(shape.fill.coords,[130,150,180,210]);
  assert.notEqual(twin.colors,shape.fill.colors);
});

function fixture(t,options = {},limit = 300) {
  const handlers = {}, controls = {};
  const ctx = {};
  for (const key of ['drawImage','fillRect','beginPath','moveTo','lineTo','stroke','arc','fill','closePath'])
    ctx[key] = ()=>{};
  ctx.createLinearGradient = () => ({addColorStop(){}});
  let stored;
  const draft = {load:()=>structuredClone(stored),save:d=>{ stored=structuredClone(d); return true; }};
  const canvas = {dataset:{turnLimit:String(limit)},getContext:()=>ctx,
    getBoundingClientRect:()=>({left:0,top:0,...CANVAS}),
    addEventListener:(name,fn)=>handlers[name]=fn,
    setPointerCapture(){},hasPointerCapture:()=>false};
  globalThis.document = {getElementById:id=>controls[id]??={},
    querySelector:key=>({value:key.includes('width')?'6':key.includes('opacity')?'0.75':'#5091c7'})};
  globalThis.window = {addEventListener:canvas.addEventListener};
  t.after(()=>{delete globalThis.document; delete globalThis.window;});
  const tools = {draft,symmetry:()=>axis,...options};
  const load = ()=>bindDraw(canvas,[],tools);
  const draw = load();
  const point = (clientX,clientY,timeStamp) => ({button:0,pointerId:1,clientX,clientY,timeStamp});
  const down = (...args)=>handlers.pointerdown(point(...args));
  const up = (...points)=>handlers.pointerup({...point(...points.at(-1)),type:'pointerup',
    getCoalescedEvents:()=>points.map(p=>point(...p))});
  const click = name => controls['draw-'+name].onclick();
  return {down,up,click,draw,load,tools,status:()=>controls['draw-status'].textContent};
}

test('手绘成对采样保留计时和独立样式，下一笔不丢时间，草稿撤销重做不拆组，选笔单侧修改',t=>{
  const {down,up,click,load,draw,tools} = fixture(t,{style:()=>({fill:gradient(),closed:true})});
  down(120,210,500);
  tools.symmetry = ()=>null;
  up([210,110,512],[210,110,512],[275,180,553]);
  down(60,100,559);
  up([120,140,602]);
  const [a,b,c] = draw.scene();
  assert.deepEqual(draw.scene().map(s=>s.start_ms),[0,53,112]);
  assert.deepEqual(buildTimeline(draw.scene()).map(s=>s.duration),[53,53,43]);
  assert.deepEqual(b.points,[[880,210,0],[790,110,12],[790,110,12],[725,180,53]]);
  assert.deepEqual(c.points.at(-1),[120,140,43]);
  assert.deepEqual(b.fill.coords,[1000,0,0,700]);
  assert.notEqual(a.fill,b.fill);
  assert.notEqual(a.points,b.points);
  assert.ok(validateHumanStrokes(draw.scene()).ok);
  assert.equal(hitStroke(draw.scene(),[120,210]),1);
  assert.equal(hitStroke(draw.scene(),[880,210]),2);
  click('undo');
  click('undo');
  const resumed = load();
  assert.equal(resumed.scene().length,0);
  click('redo');
  assert.equal(resumed.scene().length,2);
  click('redo');
  assert.equal(resumed.scene().length,3);
  resumed.apply({kind:'edit',targets:[2],patch:{width:2}});
  assert.deepEqual(resolveScene(resumed.scene()).strokes.map(s=>s.width),[6,2,6]);
  click('undo');
  assert.equal(resumed.scene().length,3);
});

test('镜像起点越界和指定渐变越界不占笔号、不清重做，越界采样同步停在纸内',t=>{
  const {down,up,click,draw,tools,status} = fixture(t,{symmetry:()=>({...axis,x:300})});
  down(120,20,100);
  up([200,20,120],[601,20,130],[450,20,140]);
  assert.match(status(),/纸边/);
  assert.deepEqual(draw.scene().map(s=>s.points.at(-1)),[[200,20,20],[400,20,20]]);
  click('undo');
  down(700,20,200);
  assert.match(status(),/镜像起点/);
  assert.equal(draw.locked(),false);
  tools.style = ()=>({fill:gradient()});
  down(120,20,220);
  assert.match(status(),/镜像渐变/);
  assert.equal(draw.scene().length,0);
  click('redo');
  assert.equal(draw.scene().length,2);
});

test('采样预算按两笔计算，剩余奇数只够单笔，停在最后完整的一对',t=>{
  const {down,up,draw,tools,status} = fixture(t,{},5);
  down(200,200,1);
  up([210,200,2],[250,300,3]);
  assert.deepEqual(draw.scene().map(s=>s.points.length),[2,2]);
  assert.match(status(),/采样上限/);
  down(200,200,4);
  assert.match(status(),/不足两笔/);
  tools.symmetry = ()=>null;
  down(200,200,6);
  assert.deepEqual(draw.scene().map(s=>s.points.length),[2,2,1]);
  assert.ok(validateHumanStrokes(draw.scene()).ok);
});
