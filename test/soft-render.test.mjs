import test from 'node:test';
import assert from 'node:assert/strict';
import { renderCanvasSvg, renderDraftSvg } from '../src/svg.mjs';
import { paintScene } from '../src/assets/paint.js';

const soft = { x:50, y:48, radius:30, blur:5 };
const line = {kind:'vector',commands:[['M',16,48],['L',96,48]],color:'#120abc',width:10,soft};
const dot = {kind:'freehand',points:[[50,48]],color:'#ffd722',width:8,soft};

test('局部柔化在原纸内混合原笔与模糊副本，全笔柔边和透明度仍作用于原笔',()=>{
  const clip = {x:120,y:80,width:180,height:160};
  const s = {...line,clip,opacity:.55,blur:3,soft:{...soft,x:-4}};
  const svg = renderDraftSvg({strokes:[s,dot]});
  assert.match(svg,/gradientUnits="userSpaceOnUse" cx="-4" cy="48" r="30"><stop offset="\.65"\/><stop offset="1" stop-opacity="0"/);
  assert.match(svg,/translate\(120 80\)"><g filter="url\(#s\d+\)"><rect [^>]+fill="transparent"\/><g clip-path="url\(#s\d+c\)"><path [^>]+opacity="0.55" filter="url\(#b\d+\)"/);
  assert.match(svg,/feGaussianBlur stdDeviation="3"/);
  assert.equal(svg.match(/feGaussianBlur stdDeviation="5"/g).length,2);
  assert.equal(svg.match(/operator="arithmetic" k2="1" k3="1"/g).length,2);
  assert.equal(svg.match(/M 16 48 L 96 48/g).length,1);
  assert.equal(svg.match(/<circle /g).length,1);
  const ids = [...svg.matchAll(/ id="(\w+)"/g)].map(m=>m[1]);
  assert.equal(ids.length,new Set(ids).size);
  for (const [,id] of svg.matchAll(/(?:href="#|url\(#)(\w+)/g)) assert.ok(ids.includes(id));
  assert.doesNotMatch(svg,/href="[^#]/);
});

test('拒绝无效柔化参数，清除或远离笔迹的区域不产生过滤器',()=>{
  for (const value of [{x:'" onload="'},{y:NaN},{blur:Infinity},{radius:-1}]) {
    const invalid = {...dot,soft:{...soft,...value}};
    assert.throws(()=>renderCanvasSvg({strokes:[invalid]}),/画笔/);
  }
  const ordinary = renderCanvasSvg({strokes:[{...line,soft:undefined}]});
  assert.equal(renderCanvasSvg({strokes:[{...line,soft:{...soft,x:600}}]}),ordinary);
  assert.equal(renderCanvasSvg({strokes:[line,{kind:'edit',targets:[1],patch:{soft:null}}]}),ordinary);
});

// Count work without depending on GPU acceleration. verify-soft.mjs compares
// the real browser's pixels, including erasers, clipped layers and gradients.
test('大纸上重复柔化小笔只分配一份单笔画布和一份局部画布，跳过空交集', t=>{
  const papers = [], draws = [];
  function surface() {
    const canvas = {};
    const ctx = {canvas,globalCompositeOperation:'source-over',globalAlpha:1,filter:'none'};
    for (const op of ['fillRect','clearRect','beginPath','fill','arc','translate','rect','clip'])
      ctx[op] = ()=>{};
    ctx.createRadialGradient = () => ({addColorStop(){}});
    ctx.drawImage = (source,...args) => draws.push({source,ctx,filter:ctx.filter,mode:ctx.globalCompositeOperation,args});
    let state;
    ctx.save = ()=>{ state = {...ctx}; };
    ctx.restore = ()=>Object.assign(ctx,state);
    canvas.getContext = ()=>ctx;
    return canvas;
  }
  globalThis.document = {createElement:()=>{
    const canvas = surface();
    papers.push(canvas);
    return canvas;
  }};
  t.after(()=>{ delete globalThis.document; });
  const sheet = Object.assign(surface(),{width:4096,height:2800});
  const ctx = sheet.getContext();
  paintScene(ctx,[{...dot,soft:{...soft,x:1500}}]);
  assert.equal(papers.length,0);
  const n = 200;
  paintScene(ctx,Array(n).fill(dot));
  assert.equal(papers.length,2);
  const [mark,patch] = papers;
  assert.deepEqual([mark.width,mark.height],[sheet.width,sheet.height]);
  assert.ok(patch.width <= 60 && patch.height <= 60);
  assert.equal(draws.filter(d=>d.filter==='blur(5px)' && d.source===mark).length,n);
  assert.equal(draws.filter(d=>d.mode==='lighter' && d.source===patch).length,n);
  const scene = draws.filter(d=>d.ctx===ctx);
  assert.equal(scene.length,n);
  assert.ok(scene.every(d=>d.source===mark && d.mode==='source-over' && d.args[2]<=60 && d.args[3]<=60));
});
