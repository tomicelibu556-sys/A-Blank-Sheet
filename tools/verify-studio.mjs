// Optional browser acceptance test. No persistent user profile, real art or fixed port.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createServer } from '../src/server.mjs';

const { chromium } = createRequire(import.meta.url)('playwright');
const out = process.argv[2];
if (out) mkdirSync(out, { recursive: true });
const app = createServer({ port: 0, filePath: ':memory:' });
const browser = await chromium.launch({ channel: process.env.STUDIO_BROWSER || 'msedge', headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
page.setDefaultTimeout(6500);
const logs = [], errors = [];
const record = (check, result) => { console.log(check, result); logs.push({ check, result }); };
page.on('pageerror', e => { errors.push(String(e)); console.error(e); });
page.on('console', msg => { if (msg.type() === 'error' && !msg.text().includes('Failed to load resource')) {
  console.error(msg.text()); errors.push(msg.text());
} });
const capture = async name => {
  if (out) await page.screenshot({ path: join(out, name + '.png'), fullPage: true });
};
const click = selector => page.locator(selector).click();
const draw = '#draw-canvas', image = '#sheet-image', replay = '#replay-canvas';
const box = selector => page.locator(selector).boundingBox();
const loaded = () => page.locator('.interactive').waitFor();
const blue = '2563eb', red = 'f02d41', green = '0f766e', white = 'ffffff';
const base64 = buffer => buffer.toString('base64');
async function pixels(selector, coords, png) {
  return page.evaluate(async ({ selector, coords, png }) => {
    const el = png ? await createImageBitmap(new Blob([Uint8Array.fromBase64(png)],{type:'image/png'}))
      : document.querySelector(selector);
    if (el.decode) await el.decode();
    const c = document.createElement('canvas');
    c.width = el.naturalWidth || el.width;
    c.height = el.naturalHeight || el.height;
    const ctx = c.getContext('2d');
    ctx.drawImage(el,0,0);
    const data = ctx.getImageData(0,0,c.width,c.height).data;
    const sample = coords.map(([x,y]) => {
      const start = (y*c.width+x)*4;
      return [...data.slice(start,start+3)].map(v => v.toString(16).padStart(2,'0')).join('');
    });
    const hash = [...new Uint8Array(await crypto.subtle.digest('SHA-256',data))].map(n=>n.toString(16).padStart(2,'0')).join('');
    return { width:c.width, height:c.height, sample, hash };
  }, { selector, coords, png });
}
async function png(button, name) {
  const [download] = await Promise.all([page.waitForEvent('download'), click(button)]);
  if (out) await download.saveAs(join(out,name + '.png'));
  const result = readFileSync(await download.path());
  assert.equal(result.toString('ascii',1,4),'PNG');
  return base64(result);
}
async function preview(dsl) {
  await page.locator('textarea').fill(dsl);
  await click('button[formaction$="/preview"]');
  await loaded();
  assert.equal(await page.locator('[role=alert]').count(), 0, await page.locator('body').innerText().then(t=>t.slice(0,400)));
  await page.locator('#draft-notice').waitFor();
}
async function pass(author, finish = false) {
  await click(author === 'human' ? (finish ? '#draw-submit-finish' : '#draw-submit')
    : 'button[value="' + (finish ? 'commitAndFinish' : 'commitTurn') + '"]');
  await page.waitForURL(url => url.pathname.endsWith(finish ? '/replay' : author === 'human' ? '/turn' : '/draw'));
  if (!finish) await loaded();
}
async function at(selector, x, y) {
  const b = await box(selector);
  const [w,h] = await page.locator('.viewport').evaluate(e => [+e.dataset.w,+e.dataset.h]);
  return [b.x + b.width*x/w, b.y+b.height*y/h];
}
async function line(x,y,u=x,v=y,steps=6) {
  await page.mouse.move(...await at(draw,x,y));
  await page.mouse.down();
  if (x !== u || y !== v) await page.mouse.move(...await at(draw,u,v),{steps});
  await page.mouse.up();
}
async function zoomAndPan(selector) {
  const p = await at(selector,600,400);
  const before = await box(selector);
  await page.mouse.move(...p);
  await page.mouse.wheel(0,-240);
  await page.waitForFunction(w=>document.querySelector('.paper').getBoundingClientRect().width>w, before.width*1.3);
  const zoom = await box(selector);
  await page.keyboard.down('Space');
  await page.mouse.down();
  await page.mouse.move(p[0]-40,p[1]+45,{steps:3});
  await page.mouse.up();
  await page.keyboard.up('Space');
  const moved = await box(selector);
  assert.ok(Math.abs(moved.y-zoom.y-45)<1, JSON.stringify({moved,zoom}));
  record(selector + ' 滚轮缩放、拖动', { factor:zoom.width/before.width, dy:moved.y-zoom.y });
}
const coords = [[480,400],[630,400],[340,400],[600,460],[600,550],[1150,730]];
const expect = async (selector, expected) => assert.deepEqual((await pixels(selector, coords)).sample, expected);
const wave = Array.from({length:64}, (_,i) => {
  const color = i === 0 ? '#2563eb' : i === 1 ? '松绿' : '#' + (0x331177+i*147719).toString(16).padStart(6,'0');
  const y = i === 0 ? 350 : i === 1 ? 410 : 20+i*4;
  const Y = j => i < 2 ? y : y+Math.round(14*Math.sin(j/2+i/22));
  const num = v => v.toFixed(6);
  return [`PEN ${color} ${i < 2 ? 12 : [1,2,3][i%3]} ${i < 2 ? 1 : (50+i%51)/100}`,`M 200,${Y(0)}`,
    ...Array.from({length:24},(_,j) =>
      `Q ${num(212.5+25*j)},${num(Y(j+.5))} ${num(225+25*j)},${num(Y(j+1))}`)].join('\n');
}).join('\n\n');
try {
  await app.start();
  record('浏览器',browser.version());
  await page.goto(app.url);
  await page.fill('[name=title]', '潮汐 · 独立验收');
  await page.selectOption('[name=first_turn]', 'xiaolong');
  await page.selectOption('[name=size]', 'classic');
  await click('form .primary');
  await loaded();
  const base = page.url().replace(/\/turn$/, '');
  const start = performance.now();
  await preview(wave);
  assert.match(await page.locator('#count').innerText(), /64 笔 · 剩余 0 笔/);
  const draft = await pixels(image,[[400,350],[400,410]]);
  assert.deepEqual(draft.sample,[blue,green]);
  record('64 笔 × 24 Q 私密试画', { chars:wave.length, ms:Math.round(performance.now()-start), ...draft });
  await capture('01-preview');
  await click('#remove-last');
  assert.equal(await page.locator('[value=commitTurn]').isDisabled(),true);
  await click('#redo-last');
  assert.equal(await page.inputValue('textarea'),wave);
  await pass('xiaolong');
  const before = await pixels(draw,[[400,350],[400,410]]);
  assert.deepEqual(before.sample,draft.sample);
  record('交棒后的原画',before);
  const raw = await page.locator(draw).evaluate(el => el.toDataURL().split(',')[1]);
  await click('#expand');
  for (const key of ['left','right','top','bottom'])
    await page.fill('[name='+key+']', ['left','right'].includes(key) ? '100' : '50');
  await click('form .primary');
  await loaded();
  const expanded = await page.locator(draw).evaluate(async (el,raw) => {
    const ctx = el.getContext('2d');
    const core = ctx.getImageData(100,50,1000,700);
    const hash = [...new Uint8Array(await crypto.subtle.digest('SHA-256',core.data))].map(n=>n.toString(16).padStart(2,'0')).join('');
    const old = document.createElement('canvas');
    old.width = 1000;
    old.height = 700;
    const original = old.getContext('2d');
    original.drawImage(await createImageBitmap(new Blob([Uint8Array.fromBase64(raw)],{type:'image/png'})),0,0);
    const data = original.getImageData(0,0,1000,700).data;
    let count=0, max=0, sum=0;
    for(let i=0;i<data.length;i+=4) {
      let diff=0;
      for(let j=0;j<3;j++) diff=Math.max(diff,Math.abs(data[i+j]-core.data[i+j]));
      max=Math.max(max,diff);
      if(diff) count++;
      sum+=diff;
    }
    return {size:[el.width,el.height],hash,count,max,sum};
  },raw);
  record('四边扩展后旧画区像素比对',expanded);
  assert.deepEqual(expanded.size,[1200,800]);
  assert.equal(expanded.hash,before.hash);
  await click('#fullscreen');
  await page.waitForFunction(()=>!!document.fullscreenElement);
  await click('#fullscreen');
  await page.waitForFunction(()=>!document.fullscreenElement);
  await page.selectOption('#grid','50');
  await page.locator('#guide').evaluate(img=>img.decode());
  await zoomAndPan(draw);
  await click('summary');
  assert.equal(await page.locator('.swatch').count(),24);
  await click('#eyedrop');
  await line(500,400);
  assert.equal(await page.inputValue('#picker'),'#2563eb');
  await page.selectOption('[name=width]','12');
  await click('summary');
  await page.fill('#custom-color','240,45,65');
  // Draw directly, without Enter or an intermediate click outside the field.
  await line(430,400,770,400); // #65
  assert.equal(await page.inputValue('#picker'),'#f02d41');
  await expect(draw,[red,red,blue,green,white,white]);
  await click('#fit');
  await line(510,550,690,550); // #66
  await capture('02-human');
  await pass('human');
  await zoomAndPan(image);
  const zoomed = await box(image);
  await expect(image,[red,red,blue,green,red,white]);
  await page.locator('textarea').fill('DELETE 65');
  await click('button[formaction$="/preview"]');
  assert.match(await page.innerText('[role=alert]'),/自己/);
  await preview('ERASE 50\nM 480,400\n\nDELETE 2\n\nPEN #7b3ff0 12 1\nM 1100,730\nQ 1150,730 1180,730');
  const stillZoomed = await box(image);
  for (const key of ['x','y','width','height']) assert.ok(Math.abs(zoomed[key]-stillZoomed[key]) < 1);
  record('试画与纠错后仍保留小龙的缩放和位置', true);
  const firstCut = [red,red,blue,white,red,'7b3ff0'];
  await expect(image,firstCut);
  await pass('xiaolong');
  await expect(draw,firstCut);
  await click('[data-mode=erase]');
  await page.locator('#eraser').fill('52');
  await line(630,400); // #70
  const cut = [red,blue,blue,white,red,'7b3ff0'];
  await expect(draw,cut);
  await click('#draw-undo');
  await expect(draw,firstCut);
  await click('#draw-redo');
  await expect(draw,cut);
  await click('[data-mode=delete]');
  await line(600,550); // #71
  const removed = [red,blue,blue,white,white,'7b3ff0'];
  await expect(draw,removed);
  await click('#draw-undo');
  await expect(draw,cut);
  await click('#draw-redo');
  await expect(draw,removed);
  const humanPng = await pixels(null,coords,await png('#draw-export','03-eraser'));
  assert.deepEqual(humanPng,await pixels(draw,coords));
  record('先生擦除、整笔删、撤销重做、本轮 PNG',humanPng);
  await pass('human');
  await expect(image,removed);
  await preview('RESTORE 68\n\nRESTORE 67'); // #72,73
  await pass('xiaolong');
  await page.selectOption('#restore-list','71'); // #74
  const restored = [red,blue,blue,green,red,'7b3ff0'];
  await expect(draw,restored);
  await pass('human');
  await preview('ERASE 40\nM 330,400\nQ 340,390 350,400\n\nDELETE 69'); // #75,76
  const final = [red,blue,white,green,red,white];
  const previewed = await pixels(image,coords);
  assert.deepEqual(previewed.sample,final);
  await capture('04-draft-cut');
  await pass('xiaolong',true);
  assert.deepEqual(await pixels(image,coords),previewed);
  await page.goto(app.url);
  const album = await pixels('.card img',coords);
  assert.deepEqual(album,previewed);
  record('末次试画、结画、画册 SVG 全像素一致',album);
  await capture('05-album');
  await page.goto(base+'/replay?stroke=71');
  await expect(image,removed);
  await click('a[href*="/animate"]');
  await loaded();
  await page.waitForFunction(()=>document.querySelector('#replay-progress').value==='71' && document.querySelector('#replay-status').textContent.includes('71 /'));
  await expect(replay,removed);
  await click('#replay-prev');
  await expect(replay,cut);
  await click('#replay-next');
  await expect(replay,removed);
  await page.selectOption('#replay-speed','4');
  await click('#replay-play');
  await page.waitForFunction(()=>document.querySelector('#replay-progress').value==='76');
  await expect(replay,final);
  await capture('06-replay');
  const exported = await pixels(null,coords,await png('#replay-export','07-final'));
  assert.deepEqual(exported,await pixels(replay,coords));
  assert.deepEqual(exported.sample,album.sample);
  assert.equal(exported.hash,album.hash);
  assert.deepEqual([exported.width,exported.height],[1200,800]);
  record('逐笔与动画回放、成品 PNG',exported);
  const facts = await page.evaluate(async () => {
    const id = document.querySelector('canvas').dataset.sheetId;
    const { strokes,turns } = await (await fetch('/api/sheets/'+id+'/replay')).json();
    return { strokes:strokes.length, turns:turns.length,
      curves:strokes.slice(0,64).filter(s=>s.commands.filter(c=>c[0]==='Q').length===24).length,
      colors:new Set(strokes.slice(0,64).map(s=>s.color)).size,
      first:strokes[64].points[0], last:strokes[64].points.at(-1), xiao:strokes[68].commands };
  });
  assert.deepEqual([facts.strokes,facts.turns,facts.curves,facts.colors],[76,7,64,64]);
  assert.ok(Math.abs(facts.first[0]-430)<1 && Math.abs(facts.first[1]-400)<1 && Math.abs(facts.last[0]-770)<1);
  assert.deepEqual(facts.xiao,[['M',1100,730],['Q',1150,730,1180,730]]);
  record('回放读回笔序与坐标',facts);
  await page.goto(app.url);
  await page.selectOption('[name=size]','custom');
  await page.fill('[name=width]','100');
  await page.selectOption('[name=size]','portrait');
  await page.fill('[name=title]','预设切换 · 独立验收');
  await click('form .primary');
  await loaded();
  assert.deepEqual(await page.locator(draw).evaluate(el=>[el.width,el.height]),[1120,1600]);
  record('先填无效自定义宽度，再改竖版', '1120 × 1600');
  await page.setViewportSize({width:1350,height:900});
  await page.goto(app.url);
  await page.selectOption('[name=size]','custom');
  await page.fill('[name=width]','400');
  await page.fill('[name=height]','350');
  await page.fill('[name=title]','半透明斜擦 · 独立验收');
  await page.selectOption('[name=first_turn]','xiaolong');
  await click('form .primary');
  await preview('PEN #ff0000 12 0.6\nM 25,150\nL 350,150\n\nPEN #0000ff 12 0.4\nM 200,50\nL 200,250\n\nERASE 30\nM 100,150');
  await click('.palette summary');
  await click('#eyedrop');
  await page.mouse.click(...await at(image,200,150));
  assert.equal(await page.inputValue('#picker'),'#993da3');
  await preview(await page.inputValue('textarea'));
  await pass('xiaolong');
  await page.selectOption('[name=width]','8');
  await page.fill('[name=opacity]','0.37');
  await line(30,160,350,145,4);
  await click('[data-mode=erase]');
  await line(170,150,210,220,4);
  const alpha = await pixels(draw,[]);
  await pass('human');
  assert.deepEqual(await pixels(image,[]),alpha);
  await preview('RESTORE 3\n\nDELETE 1\n\nRESTORE 7');
  const restoredAlpha = await pixels(image,[]);
  await pass('xiaolong',true);
  assert.deepEqual(await pixels(image,[]),restoredAlpha);
  await click('a[href*="/animate"]');
  await page.waitForFunction(()=>document.querySelector('#replay-status').textContent.includes('8 / 8'));
  assert.deepEqual(await pixels(replay,[]),restoredAlpha);
  assert.deepEqual(await pixels(null,[],await png('#replay-export','09-alpha')),restoredAlpha);
  record('半透明交叠、吸管、斜擦和跨轮恢复均与预览全像素一致', { alpha, restoredAlpha });
  assert.deepEqual(errors,[]);
  if (out) writeFileSync(join(out,'evidence.json'), JSON.stringify(logs,null,2));
} catch (e) {
  await capture('failure');
  console.error(await page.locator('body').innerText().then(s=>s.slice(0,450)));
  throw e;
} finally {
  await browser.close();
  await app.close();
}
