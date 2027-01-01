import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { formatAction, formatStyle, parseTurnDsl, validateHumanStrokes, validateVectorStrokes } from '../src/dsl.mjs';
import { CANVAS } from '../src/protocol.mjs';
import { appendTurn, resolveScene } from '../src/assets/scene.js';
import { renderCanvasSvg } from '../src/svg.mjs';

const path = 'M 2,4\nQ 90,390 375,420\nL 500,8';
const parse = (raw, ...args) => {
  const result = parseTurnDsl(raw, ...args);
  assert.ok(result.ok, JSON.stringify(result.error));
  return result.strokes;
};

function roundTrip(strokes) {
  const raw = strokes.map(formatAction).join('\n\n');
  assert.deepEqual(parse(raw), strokes);
  assert.deepEqual(validateVectorStrokes(strokes).strokes, strokes);
}

test('线性、径向、纯色填充都只用一笔，自动闭合，轮廓与填充不透明度独立', () => {
  const strokes = parse([
    'PEN #CC3344 1.875 .28\nCAP square\nBLUR 0.125\nLINEAR 4,7 23,20 .52 天蓝 白色 #cc77FF\n' + path,
    'PEN    NONE\nRADIAL 4,5 8192 1 红色 橙色 柠黄 草绿 靛蓝 淡紫 粉色 银灰\n' + path,
    'FILL 薄荷\nPEN 松绿 200 0\n' + path,
    'CAP butt\n' + path + '\nZ',
    path,
  ].join('\n\n'));
  assert.equal(strokes.length, 5);
  assert.deepEqual(strokes[0], {
    kind:'vector', color:'#cc3344', width:1.875, cap:'square', blur:.125, opacity:.28,
    fill:{type:'linear', coords:[4,7,23,20], colors:['#38bdf8','#ffffff','#cc77ff'], opacity:.52},
    closed:true, commands:[['M',2,4],['Q',90,390,375,420],['L',500,8]],
  });
  assert.equal(strokes[1].fill.type, 'radial');
  assert.deepEqual(strokes[1].fill.coords, [4,5,8192]);
  assert.equal(strokes[1].fill.colors.length, 8);
  assert.equal(strokes[1].noStroke, true);
  assert.deepEqual(strokes[2].fill, {type:'solid', coords:[], colors:['#5eead4'], opacity:1});
  assert.equal(strokes[2].opacity, 0);
  assert.deepEqual(strokes.map(s => s.closed), [true,true,true,true,undefined]);
  roundTrip(strokes);
});

test('笔头、图层、擦除、编辑与复制指令双向回环', () => {
  const lines = [
    'LAYER NEW 线稿', 'LAYER RENAME 线稿 龙身', 'LAYER ORDER 龙身 -100', 'LAYER OPACITY 龙身 .48',
    'LAYER VISIBLE 龙身 off', 'LAYER LOCKED 龙身 on', 'LAYER LOCKED 龙身 off', 'LAYER VISIBLE 龙身 on',
    'GROUP 尾巴\nPEN NONE\nFILL 银灰 0.6\nON 龙身\n' + path,
    'COPY 9\nON base\nMOVE 11.1,30\nSCALE .5\nPIVOT 22,44\nROTATE -10.2',
    'COPY 9', 'EDIT 9, 10,11\nGROUP 银龙\nPEN 米色 4\nCAP round\nBLUR 1.2',
    'EDIT 10\nFILL NONE\nOPEN\nGROUP NONE\nOPACITY 0.6\nWIDTH 7.3\n' + path,
    'EDIT 10\nCLOSE', 'EDIT 11\nPEN NONE', 'EDIT 9,11\nCOLOR 白色\nOPACITY 0.3',
    'ON 龙身\nERASE 23\nM 1,2', 'ERASE 10\nON base\n' + path,
    'DELETE 11','RESTORE 19','RESTORE 17',
  ];
  const s = parse(lines.join('\r\n \r\n'));
  assert.deepEqual(s[0], {kind:'layer',layer:'线稿',op:'new'});
  assert.deepEqual(s[1], {kind:'layer',layer:'线稿',op:'rename',value:'龙身'});
  assert.deepEqual(s[9], {kind:'copy',targets:[9],
    patch:{layer:'base',dx:11.1,dy:30,scale:.5,rotate:-10.2,pivot:[22,44]}});
  assert.deepEqual(s[11].patch, {group:'银龙',color:'#fef3c7',width:4,cap:'round',blur:1.2,noStroke:false});
  assert.deepEqual(s[12].patch, {group:null,fill:null,closed:false,opacity:.6,width:7.3,commands:s[8].commands});
  assert.deepEqual(s[15].patch, {color:'#ffffff', opacity:.3});
  assert.deepEqual(s[16], {kind:'vector',erase:true,width:23,layer:'龙身',commands:[['M',1,2]]});
  roundTrip(s);
  assert.deepEqual(parse(formatStyle(s[8]) + '\n' + path), [s[8]]);
  assert.deepEqual(parse(formatStyle(s[16]) + '\nM 1,2'), [s[16]]);
  const { strokes } = resolveScene(appendTurn([],s,'xiaolong'), CANVAS);
  assert.deepEqual(strokes.map(t => t.seq), [9,10,11,18]);
  assert.equal(strokes[0].noStroke,false);
  assert.equal(strokes[2].noStroke,true);
});

test('一次操作可选取数百笔，批量编辑目标按给定顺序完整保留', () => {
  const targets = Array.from({length:375}, (_,i) => 400-i);
  const change = {kind:'edit',targets,patch:{width:1.23,opacity:.4,rotate:30,scale:.8,dx:4,dy:-2}};
  roundTrip([change]);
  assert.deepEqual(validateHumanStrokes([change]).strokes,[change]);
});

test('指令出错可定位到具体的物理行和笔号', () => {
  const cases = [
    ['PEN NONE\n' + path, 1], ['ON base\nBLUR 49\n' + path,2],
    ['GROUP 龙\nCAP flat\n'+path,2], ['WIDTH .99\n' + path,1],
    ['PEN 黑色 5\nFILL #ZZZZZZ\n' + path,2],
    ['ON 湖面\nFILL 金色\nFILL 蓝色\n' + path,3],
    ['PEN NONE\nRADIAL 0,0 0 .4 红色 黑色\n' + path,2],
    ['PEN NONE\nLINEAR 0,0 0,0 .5 黑色 白色\n' + path,2],
    ['PEN NONE\nLINEAR 1,1 1001,1 .5 黑色 白色\n' + path,2],
    ['PEN NONE\nLINEAR 0,0 2,3 1 白色\n' + path,2],
    ['PEN NONE\nRADIAL 1,2 20 1 ' + '白色 '.repeat(9) + '\n' + path,2],
    ['LAYER LOCKED 暮色 yes',1], ['LAYER ORDER base -1',1], ['LAYER NEW 空 白',1],
    ['LAYER NEW 白纸\n'+path,2], ['EDIT 1,1\nMOVE 1,2',1],
    ['EDIT 2,3\n' + path,2], ['EDIT 1\nPIVOT 3,4',2],
    ['COPY 1,2',1], ['EDIT 1\nMOVE 8193,0',2], ['EDIT 2\nSCALE 0',2],
    ['COPY 1\nROTATE -36001',2], ['EDIT 1\nGROUP NONE\nON 不合法!\n' + path,3],
    ['EDIT 1\nFILL 白色\nM 1,2\nQ 0,0 3,4\nL 50,710',5],
    ['ERASE 2\nBLUR 3\nM 3,3',2], ['FILL 绿色\nERASE 1\nM 0,0',2],
    ['M 1,1\nL 5,6\nZ\nL 2,5',3],
  ];
  const prefix = '\n\n' + path + '\n\nLAYER NEW 光\n\n';
  for (const [input, badLine] of cases) {
    const { error } = parseTurnDsl((prefix + input).replaceAll('\n','\r\n'));
    assert.deepEqual([error?.stroke_no,error?.line], [3,8 + badLine], input);
  }
});

test('双方的结构化编辑共享校验、丢弃客户端附属数据，替换路径可用手绘采样点', () => {
  const fill = {type:'solid',colors:['#11aa99'],opacity:0.55,coords:[]};
  const extra = {author:'human',seq:415,clip:{x:999},turn_no:9,displayLayer:{locked:false},hidden:true};
  const edit = {kind:'edit',targets:[1],patch:{layer:'base',fill,closed:true,points:[[4,5],[6,7]]}};
  const supplied = {...edit,...extra,patch:{...edit.patch,...extra,fill:{...fill,...extra}}};
  const ink = {kind:'freehand',color:'#ffddee',width:9.25,noStroke:true,fill,closed:true,start_ms:0,points:[[3,4,0]]};
  assert.deepEqual(validateHumanStrokes([{...ink,...extra}, supplied]).strokes,[ink,edit]);
  assert.throws(() => formatAction(edit),TypeError);
  for (const check of [validateHumanStrokes,validateVectorStrokes]) {
    assert.deepEqual(check([supplied]).strokes,[edit]);
    for (const patch of [{group:'NONE'},{layer:'a b'},{cap:1},{closed:1},{width:'5'},{erase:true},
      {fill:{...fill,opacity:'0.3'}},{fill:{...fill,colors:['blue']}},{fill:null,noStroke:true},
      {pivot:[-1,5],scale:1},{scale:1001},{dx:NaN},{rotate:Infinity},{points:[[2,3,4]]},
      {commands:[['M',0,0]]},{points:[[0,0]],commands:[['M',0,0],['L',1,1]]},{}])
      assert.ok(!check([{...edit,patch}]).ok, JSON.stringify(patch));
    for (const bad of [{targets:[5,6]},{targets:['1']},{targets:[]},{targets:[0]},{targets:[1,1]},
      {targets:[Number.MAX_SAFE_INTEGER+1]},{patch:null}])
      assert.ok(!check([{...edit,...bad}]).ok);
  }
});

test('剪贴、解除、中文混合模式、保留字图层名都能转回指令，两端拒绝非法输入',()=>{
  const actions = parse(['LAYER NEW NONE','LAYER NEW 光','LAYER CLIP 光 @NONE',
    'LAYER BLEND 光 滤色','LAYER BLEND 光 正片叠底','LAYER BLEND 光 正常',
    'LAYER BLEND 光 SCREEN','LAYER CLIP 光 NONE'].join('\n\n'));
  assert.deepEqual(actions.slice(2).map(a=>a.value),['NONE','screen','multiply','normal','screen',null]);
  roundTrip(actions);
  assert.deepEqual(validateHumanStrokes(actions).strokes,actions);
  for (const line of ['CLIP 光','CLIP 光 光','CLIP 光 base','CLIP 光 @','CLIP 光 月 影',
    'BLEND 光','BLEND 光 __proto__','BLEND 光 toString','BLEND 光 lighten']) {
    const result = parseTurnDsl('LAYER NEW 光\n\nLAYER '+line);
    assert.equal(result.ok,false,line);
    assert.equal(result.error.code,'LAYER');
    assert.equal(result.error.line,3);
    assert.equal(result.error.stroke_no,2);
  }
  for (const check of [validateHumanStrokes,validateVectorStrokes]) {
    for (const value of ['constructor',null,undefined,false,['screen'],{mode:'normal'}])
      assert.equal(check([{...actions[3],value}]).ok,false);
    for (const value of ['base','光','',undefined,false,['银鳞'],{seq:1}])
      assert.equal(check([{...actions[2],value}]).ok,false);
  }
});

test('手册所有片段和完整晚霞可在 1000×700 直接试画，指令、场景与 SVG 一致', () => {
  const manual = readFileSync(new URL('../docs/commands.md',import.meta.url),'utf8');
  const fragments = [...manual.matchAll(/```text\r?\n([\s\S]*?)```/g)].map(m => m[1]);
  assert.equal(fragments.length,10);
  const example = readFileSync(new URL('../docs/sunset.txt',import.meta.url),'utf8');
  const boat = readFileSync(new URL('../docs/look.txt',import.meta.url),'utf8');
  const lit = example.trim()+'\n\n'+readFileSync(new URL('../docs/moonlight.txt',import.meta.url),'utf8');
  for (const source of [...fragments, example, boat, lit]) {
    const s = parse(source);
    roundTrip(s);
    const history = appendTurn([],s,'xiaolong');
    const scene = resolveScene(history,CANVAS);
    const svg = renderCanvasSvg({strokes:history});
    assert.ok(scene.strokes.length);
    if (source.includes('LAYER CLIP 月光')) {
      const [scale,shade,light] = scene.layers;
      assert.equal(shade.blend,'multiply');
      assert.equal(light.blend,'screen');
      assert.equal(shade.clipTo,scale.seq);
      assert.equal(light.clipTo,scale.seq);
    }
    if (source === boat) {
      assert.equal(s.length,70);
      assert.equal(scene.layers[0].order,-10);
    }
    if (source === lit) {
      assert.equal(s.length,287);
      const dragon = scene.layers.find(l=>l.name==='银龙');
      assert.deepEqual(scene.layers.filter(l=>l.clipTo===dragon.seq).map(l=>l.blend),['multiply','screen']);
      assert.deepEqual(scene.strokes.slice(0,-12), resolveScene(appendTurn([],parse(example),'xiaolong'),CANVAS).strokes);
    }
    assert.match(svg,/<path /);
    if (source === example) {
      assert.ok(scene.strokes.length > 64);
      assert.ok(scene.layers.some(l => l.name === '银龙'));
      assert.ok(scene.layers.every(l => l.order < 0));
      assert.match(svg,/<radialGradient /);
      assert.match(svg,/<linearGradient /);
      assert.match(svg,/<feGaussianBlur /);
    }
  }
});
