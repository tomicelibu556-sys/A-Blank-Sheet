import test from 'node:test';
import assert from 'node:assert/strict';

import * as html from '../src/html.mjs';
const evil = '"><script>alert(1)</script>&\'';
const sheet = {id:'demo',title:evil,current_turn:'human',revision:1,stroke_count:3,turn_count:2};
const data = {sheet,csrf:evil,op_id:evil,strokes:[{seq:1,kind:'vector',commands:[['M',1,1]],author:'xiaolong',color:evil,width:3}],turns:[{turn_no:2,first_seq:3}]};

test('静态页严格转义，无脚本和内联事件', () => {
  for (const s of [html.renderHome({...data,sheets:[sheet]}),html.renderWaiting(data),html.renderTurn({...data,dsl:evil}),
    html.renderFinishConfirm(data),html.renderReplay(data),html.renderError({title:evil,message:evil})]) {
    assert.match(s,/&quot;&gt;&lt;script&gt;/);
    assert.doesNotMatch(s,/<script|\son\w+\s*=|javascript:/i);
  }
});

test('试画编辑器同表单切换视图，保留内容与画笔', () => {
  const s = html.renderTurn({...data,guide:'50',zoom:2,width:5,color:'#be185d',dsl:'M 1 2\nL 3 4',draft_id:'abc',preview:true});
  assert.equal(s.match(/<form /g).length,1);
  assert.equal(s.match(/formaction="\/s\/demo\/view"/g).length,5);
  for (const text of ['name="zoom" value="2"','guide.svg?step=50','M 1 2\nL 3 4','value="5" selected',
    '#be185d" aria-label="莓红" checked','/d/abc.svg','/preview','commitTurn','commitAndFinish']) assert.ok(s.includes(text),text);
  assert.doesNotMatch(html.renderTurn(data),/commitTurn|\/d\//);
});

test('逐笔页从白纸到成品，按回合跳到首笔前', () => {
  const s = html.renderReplay({...data,stroke:0});
  assert.match(s,/frame.svg\?stroke=0/);
  assert.match(s,/stroke=2">第 2 轮/);
  assert.match(s,/stroke=1">下一笔/);
  assert.match(s,/stroke=3">成品/);
  assert.match(s,/<ol><li>/);
});

test('逐笔回放标明刚落下的一笔属于谁，白纸不标作者', () => {
  const replay = stroke => html.renderReplay({...data,stroke,sheet:{...sheet,current_turn:null,stroke_count:2},
    strokes:[{seq:1,author:'human'},{seq:2,author:'xiaolong'}]}).match(/<nav[^>]*>([\s\S]*?)<\/nav>/)[1];
  assert.doesNotMatch(replay(0),/先生|小龙/);
  assert.match(replay(1),/1 \/ 2 · 先生/);
  assert.match(replay(2),/2 \/ 2 · 小龙/);
});

test('先生仅结画提供隐藏的原页警告，取消按钮不会提交', () => {
  const s = html.renderDraw({...data,finish:{csrf:'finish-token',op_id:'finish-op'}});
  assert.match(s,/<a id="draw-finish" href="\/s\/demo\/finish\?rev=1" aria-controls="draw-finish-confirm">仅结画<\/a>/);
  const form = s.match(/<form id="draw-finish-confirm" hidden method="post" action="\/s\/demo\/finish">[\s\S]*?<\/form>/)?.[0];
  assert.ok(form);
  for (const [name,value] of Object.entries({csrf:'finish-token',op_id:'finish-op',expected_revision:1,author:'human'}))
    assert.ok(form.includes(`name="${name}" value="${value}"`));
  assert.match(form,/role="alert"[^>]*>[^<]*未提交笔迹/);
  assert.match(form,/<button type="submit"[^>]*>确认丢弃未提交笔迹并仅结画<\/button>/);
  assert.match(form,/<button type="button" id="draw-finish-cancel">取消继续画<\/button>/);
});

test('活动页只引入指定模块，配置转义且控件完整', () => {
  for (const [s,module,prefix,keys] of [
    [html.renderDraw(data),'draw','draw','canvas undo clear submit submit-finish export status'],
    [html.renderAnimate(data),'animate','replay','canvas play prev next speed progress turn export status']]) {
    assert.equal(s.match(/<script/g).length,1);
    assert.ok(s.includes(`<script type="module" src="/assets/${module}.js"></script>`));
    assert.doesNotMatch(s,/\son\w+=|javascript:/i);
    for (const k of keys.split(' ')) assert.ok(s.includes(`id="${prefix}-${k}"`));
  }
  assert.match(html.renderDraw(data),/data-csrf="&quot;/);
});
