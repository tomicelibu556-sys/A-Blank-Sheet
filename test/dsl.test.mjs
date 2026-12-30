import test from 'node:test';
import assert from 'node:assert/strict';

import { parseTurnDsl, flattenStroke, validateHumanStrokes } from '../src/dsl.mjs';
import { DEFAULT_STYLES } from '../src/protocol.mjs';
const line = 'M 0 0\nL 1000,700';
const dot = { kind: 'freehand', ...DEFAULT_STYLES.human, start_ms: 0, points: [[1,2,0]] };
const multi = n => new Array(n).fill(line).join('\n\n');
const dots = n => ({ ...dot, points: Array(n).fill([0,0,0]) });

test('混合坐标、空行与 CRLF', () => {
  const p = parseTurnDsl('\r\nM 1, 0\r\nQ .1 2 3,4\r\n  \r\n' + line, { color: '#be185d', width: 5 });
  assert.equal(p.strokes.length, 2);
  assert.deepEqual(p.strokes[0], { kind:'vector', width:5, color:'#be185d', commands:[['M',1,0],['Q',.1,2,3,4]] });
});

test('32 笔可用，33 笔定位到第一笔超限行', () => {
  assert.equal(parseTurnDsl(multi(32)).strokes.length, 32);
  const { error } = parseTurnDsl(multi(33));
  assert.equal(error.stroke_no, 33);
  assert.equal(error.line, 97);
});

test('12 段、16384 字符上下界', () => {
  assert.ok(parseTurnDsl('M 0,0' + '\nL 1 1'.repeat(12)).ok);
  assert.equal(parseTurnDsl('M 0,0' + '\nL 1 1'.repeat(13)).error.line, 14);
  assert.ok(parseTurnDsl(line.padEnd(16384)).ok);
  assert.ok(!parseTurnDsl(line.padEnd(16385)).ok);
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
  assert.ok(!parseTurnDsl(line, { color: '#ffffff', width: 3 }).ok);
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
  for (const patch of [{kind:'vector'}, {color:'white'}, {width:4}, {start_ms:-1}, {start_ms:Infinity},
    ...[[],[[1,2]],[[0,0,-1]],[[0,0,3],[1,2,1]],[[0,0,NaN]],[[1001,0,0]],[[0,-1,0]],[[0,'1',0]]].map(points=>({points}))])
    assert.ok(!validateHumanStrokes([{...dot,...patch}]).ok);
  assert.ok(!validateHumanStrokes([]).ok);
});

test('手绘单笔与全轮边界独立于向量笔数限制', () => {
  const full = [dots(20000), dots(20000), dots(10000)];
  assert.ok(validateHumanStrokes(full).ok);
  assert.ok(validateHumanStrokes(Array(33).fill(dot)).ok);
  assert.ok(!validateHumanStrokes([...full,dot]).ok);
  assert.ok(!validateHumanStrokes([dots(20001)]).ok);
});
