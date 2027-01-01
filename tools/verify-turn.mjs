// Original synthetic paper. Built in memory and never opened on a live port.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {app, page, verify, record, capture, click, preview, loaded, pass, pixels, png,
  box, zoomAndPan, draw, image, replay} from './browser-session.mjs';

const canvas = '#turn-canvas', before = '#turn-before';
const count = async () => +(await page.locator('#turn-progress').getAttribute('max'));
const painting = readFileSync(new URL('../docs/look.txt',import.meta.url),'utf8').replaceAll('\r','').trim();

// Real pointer events, one stroke per half. Keep them long enough to pause.
async function heart(sign) {
  const b = await box(draw);
  const move = (x,y) => page.mouse.move(b.x+b.width*x/1000,b.y+b.height*y/700);
  await move(611,329);
  await page.mouse.down();
  for (let i=1;i<=36;i++) {
    const t=Math.PI*i/36;
    const x=16*Math.sin(t)**3, y=13*Math.cos(t)-5*Math.cos(2*t)-2*Math.cos(3*t)-Math.cos(4*t);
    await move(611+sign*x*2.8,343-y*2.8);
  }
  await page.mouse.up();
}
async function gate() {
  await page.waitForSelector('#turn-player .interactive');
  await page.locator(before).evaluate(img=>img.decode());
  assert.equal(await page.locator('#committed,#turn-editor,#draw-canvas').count(),0);
  assert.equal(await page.locator('#turn-status').textContent(),'交棒前');
}
async function end() {
  await click('#turn-end');
  await page.waitForFunction(()=>document.querySelector('#turn-compare:not(:disabled)'));
}
async function enter(selector) {
  await click('#turn-enter');
  await page.waitForSelector(selector);
  if (selector!==image) await loaded();
}
async function hold(id, verifyBefore) {
  const rect = await box('.paper');
  await page.locator(id).hover();
  await page.mouse.down();
  assert.equal(await page.getAttribute(id,'aria-pressed'),'true');
  await verifyBefore();
  assert.deepEqual(await box('.paper'),rect);
  await page.mouse.move(9,9);
  await page.mouse.up();
  assert.equal(await page.getAttribute(id,'aria-pressed'),'false');
  assert.deepEqual(await box('.paper'),rect);
}
async function overlay() {
  const rect = await box('.paper');
  const url = page.url();
  await click('#play-last');
  const frame = page.frameLocator('#last-dialog iframe');
  await frame.locator('#turn-end').click();
  await frame.locator('#turn-compare:not(:disabled)').waitFor();
  await frame.locator('#turn-enter').click();
  await page.locator('#last-dialog').waitFor({state:'detached'});
  assert.equal(page.url(),url);
  assert.deepEqual(await box('.paper'),rect);
}

await verify(async()=>{
  await page.goto(app.url+'/commands#look');
  assert.equal(await page.textContent('#look+pre'),painting);
  await page.goto(app.url+'/');
  for(const role of ['human','xiaolong']){
    const id = '#watch-'+role;
    assert.equal(await page.getAttribute(id,'aria-pressed'),'false');
    await click(id);
    await page.waitForSelector(id+'[aria-pressed=true]');
  }
  await page.fill('[name=title]','看看 · 模拟画作');
  await page.selectOption('[name=size]','classic');
  await page.selectOption('[name=first_turn]','xiaolong');
  await click('form .primary');
  await loaded();
  const base = page.url().replace(/\/turn$/,'');
  const blank = await pixels(image,[]);
  await preview(painting);
  const original = await pixels(image,[]);
  const reads = [];
  page.on('request',r=>{
    const path = new URL(r.url()).pathname;
    if (/\/(canvas\.svg|frame\.svg|before\.svg|last|replay)$/.test(path)) reads.push(path.split('/').at(-1));
  });
  await pass('xiaolong');
  await gate();
  assert.deepEqual(reads,['before.svg']);
  assert.deepEqual(await pixels(before,[]),blank);
  await end();
  assert.equal(await count(),painting.split('\n\n').length);
  const first = await pixels(canvas,[]);
  await enter(draw);
  assert.deepEqual(await pixels(draw,[]),first);
  assert.deepEqual(await page.evaluate(()=>Object.keys(sessionStorage).filter(k=>k.startsWith('sheet:'))),[]);
  record('第一轮 · 先生接棒先看到空白，跳到最后与进入画室逐像素一致',first);

  await click('.palette summary');
  await page.fill('#custom-color','#c7425e');
  await page.fill('[name=width]','9');
  await heart(-1);
  const left = await pixels(draw,[]);
  await heart(1);
  const after = await pixels(draw,[]);
  assert.notEqual(left.hash,first.hash);
  assert.notEqual(after.hash,left.hash);
  await overlay();
  assert.deepEqual(await pixels(draw,[]),after);
  assert.equal(await page.textContent('#count'),'本轮 2 笔');
  reads.length=0;
  await pass('human');
  await gate();
  assert.deepEqual(await pixels(before,[]),original);
  await page.goto(app.url+'/');
  assert.deepEqual(await pixels('.card img',[]),original);
  await capture('01-cover');
  await click('.cover-action');
  await page.reload();
  assert.equal(await page.locator('.card img').count(),0);
  await click('.cover-action');
  await click('.card');
  await gate();
  await page.reload();
  await gate();
  await capture('02-before');
  assert.ok(reads.length>=4 && reads.every(s=>s==='before.svg'),reads.join(','));
  record('小龙接棒 · 封面、隐藏、再显示、进门和重载，播放前所有绘画请求', [...reads]);

  await page.selectOption('#turn-speed','0.5');
  await click('#turn-play');
  await page.waitForFunction(()=>document.querySelector('#turn-play').textContent==='暂停');
  await page.waitForTimeout(160);
  await click('#turn-play');
  const paused = await pixels(canvas,[]);
  assert.equal(await page.textContent('#turn-play'),'继续');
  assert.ok(![first.hash,after.hash].includes(paused.hash));
  await page.waitForTimeout(200);
  assert.deepEqual(await pixels(canvas,[]),paused);
  assert.equal(await count(),2);
  await page.locator('#turn-progress').fill('1');
  assert.deepEqual(await pixels(canvas,[]),left);
  await capture('03-first-curve');
  await end();
  assert.deepEqual(await pixels(canvas,[]),after);
  await capture('04-after');
  await page.selectOption('#turn-speed','8');
  await click('#turn-restart');
  await page.waitForSelector('#turn-compare:not(:disabled)');
  assert.deepEqual(await pixels(canvas,[]),after);
  assert.equal(reads.filter(s=>s==='last').length,1);
  await zoomAndPan(canvas);
  await hold('#turn-compare',async()=>assert.deepEqual(await pixels(canvas,[]),first));
  assert.deepEqual(await pixels(canvas,[]),after);
  await capture('05-close-up');
  record('第二轮 · 两笔心形，暂停时静止，第一笔、末帧、重看与鼠标原笔像素一致。缩放和拖动后对比不移位',
    {firstHalf:left.hash,secondHalf:after.hash});
  await enter('#turn-editor');
  await zoomAndPan(image);
  await page.fill('[name=dsl]','PEN #ffca80 6\nM 800,49\nL 819,81');
  await page.waitForSelector('#live-preview:visible');
  const privatePixels=await pixels('#live-preview',[]);
  await click('#append-open');
  await page.fill('#batch-text','M 120,150\nQ 140,');
  await hold('#compare-last',async()=>{
    await page.waitForSelector('#compare-before:visible');
    assert.deepEqual(await pixels('#compare-before',[]),original);
  });
  assert.deepEqual(await pixels('#live-preview',[]),privatePixels);
  await overlay();
  assert.equal(await page.inputValue('#batch-text'),'M 120,150\nQ 140,');
  assert.deepEqual(await pixels('#live-preview',[]),privatePixels);
  await page.fill('#batch-text','');
  await click('#append-close');
  await preview('EDIT 6\nFILL #ffdf9f 0.9\n\nON 夜航\nPEN #ffe4cb 3\nM 800,49\nL 819,81');
  const privateUrl=page.url();
  await overlay();
  assert.equal(page.url(),privateUrl);
  record('两端弹出回看都没有销毁原画页，小龙追加半句、自动预览和手动试画均保留',true);
  await pass('xiaolong',true);
  await gate();
  await end();
  assert.equal(await count(),2);
  const final = await pixels(canvas,[]);
  assert.notEqual(final.hash,after.hash);
  await hold('#turn-compare',async()=>assert.deepEqual(await pixels(canvas,[]),after));
  await enter(image);
  assert.equal(await page.locator('a[href$="/last"]').count(),1);
  await click('a.primary[href*="/animate"]');
  await loaded();
  const exported = await png('#replay-export','06-finished');
  assert.deepEqual(await pixels(replay,[]),final);
  assert.deepEqual(await pixels(null,[],exported),final);
  await page.goto(base+'/last');
  await gate();
  await end();
  assert.deepEqual(await pixels(canvas,[]),final);
  record('第三轮跨轮改色并结画 · 只播放本轮，完整回放、末帧、成品 PNG 像素一致',final);
});
