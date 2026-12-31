import test from 'node:test';
import assert from 'node:assert/strict';

import { parseTurnDsl, flattenStroke, validateHumanStrokes, validateVectorStrokes } from '../src/dsl.mjs';
import { DEFAULT_STYLES, LIMITS, WIDTHS } from '../src/protocol.mjs';
const line = 'M 0 0\nL 1000,700';
const dot = { kind: 'freehand', ...DEFAULT_STYLES.human, start_ms: 0, points: [[1,2,0]] };
const multi = n => new Array(n).fill(line).join('\n\n');
const dots = n => ({ ...dot, points: Array(n).fill([0,0,0]) });

test('混合坐标、空行与 CRLF', () => {
  const p = parseTurnDsl('\r\nM 1, 0\r\nQ .1 2 3,4\r\n  \r\n' + line, { color: '#be185d', width: 5 });
  assert.equal(p.strokes.length, 2);
  assert.deepEqual(p.strokes[0], { kind:'vector', width:5, color:'#be185d', commands:[['M',1,0],['Q',.1,2,3,4]] });
});

test('超过 64 笔仍可继续，追加错误保留全轮笔序和物理行号', () => {
  const raw = multi(1000);
  const result = parseTurnDsl(raw);
  assert.equal(result.strokes.length, 1000);
  assert.equal(result.locations[999], 2998);
  const { error } = parseTurnDsl(raw + '\n\nM 1 2\nQ 5 6');
  assert.equal(error.stroke_no, 1001);
  assert.equal(error.line, 3002);
});

test('长路径不截断，仍验证整轮字符总量', () => {
  const long = parseTurnDsl('M 0,0' + '\nQ 1 0 1 1'.repeat(4096));
  assert.equal(long.strokes[0].commands.length, 4097);
  assert.ok(parseTurnDsl(line.padEnd(LIMITS.DSL_LENGTH)).ok);
  assert.ok(!parseTurnDsl(line.padEnd(LIMITS.DSL_LENGTH + 1)).ok);
});

test('64 笔各 24 条曲线，逐笔颜色、线宽与透明度均能保存', () => {
  const lines = Array.from({length:64}, (_,i)=>
    'PEN #aabb' + i.toString(16).padStart(2,'0') + ' ' + WIDTHS[i % WIDTHS.length] + ' ' + i/64 +
    '\nM 0,0' + '\nQ 1234.567890,2345.678901 3000.123456,1600.789012'.repeat(24));
  const raw = lines.join('\n\n');
  assert.ok(raw.length > 16384);
  assert.ok(new URLSearchParams({dsl:raw.replaceAll('\n','\r\n')}).toString().length < LIMITS.FORM_BODY_BYTES);
  const size = {width:3200,height:2500};
  const result = parseTurnDsl(raw, undefined, size);
  assert.equal(result.strokes.length,64);
  assert.equal(new Set(result.strokes.map(s=>s.color)).size,64);
  for (const [i,s] of result.strokes.entries()) {
    assert.equal(s.commands.length,25);
    assert.equal(s.width,WIDTHS[i % WIDTHS.length]);
    assert.equal(s.opacity,i/64);
  }
  assert.deepEqual(validateVectorStrokes(result.strokes, undefined, size), {ok:true, strokes:result.strokes});
});

test('PEN 仅影响当前笔，默认值按项补齐，旧格式序列化保持兼容', () => {
  const style = {color:'#123456',width:8,opacity:.3};
  const out = parseTurnDsl(['PEN 松绿\n'+line,'PEN #A0fF70 5 .5\n'+line,line].join('\n\n'), style);
  assert.deepEqual(out.strokes.map(({color,width,opacity})=>[color,width,opacity]),
    [['#0f766e',8,.3],['#a0ff70',5,.5],['#123456',8,.3]]);
  assert.equal(JSON.stringify(parseTurnDsl(line).strokes[0]),
    '{"kind":"vector","color":"#6d4aff","width":3,"commands":[["M",0,0],["L",1000,700]]}');
  assert.equal(JSON.stringify(validateHumanStrokes([dot]).strokes[0]),JSON.stringify(dot));
});

test('局部擦除、整笔操作与边界校验，删除和恢复必须单独成笔', () => {
  const input = 'ERASE 1\nM 3,4\n\nERASE 200\nM 1 2\nQ 3 4 5 6\nL 7 8\n\nDELETE 15\n\nRESTORE 15';
  assert.deepEqual(parseTurnDsl(input).strokes,[
    {kind:'vector',erase:true,width:1,commands:[['M',3,4]]},
    {kind:'vector',erase:true,width:200,commands:[['M',1,2],['Q',3,4,5,6],['L',7,8]]},
    {kind:'delete',target:15}, {kind:'restore',target:15},
  ]);
  for (const raw of ['ERASE 0\nM 1 1','ERASE 201\nM 1 1','ERASE 1.5\nM 1 1','ERASE 15','ERASE 15\nL 2 3',
    'PEN #gggggg\n'+line,'PEN 非预设色\n'+line,'PEN red 3 1.1\n'+line,'PEN red 201\n'+line,
    'PEN red\nERASE 4\nM 1 1','DELETE 0','RESTORE -1','RESTORE 1.5','DELETE 9007199254740992',
    'DELETE 1\nRESTORE 1','DELETE 1\n'+line,line+'\nDELETE 2'])
    assert.ok(!parseTurnDsl(raw).ok, raw);
  const error = parseTurnDsl('PEN 淡紫\n'+line+'\n\nERASE 10\nM 1,2\nL 3 701').error;
  assert.deepEqual([error.code,error.stroke_no,error.line],['BOUNDS',2,7]);
});

test('竖版边界同时约束控制点、橡皮与手绘，不能用原版边界代替', () => {
  const size = {width:500,height:1450};
  const parse = raw => parseTurnDsl(raw, undefined, size);
  assert.ok(parse('M 0,0\nQ 500,1450 1,1').ok);
  assert.ok(!parse('M 0,0\nQ 501,1450 1,1').ok);
  assert.ok(parse('ERASE 30\nM 500,1450').ok);
  assert.ok(!parse('ERASE 30\nM 500,1451').ok);
  assert.ok(validateHumanStrokes([{...dot,points:[[500,1450,0]]}],size).ok);
  assert.ok(!validateHumanStrokes([{...dot,points:[[501,0,0]]}],size).ok);
});

test('错误保留物理行号和笔号', () => {
  const p = parseTurnDsl(line + '\n\n\nM 0,0\nQ 9 701 0 1');
  assert.equal(p.ok, false);
  assert.equal(p.error.stroke_no, 2);
  assert.equal(p.error.line, 6);
  assert.ok(p.error.message && p.error.code);
});

test('拒绝非法语法、锚点、非有限与范围外坐标和退化笔', () => {
  for (const raw of [null,'','\n','L 1 1','M 0,0','M @A1\nL 1 1','M 0 0\nM 3 4','M 0 0\nL 0 0',
    'M 0 0\nQ 0 0 0 0','M 0 0\nQ -1 1 2 3','M 1001,1\nL 0 0','M 1 1\nL 1e999 2',
    'M 2 2\nL 1,1,1','M NaN,2\nL 1,0','M 0 0\nC 2 3 4 5 6 7']) assert.ok(!parseTurnDsl(raw).ok, raw);
  assert.ok(!parseTurnDsl(line, { color: '#ffffff00', width: 3 }).ok);
});

test('折返 Q 保留真实中点，细分精度可调', () => {
  const [s] = parseTurnDsl('M 0,0\nQ 100,100 0,0').strokes;
  const points = flattenStroke(s);
  assert.ok(points.some(([x,y]) => x === 50 && y === 50));
  assert.deepEqual(points.at(-1), [0,0]);
  assert.ok(flattenStroke(s, .01).length > points.length);
  assert.deepEqual(flattenStroke(dot), [[1,2]]);
});

test('手绘保留重复采样、相等时间及单点', () => {
  const s = [{ ...dot, points: [[0,0,0],[0,0,0],[1000,700,1.25]] }, { ...dot, start_ms: 1.25 }];
  assert.deepEqual(validateHumanStrokes(s), { ok:true, strokes:s });
  assert.ok(!validateHumanStrokes([s[0],dot]).ok);
});

test('手绘严检类型、时间、边界、样式', () => {
  for (const patch of [{kind:'vector'}, {color:'white'}, {width:.99}, {start_ms:-1}, {start_ms:Infinity},
    ...[[],[[1,2]],[[0,0,-1]],[[0,0,3],[1,2,1]],[[0,0,NaN]],[[1001,0,0]],[[0,-1,0]],[[0,'1',0]]].map(points=>({points}))])
    assert.ok(!validateHumanStrokes([{...dot,...patch}]).ok);
  assert.ok(!validateHumanStrokes([]).ok);
});

test('手绘和向量仅返回白名单字段，整笔操作和局部擦除均能超过旧上限', () => {
  const vector = parseTurnDsl(line).strokes[0];
  for (const [check,ink] of [[validateVectorStrokes,vector],[validateHumanStrokes,dot]]) {
    const extra = {author:'other',seq:-1,clip:[1,2,3,4],turn_no:500};
    const op = {kind:'delete',target:1};
    const rubber = {...ink,erase:true,width:23};
    delete rubber.color;
    const items = [{...ink,opacity:0}, rubber, op, {kind:'restore',target:1}];
    assert.deepEqual(check(items.map(s=>({...s,...extra}))).strokes,items);
    for (const s of [{...ink,erase:'false'}, {...ink,erase:1}, {...ink,opacity:'1'},
      {...rubber,width:201}, {...rubber,width:-1}, {...op,target:'1'}, {...op,target:0}])
      assert.ok(!check([s]).ok);
    assert.ok(check(Array(64).fill(op)).ok);
    assert.ok(check([...Array(128).fill(op),rubber]).ok);
  }
});

test('手绘允许大量笔迹与长笔，替换点和普通笔共同校验采样总量', () => {
  const full = [dots(LIMITS.HUMAN_POINTS_PER_TURN)];
  assert.ok(validateHumanStrokes(full).ok);
  assert.ok(validateHumanStrokes(Array(1000).fill(dot)).ok);
  assert.ok(!validateHumanStrokes([...full,dot]).ok);
  assert.ok(!validateHumanStrokes([...full,{kind:'edit',targets:[1],patch:{points:[[1,1]]}}]).ok);
});
