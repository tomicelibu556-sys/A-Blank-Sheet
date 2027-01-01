// Seven synthetic turns. browser-session starts a fresh browser profile,
// an in-memory store and a server bound to an OS-assigned loopback port.
import assert from 'node:assert/strict';
import { app, page, verify, record, capture, click, draw, image, replay, loaded,
  pixels, png, preview, pass, at, line } from './browser-session.mjs';

const blue = '3153ac', green = '147a62', orange = 'bd792e', red = 'db3653', white = 'ffffff';
const live = '#live-preview', player = '#turn-canvas';
const hashes = [], previews = new Map();
const hash = async selector => (await pixels(selector,[])).hash;
const pick = async (x,y) => page.mouse.click(...await at(draw,x,y));
async function check(selector, probes) {
  const data = await pixels(selector,probes);
  assert.deepEqual(data.sample,probes.map(p=>p[2]),selector+' '+JSON.stringify(probes));
  return data.hash;
}
async function plan(ops, probes) {
  const text = ops.join('\n\n');
  await page.fill('[name=dsl]',text);
  await page.waitForFunction(n=>document.querySelector('#preview-status').textContent.includes(' · '+n+' 笔'),ops.length);
  await page.waitForSelector(live+':visible');
  const expected = await check(live,probes);
  await preview(text);
  assert.equal(await check(image,probes),expected,'本地 Canvas 与试画 SVG');
  previews.set((hashes.length || 1)-1+ops.length,expected);
  return expected;
}
async function handoff(author, expected, finish = false) {
  await pass(author,finish);
  const [response] = await Promise.all([
    page.waitForResponse(r=>new URL(r.url()).pathname.endsWith('/last')),
    click('#turn-end')
  ]);
  await page.waitForSelector('#turn-compare:not(:disabled)');
  const data = await response.json();
  assert.doesNotMatch(JSON.stringify(data),/前景|human|xiaolong|start_ms|turn_no|followCuts|seq/);
  const progress = page.locator('#turn-progress');
  assert.equal(+await progress.getAttribute('max'),data.steps.length);
  assert.equal(await hash(player),expected,'跳到最后');
  for (let n = 0; n <= data.steps.length; n++) {
    await progress.fill(String(n));
    const current = await hash(player);
    if (n === 0 && hashes.length) assert.equal(current,hashes.at(-1),'交棒前');
    else hashes.push(current);
  }
  assert.equal(hashes.at(-1),expected,'逐步播放');
  await click('#turn-enter');
  if (!finish) await loaded();
  const selector = author === 'xiaolong' && !finish ? draw : image;
  assert.equal(await hash(selector),expected,'交棒后正式画面');
  return data;
}

await verify(async()=>{
  await page.goto(app.url);
  for (const role of ['human','xiaolong']) {
    await click('#watch-'+role);
    await page.waitForSelector('#watch-'+role+'[aria-pressed=true]');
  }
  await page.fill('[name=title]','随笔移动的缺口 · 模拟画作');
  await page.selectOption('[name=size]','classic');
  await page.selectOption('[name=first_turn]','xiaolong');
  await click('form .primary');
  await loaded();
  const base = page.url().replace(/\/turn$/,'');

  // One eraser hits two lines. The destination has a different cut of its own.
  const first = await plan([
    'PEN #3153ac 40\nM 100,150\nL 360,150',
    'PEN #147a62 24\nM 100,225\nL 360,225',
    'ERASE 40\nM 170,100\nL 170,250',
    'LAYER NEW 前景',
    'ON 前景\nPEN #bd792e 16\nM 250,300\nL 610,300\nL 610,150',
    'ON 前景\nERASE 40\nM 300,100\nL 300,340',
  ],[[170,150,white],[170,225,white],[300,300,white],[300,150,blue]]);
  await handoff('xiaolong',first);
  await click('.palette summary');
  await page.fill('#custom-color','#'+red);
  await page.fill('[name=width]','20');
  await line(180,150,270,150); // #7 will be visible through the moving cut.
  await line(100,460,360,460);
  await click('[data-mode=erase]');
  await page.fill('#eraser','30');
  await line(180,460);
  const human = await check(draw,[[234,150,red],[180,460,white],[240,460,red]]);
  await handoff('human',human);
  record('两位画者分别落笔，蓝绿两笔共用一条擦痕',human);

  // #10 moves just the blue line. #11 rotates and scales a copy. #12 cuts
  // that copy, #13 moves it again and #14 duplicates both inherited holes.
  const probes = [[170,150,blue],[234,150,red],[300,150,blue],[170,225,white],
    [234,225,green],[300,300,white],[610,260,orange],[774,260,white],[774,320,blue],
    [774,422,white],[874,260,white],[874,320,blue],[874,422,white]];
  const moved = await plan([
    'EDIT 1\nMOVE 64,0\nON 前景',
    'COPY 1\nSCALE 1.5\nROTATE 90\nMOVE 400,200',
    'ON 前景\nERASE 24\nM 694,422',
    'EDIT 11\nMOVE 80,0',
    'COPY 11\nON base\nMOVE 100,0',
  ],probes);
  await capture('01-preview');
  await handoff('xiaolong',moved);
  await check(draw,probes);
  await click('#select-stroke');
  await pick(234,150);
  assert.match(await page.textContent('#selection-title'),/^#7 · 先生/);
  await click('#close-selection');
  await pick(300,150);
  assert.match(await page.textContent('#selection-title'),/^#1 · 小龙/);
  await click('#close-selection');
  await pick(774,260);
  assert.ok(await page.isHidden('#selection-panel'));
  await pick(774,320);
  assert.match(await page.textContent('#selection-title'),/^#11 · 小龙/);
  await click('#close-selection');
  record('移层、缩放、旋转、二次复制后两道缺口随笔移动，穿过缺口可选对方或自己的底色',moved);

  await pick(240,460);
  assert.match(await page.textContent('#selection-title'),/^#8 · 先生/);
  await page.fill('#move-x','60');
  await click('#apply-transform');
  const shifted = await check(draw,[[180,460,red],[240,460,white]]);
  await page.fill('#move-y','110');
  await click('#copy-selection');
  const both = await check(draw,[[180,570,red],[240,570,white],[240,460,white]]);
  await click('#draw-undo');
  assert.equal(await hash(draw),shifted);
  await click('#draw-redo');
  await click('[data-mode=delete]');
  await pick(240,570);
  assert.equal(await hash(draw),both,'点在缺口不应删除上方笔迹');
  assert.equal((await pixels(null,[],await png('#draw-export','02-copies'))).hash,both);
  await handoff('human',both);
  assert.equal(hashes[15],shifted);
  record('鼠标选笔移动、复制、撤销重做、整笔删除命中和本轮 PNG',both);

  const afterRestore = [[234,150,blue],[170,225,green],[774,260,blue],[874,260,blue],
    [774,422,white],[874,422,white],[300,300,white]];
  await page.fill('[name=dsl]','RESTORE 3');
  await page.waitForSelector(live+':visible');
  const restored = await check(live,afterRestore);
  const hidden = await plan(['RESTORE 3','LAYER VISIBLE 前景 off'],
    [[234,150,red],[170,225,green],[774,260,white],[874,260,blue],[874,422,white]]);
  await handoff('xiaolong',hidden);
  assert.equal(hashes[17],restored);
  const projection = await page.locator('#committed').evaluate(el=>el.content.textContent);
  assert.doesNotMatch(projection,/前景|694,422/);
  assert.match(projection,/cutOnly/);
  await page.selectOption('#restore-list','9');
  const revealed = await check(draw,[[240,460,red],[240,570,red],[874,422,white]]);
  const data = await handoff('human',revealed);
  assert.ok(data.base.some(c=>c.cutOnly));
  assert.doesNotMatch(JSON.stringify(data),/694,422/);
  record('恢复共享擦痕只补回对应缺口，源层隐藏时仍保留副本的第二道缺口',revealed);

  const final = await plan(['LAYER VISIBLE 前景 on','RESTORE 12',
    'ON 前景\nERASE 24\nM 774,345','EDIT 11\nMOVE 0,56'],
    [[234,150,blue],[774,345,blue],[774,401,white],[774,422,blue],[874,422,blue],[300,300,white]]);
  await handoff('xiaolong',final,true);
  assert.equal(hashes.length,24);
  // Each checked SVG preview must survive a real commit at that exact prefix.
  for (const [seq,expected] of previews) {
    await page.goto(base+'/replay?stroke='+seq);
    assert.equal(await hash(image),expected,'正式 SVG #'+seq);
  }
  await click('a.primary[href*="/animate"]');
  await page.waitForFunction(()=>document.querySelector('#replay-status').textContent.includes('23 / 23'));
  for (const n of [...hashes.keys(),19,12,14,16,17,21,18,0,23]) {
    await page.fill('#replay-progress',String(n));
    assert.equal(await hash(replay),hashes[n],'完整历史与接棒回放 #'+n);
  }
  await page.fill('#replay-progress','19');
  await page.selectOption('#replay-speed','4');
  await click('#replay-play');
  await page.waitForFunction(()=>document.querySelector('#replay-progress').value==='23');
  assert.equal(await hash(replay),final);
  assert.equal((await pixels(null,[],await png('#replay-export','03-final'))).hash,final);
  await capture('04-replay');
  record('7 轮 23 笔，4 次试画与正式 SVG 一致，逐帧与回看、动画终帧和成品 PNG 像素一致',final);
});
