import test from 'node:test';
import assert from 'node:assert/strict';
import { appendTurn } from '../src/assets/scene.js';
import { paintScene } from '../src/assets/paint.js';
import { makeTurnFrames, createTurnFrames } from '../src/assets/turn-frames.js';

const paper = {width:400, height:300};
const heart = {kind:'vector', color:'#dc2626', width:3.5, opacity:.8,
  commands:[['M',100,135],['Q',20,15,100,60],['Q',180,15,100,135]]};
const wash = {type:'linear', colors:['#441133','#aaffee'], opacity:.4, coords:[50,55,200,220]};
const pen = {kind:'freehand', color:'#1111ff', width:5, start_ms:8438521,
  points:[[50,100,0],[75,100,10],[150,100,628591]]};
const cut = {kind:'vector', width:6, erase:true, commands:[['M',70,50],['L',70,115]]};
const layer = (layer, op='new', value) => ({kind:'layer',layer,op,value});
const edit = (target, patch) => ({kind:'edit',targets:[target],patch});
const human = (a,...ops) => appendTurn(a,ops,'human');
const dragon = (a,...ops) => appendTurn(a,ops,'xiaolong');
const project = (history, first) => JSON.parse(JSON.stringify(makeTurnFrames(history,first,paper)));

// Capture compositing as well as paths. Flatten the player's single blit
// from its white backing canvas but retain all layer and mask operations.
function canvas() {
  const ctx = { log:[], globalAlpha:1, globalCompositeOperation:'source-over', filter:'none' };
  for (const op of ['beginPath','moveTo','lineTo','quadraticCurveTo','arc','rect',
    'closePath','save','restore','clip','translate'])
    ctx[op] = (...args) => ctx.log.push([op,...args]);
  ctx.fill = () => ctx.log.push(['fill', ctx.globalAlpha, ctx.fillStyle.args ?? ctx.fillStyle, ctx.filter]);
  ctx.stroke = () => ctx.log.push(['stroke', ctx.globalAlpha, ctx.strokeStyle, ctx.lineWidth,
    ctx.lineCap, ctx.filter, ctx.globalCompositeOperation]);
  ctx.createLinearGradient = (...args) => ({ args, addColorStop:(...stop) => args.push(stop) });
  ctx.clearRect = () => { ctx.log = []; };
  ctx.fillRect = () => { ctx.log = [['paper']]; };
  ctx.drawImage = (source,...args) => {
    const image = source.getContext().log.slice();
    if (ctx.screen && image[0]?.[0] === 'paper' && args.length === 2) ctx.log = image;
    else ctx.log.push(['image',ctx.globalAlpha,ctx.globalCompositeOperation,image]);
  };
  return { ...paper, getContext:() => ctx };
}

function player(t, history, first) {
  globalThis.document = {createElement:canvas};
  t.after(() => { delete globalThis.document; });
  const view = canvas(), ctx = view.getContext();
  ctx.screen = true;
  const frames = createTurnFrames(project(history,first),view);
  return { ...frames, show(n,f) { frames.render(n,f); return ctx.log; } };
}

test('回合投影剔除时间、私有名字、旧路径、已删除、整轮隐藏与无效遮罩', () => {
  const secret = { ...heart, color:'#aabbcc', commands:[['M',312,67],['L',323,42]] };
  const before = human([], secret,edit(1,{commands:heart.commands,color:'#010203'}),
    secret,{kind:'delete',target:3},layer('暗记'),{...secret,layer:'暗记'},
    layer('暗记','visible',false),{...pen,group:'题记',note:'私语'});
  const history = dragon(before, layer('未用'),{...cut,layer:'未用'},
    layer('秘密'),layer('秘密','opacity',0),{...secret,layer:'秘密'},
    edit(13,{color:'#112233'}),{...secret,opacity:0},heart);
  const original = structuredClone(history);
  const result = project(history,before.length+1);
  const json = JSON.stringify(result);
  assert.deepEqual(history,original);
  assert.equal(result.steps.length,history.length-before.length);
  assert.deepEqual(result.steps.slice(0,-1).flat(),[]);
  assert.doesNotMatch(json,/aabbcc|112233|312|323|8438521|628591|暗记|题记|未用|秘密|私语|human|xiaolong|turn_no|seq|start_ms/);
  assert.match(json,/010203/);
  assert.match(json,/dc2626/);
  assert.throws(() => project(history,1), /交棒/);
  assert.throws(() => project(history,before.length+2), /交棒/);
});

test('同一笔心形按弧长展开，手绘无采样时间仍能插值，纯填色渐显，支持重看', t => {
  const frames = player(t,human([],heart,pen,{...heart,noStroke:true,fill:wash}),1);
  assert.equal(frames.count,3);
  assert.ok(frames.duration(0) >= 500);
  assert.deepEqual(frames.show(0),[['paper']]);
  const curves = f => frames.show(0,f).filter(([op]) => op === 'quadraticCurveTo');
  const first = curves(.25);
  assert.equal(first.length,1);
  assert.ok(first[0][3] < 100);
  assert.equal(curves(.75).length,2);
  assert.deepEqual(curves(.75)[0].slice(1), heart.commands[1].slice(1));
  assert.deepEqual(curves(1).at(-1).slice(1),heart.commands[2].slice(1));
  assert.deepEqual(frames.show(1,.5).filter(([op]) => op === 'lineTo').at(-1),['lineTo',100,100]);
  assert.equal(frames.show(2,.5).at(-1)[1],.2);
  const end = frames.show(3);
  assert.equal(end.at(-1)[1],.4);
  assert.deepEqual(frames.show(0),[['paper']]);
  assert.deepEqual(curves(.25),first);
  assert.deepEqual(frames.show(3),end);
});

test('跨轮编辑、同名图层、遮罩、恢复、扩纸与改名，每步和完整历史重绘一致', t => {
  const old = { x:30, y:40, width:280, height:250 };
  const first = human([],layer('月'),{...heart,clip:old,layer:'月',fill:wash},pen,cut,
    layer('云'),{...cut,layer:'云'},layer('云','visible',false));
  const before = dragon(first,layer('月'),{...heart,layer:'月'},heart,cut);
  const history = human(before,layer('月','rename','霞'),layer('霞','order',-1),
    layer('霞','opacity',.6),edit(2,{dx:10,dy:20}),edit(2,{layer:'云'}),layer('云','visible',true),
    {kind:'restore',target:6},{kind:'delete',target:3},{kind:'restore',target:19},
    {kind:'copy',targets:[2],patch:{layer:'霞',dx:10}},layer('霞','opacity',0),
    edit(21,{color:'#aabbcc'}),edit(21,{color:'#998877'}),layer('霞','opacity',1),
    {kind:'restore',target:4},{...pen,layer:'云'},cut,pen);
  const start = before.length+1;
  assert.doesNotMatch(JSON.stringify(project(history,start)), /aabbcc/);
  const frames = player(t,history,start);
  const steps = Array.from({length:frames.count+1},(_,i) => i);
  for (const n of [...steps,0,frames.count,4,6,1,frames.count]) {
    const target = canvas().getContext();
    paintScene(target,history.slice(0,before.length+n),paper);
    assert.deepEqual(frames.show(n),target.log,'第 '+n+' 步');
  }
});

test('长笔、批量重着色和整层显隐复用路径，空层橡皮只在首次作用时出现', () => {
  const long = { ...pen, layer:'山', points:Array(500).fill([15,20,18]) };
  const before = human([],pen,layer('山'),...Array(150).fill(long),layer('湖'),{...cut,layer:'湖'});
  const changes = Array.from({length:500},(_,i) => layer('山','visible',Boolean(i%2)));
  const history = human(before,...changes,edit(3,{color:'#123456'}),edit(1,{layer:'湖'}),{kind:'restore',target:154});
  // Persisted edits from before moving cuts use the destination's old masks.
  delete history.at(-2).followCuts;
  const data = project(history,before.length+1);
  assert.equal(data.steps.length,503);
  assert.equal(data.steps[0].length,1);
  assert.equal(data.steps.flat().length,505);
  assert.equal(data.paths.length,3);
  assert.ok(!data.base.some(c => c.erase));
  assert.ok(data.steps[501].some(c => c.erase));
  assert.ok(JSON.stringify(data).length < 80000);
});
