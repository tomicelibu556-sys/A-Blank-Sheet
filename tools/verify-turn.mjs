// Original synthetic paper. Built in memory and never opened on a live port.
import assert from 'node:assert/strict';
import {app, page, verify, record, capture, click, preview, loaded, pass, pixels, png,
  box, zoomAndPan, draw, image, replay} from './browser-session.mjs';

const canvas = '#turn-canvas', before = '#turn-before';
const count = async () => +(await page.locator('#turn-progress').getAttribute('max'));
const shape = (style,path) => 'ON 夜航\nPEN NONE\n' + style + '\n' + path;
const color = (c, path) => shape('FILL #'+c, path);
const glint = (x,y,r) => color('ffefd4',[
  'M '+x+','+(y-r),'Q '+x+','+y+' '+(x+r*.65)+','+y,'Q '+x+','+y+' '+x+','+(y+r),
  'Q '+x+','+y+' '+(x-r*.65)+','+y,'Q '+x+','+y+' '+x+','+(y-r)
].join('\n'));
const painting = [
  'LAYER NEW 夜航', 'LAYER ORDER 夜航 -10',
  shape('LINEAR 0,0 0,450 1 #24305f #62568a #b37394 #fba784 #ffdeac',
    'M 0,0\nL 1000,0\nL 1000,450\nL 0,450'),
  color('ee9c9c 0.22','M 0,120\nQ 160,144 423,126\nQ 253,166 0,180'),
  color('ffd9a9 0.32','M 1000,208\nQ 900,188 685,253\nQ 850,229 1000,239'),
  shape('RADIAL 279,209 85 1 #fffce5 #ffdda9', 'M 296,158\nQ 323,158 342,177\nQ 361,196 361,223\nQ 361,250 342,269\nQ 323,288 296,288\nQ 269,288 250,269\nQ 231,250 231,223\nQ 231,196 250,177\nQ 269,158 296,158'),
  color('ffe6c0 0.48','M 86,274\nQ 249,253 440,267\nQ 335,273 86,274'),
  ...[[111,129,12],[207,48,5],[476,41,9],[529,153,6],[357,101,8],[719,92,15],
    [876,162,7],[425,244,8],[183,176,4],[911,68,6],[604,62,4],[82,242,8]].map(p=>glint(...p)),
  color('ad6883','M 0,335\nQ 128,300 298,396\nQ 613,442 1000,300\nL 1000,440\nL 0,440'),
  color('644773','M 0,359\nQ 123,340 239,423\nL 684,434\nQ 863,404 1000,339\nL 1000,445\nL 0,445'),
  shape('LINEAR 0,434 0,700 1 #e69589 #97668e #4c4a7d #262f58',
    'M 0,434\nL 1000,434\nL 1000,700\nL 0,700'),
  ...Array.from({length:27},(_,i)=>{
    const x=Math.round(297+Math.cos(9*i)*i*2.6),y=439+i*9,r=26+Math.round(21*(1+Math.sin(i*13)));
    return color('ffd590 '+(0.93-i*.023).toFixed(2),'M '+(x-r)+' '+y+'\nQ '+x+' '+(y-4)+' '+(x+r)+' '+y+'\nQ '+x+' '+(y+4)+' '+(x-r)+' '+y);
  }),
  color('332c58 0.53','M 367,520\nQ 688,497 882,519\nQ 645,533 367,520'),
  color('eca5a4 0.34','M 499,541\nL 679,662\nL 672,535'),
  color('f8bf99 0.33','M 696,537\nL 697,629\nL 804,532'),
  color('ffc793 0.68','M 630,567\nQ 743,557 826,567\nQ 733,565 630,567'),
  color('ffefdc','M 676,128\nQ 615,288 457,447\nQ 528,422 676,459'),
  color('fce1ca','M 676,128\nQ 623,281 543,431\nQ 612,441 676,459'),
  color('fff3da','M 692,219\nQ 742,342 820,450\nQ 745,430 692,460'),
  color('fcb99e','M 692,219\nL 695,451\nQ 726,438 756,440'),
  'ON 夜航\nPEN #483a5f 5\nM 684,115\nL 684,487',
  color('ef6c73','M 686,118\nQ 645,100 607,123\nQ 643,109 686,147'),
  color('433561','M 415,460\nQ 663,493 838,455\nL 779,514\nL 496,514'),
  color('f8a17f','M 415,460\nQ 663,493 838,455\nL 824,468\nQ 664,501 430,472'),
  color('83577c','M 415,460\nL 496,514\nL 655,511'),
  ...[[150,604],[863,625],[597,596],[400,519],[84,480],[121,553],[454,644],[929,544]]
    .map(([x,y])=>color('ffd9ad 0.55','M '+(x-50)+','+y+'\nQ '+x+','+(y-4)+' '+(x+47)+','+y+'\nL '+x+','+(y+1)))
].join('\n\n');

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
  await click('a[href*="/animate"]');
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
