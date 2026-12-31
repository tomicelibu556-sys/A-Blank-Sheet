import test from 'node:test';
import assert from 'node:assert/strict';
import { appendTurn, editingHistory, inverseCut, paintingRuns, resolveScene } from '../src/assets/scene.js';
import { paintScene } from '../src/assets/paint.js';
import { makeTurnFrames } from '../src/assets/turn-frames.js';
import { renderCanvasSvg } from '../src/svg.mjs';
import { validateHumanStrokes } from '../src/dsl.mjs';

const size = {width:1000,height:700};
const ink = {kind:'freehand', color:'#123456', width:8, points:[[40,100],[180,100]]};
const hole = (x,y=100) => ({kind:'freehand',erase:true,width:12,points:[[x,y]]});
const edit = (targets,patch) => ({kind:'edit',targets,patch});
const copy = (id,patch={}) => ({kind:'copy',targets:[id],patch});
const layer = (layer,op='new',value) => ({kind:'layer',layer,op,value});
const restore = target => ({kind:'restore',target});
const draw = (history,...events) => appendTurn(history,events,'human');
const svg = strokes => renderCanvasSvg({strokes,sheet:size});
const run = (history,id) => paintingRuns(history).find(r=>r.strokes.some(s=>s.seq===id));

// World coordinates of the first sample and rendered eraser diameter.
function cuts(history,id) {
  const out = [];
  for (let e=run(history,id).mask; e; e=e.next) {
    const {points,commands,clip,width,seq} = e.stroke;
    const [u,v] = points?.[0] ?? commands[0].slice(1);
    const [a,b,c,d,dx,dy] = e.matrix ?? [1,0,0,1,0,0];
    const x = u+(clip?.x ?? 0), y = v+(clip?.y ?? 0);
    out.push([seq,a*x+c*y+dx,b*x+d*y+dy,width*Math.hypot(a,b)]);
  }
  return out;
}

test('同一次擦除的两笔可分别移动，后画、对方、复制、删除和恢复各自独立',()=>{
  const first = appendTurn(draw([],ink,ink),[ink,hole(64)],'xiaolong');
  const start = draw(first,hole(80),ink);
  const snapshot = structuredClone(start);
  const moved = draw(start,edit([1],{dx:20}),hole(130),copy(1,{dy:30}));
  assert.deepEqual(cuts(moved,1),[[5,100,100,12],[8,130,100,12]]);
  assert.deepEqual(cuts(moved,2),[[5,80,100,12],[8,130,100,12]]);
  assert.deepEqual(cuts(moved,3),[[4,64,100,12]]);
  assert.deepEqual(cuts(moved,6),[[8,130,100,12]]);
  assert.deepEqual(cuts(moved,9),[[5,100,130,12],[8,130,130,12]]);
  const deleted = draw(moved,{kind:'delete',target:1},restore(5),edit([9],{dx:4}));
  assert.equal(run(deleted,1),undefined);
  assert.deepEqual(cuts(deleted,9),[[8,134,130,12]]);
  const back = draw(deleted,restore(10));
  assert.deepEqual(cuts(back,1),[[8,130,100,12]]);
  for (const id of [1,2,6,9]) assert.deepEqual(cuts(draw(back,restore(8)),id),[]);
  for (const history of [moved,deleted,back])
    assert.equal(svg(JSON.parse(JSON.stringify(editingHistory(history,'xiaolong')))),svg(history));
  assert.deepEqual(start,snapshot);
});

test('整组共用中心，缩放旋转同步作用于缺口，换层时忽略目标层更早的擦除',()=>{
  const start = draw([],layer('旧'),layer('新'),{...ink,layer:'旧'},{...ink,layer:'旧'},
    {...hole(100),layer:'旧',width:180},{...hole(110,80),layer:'新'});
  const moved = draw(start,layer('旧','rename','改名'),edit([3,4],{scale:2,rotate:90,dy:100,group:'枝'}),
    edit([3,4],{layer:'新'}),layer('改名','visible',false));
  assert.deepEqual(run(moved,3).strokes.map(s=>s.seq),[3,4]);
  assert.deepEqual(cuts(moved,3),[[5,110,180,360]]);
  assert.deepEqual(cuts(moved,4),[[5,110,180,360]]);
  assert.match(svg(moved),/matrix\(0 2 -2 0 110 180\)/);
  const next = draw(moved,{...hole(110,150),layer:'新'},copy(4,{layer:'base',scale:.5,rotate:-90,pivot:[110,200]}),
    edit([12],{color:'#eeeeee'}));
  assert.deepEqual(cuts(next,12),[[5,100,200,180],[11,85,200,6]]);
  assert.deepEqual(cuts(draw(next,restore(5)),12),[[11,85,200,6]]);
  assert.equal(svg(editingHistory(next,'xiaolong')),svg(next));
});

test('旧版编辑仍在纸面上擦，旧复制没有缺口，后续新版变换继承当时的画面',()=>{
  const old = draw([],ink,hole(120),edit([1],{dx:10}),copy(1,{dy:30}));
  for (const event of old) delete event.followCuts;
  assert.deepEqual(cuts(old,1),[[2,120,100,12]]);
  assert.deepEqual(cuts(old,4),[]);
  const next = draw(old,{...edit([1,4],{dx:14}),followCuts:false});
  assert.equal(next.at(-1).followCuts,true);
  assert.deepEqual(cuts(next,1),[[2,134,100,12]]);
  assert.deepEqual(cuts(next,4),[]);
  assert.equal(svg(next.slice(0,-1)),svg(old));
  const fake = {cuts:[{seq:2,matrix:[1,0,0,1,20,0]}],cutAfter:99,cutOnly:true,followCuts:false};
  const checked = validateHumanStrokes([
    {...ink,...fake,start_ms:0,points:[[10,10,0],[30,10,2]]},
    {...edit([1],{dx:4,...fake}),...fake},
  ],size);
  assert.equal(checked.ok,true);
  assert.doesNotMatch(JSON.stringify(checked.strokes),/cutAfter|cutOnly|matrix|followCuts/);
});

test('跨轮恢复擦痕须解锁所有仍引用它的笔所在层，换层和改名后检查当前层',()=>{
  const start = draw([],ink,hole(80),layer('A'),copy(1,{layer:'A',dy:200}),layer('A','locked',true));
  const other = appendTurn(start,[ink],'xiaolong');
  assert.throws(()=>resolveScene(draw(other,restore(2)),size),e=>e.seq===7 && /解锁.*A/.test(e.message));
  const next = draw(other,layer('A','locked',false),layer('B'),copy(4,{layer:'B',dx:10}),
    edit([4],{layer:'base'}),layer('A','locked',true),layer('B','rename','雾'),layer('雾','locked',true));
  assert.throws(()=>resolveScene(draw(next,restore(2)),size),e=>e.seq===14 && /解锁.*雾/.test(e.message));
  const unlocked = draw(next,layer('雾','locked',false),restore(2));
  for (const id of [1,4,9]) assert.deepEqual(cuts(unlocked,id),[]);
  const old = structuredClone(start);
  delete old[3].followCuts;
  assert.doesNotThrow(()=>resolveScene(draw(old,restore(2)),size));
});

test('两次扩纸后按变换当时的纸面定位，老纸边界随橡皮一起旋转',()=>{
  const old = {x:100,y:20,width:500,height:500};
  const middle = {x:40,y:10,width:700,height:600};
  const history = draw([],{...ink,clip:old,points:[[0,30],[100,30]]},{...hole(0,30),clip:old},
    {...edit([1],{rotate:90,scale:2,pivot:[60,40],dx:100,dy:20}),clip:middle},edit([1],{dx:5,dy:10}));
  assert.deepEqual(resolveScene(history,size).strokes[0].points,[[205,80],[205,280]]);
  assert.deepEqual(cuts(history,1),[[2,205,80,24]]);
  const node = run(history,1).mask;
  const y = node.stroke.points[0][1];
  assert.deepEqual(inverseCut(node,[205,79]),[-.5,y]);
  assert.deepEqual(inverseCut(node,[205,81]),[.5,y]);
  assert.equal(node.stroke.clip.x,0);
  assert.equal(svg(history),svg(editingHistory(history,'xiaolong')));
});

test('扩纸不能给先前已经移到纸内的缺口补上裁切，扩纸后才移入的仍保留老边缘',()=>{
  const before = draw([],{...ink,points:[[0,100],[100,100]]},hole(0),copy(1,{dx:100}));
  const clip = {x:100,y:20,width:500,height:500};
  const larger = before.map(s=>({...s,clip}));
  assert.deepEqual(cuts(before,3),[[2,100,100,12]]);
  assert.deepEqual(cuts(larger,3),[[2,200,120,12]]);
  assert.equal(run(larger,3).mask.stroke.clip,undefined);
  const after = draw(larger,copy(1,{dx:200}),edit([3],{dy:10}),{kind:'delete',target:1});
  assert.equal(run(after,3).mask.stroke.clip,undefined);
  assert.ok(run(after,4).mask.stroke.clip);
  assert.equal(svg(after),svg(editingHistory(after,'xiaolong')));
});

test('旧纸边缘擦痕只保留实际裁切的边，编辑投影、接棒和 SVG 均隐去旧位置',()=>{
  const clip = {x:80,y:55,width:500,height:500}, old = {layer:'私层',clip};
  const history = draw([],layer(old.layer),{...ink,...old,points:[[0,317],[95,317]]},
    {...hole(0),...old,points:[[0,317],[50,307]]},layer(old.layer,'visible',false),
    copy(2,{layer:'base',dx:200,dy:-100}));
  const projected = JSON.parse(JSON.stringify(editingHistory(history,'xiaolong')));
  const frames = makeTurnFrames(appendTurn(history,[ink],'xiaolong'),history.length+1,size);
  for (const data of [JSON.stringify(projected),JSON.stringify(frames),svg(history)])
    assert.doesNotMatch(data,/私层|0[, ]317|50[, ]307/);
  assert.deepEqual(cuts(projected,5),[[3,280,272,12]]);
  assert.ok(projected[2].clip.height < clip.height);
  assert.equal(svg(projected),svg(history));
  assert.doesNotThrow(()=>resolveScene(projected,size));
  const node = run(projected,5).mask;
  assert.equal(inverseCut(node,[279,272])[0],-1);
  assert.equal(inverseCut(node,[281,272])[0],1);
});

test('私密投影只传必要的相对擦痕，隐藏来源层、原位置和不相关路径，仍可继续编辑',()=>{
  const secret = '隐去的图层';
  const cut = {kind:'vector',erase:true,width:5,layer:secret,commands:[['M',613,317],['Q',602,308,595,302]]};
  const history = draw([],layer(secret),{...ink,layer:secret,points:[[570,310],[650,310]]},
    cut,{...hole(876,412),layer:secret},copy(2,{layer:'base',dx:-500,dy:-200}),layer(secret,'visible',false));
  const projected = JSON.parse(JSON.stringify(editingHistory(history,'xiaolong')));
  assert.doesNotMatch(JSON.stringify(projected),/隐去的图层|613|317|602|308|595|302|876|412|570|310|650/);
  assert.deepEqual(projected[2].commands,[['M',0,0],['Q',-11,-9,-18,-15]]);
  assert.equal(projected[3].kind,'hidden');
  assert.equal(svg(projected),svg(history));
  const more = appendTurn(projected,[ink,edit([7],{dx:2})],'xiaolong');
  assert.doesNotThrow(()=>resolveScene(more,size));
  assert.equal(svg(more),svg(appendTurn(history,[ink,edit([7],{dx:2})],'xiaolong')));
});

test('复制复用橡皮曲线，派生路径和累计缩放均有界',()=>{
  const q = {kind:'vector',erase:true,width:5,commands:[['M',90,90],['Q',120,100,90,110]]};
  const copies = Array.from({length:200},(_,i)=>copy(1,{dy:i+1}));
  const out = svg(draw([],ink,q,...copies));
  assert.equal(out.match(/ Q /g).length,2);
  assert.equal(out.match(/transform="matrix\(/g).length,200);
  const long = draw([],ink,{...hole(80),points:Array(100000).fill([80,100])});
  assert.throws(()=>resolveScene(draw(long,...copies.slice(0,40))),e=>e.seq===42 && /分轮/.test(e.message));
  const dot = {...ink,points:[[100,100]]}, large = edit([1],{scale:1000,width:1});
  assert.throws(()=>resolveScene(draw([],dot,hole(100),large,large),size),e=>e.seq===4 && /累计/.test(e.message));
});

test('Canvas 反序合成交错的原位、移动及后画橡皮，逐笔遮罩与共享绘制计划一致',t=>{
  const seen = new Map();
  let late = 0;
  function canvas() {
    const stack = [], ctx = {cuts:[],matrix:[1,0,0,1,0,0]};
    for (const k of ['beginPath','fill','moveTo','lineTo','stroke','clip','rect']) ctx[k]=()=>{};
    ctx.clearRect = ctx.fillRect = ()=>{ ctx.cuts = []; };
    ctx.save = ()=>stack.push([ctx.matrix,ctx.globalCompositeOperation]);
    ctx.restore = ()=>{ [ctx.matrix,ctx.globalCompositeOperation] = stack.pop(); };
    ctx.transform = (...matrix)=>{ ctx.matrix = matrix; };
    ctx.arc = (x,y)=>{
      if (x===134) late++;
      const [a,b,c,d,u,v] = ctx.matrix;
      ctx.cuts.push([a*x+c*y+u,b*x+d*y+v]);
    };
    ctx.drawImage = image=>{
      const list = image.getContext().cuts.slice();
      if (ctx.globalCompositeOperation === 'destination-in') seen.set(ctx.strokeStyle,list.sort());
      else ctx.cuts = list;
    };
    return {getContext:()=>ctx};
  }
  globalThis.document = {createElement:canvas};
  t.after(()=>{delete globalThis.document;});
  const colors = Array.from({length:18},(_,i)=>'#1234'+(10+i));
  const first = draw([], ...colors.flatMap((color,i)=>[{...ink,color},hole(50+i)]));
  const edits = colors.flatMap((_,i)=>i%2 ? [] : [edit([2*i+1],{dx:i+20})]);
  const history = draw(first,...edits,hole(134));
  paintScene(canvas().getContext(),history,size);
  assert.equal(late,1);
  for (const [i,color] of colors.entries())
    assert.deepEqual(seen.get(color),cuts(history,2*i+1).map(([,x,y])=>[x,y]).sort());
});
