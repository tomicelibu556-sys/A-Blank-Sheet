import test from 'node:test';
import assert from 'node:assert/strict';
import { appendTurn, editingHistory, paintLayers, resolveScene, visibleLayers } from '../src/assets/scene.js';
import { paintScene } from '../src/assets/paint.js';
import { createTurnFrames, makeTurnFrames } from '../src/assets/turn-frames.js';

const paper = { width:300, height:200 };
const human = (a,...ops) => appendTurn(a,ops,'human');
const dragon = (a,...ops) => appendTurn(a,ops,'xiaolong');
const layer = (layer,op='new',value) => ({ kind:'layer',layer,op,value });
const clip = (child,source) => layer(child,'clip',source);
const blend = (name,mode) => layer(name,'blend',mode);
const edit = (id,patch) => ({ kind:'edit',targets:[id],patch });
const pen = (layer,color='#323889') => ({ kind:'freehand',layer,color,width:7,points:[[20,50],[120,50]] });
const cut = layer => ({ kind:'freehand',layer,erase:true,width:4,points:[[45,50]] });
const scene = history => resolveScene(history,paper);
const project = (history,start) => JSON.parse(JSON.stringify(makeTurnFrames(history,start,paper)));

test('剪贴和混合按作者与层号绑定，锁定的下层可引用，改名后同名新层互不干扰', () => {
  const before = dragon([],layer('底'),pen('底'),layer('光'),clip('光','底'),pen('光'));
  const old = human(before,layer('底'),pen('底'),layer('光'),layer('影'),layer('底','locked',true),
    clip('光','底'),clip('影','底'),blend('光','screen'),blend('影','multiply'),pen('光'),pen('影'));
  const snapshot = structuredClone(old);
  const history = human(old,layer('底','locked',false),layer('底','rename','龙身'),layer('底'),
    layer('光','rename','鳞'),layer('鳞','order',1),layer('龙身','opacity',.6));
  const plan = h => paintLayers(h).map(l => [l.author,l.name,l.clipTo,l.blend]);
  assert.deepEqual(plan(history),[
    [null,'base',undefined,undefined],['xiaolong','底',undefined,undefined],
    ['human','龙身',undefined,undefined],['human','鳞',6,'screen'],['xiaolong','光',1,undefined],
    ['human','影',6,'multiply'],['human','底',undefined,undefined]
  ]);
  assert.deepEqual(plan(editingHistory(history,'human')),plan(history));
  const detached = human(history,clip('鳞',null),blend('鳞','normal'),layer('鳞','order',-2));
  assert.equal('clipTo' in scene(detached).layers[0],false);
  assert.equal(scene(detached).layers[0].blend,'normal');
  assert.deepEqual(old,snapshot);
});

test('只允许本人下方的独立来源，拒绝自引、嵌套、越序、锁定与非法混合，并定位到出错笔', () => {
  const history = human(dragon([],layer('他人')),layer('纸'),layer('底'),layer('光'),layer('星'),clip('光','底'));
  function invalid(base,event,pattern) {
    assert.throws(() => scene(human(base,event)),e => e.seq === base.length+1 && pattern.test(e.message));
  }
  for (const source of ['base','他人','不存在','光','星',undefined,3,{}])
    invalid(history,clip('光',source),/来源/);
  invalid(history,clip('底','纸'),/嵌套/);
  invalid(history,clip('星','光'),/嵌套/);
  invalid(history,clip('base','底'),/默认/);
  invalid(history,layer('底','order',4),/下方/);
  invalid(history,layer('光','order',1),/上方/);
  for (const mode of [null,'toString','__proto__','overlay',['screen']]) invalid(history,blend('光',mode),/图层/);
  const locked = human(history,layer('光','locked',true));
  for (const event of [clip('光',null),clip('光','纸'),blend('光','multiply')]) invalid(locked,event,/解锁/);
  const rebound = human(history,clip('光','纸'),layer('底','order',6),clip('底','光'));
  assert.throws(() => scene(rebound),/嵌套/);
  // At equal order an older child sorts below a later source.
  const tied = human([],layer('光'),layer('底'),layer('底','order',0),clip('光','底'));
  invalid(tied,layer('底','order',1),/下方/);
  invalid(tied,layer('光','order',0),/上方/);
  assert.doesNotThrow(() => scene(human(tied,clip('光',null),layer('底','order',2))));
});

test('无有效来源时保留本人编辑能力，另一方的历史、选择和交棒投影不含剪贴层内容', () => {
  const empty = human([],layer('暗底'),cut('暗底'),layer('密纹'),clip('密纹','暗底'),
    blend('密纹','multiply'),pen('密纹','#9eeaaa'),cut('密纹'));
  const seen = human(empty,pen('暗底','#abe131'));
  const gone = human(seen,{kind:'delete',target:8});
  for (const h of [empty,gone,human(seen,layer('暗底','opacity',0)),human(seen,layer('暗底','visible',false)),
    human(seen,edit(8,{opacity:0})),human(seen,edit(8,{layer:'base'}))]) {
    assert.ok(scene(h).strokes.some(s => s.layer === '密纹'));
    assert.ok(!visibleLayers(scene(h)).some(l => l.name === '密纹'));
    assert.ok(!paintLayers(h).some(l => l.name === '密纹'));
    assert.doesNotMatch(JSON.stringify(editingHistory(h,'xiaolong')),/密纹|9eeaaa|multiply|clipTo/);
    assert.deepEqual(editingHistory(h,'human'),h);
    const next = human(h,edit(6,{color:'#fb6fab'}),layer('密纹','rename','隐画'),blend('隐画','screen'));
    const data = project(next,h.length+1);
    assert.deepEqual(data.steps.flat(),[]);
    assert.doesNotMatch(JSON.stringify(data),/密纹|9eeaaa|fb6fab|隐画|screen|multiply|clipTo/);
  }
  const restored = human(gone,{kind:'restore',target:9});
  assert.equal(paintLayers(restored).at(-1).clipTo,1);
  assert.equal(editingHistory(restored,'xiaolong')[5].displayLayer.clipTo,1);
});

// Record compositing, pen position and mask operations on in-memory canvases.
// A player blit of white paper counts as a full replacement of the viewport.
function canvas(screen=false) {
  const ctx = { log:[],globalAlpha:1,globalCompositeOperation:'source-over' };
  for (const op of ['beginPath','moveTo','lineTo','arc','rect','save','restore','transform','translate','clip'])
    ctx[op] = (...args) => ctx.log.push([op,...args]);
  ctx.stroke = ctx.fill = () => ctx.log.push(['ink',ctx.strokeStyle,ctx.globalAlpha,ctx.globalCompositeOperation]);
  ctx.fillRect = () => { ctx.log = ['paper']; };
  ctx.clearRect = () => { ctx.log = []; };
  ctx.drawImage = (source,...coords) => {
    const image = source.getContext().log.slice();
    if (screen && coords.length === 2 && image[0] === 'paper') ctx.log = image;
    else ctx.log.push(['image',ctx.globalAlpha,ctx.globalCompositeOperation,image]);
  };
  return { ...paper, getContext:() => ctx };
}

test('首笔逐步展开剪贴内容，改绑、隐藏重绘、恢复与撤销擦除的逐步回放等同完整画面', t => {
  globalThis.document = {createElement:() => canvas()};
  t.after(() => { delete globalThis.document; });
  const prior = dragon([],layer('暗'),layer('暗','visible',false),pen('暗','#eeee33'),layer('底'),pen('底'));
  const before = human(prior,layer('底'),layer('光'),clip('光','底'),blend('光','screen'),
    pen('光','#bbbbaa'),cut('光'),layer('影'),clip('影','底'),pen('影','#abbacc'),
    layer('另层'),layer('另层','order',0),pen('另层'),layer('另层','visible',false));
  const start = before.length+1;
  const history = human(before,pen('底','#884422'),cut('底'),layer('底','rename','轮廓'),
    layer('轮廓','opacity',.25),blend('光','multiply'),layer('轮廓','visible',false),
    edit(10,{color:'#ec1234'}),edit(10,{color:'#687791'}),blend('光','screen'),layer('光','order',3),
    layer('轮廓','visible',true),{kind:'restore',target:start+1},{kind:'delete',target:start},
    edit(10,{color:'#aabbff'}),{kind:'restore',target:start+12},edit(start,{opacity:0}),
    edit(10,{color:'#ab1246'}),edit(start,{opacity:.75}),clip('光','另层'),layer('另层','visible',true),
    clip('光',null),blend('光','normal'),{kind:'restore',target:11},edit(start,{layer:'另层'}),
    edit(start,{layer:'轮廓'}),clip('光','轮廓'),layer('另层','visible',false),clip('光','另层'),
    clip('光','轮廓'),layer('另层','visible',true),pen('光'));
  const data = project(history,start);
  assert.doesNotMatch(JSON.stringify(data),/ec1234|eeee33|暗|另层|轮廓|human|xiaolong|seq/);
  const source = data.steps[0].find(c => c.draw).layer;
  assert.notEqual(source,6);
  assert.deepEqual(data.steps[0].filter(c => c.clipTo).map(c => c.clipTo),[source,source]);
  const viewport = canvas(true), player = createTurnFrames(data,viewport);
  function compare(n,fraction=0) {
    player.render(n,fraction);
    const full = history.slice(0,start-1+n);
    if (fraction) full.push({ ...history[start-1], points:[[20,50],[20+100*fraction,50]] });
    const expected = canvas().getContext();
    paintScene(expected,full,paper);
    assert.deepEqual(viewport.getContext().log,expected.log,'第 '+n+' 步，进度 '+fraction);
  }
  compare(0,.4);
  compare(0);
  for (let n=1; n<=player.count; n++) compare(n);
  for (const n of [7,19,2,0,player.count]) compare(n);
  compare(0,.75);
});

test('同源多层的反复显隐只传来源样式，路径与子层绑定不重复展开', () => {
  const children = Array.from({length:100},(_,i) => [layer('光'+i),clip('光'+i,'底'),pen('光'+i)]).flat();
  const before = human([],layer('底'),pen('底'),...children);
  const toggles = Array.from({length:500},(_,i) => layer('底','visible',!!(i%2)));
  const data = project(human(before,...toggles),before.length+1);
  assert.equal(data.base.filter(c => c.clipTo === 1).length,100);
  assert.equal(data.paths.length,101);
  assert.equal(data.steps.flat().length,toggles.length);
});

test('交错蒙版只计算重复采样，逐帧检查写入，读取旧画与同源复用不受限', () => {
  const source = human([],layer('甲'),{...pen('甲'),points:Array(99998).fill([20,50])},layer('乙'),pen('乙'));
  const pair = (name,i) => [layer(name+i),clip(name+i,name),pen(name+i)];
  // 41 pairs make 40 extra passes over each source, exactly 4,000,000 points.
  const pairs = Array.from({length:41},(_,i) => [...pair('甲',i),...pair('乙',i)]).flat();
  const exact = human(source,...pairs);
  assert.doesNotThrow(() => scene(exact));
  const over = human(exact,pen('甲'),{kind:'delete',target:exact.length+1});
  assert.throws(() => scene(over),e => e.seq === exact.length+1 && /交错剪贴/.test(e.message));
  assert.doesNotThrow(() => resolveScene(over));
  assert.doesNotThrow(() => scene(human(exact,layer('乙0','order',100),pen('甲'))));
  const hidden = human(exact,layer('乙','visible',false),pen('甲'));
  assert.doesNotThrow(() => scene(hidden));
  assert.throws(() => scene(human(hidden,layer('乙','visible',true))),/交错剪贴/);
  const consecutive = Array.from({length:60},(_,i) => [...pair('甲',i),pen('base')]).flat();
  assert.doesNotThrow(() => scene(human(source,...consecutive,...pair('乙',1))));
});

const stack = (name,offset) => Array.from({length:41},(_,i) => [
  layer(name+i),layer(name+i,'order',offset+2*i),clip(name+i,name),pen(name+i)
]).flat();
const interleave = prior => dragon(prior,layer('乙'),pen('乙'),...stack('乙',4));

test('空层先擦后画不占重复采样预算，跨画者投影和完整历史在两种笔序下判定一致', () => {
  const long = { ...cut('甲'),points:Array(100001).fill([45,50]) };
  const first = human([],layer('甲'),long,pen('甲'),...stack('甲',3));
  const used = human([],layer('甲'),pen('甲'),long,...stack('甲',3));
  assert.equal(editingHistory(first,'xiaolong')[1].kind,'hidden');
  for (const prior of [first,editingHistory(first,'xiaolong')])
    assert.doesNotThrow(() => scene(interleave(prior)));
  for (const prior of [used,editingHistory(used,'xiaolong')])
    assert.throws(() => scene(interleave(prior)),/交错剪贴/);
});

test('多笔两次移动共享一条擦痕，拆开变换才增加采样，撤销擦除会刷新预算', () => {
  const move = patch => ({ kind:'edit',targets:[2,3],patch });
  const first = human([],layer('甲'),pen('甲'),pen('甲'),{ ...cut('甲'),points:Array(99994).fill([45,50]) },
    move({dx:1}),move({dy:3}),...stack('甲',3));
  const runs = paintLayers(first).find(l=>l.name === '甲').runs;
  assert.equal(runs.length,1);
  assert.equal(runs[0].strokes.length,2);
  assert.deepEqual(runs[0].mask.matrix,[1,0,0,1,46,53]);
  assert.equal(runs[0].mask.next,undefined);
  // Forty repetitions of 99,994 shared samples and six pen points.
  const exact = interleave(first);
  assert.doesNotThrow(() => scene(exact));
  assert.doesNotThrow(() => scene(interleave(editingHistory(first,'xiaolong'))));
  const start = blend('甲','normal');
  assert.doesNotThrow(() => scene(human(exact,start,move({dx:2}))));
  assert.throws(() => scene(human(exact,start,edit(2,{dx:2}))),/交错剪贴/);
  assert.throws(() => scene(human(exact,start,pen('甲'))),/交错剪贴/);
  assert.doesNotThrow(() => scene(human(exact,start,{kind:'restore',target:4},edit(2,{dx:2}),pen('甲'))));
});
