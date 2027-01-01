import test from 'node:test';
import assert from 'node:assert/strict';
import { renderCanvasSvg, renderDraftSvg } from '../src/svg.mjs';
import { appendTurn } from '../src/assets/scene.js';
import { paintScene } from '../src/assets/paint.js';

const layer = (layer, op='new', value) => ({ kind:'layer', layer, op, value });
const ink = (layer, color='#000000') => ({ kind:'freehand', points:[[72,65]], width:36, layer, color });
const scene = (...strokes) => appendTurn([], strokes, 'xiaolong');
const source = [layer('月'), { ...ink('月'), blur:3, opacity:.8 },
  { kind:'freehand', erase:true, width:5, layer:'月', points:[[75,60]] }];
const light = [layer('光'), layer('光','clip','月'), ink('光','#33ccff')];

test('SVG 用源层自身 alpha，保留该层柔边、透明度、擦痕，多个剪贴共用一份路径', () => {
  const strokes = scene(...source, layer('月','opacity',.5), layer('月','blend','multiply'),
    ...light, layer('光','opacity',.4), layer('光','blend','screen'), ink('光','#44bbff'),
    layer('影'), layer('影','clip','月'), ink('影','#303040'));
  const svg = renderDraftSvg({strokes});
  assert.equal(svg.match(/mask-type="alpha"/g).length,1);
  const [, mask, ref] = /<mask id="(\w+)" mask-type="alpha"[^>]+><use href="#(\w+)"\/><\/mask>/.exec(svg);
  assert.equal(svg.split('mask="url(#'+mask+')"').length-1,2);
  assert.ok(svg.includes('<g style="mix-blend-mode:multiply"><g id="'+ref+'"><g opacity="0.5"><g mask='));
  assert.match(svg,/<feGaussianBlur stdDeviation="3"\/>/);
  assert.match(svg,/r="18" fill="#000000" opacity="0.8" filter=/);
  assert.equal(svg.match(/r="18" fill="#000000"/g).length,1);
  assert.equal(svg.match(/r="2.5" fill="#000000"/g).length,1);
  assert.match(svg,/mix-blend-mode:screen"><g mask="[^"]+"><g opacity="0.4"><circle [^>]*#33ccff[^>]*><circle [^>]*#44bbff/);
  assert.doesNotMatch(svg,/月|光|影|xiaolong/);
});

test('来源为空、隐藏、零透明度或已删除时不输出剪贴墨迹，解除剪贴与普通混合还原旧 SVG', () => {
  for (const ops of [[layer('月')], [...source,layer('月','visible',false)],
    [...source,layer('月','opacity',0)], [...source,{ kind:'delete', target:2 }]]) {
    const strokes = scene(...ops, ...light);
    assert.doesNotMatch(renderCanvasSvg({strokes}),/33ccff|mask-type="alpha"/);
  }
  const ordinary = scene(...source,layer('光'),ink('光','#33ccff'));
  const reset = scene(...source,...light,layer('光','blend','screen'),
    layer('光','clip',null),layer('光','blend','normal'));
  assert.equal(renderCanvasSvg({strokes:reset}),renderCanvasSvg({strokes:ordinary}));
  assert.doesNotMatch(renderDraftSvg({strokes:reset}),/mask-type="alpha"|mix-blend/);
});

test('即便显示投影异常，也不能向 SVG 插入任意混合样式', () => {
  const displayLayer = { seq:1, visible:true, opacity:1, order:1, blend:'normal" onload="' };
  assert.throws(() => renderCanvasSvg({ strokes:scene({ ...ink('光'), displayLayer }) }));
});

// The browser check compares actual pixels. Here count allocations, source
// repaints and compositing passes independently of a particular rasterizer.
function observe(t, width) {
  const papers = [], paint = [], blits = [];
  function create() {
    const ctx = { globalAlpha:1, globalCompositeOperation:'source-over' };
    for (const op of ['fillRect','clearRect','beginPath','arc']) ctx[op] = () => {};
    ctx.fill = () => paint.push([ctx,ctx.fillStyle]);
    ctx.drawImage = () => blits.push([ctx,ctx.globalAlpha,ctx.globalCompositeOperation]);
    return { getContext:()=>ctx };
  }
  globalThis.document = { createElement:() => {
    const paper = create();
    papers.push(paper);
    return paper;
  } };
  t.after(() => { delete globalThis.document; });
  const ctx = create().getContext();
  const show = (...ops) => paintScene(ctx,scene(...ops),{width,height:2800});
  return { papers, paint, blits, ctx, show };
}

test('顶层有剪贴或混合时不直接加笔，空源第一次落笔须重绘，普通顶层仍可直接加笔', t => {
  const {show} = observe(t,3900);
  assert.equal(show().canOverlay,true);
  assert.equal(show(layer('月'),...light).canOverlay,false);
  assert.equal(show(layer('月'),ink('月'),...light).canOverlay,false);
  assert.equal(show(layer('月'),ink('月'),...light,layer('光','clip',null)).canOverlay,true);
  for (const mode of ['normal','multiply','screen'])
    assert.equal(show(layer('月'),ink('月'),layer('月','blend',mode)).canOverlay,mode==='normal');
});

test('大纸上 200 个剪贴层复用两个画布，保留源层直绘，每个子层先合并再混合一次', t => {
  const {papers,paint,blits,ctx,show} = observe(t,4096);
  const n = 200;
  const children = Array.from({length:n}, (_,i) => {
    const name = '光'+i;
    return [layer(name),layer(name,'clip','月'),layer(name,'opacity',.35),
      layer(name,'blend',i%2 ? 'screen' : 'multiply'),ink(name,'#22aaff'),ink(name,'#ff1100')];
  }).flat();
  show(layer('月'),ink('月'),...children);
  assert.equal(papers.length,2);
  assert.equal(paint[0][0],ctx);
  assert.equal(paint.filter(([,color])=>color==='#000000').length,2);
  assert.equal(blits.filter(([, ,op])=>op==='destination-in').length,n);
  assert.deepEqual(blits.filter(([c])=>c===ctx).map(([,alpha,mode])=>[alpha,mode]),
    Array.from({length:n},(_,i)=>[.35,i%2 ? 'screen' : 'multiply']));
  assert.equal(ctx.globalAlpha,1);
  assert.equal(ctx.globalCompositeOperation,'source-over');
});
