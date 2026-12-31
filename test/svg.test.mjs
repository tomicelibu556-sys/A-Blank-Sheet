import test from 'node:test';
import assert from 'node:assert/strict';

import { renderCanvasSvg, renderDraftSvg, renderGuideSvg } from '../src/svg.mjs';
import { parseTurnDsl } from '../src/dsl.mjs';
import { appendTurn } from '../src/assets/scene.js';
const vector = parseTurnDsl('M 1 1\nQ 3 4 5 6\nL 7 8').strokes[0];
const dot = {kind:'freehand',color:'#1b1f24',width:5,points:[[1,2,0]]};
const free = {...dot,points:[...dot.points,[3,4,1]]};

test('白纸与混合路径的几何、样式及层序', () => {
  const svg = renderCanvasSvg({strokes:[dot,free,vector]});
  assert.match(svg,/viewBox="0 0 1000 700"/);
  assert.match(svg,/<rect[^>]+#ffffff.*<circle cx="1" cy="2" r="2.5" fill="#1b1f24".*M 1 2 L 3 4.*M 1 1 Q 3 4 5 6 L 7 8/);
  assert.equal(svg.match(/stroke-linecap="round" stroke-linejoin="round"/g).length,2);
  assert.doesNotMatch(svg,/script|metadata|start_ms/i);
  assert.doesNotMatch(renderCanvasSvg({strokes:[]}),/path|circle/);
});

test('透明试画无标记，手绘点仅渲染自身', () => {
  assert.doesNotMatch(renderDraftSvg({strokes:[vector,free]}),/circle|rect|text|metadata|script/);
  assert.equal(renderDraftSvg({strokes:[dot]}).match(/<circle/g).length,1);
});

test('细网格只增加线条，百位刻度不变', () => {
  const a = renderGuideSvg({step:100}), b = renderGuideSvg({step:50});
  assert.deepEqual(a.match(/<text.*?<\/text>/g), b.match(/<text.*?<\/text>/g));
  assert.doesNotMatch(b,/rect|>50<|circle/);
  assert.match(b,/M50 0V700/);
  assert.doesNotMatch(a,/M50 0V700/);
  assert.throws(()=>renderGuideSvg({step:10}));
});

test('拒绝样式或路径注入', () => {
  for (const s of [{...dot,color:'" onload="'},{...vector,commands:[['M','"/><script>']]},
    {...vector,cap:'"><script>'}, {...free,fill:{type:'solid',coords:[],opacity:.5,colors:['url(http://x)']}}])
    assert.throws(()=>renderDraftSvg({strokes:[s]}));
});

test('多色渐变使用纸面坐标、独立描边透明度，纯填色无轮廓，柔边保留原边界',()=>{
  const linear = {type:'linear',coords:[0,0,100,200],colors:['#ff2222','#23fc88','#5555ff'],opacity:.7};
  const radial = {type:'radial',coords:[10,20,30],colors:['#ffeedd','#001000'],opacity:.3};
  const plain = {type:'solid',coords:[],colors:['#d69a18'],opacity:.8};
  const strokes = [
    {...vector,fill:linear,opacity:.4,cap:'butt'},
    {...free,fill:radial,noStroke:true,blur:3,clip:{x:100,y:50,width:800,height:600}},
    {...vector,fill:plain,noStroke:true},
    {...dot,cap:'square'},
  ];
  const svg = renderDraftSvg({strokes});
  assert.match(svg,/<linearGradient [^>]*gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="100" y2="200">/);
  assert.match(svg,/<stop offset="0.5" stop-color="#23fc88"/);
  assert.match(svg,/<radialGradient [^>]*cx="10" cy="20" r="30">/);
  assert.match(svg,/M 1 1 Q 3 4 5 6 L 7 8 Z" fill="url\(#g\d+\)" fill-opacity="0.7" [^>]*stroke-linecap="butt" [^>]*stroke-opacity="0.4"/);
  assert.equal(svg.match(/ stroke="/g).length,1);
  assert.match(svg,/<filter [^>]*width="800" height="600" [^>]*><feGaussianBlur stdDeviation="3"/);
  assert.match(svg,/translate\(100 50\).*M 1 2 L 3 4 Z" fill="url\(#g\d+\)" fill-opacity="0.3" filter="url\(#b\d+\)"/);
  assert.match(svg,/fill="#d69a18" fill-opacity="0.8"/);
  assert.match(svg,/<rect x="-1.5" y="-0.5" width="5" height="5" fill="#1b1f24"\/>/);
  assert.ok(renderCanvasSvg({strokes}).includes(svg.slice(svg.indexOf('</defs>')+7)));
});

test('交错擦除遮罩共享路径和成组引用，输出不按笔数平方增长',()=>{
  const n = 1024;
  const pair = [vector,{kind:'vector',erase:true,width:4,commands:[['M',10,10]]}];
  const strokes = appendTurn([],Array(n).fill(pair).flat(),'xiaolong');
  const svg = renderCanvasSvg({strokes});
  assert.equal(svg.match(/<circle /g).length,n);
  assert.equal(svg.match(/<mask /g).length,n);
  assert.ok(svg.match(/<use /g).length < n * (Math.log2(n)+2));
  const ids = new Set([...svg.matchAll(/id="(e\d+)"/g)].map(m=>m[1]));
  assert.ok([...svg.matchAll(/href="#(e\d+)"/g)].every(m=>ids.has(m[1])));
});
