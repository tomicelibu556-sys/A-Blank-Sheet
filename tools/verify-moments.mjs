// Entirely synthetic, in memory. Follow the links from a turn into a new
// unlocked sheet and compare the two histories after editing that sheet.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseTurnDsl } from '../src/dsl.mjs';
import { app,page,verify,record,capture,click,draw,image,replay,loaded,pixels,png,preview,pass,line,at } from './browser-session.mjs';

const scene = readFileSync(new URL('../docs/look.txt',import.meta.url),'utf8').trim();
const count = parseTurnDsl(scene).strokes.length;
const message = '原来，月亮从这一笔开始落进水里。';
const wait = id=>page.locator(id).waitFor({state:'visible'});
const card = async ()=>{
  await wait('#moment-card');
  await page.locator('#moment-card').evaluate(e=>Promise.all(e.getAnimations().map(a=>a.finished)));
};
const hash = async selector=>(await pixels(selector,[])).hash;
await verify(async()=>{
  await page.goto(app.url);
  await page.fill('[name=title]','水上的月亮 · 模拟画作');
  await page.selectOption('[name=size]','classic');
  await page.selectOption('[name=first_turn]','xiaolong');
  await click('form .primary');
  await loaded();
  const base = page.url().replace(/\/turn$/,'');
  await preview(scene);
  const before = await hash(image);
  await pass('xiaolong');
  await page.goto(base+'/last?rev=1');
  await click('#turn-end');
  await wait('#moment-pin');
  assert.equal(await page.locator('#moment-fork').count(),0);
  await click('#moment-pin');
  assert.ok(page.url().includes('stroke='+count+'#comment'));
  assert.equal(await hash('.moment-page img'),before);
  await page.fill('#comment textarea',message);
  await click('#comment button');
  await wait('#messages article');
  await page.goto(base+'/last?rev=1');
  await click('#turn-end');
  await wait('#moment-card');
  assert.match(await page.innerText('#moment-card'),/先生/);
  await card();
  await capture('01-turn');
  await click('#turn-enter');
  await loaded();
  // Two separate gestures, so the first half is a useful branch point.
  await page.fill('[name=width]','4.5');
  await click('.palette summary');
  await page.fill('#custom-color','#d7455a');
  await page.locator('#custom-color').press('Enter');
  await click('[data-mode=pen]');
  for (const side of [-1,1]) {
    await page.mouse.move(...await at(draw,626,363));
    await page.mouse.down();
    for (let j=1;j<=32;j++) {
      const t = j*Math.PI/32, u = Math.sin(t);
      const x = 626+side*32*u*u*u;
      const y = 373-2*(13*Math.cos(t)-5*Math.cos(2*t)-2*Math.cos(3*t)-Math.cos(4*t));
      await page.mouse.move(...await at(draw,x,y));
      await page.waitForTimeout(38); // Real samples give the two curves their pace.
    }
    await page.mouse.up();
  }
  await pass('human',true);
  const finished = await hash(image);
  assert.notEqual(before,finished);
  await page.goto(base+'/last?rev=2');
  await click('#turn-end');
  await wait('#moment-fork');
  assert.ok((await page.getAttribute('#moment-fork','href')).includes('stroke='+(count+2)+'#branch'));
  await page.goto(base+'/replay?stroke='+count);
  await wait('#moment-card');
  assert.equal(await hash(image),before);
  await click('#moment-toggle');
  assert.ok(await page.isHidden('#moment-card'));
  await page.goto(base+'/animate?stroke='+count);
  await wait('#moment-fork');
  assert.equal(await page.isChecked('#moment-toggle'),false);
  await click('#moment-toggle');
  assert.ok((await page.innerText('#moment-card')).includes(message));
  const frame = await hash(replay);
  await click('#replay-next');
  assert.ok(await page.isHidden('#moment-card'));
  await click('#replay-prev');
  await wait('#moment-card');
  assert.equal(await hash(replay),frame);
  await card();
  await capture('02-note');
  // Simulate a late animation frame crossing the pinned mark. A manual seek
  // across those same indices must not announce the skipped notes.
  await click('#replay-prev');
  const crossed = await page.evaluate(async()=>{
    const next = window.requestAnimationFrame;
    window.requestAnimationFrame = callback=>{
      window.requestAnimationFrame = next;
      return next.call(window,time=>callback(time+5000));
    };
    document.getElementById('replay-speed').value = '4';
    document.getElementById('replay-play').click();
    await new Promise(resolve=>next.call(window,resolve));
    const card = document.getElementById('moment-card');
    return card.hidden ? '' : card.textContent;
  });
  assert.ok(crossed.includes(message));
  await click('#replay-prev');
  assert.ok(await page.isHidden('#moment-card'));
  await click('#replay-next');
  const last = await hash(replay);
  const exported = await pixels(null,[],await png('#replay-export','finished'));
  assert.equal(exported.hash,last);
  await click('#replay-movie');
  await page.selectOption('#movie-speed','2');
  await click('#movie-start');
  await page.locator('#movie-save:visible').waitFor({timeout:90000});
  const [file] = await Promise.all([page.waitForEvent('download'), click('#movie-save')]);
  if (process.argv[2]) await file.saveAs(join(process.argv[2],'look.webm'));
  const bytes = readFileSync(await file.path());
  assert.ok(!bytes.includes(message));
  record('两轮 72 笔回放，2 倍速导出',{bytes:bytes.length});
  await click('#movie-close');
  await click('#replay-prev');
  await capture('05-half');
  await click('#replay-prev');
  await click('#moment-fork');
  assert.equal(await hash('.moment-page img'),before);
  await page.fill('#branch [name=title]','月亮的另一边 · 模拟画作');
  await capture('03-open');
  await click('#fork-submit');
  await loaded();
  const child = page.url().replace(/\/draw$/,'');
  assert.notEqual(child,base);
  assert.equal(await hash(draw),frame);
  assert.ok((await page.innerText('.from-paper')).includes('第 '+count+' 笔'));
  await capture('04-paper');
  await line(94,94,142,94);
  await pass('human',true);
  const after = await hash(image);
  assert.ok(after!==before && after!==finished);
  assert.ok(!(await page.content()).includes(message));
  await page.goto(child+'/replay?stroke='+count);
  assert.equal(await hash(image),before);
  await page.goto(base+'/replay');
  assert.equal(await hash(image),finished);
  await page.goto(base+'/replay?stroke='+count);
  await wait('#moment-card');
  assert.equal(await hash(image),before);
  record('最新一轮留言、静态与动画定位、隐藏偏好、另画与独立续画、原画逐帧复查',
    {count,before,finished,after,canvasFrame:frame,canvasAndPng:last});
});
