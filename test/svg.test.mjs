import test from 'node:test';
import assert from 'node:assert/strict';

import { renderCanvasSvg, renderDraftSvg, renderGuideSvg } from '../src/svg.mjs';
import { parseTurnDsl } from '../src/dsl.mjs';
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
  for (const s of [{...dot,color:'" onload="'},{...vector,commands:[['M','"/><script>']]}])
    assert.throws(()=>renderDraftSvg({strokes:[s]}));
});
