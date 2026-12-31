import test from 'node:test';
import assert from 'node:assert/strict';

import { mapPoint, inBounds, pointerSamples, hitStroke, paintStroke, bindDraw, savePng } from '../src/assets/draw.js';
import { buildArcLut, buildTimeline, compressPause, prefixAt } from '../src/assets/animate.js';
import { parseColor } from '../src/assets/controls.js';
import { paintingRuns, appendTurn } from '../src/assets/scene.js';
const q = {kind:'vector',commands:[['M',0,0],['Q',100,0,0,0]],color:'#6d4aff',width:3};

test('缩放坐标映射与越界', () => {
  const rect = {left:20,top:30,width:500,height:350};
  assert.deepEqual(mapPoint({clientX:270,clientY:205},rect),[500,350]);
  assert.ok(inBounds([1000,700]));
  assert.ok(!inBounds([1000.01,700]));
  assert.ok(!inBounds([NaN,0]));
});

test('合并事件不去重，空列表回退到原事件', () => {
  const events = [{x:1},{x:1}];
  assert.deepEqual(pointerSamples({getCoalescedEvents:()=>events}),events);
  for (const e of [{},{getCoalescedEvents:()=>[]}]) assert.deepEqual(pointerSamples(e),[e]);
});

test('弧长查找覆盖回折与直线，按距离插值', () => {
  const lut = buildArcLut(q);
  assert.ok(Math.abs(lut.length - 100) < 1e-10);
  const [x,y] = prefixAt(lut.points,lut.distances,75).at(-1);
  assert.ok(Math.abs(x - 25) < 1e-10 && y === 0);
  assert.deepEqual(prefixAt([[0,0],[1,0],[10,0]],[0,1,10],5).at(-1),[5,0]);
  assert.deepEqual(prefixAt([[0,0],[1,1]],[0,0],0),[[0,0],[1,1]]);
});

test('真实采样时间与长停顿压缩，回合间隔及匀速', () => {
  const s = {kind:'freehand',points:[[0,0,0],[1,1,30],[2,2,5030]],start_ms:0,turn_no:1};
  const [a,b,c,d] = buildTimeline([s,{...s,start_ms:15000},{...q,turn_no:2},
    {...q,turn_no:2,commands:[['M',0,0],['L',200,0]]}]);
  assert.equal(compressPause(200),200);
  assert.deepEqual(a.times,[0,30,630]);
  assert.equal(b.start-a.end,600);
  assert.equal(c.start-b.end,450);
  assert.ok(Math.abs(d.duration - c.duration*2) < 1e-10);
});

function recording() {
  const calls = [];
  const ctx = {calls};
  for (const key of ['drawImage','fillRect','beginPath','moveTo','lineTo','quadraticCurveTo','stroke','arc','fill'])
    ctx[key] = (...args)=>calls.push([key,...args]);
  return ctx;
}
test('完整笔迹使用原始 Q，单点画实心圆', () => {
  const ctx = recording();
  paintStroke(ctx,q);
  assert.deepEqual(ctx.calls[2],['quadraticCurveTo',100,0,0,0]);
  paintStroke(ctx,{kind:'freehand',points:[[1,2,0]],width:3});
  assert.deepEqual(ctx.calls.at(-2),['arc',1,2,1.5,0,2*Math.PI]);
  assert.deepEqual(ctx.calls.at(-1),['fill']);
});

test('PNG 由独立白纸和全部原笔迹组成', t => {
  const ctx = recording();
  let clicked = false;
  globalThis.document = {createElement:tag=>tag==='canvas'
    ? {getContext:()=>ctx,toDataURL:type=>{assert.equal(type,'image/png');return 'data:';}}
    : {click:()=>{clicked=true;}}};
  t.after(()=>{delete globalThis.document;});
  savePng([q]);
  assert.deepEqual(ctx.calls[0],['fillRect',0,0,1000,700]);
  assert.equal(ctx.calls.at(-1)[0],'stroke');
  assert.ok(clicked);
});

function drawFixture(t, tools = {}, extra = {}) {
  const handlers = {}, controls = {}, requests = [];
  const ctx = recording();
  let captured;
  const canvas = {
    dataset:{sheetId:'test',revision:'0',opId:'first',csrf:'old',turnLimit:'50000',...extra},
    getContext:()=>ctx, getBoundingClientRect:()=>({left:0,top:0,width:1000,height:700}),
    addEventListener:(name,fn)=>handlers[name]=fn, setPointerCapture:id=>captured=id,
    hasPointerCapture:id=>captured===id, releasePointerCapture:()=>captured=null,
  };
  const realFetch = globalThis.fetch;
  t.after(()=>{
    globalThis.fetch=realFetch;
    delete globalThis.Image;
    delete globalThis.document;
    delete globalThis.window;
  });
  globalThis.Image = class { set src(value){ this.onload(); } };
  globalThis.window = {addEventListener:canvas.addEventListener};
  globalThis.document = {getElementById:id=>controls[id]??={hidden:id==='draw-finish-confirm',focus(){}},
    querySelector:key=>({value:key.includes('width')?'3':'#1b1f24'})};
  globalThis.fetch = async (url,options)=>{
    requests.push(JSON.parse(options.body));
    return {status:403,json:async()=>({code:'CSRF_EXPIRED',csrf:'fresh'})};
  };
  const draw = bindDraw(canvas, [], tools);
  const e = {button:0,pointerId:1,clientX:5,clientY:5,timeStamp:2};
  return {handlers,controls,requests,ctx,e,draw,canvas,get captured(){return captured;}};
}

test('仅结画原页确认，取消后画布不重绘，继续画并提交全部采样', async t => {
  const {handlers,controls,requests,ctx,e} = drawFixture(t);
  const finish = () => {
    const click = new Event('click',{cancelable:true});
    controls['draw-finish'].onclick(click);
    return click.defaultPrevented;
  };
  assert.equal(finish(),false);
  handlers.pointerdown(e);
  handlers.pointerup({...e,type:'pointerup',clientX:12,timeStamp:7});
  const calls = ctx.calls.length;
  assert.equal(finish(),true);
  assert.equal(controls['draw-finish-confirm'].hidden,false);
  controls['draw-finish-cancel'].onclick();
  assert.equal(controls['draw-finish-confirm'].hidden,true);
  assert.equal(ctx.calls.length,calls);
  assert.equal(requests.length,0);
  handlers.pointerdown({...e,timeStamp:12});
  handlers.pointerup({...e,type:'pointerup',timeStamp:12});
  await controls['draw-submit'].onclick();
  assert.deepEqual(requests[0].strokes,[
    {kind:'freehand',color:'#1b1f24',width:3,start_ms:0,points:[[5,5,0],[12,5,5]]},
    {kind:'freehand',color:'#1b1f24',width:3,start_ms:10,points:[[5,5,0]]},
  ]);
  assert.equal(finish(),true);
  controls['draw-clear'].onclick();
  assert.equal(controls['draw-finish-confirm'].hidden,true);
  assert.equal(finish(),false);
});

test('重启后保留画布与操作号，编辑换号，越界、取消和失焦收笔', async t => {
  const fixture = drawFixture(t);
  const {handlers,controls,requests,e} = fixture;
  handlers.pointerdown(e);
  assert.equal(fixture.captured,1);
  handlers.pointerup({...e,type:'pointerup'});
  const submit = controls['draw-submit'].onclick;
  await submit();
  assert.match(controls['draw-status'].textContent,/再次/);
  await submit();
  assert.deepEqual(requests[1],{...requests[0],csrf:'fresh'});
  assert.equal(requests[1].strokes[0].points.length,1);
  handlers.pointerdown(e);
  handlers.pointermove({...e,getCoalescedEvents:()=>[e,e,{...e,clientX:-1},e]});
  assert.equal(fixture.captured,null);
  handlers.pointerdown(e);
  handlers.pointercancel(e);
  assert.equal(fixture.captured,null);
  handlers.pointerdown(e);
  handlers.blur();
  assert.equal(fixture.captured,null);
  controls['draw-undo'].onclick();
  await submit();
  assert.notEqual(requests[2].op_id,'first');
  assert.deepEqual(requests[2].strokes.map(s=>s.points.length),[1,3,1]);
  controls['draw-clear'].onclick();
  assert.ok(controls['draw-submit'].disabled);
});

test('动画从白纸播放，暂停、变速、拖动、单步、回合、后台与成品导出', async t => {
  const {bindReplay} = await import('../src/assets/animate.js');
  const controls = {}, handlers = {}, offscreen = [], options = [];
  const ctx = recording();
  let callback, downloaded = false;
  const realFetch = globalThis.fetch;
  t.after(()=>{
    globalThis.fetch=realFetch;
    for (const key of ['Option','document','requestAnimationFrame','cancelAnimationFrame']) delete globalThis[key];
  });
  globalThis.Option = class { constructor(label,value){this.label=label;this.value=value;} };
  globalThis.requestAnimationFrame = fn=>{callback=fn;return 1;};
  globalThis.cancelAnimationFrame = ()=>{callback=null;};
  globalThis.document = {
    createElement(tag) {
      if (tag==='a') return {click(){downloaded=true;}};
      const ink = recording();
      offscreen.push(ink);
      return {getContext:()=>ink,toDataURL:()=>''};
    },
    addEventListener:(key,fn)=>handlers[key]=fn,
    getElementById:id=>controls[id.slice(7)]??={add:opt=>options.push(opt),value:'1'},
  };
  const strokes = [
    {kind:'freehand',points:[[1,2,0],[4,5,300]],start_ms:0,turn_no:1,author:'human',color:'#1b1f24',width:3},
    {...q,turn_no:2,author:'xiaolong'},
  ];
  const turns = [{turn_no:1,first_seq:1,author:'human'},{turn_no:2,first_seq:2,author:'xiaolong'}];
  globalThis.fetch = async url=>{
    assert.equal(url,'/api/sheets/id/replay');
    return {ok:true,json:async()=>({turns,strokes})};
  };
  await bindReplay({dataset:{stroke:'0',sheetId:'id'},getContext:()=>ctx});
  assert.deepEqual(options.map(o=>o.value),['',0,1]);
  assert.deepEqual(offscreen[0].calls,[['fillRect',0,0,1000,700]]);
  assert.equal(controls.progress.value,0);
  assert.match(controls.status.textContent,/白纸$/);
  controls.play.onclick();
  callback(performance.now()+50);
  assert.match(controls.status.textContent,/第 1 轮 · 先生 · 正在落笔/);
  assert.ok(ctx.calls.some(c=>c[0]==='lineTo'));
  assert.equal(controls.progress.value,0);
  controls.play.onclick();
  assert.equal(callback,null);
  controls.speed.value='4';
  controls.play.onclick();
  callback(performance.now()+100);
  assert.equal(controls.progress.value,1);
  document.hidden=true;
  handlers.visibilitychange();
  assert.equal(callback,null);
  controls.next.onclick();
  assert.equal(controls.progress.value,2);
  assert.match(controls.status.textContent,/第 2 轮 · 小龙$/);
  assert.equal(offscreen[0].calls.filter(c=>c[0]==='quadraticCurveTo').length,1);
  controls.prev.onclick();
  assert.equal(controls.progress.value,1);
  assert.match(controls.status.textContent,/第 1 轮 · 先生$/);
  controls.progress.value='0';
  controls.progress.oninput();
  assert.equal(offscreen[0].calls.at(-1)[0],'fillRect');
  controls.export.onclick();
  assert.ok(downloaded && offscreen[1].calls.some(c=>c[0]==='quadraticCurveTo'));
  controls.turn.value='1';
  controls.turn.onchange();
  assert.equal(controls.progress.value,1);
  assert.equal(controls.turn.selectedIndex,0);
});

test('自定义颜色支持六位 HEX、RGB，并拒绝越界输入',()=>{
  for (const c of ['#4AE70C','74,231,12','rgb(74, 231, 12)']) assert.equal(parseColor(c),'#4ae70c');
  for (const c of ['#ddd','0,0,256','3,-1,1','1.2,3,4']) assert.equal(parseColor(c),undefined);
});

test('缩放和平移后用实际纸张反算坐标，命中整笔删除仅限自己且未擦除的区域',()=>{
  const large = {width:2100,height:1600}, rect = {left:-220,top:-160,width:1050,height:800};
  assert.deepEqual(mapPoint({clientX:530,clientY:240},rect,large),[1500,800]);
  assert.ok(inBounds([2100,1600],large));
  const h = {kind:'freehand',points:[[1,1],[100,100]],width:5,clip:{x:1100,y:600,width:1000,height:700}};
  const start = appendTurn([], [h], 'human');
  const mixed = appendTurn(start,[q],'xiaolong');
  assert.equal(hitStroke(mixed,[1150,650],0),1);
  assert.equal(hitStroke(mixed,[50,50],0),undefined);
  const erased = appendTurn(mixed,[{kind:'freehand',erase:true,width:20,points:[[1150,650]]}],'human');
  assert.equal(hitStroke(erased,[1150,650],0),undefined);
  assert.equal(hitStroke(erased,[1170,670],0),1);
  const restored = appendTurn(erased,[{kind:'restore',target:3}],'human');
  assert.equal(hitStroke(restored,[1150,650],0),1);
  assert.equal(hitStroke(appendTurn(restored,[{kind:'delete',target:1}],'human'),[1150,650],0),undefined);
});

test('交错顺序、早先的两次橡皮、晚于橡皮的新笔和恢复共享同一合成规则',()=>{
  const eraser = {...q,erase:true};
  const a = appendTurn([], [q], 'xiaolong');
  const b = appendTurn(a, [q], 'human');
  const c = appendTurn(b, [eraser,q,eraser,q], 'xiaolong');
  const d = appendTurn(c, [eraser], 'human');
  function plan(strokes) {
    return paintingRuns(strokes).map(r=>{
      const cuts = [];
      for(let m=r.mask;m;m=m.next) cuts.push(m.stroke.seq);
      return [r.strokes.map(s=>s.seq),cuts];
    });
  }
  assert.deepEqual(plan(d),[[[1],[3,5]],[[2],[7]],[[4],[5]],[[6],[]]]);
  const e=appendTurn(d,[{kind:'restore',target:3},{kind:'delete',target:4}], 'xiaolong');
  assert.deepEqual(plan(e),[[[1],[5]],[[2],[7]],[[6],[]]]);
  const f=appendTurn(e,[{kind:'restore',target:7}],'human');
  assert.deepEqual(plan(f),[[[1],[5]],[[2,6],[]]]);
});

test('先生可超过 64 笔，撤销重做不丢笔，清空后可恢复',async t=>{
  const {handlers,controls,requests,e}=drawFixture(t);
  for(let i=0;i<65;i++) {
    handlers.pointerdown({...e,timeStamp:i});
    handlers.pointerup({...e,timeStamp:i,type:'pointerup'});
  }
  assert.equal(controls['draw-status'].textContent,'');
  controls['draw-undo'].onclick();
  controls['draw-redo'].onclick();
  await controls['draw-submit'].onclick();
  assert.equal(requests[0].strokes.length,65);
  controls['draw-clear'].onclick();
  for (let i=0;i<65;i++) controls['draw-redo'].onclick();
  await controls['draw-submit'].onclick();
  assert.deepEqual(requests[1].strokes,requests[0].strokes);
});

test('单笔可超旧采样限制，整轮采样和 JSON 字节在本地检查', async t=>{
  const {handlers,controls,requests,e,draw} = drawFixture(t,{}, {turnLimit:'20002',byteLimit:'90'});
  handlers.pointerdown(e);
  handlers.pointerup({...e, type:'pointerup', getCoalescedEvents:()=>Array(20005).fill({...e,clientX:6})});
  assert.equal(draw.scene()[0].points.length,20002);
  assert.match(controls['draw-status'].textContent,/采样上限/);
  assert.throws(()=>draw.apply({kind:'edit',targets:[1],patch:{points:[[1,2]]}}),/采样/);
  await controls['draw-submit'].onclick();
  assert.equal(requests.length,0);
  assert.match(controls['draw-status'].textContent,/过大/);
  assert.equal(draw.scene()[0].points.length,20002);
});

test('成组复制为一步，错误或越界变换不写入，锁定图层受保护', t=>{
  const {handlers,controls,e,draw} = drawFixture(t);
  for (let i=0;i<2;i++) {
    handlers.pointerdown({...e,timeStamp:i});
    handlers.pointerup({...e,timeStamp:i,type:'pointerup'});
  }
  const copy = [1,2].map(target=>({kind:'copy',targets:[target],patch:{dx:20,group:'副本'}}));
  assert.ok(draw.apply(copy));
  assert.equal(draw.scene().length,4);
  controls['draw-undo'].onclick();
  assert.equal(draw.scene().length,2);
  controls['draw-redo'].onclick();
  assert.equal(draw.scene().length,4);
  assert.throws(()=>draw.apply({kind:'edit',targets:[3,4],patch:{dx:-50}}),/纸面/);
  assert.equal(draw.scene().length,4);
  draw.apply({kind:'layer',layer:'月亮',op:'new'});
  draw.apply({kind:'edit',targets:[3,4],patch:{layer:'月亮'}});
  draw.apply({kind:'layer',layer:'月亮',op:'locked',value:true});
  assert.throws(()=>draw.apply({kind:'delete',target:4}),/解锁/);
  assert.equal(draw.scene().length,7);
});

test('刷新恢复同一标签草稿、重做及计时，失败后保留，交棒成功才清除',async t=>{
  let stored, next;
  const draft = {load:()=>structuredClone(stored), save:v=>{stored=structuredClone(v);return true;},
    clear:()=>{stored=undefined;}};
  const {handlers,controls,e,canvas} = drawFixture(t,{draft});
  handlers.pointerdown({...e,timeStamp:3000});
  handlers.pointerup({...e,timeStamp:3580,type:'pointerup',clientX:40});
  handlers.pointerdown({...e,timeStamp:3600});
  handlers.pointerup({...e,timeStamp:3750,type:'pointerup',clientX:80});
  controls['draw-undo'].onclick();
  await controls['draw-submit'].onclick();
  assert.equal(stored.steps.length,1);
  const restored = bindDraw(canvas,[],{draft});
  assert.match(controls['draw-status'].textContent,/已恢复/);
  controls['draw-redo'].onclick();
  handlers.pointerdown(e);
  handlers.pointerup({...e,timeStamp:20,type:'pointerup',clientX:110});
  assert.deepEqual(restored.scene().map(s=>s.start_ms),[0,600,750]);
  assert.equal(restored.scene().at(-1).points.at(-1)[2],18);
  assert.equal(stored.steps.length,3);
  globalThis.fetch = async ()=>({ok:true,json:async()=>({location:'/next'})});
  globalThis.location = {assign:path=>{next=path;}};
  t.after(()=>{delete globalThis.location;});
  await controls['draw-submit'].onclick();
  assert.equal(next,'/next');
  assert.equal(stored,undefined);
});
