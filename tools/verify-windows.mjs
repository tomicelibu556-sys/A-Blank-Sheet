// Optional acceptance test. Only ephemeral Edge profiles and synthetic work
// in a new, in-memory studio on an OS-assigned loopback port.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createServer } from '../src/server.mjs';

const out = process.argv[2];
if (out) mkdirSync(out,{recursive:true});
const { chromium } = createRequire(import.meta.url)('playwright');
const app = createServer({port:0,filePath:':memory:'});
const browser = await chromium.launch({channel:process.env.STUDIO_BROWSER || 'msedge',headless:true,
  args:['--disable-accelerated-2d-canvas']});
const logs = [], errors = [], messages = [], privateNetwork = [];
const record = text => { logs.push(text); console.log(text); };
async function profile() {
  const context = await browser.newContext({viewport:{width:1440,height:1000}});
  context.setDefaultTimeout(9000);
  context.on('page',page=>{
    page.on('pageerror',e=>errors.push(String(e)));
    page.on('console',msg=>{
      if (msg.type()==='error' && !msg.text().includes('Failed to load resource')) errors.push(msg.text());
    });
  });
  context.on('request', req => {
    if (['fetch','xhr'].includes(req.resourceType()) && /\/(turn|d\/[^/]+)$/.test(req.frame().url()))
      privateNetwork.push(req.url());
  });
  await context.exposeFunction('recordRevision', data=>messages.push(data));
  await context.addInitScript(()=>{
    const post = BroadcastChannel.prototype.postMessage;
    BroadcastChannel.prototype.postMessage = function(data) {
      window.recordRevision(data);
      return post.call(this,data);
    };
  });
  return context;
}
const ready = page => page.locator('.interactive').waitFor();
const guard = page => page.locator('#window-guard').waitFor();
const capture = (page,name) => out && page.screenshot({path:join(out,name+'.png'),fullPage:true});
const drafts = page => page.evaluate(()=>Object.keys(sessionStorage).filter(k=>k.startsWith('sheet:v3:')));
const paper = async (context,url) => {
  const page = await context.newPage();
  await page.goto(url);
  await ready(page);
  return page;
};
async function fresh(context,author,title) {
  const page = await context.newPage();
  await page.goto(app.url);
  await page.fill('[name=title]',title);
  await page.selectOption('[name=first_turn]',author);
  await page.selectOption('[name=size]','classic');
  await page.click('form[action="/sheets"] button');
  await ready(page);
  return page;
}
async function preview(page,text) {
  await page.fill('[name=dsl]',text);
  await page.click('button[formaction$="/preview"]');
  await page.locator('#draft-notice').waitFor();
  await ready(page);
}
async function draw(page,move=0) {
  await page.bringToFront();
  await page.fill('[name=width]','8');
  await page.click('.palette summary');
  await page.fill('#custom-color','#d43e63');
  await page.press('#custom-color','Enter');
  await page.keyboard.press('Escape');
  const b = await page.locator('#draw-canvas').boundingBox();
  const at = async (x,y) => page.mouse.move(b.x+b.width*(x+move)/1000,b.y+b.height*y/700);
  await at(500,278);
  await page.mouse.down();
  for (const p of [[471,251],[451,228],[447,210],[451,197],[464,188],[480,188],[492,195],[500,207],
    [508,195],[520,188],[536,188],[549,197],[553,210],[549,228],[529,251],[500,278]]) await at(...p);
  await page.mouse.up();
  assert.ok(await page.isEnabled('#draw-submit'));
}
async function download(page,selector,label) {
  const [file] = await Promise.all([page.waitForEvent('download'),
    page.locator(selector).getByRole('button',{name:label}).click()]);
  return readFileSync(await file.path());
}
const json = (page,selector='#window-guard') => download(page,selector,'另存本轮 JSON').then(JSON.parse);
async function expand(context,url) {
  const page = await context.newPage();
  await page.goto(url.replace(/\/(turn|draw)$/,'/expand'));
  await page.fill('[name=left]','42');
  await page.click('form[action$="/expand"] button');
  await ready(page);
  return page;
}
const body = 'PEN NONE\nLINEAR 0,0 0,700 1 #282455 #b57195 #ffcf99\nM 0,0\nL 1000,0\nL 1000,700\nL 0,700';
const moon = 'PEN NONE\nFILL #fff2d4 1\nM 500,115\nQ 548,115 582,149\nQ 616,183 616,231\nQ 616,279 582,313\nQ 548,347 500,347\nQ 452,347 418,313\nQ 384,279 384,231\nQ 384,183 418,149\nQ 452,115 500,115';
const oldText = body + '\n\n' + moon;
const ink = oldText + '\n\nPEN NONE\nLINEAR 0,437 0,700 1 #f39a95 #6a538d #282455\nM 0,437\nL 1000,437\nL 1000,700\nL 0,700' +
  [[428,454,558],[404,474,577],[466,503,590],[430,536,530],[451,580,487]].map(([x,y,end])=>
    '\n\nPEN #ffdeb2 6 0.8\nM '+x+','+y+'\nL '+end+','+y).join('');
const batch = 'M 440,530\nQ 610,';

try {
  await app.start();
  const a = await profile(), b = await profile();
  const editor = await fresh(a,'xiaolong','水边的月亮');
  const active = await paper(a,editor.url());
  const other = await fresh(a,'human','另一张纸');
  await draw(other);
  await preview(editor,oldText);
  await editor.click('#append-open');
  await editor.fill('#batch-text',batch);
  await preview(active,ink);
  await active.click('[value=commitTurn]');
  await active.locator('#draw-canvas').waitFor();
  await ready(active);
  assert.deepEqual(await drafts(active),[]);
  assert.equal(new URL(active.url()).hash,'');
  await guard(editor);
  assert.equal(await editor.inputValue('[name=dsl]'),oldText);
  assert.equal(await editor.inputValue('#batch-text'),batch);
  assert.ok(await editor.isDisabled('[value=commitTurn]'));
  assert.ok(await editor.isDisabled('button[formaction$="/preview"]'));
  assert.equal(await editor.getAttribute('#expand','href'),null);
  assert.equal(await other.locator('#window-guard').count(),0);
  assert.ok(await other.isEnabled('#draw-submit'));
  assert.equal((await download(editor,'#window-guard','另存指令及追加')).toString(),oldText+'\n\n'+batch);
  const backup = await json(editor);
  assert.equal(backup.text,oldText);
  assert.equal(backup.batch,batch);
  await capture(editor,'window-commands');
  const [view] = await Promise.all([a.waitForEvent('page'),editor.click('#window-guard a[href$="/last"]')]);
  await view.locator('#turn-player').waitFor();
  assert.ok(await view.evaluate(()=>!opener && !document.referrer));
  assert.deepEqual(await drafts(view),[]);
  await view.close();
  assert.equal(await editor.inputValue('#batch-text'),batch);
  record('同一幅画交棒后旧页保留指令及未合入批次，可另存文本和 JSON。回看新页无 opener、来源或草稿，其他画仍可提交。');

  const second = await paper(a,active.url());
  await draw(active);
  await draw(second,150);
  await second.click('#draw-submit');
  await second.locator('#turn-editor').waitFor();
  await ready(second);
  await guard(active);
  assert.deepEqual(await drafts(second),[]);
  assert.ok(await active.isDisabled('#draw-submit-finish'));
  assert.equal(await active.getAttribute('#draw-finish','href'),null);
  const saved = await json(active);
  assert.ok(saved.strokes.length===1 && saved.strokes[0].points.length>1);
  assert.equal(saved.revision,1);
  assert.equal((await download(active,'#window-guard','另存旧稿 PNG')).toString('ascii',1,4),'PNG');
  await active.click('#draw-undo');
  await active.click('#draw-redo');
  assert.ok(await active.isDisabled('#draw-submit'));
  assert.deepEqual((await json(active)).strokes,saved.strokes);
  await capture(active,'window-brush');
  record('手绘旧稿可撤销、重做和另存 PNG、原始动作 JSON。交棒与结画锁定，成功提交页签清理草稿。');

  await expand(a,other.url());
  await guard(other);
  const previous = await json(other);
  await other.reload();
  await ready(other);
  assert.equal(await other.getAttribute('#draw-canvas','width'),'1042');
  assert.ok(await other.isDisabled('#draw-submit'));
  await other.click('.old-drafts summary');
  assert.deepEqual((await json(other,'.old-drafts')).strokes,previous.strokes);
  record('他窗扩纸后旧稿继续保留。同页签打开新版本只提供找回，不自动合并。');

  const late = await paper(b,other.url());
  await draw(late);
  await draw(other,150);
  await other.click('#draw-submit-finish');
  await other.waitForURL(/\/replay$/);
  const [stale] = await Promise.all([late.waitForResponse(r=>r.url().endsWith('/human-turn')),late.click('#draw-submit')]);
  assert.equal(stale.status(),409);
  await guard(late);
  assert.equal((await json(late)).strokes.length,1);
  assert.equal((await drafts(other)).length,1); // unsubmitted pre-expansion version
  record('两个独立浏览器环境无法互相广播。结画后的过期手绘提交收到 409，画面和原稿留在本页。');

  const lateEditor = await paper(b,second.url());
  const observing = await paper(a,second.url());
  await preview(lateEditor,oldText);
  await preview(second,ink);
  await second.click('[value=commitAndFinish]');
  await second.waitForURL(/\/replay$/);
  await guard(observing);
  assert.deepEqual(await drafts(second),[]);
  const [conflict] = await Promise.all([lateEditor.waitForResponse(r=>r.request().method()==='POST'),
    lateEditor.click('[value=commitTurn]')]);
  assert.equal(conflict.status(),409);
  assert.equal(await lateEditor.inputValue('#conflict-dsl'),oldText);
  assert.equal((await download(lateEditor,'#conflict-export','另存本次指令')).toString(),oldText);
  assert.equal((await json(lateEditor,'#conflict-export')).text,oldText);
  assert.equal((await drafts(lateEditor)).length,1);
  await capture(lateEditor,'window-conflict');
  record('提交并结画后收到回执，提交方清理对应版本。独立环境旧指令提交收到 409，原文与 JSON 可找回。');

  const race = await fresh(b,'xiaolong','扩纸与试画');
  await race.fill('[name=dsl]',ink);
  await race.click('#append-open');
  await race.fill('#batch-text',batch);
  const expanded = await expand(a,race.url());
  await race.click('button[formaction$="/preview"]');
  assert.equal(await race.inputValue('#conflict-dsl'),ink);
  assert.equal((await json(race,'#conflict-export')).batch,batch);
  record('跨环境扩纸和私密试画相遇时，原文与尚未合入的批次都能找回。');

  const plain = await fresh(a,'human','单独结画');
  const waiting = await paper(a,plain.url());
  await draw(waiting);
  await plain.click('#draw-finish');
  await plain.click('form[action$="/finish"] button');
  await plain.waitForURL(/\/replay$/);
  await guard(waiting);
  assert.ok(await waiting.isDisabled('#draw-submit'));
  const early = await fresh(b,'human','先确认，后结画');
  const completed = await paper(a,early.url());
  await draw(early);
  await early.click('#draw-finish');
  await draw(completed);
  await completed.click('#draw-submit-finish');
  await completed.waitForURL(/\/replay$/);
  await early.click('#draw-finish-confirm [type=submit]');
  await guard(early);
  assert.equal((await json(early)).strokes.length,1);
  assert.equal((await download(early,'#window-guard','另存旧稿 PNG')).toString('ascii',1,4),'PNG');
  record('仅结画也通知同一浏览器的旧窗口。独立环境下已打开的原页结画确认如遇冲突，保留原手绘并且可导出。');

  const initial = await fresh(a,'xiaolong','两份试画');
  // The first blocked navigation broadcasts the revision to its own profile.
  // Use isolated profiles so both stale links are exercised at the server.
  const third = await profile();
  const writers = await Promise.all([paper(b,initial.url()),paper(third,initial.url())]);
  for (const writer of writers) await writer.fill('[name=dsl]',oldText);
  await preview(initial,ink);
  const copy = await paper(a,initial.url());
  await preview(copy,oldText);
  await initial.click('[value=commitTurn]');
  await initial.locator('#draw-canvas').waitFor();
  await guard(copy);
  const baseURL = initial.url();
  for (const [i,id] of ['#turn-finish','#expand'].entries()) {
    const oldWriter = writers[i];
    const [refused] = await Promise.all([oldWriter.waitForEvent('popup'),oldWriter.click(id)]);
    await guard(refused);
    assert.equal(await refused.locator('form,input[name=csrf]').count(),0);
    assert.equal(await oldWriter.inputValue('[name=dsl]'),oldText);
    await refused.close();
  }
  assert.equal(initial.url(),baseURL);
  await third.close();
  assert.equal(await initial.getAttribute('#draw-canvas','data-revision'),'1');
  record('复制试画链接再修改，原窗口仍能交棒。独立环境旧页尝试扩纸和结画均无新令牌，原文留在原页。');

  const blocked = await profile();
  await blocked.addInitScript(()=>{Storage.prototype.setItem=()=>{throw new Error('storage unavailable');};});
  const full = await fresh(blocked,'xiaolong','空间已满');
  await full.fill('[name=dsl]',ink);
  await full.click('#append-open');
  await full.fill('#batch-text',batch);
  const origin = full.url();
  await full.click('button[formaction$="/preview"]');
  await full.locator('#preview-status.warn').waitFor();
  assert.equal(full.url(),origin);
  assert.equal(await full.inputValue('#batch-text'),batch);
  assert.equal(await full.inputValue('[name=dsl]'),ink);
  await blocked.close();
  record('禁用浏览器暂存时，未合入批次会阻止离页试画，正文和追加框都留在本页。');

  const settings = await a.newPage();
  await settings.goto(app.url);
  await settings.click('#watch-human');
  await settings.locator('#watch-human[aria-pressed=true]').waitFor();
  const peer = await paper(a,expanded.url());
  await peer.fill('[name=dsl]',oldText);
  await preview(expanded,ink);
  await expanded.click('[value=commitTurn]');
  await expanded.locator('#turn-player').waitFor();
  await guard(peer);
  assert.deepEqual(await drafts(expanded),[]);
  assert.equal(new URL(expanded.url()).hash,'');
  const [peek] = await Promise.all([a.waitForEvent('page'),peer.click('#window-guard a[href$="/turn"]')]);
  await peek.locator('#turn-player').waitFor();
  assert.deepEqual(await drafts(peek),[]);
  assert.ok(await peek.isVisible('#turn-before'));
  assert.equal(await peer.inputValue('[name=dsl]'),oldText);
  record('启用先看落笔时，交棒成功仅清理提交方草稿。旧窗口另开当前画纸也先停在交棒前。');

  assert.ok(messages.length>0);
  for (const m of messages) {
    assert.deepEqual(Object.keys(m).sort(),['revision','sheetId']);
    assert.ok(Number.isSafeInteger(m.revision) && m.revision>=0);
    assert.match(m.sheetId,/^[\da-f-]{36}$/);
  }
  assert.deepEqual(await editor.evaluate(()=>Object.keys(localStorage)),[]);
  assert.deepEqual(privateNetwork,[]);
  assert.deepEqual(errors,[]);
  record('广播仅含画纸 ID 和版本，私密页没有 fetch 或 XHR，也未写入 localStorage。');
  if (out) writeFileSync(join(out,'windows.json'),JSON.stringify({logs,browser:browser.version()},null,2));
} finally {
  if (errors.length) console.error(errors);
  await browser.close();
  await app.close();
}
