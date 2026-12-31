// Optional browser acceptance test. No persistent user profile, real art or fixed port.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createServer } from '../src/server.mjs';

const { chromium } = createRequire(import.meta.url)('playwright');
const out = process.argv[2];
if (out) mkdirSync(out, { recursive: true });
let offset = 0;
const advance = ms => { offset += ms; };
const app = createServer({ port: 0, filePath: ':memory:', now:()=>Date.now()+offset });
// Compare SVG, Canvas, and decoded PNG on one deterministic raster backend.
// This also exercises drawings on machines without GPU acceleration.
const browser = await chromium.launch({ channel: process.env.STUDIO_BROWSER || 'msedge',
  args:process.env.STUDIO_GPU ? [] : ['--disable-accelerated-2d-canvas'], headless:true });
const page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
page.setDefaultTimeout(14000);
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

const base64 = buffer => buffer.toString('base64');
async function pixels(selector, coords, png) {
  return page.evaluate(async ({ selector, coords, png }) => {
    const el = png ? await createImageBitmap(new Blob([Uint8Array.fromBase64(png)],{type:'image/png'}))
      : document.querySelector(selector);
    if (el.decode) await el.decode();
    const c = document.createElement('canvas');
    c.width = el.naturalWidth || el.width;
    c.height = el.naturalHeight || el.height;
    const ctx = c.getContext('2d',{willReadFrequently:false});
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
  await page.locator('[name=dsl]').fill(dsl);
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

export async function verify(run) {
  try {
    await app.start();
    record('浏览器',browser.version());
    await run();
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
}
export { app, browser, page, advance, record, capture, click, draw, image, replay, box,
  loaded, pixels, png, preview, pass, at, line, zoomAndPan };
