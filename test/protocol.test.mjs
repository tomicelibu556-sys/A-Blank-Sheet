import test from 'node:test';
import assert from 'node:assert/strict';

import { randomUUID } from 'node:crypto';
import * as p from '../src/protocol.mjs';

test('默认纸张、常用尺寸、自定义边长与总面积限制', () => {
  assert.deepEqual(p.CANVAS, { width: 1000, height: 700 });
  for (const [width,height] of [[1000,700],[128,4096],[4096,128],[2048,2048],[3000,4000]])
    assert.ok(p.isSize({width,height}));
  for (const [width,height] of [[127,500],[200,4097],[3001,4000],[4096,4096],[129.5,200],[128,'128']])
    assert.ok(!p.isSize({width,height}));
  assert.ok(!p.isSize(null));
});

test('24 种命名预设保留旧版六色与双方默认画笔', () => {
  assert.equal(new Set(p.PALETTE).size,24);
  assert.deepEqual(p.COLOR_GROUPS.flatMap(g=>g.colors.map(([name])=>p.resolveColor(name))),p.PALETTE);
  for (const c of ['#1b1f24','#6d4aff','#2563eb','#0f766e','#c2410c','#be185d'])
    assert.ok(p.PALETTE.includes(c));
  assert.deepEqual(p.WIDTHS, [1,2,3,5,8,12]);
  assert.deepEqual(p.GUIDES, ['off','100','50']);
  assert.deepEqual(p.ZOOMS, [1,2]);
  assert.deepEqual(p.AUTHORS, ['human','xiaolong']);
  for (const [i, author] of p.AUTHORS.entries()) {
    assert.deepEqual(p.DEFAULT_STYLES[author], { color: ['#1b1f24','#6d4aff'][i], width: 3 });
    assert.ok(Object.isFrozen(p.DEFAULT_STYLES[author]));
  }
  for (const color of p.PALETTE) for (const width of p.WIDTHS) assert.ok(p.isStyle({ color, width }));
  for (const s of [null, { color: '#fff', width: 3 }, { color: '#1b1f24', width: '2' }]) assert.ok(!p.isStyle(s));
});

test('色名和 HEX 统一为六位小写色值，样式透明度限 0 至 1', () => {
  assert.equal(p.resolveColor('蓝色'),'#2563eb');
  assert.equal(p.resolveColor('BLUE'),p.resolveColor('靛蓝'));
  assert.equal(p.resolveColor('#Ab12Cd'),'#ab12cd');
  for (const c of ['#abc','#aabbccdd','#aabbcz','constructor','toString','url(#a)','',null,['#abcdef']]) {
    assert.equal(p.resolveColor(c),undefined);
    assert.ok(!p.isStyle({color:c,width:3}));
  }
  const style = {color:'#aAbB00',width:12};
  for (const opacity of [0,.125,1]) assert.ok(p.isStyle({...style,opacity}));
  for (const opacity of [null,'0',true,-.01,1.1,Infinity,NaN]) assert.ok(!p.isStyle({...style,opacity}));
});

test('线宽区间、笔端、柔边、渐变与图层名', () => {
  const pen = { color:'#aabbcc', width:2.75, cap:'butt', blur:0.5 };
  for (const width of [1,1.01,2.75,97.1234,200]) assert.ok(p.isStyle({...pen,width}));
  for (const width of [0,.99,200.01,'5',NaN,null]) assert.ok(!p.isStyle({...pen,width}));
  for (const cap of ['round','butt','square']) assert.ok(p.isStyle({...pen,cap}));
  for (const patch of [{cap:'flat'},{blur:-.01},{blur:48.01},{closed:'yes'},{noStroke:1}])
    assert.ok(!p.isStyle({...pen,...patch}));
  const fill = {type:'linear',colors:['#aaaaaa','#bbbbaa'],coords:[0,1,1,1],opacity:.5};
  assert.ok(p.isFill(fill));
  assert.ok(p.isStyle({...pen,fill}));
  for (const patch of [{type:'pattern'},{colors:['#fff','#000']},{colors:Array(9).fill('#000000')},
    {opacity:1.1},{coords:[1,1,1,1]},{coords:[1,1,NaN,1]}]) assert.ok(!p.isFill({...fill,...patch}));
  for (const good of ['天空_3','Evening-2','日'.repeat(32)]) assert.ok(p.isName(good));
  for (const bad of [null,'','名'.repeat(33),'两个 字','<b>']) assert.ok(!p.isName(bad));
});

test('编码表单与私密草稿设总容量，笔数与曲线段数不设上限', () => {
  assert.ok(Object.isFrozen(p.LIMITS));
  assert.deepEqual(p.LIMITS, {
    ERASER_MAX: 200, DSL_LENGTH: 2_000_000,
    FORM_BODY_BYTES: 18_100_000, HUMAN_BODY_BYTES: 16_777_216,
    HUMAN_POINTS_PER_TURN: 400_000, DRAFT_TTL_MS: 1800000, MAX_DRAFTS: 256, TITLE_LENGTH: 40,
  });
});

test('操作、画纸和草稿标识严格校验', () => {
  for (const check of [p.isOperationId, p.isSheetId]) {
    assert.ok(check(randomUUID()));
    for (const id of ['../', 'A'.repeat(32), [randomUUID()], randomUUID() + ' ']) assert.ok(!check(id));
  }
  assert.ok(p.isDraftId('f'.repeat(32)));
  assert.ok(!p.isDraftId(randomUUID()));
});
