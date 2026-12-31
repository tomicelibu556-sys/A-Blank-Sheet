// Optional browser test. Use an ephemeral browser and in-memory paper only.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createServer } from '../src/server.mjs';

const { chromium } = createRequire(import.meta.url)('playwright');
const out = process.argv[2];
if (out) mkdirSync(out,{recursive:true});
const app = createServer({port:0,filePath:':memory:'});
const browser = await chromium.launch({channel:process.env.STUDIO_BROWSER || 'msedge',headless:true});
const page = await browser.newPage({viewport:{width:1440,height:960}});
page.setDefaultTimeout(6000);
const results = [], errors = [];
page.on('pageerror',error=>errors.push(String(error)));
page.on('console',msg=>{if (msg.type()==='error' && !msg.location().url.endsWith('/favicon.ico')) errors.push(msg.text());});
const check = (name,value) => {
  console.log(name,value);
  results.push({name,value});
};
const capture = name => out && page.screenshot({path:join(out,name+'.png'),fullPage:true});
const click = selector => page.locator(selector).click();
const fill = (id,value) => page.locator(id).fill(String(value));
const select = (id,value) => page.locator(id).selectOption(String(value));
const count = async () => Number((await page.textContent('#count')).match(/\d+/)[0]);
async function change(id,value) {
  await page.locator(id).evaluate((field,v)=>{
    field.value=v;
    field.dispatchEvent(new Event('input',{bubbles:true}));
    field.dispatchEvent(new Event('change',{bubbles:true}));
  },String(value));
}
async function show(id) {
  if (!await page.isVisible('#'+id+'-panel')) await click('#'+id+'-panel-button');
}
async function newLayer(name) {
  await show('layers');
  await fill('#new-layer-name',name);
  await click('#new-layer');
  assert.ok((await page.textContent('#layers-panel-button')).includes(name));
}
async function brush(type,colors=[],alpha=1) {
  await show('brush');
  await select('#brush-fill',type);
  if (colors.length>1) await select('#brush-stops',colors.length);
  for (const [i,color] of colors.entries()) await change('#brush-color-'+i,color);
  if (colors.length) {
    await page.check('#brush-no-stroke');
    await change('#brush-alpha',alpha);
  } else {
    await page.uncheck('#brush-closed');
  }
}
async function gesture(points,clickOnly=false) {
  const paper = await page.locator('.paper').boundingBox();
  const at = ([x,y]) => [paper.x+paper.width*x/1000,paper.y+paper.height*y/700];
  if (clickOnly) return page.mouse.click(...at(points[0]));
  await page.mouse.move(...at(points[0]));
  await page.mouse.down();
  for (const point of points.slice(1)) await page.mouse.move(...at(point));
  await page.mouse.up();
}
const pick = (x,y) => gesture([[x,y]],true);
const pixel = (x,y) => page.locator('#draw-canvas').evaluate((canvas,[x,y])=>
  [...canvas.getContext('2d').getImageData(x,y,1,1).data].slice(0,3),[x,y]);
const digest = (selector='#draw-canvas') => page.locator(selector).evaluate(async canvas=>{
  // Repeated readbacks from the drawing surface itself can change Edge's
  // renderer from accelerated to software between two otherwise equal frames.
  const copy = document.createElement('canvas');
  copy.width = canvas.width;
  copy.height = canvas.height;
  const ctx = copy.getContext('2d',{willReadFrequently:true});
  ctx.drawImage(canvas,0,0);
  const bytes = ctx.getImageData(0,0,copy.width,copy.height).data;
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))].map(v=>v.toString(16).padStart(2,'0')).join('');
});
try {
  await app.start();
  await page.goto(app.url);
  await fill('[name=title]','水色将暮');
  await select('[name=size]','classic');
  await click('form .primary');
  await page.waitForSelector('#select-stroke');
  await fill('[name=width]',2.5);
  await newLayer('晚霞');
  await fill('#layer-index',-10);
  await click('#layer-order');
  await brush('linear',['#433f7d','#a56494','#ef997d','#ffdc99']);
  await select('#brush-cap','butt');
  await click('#brush-panel summary');
  await fill('#brush-name','暮色');
  await click('#save-brush');
  await select('#brush-fill','none');
  await select('#brush-presets','0');
  assert.equal(await page.inputValue('#brush-fill'),'linear');
  assert.equal(await page.inputValue('#brush-stops'),'4');
  assert.equal(await page.inputValue('[name=width]'),'2.5');
  await click('#close-brush');
  const before = await count();
  await gesture([[44,38],[956,38],[956,464],[44,464]]);
  assert.equal(await count(),before+1);
  const sky = await pixel(690,200);
  assert.notDeepEqual(sky,await pixel(690,405));
  check('四种颜色线性渐变 · 无轮廓 · 一笔 · 预设恢复',sky);

  await newLayer('光');
  await fill('#layer-name','月光');
  await click('#rename-layer');
  await brush('radial',['#fffcdd','#fff4ce','#ffdd9f'],.97);
  await fill('#brush-blur',1.2);
  await click('#close-brush');
  await gesture(Array.from({length:52},(_,i)=>{
    const a = i*2*Math.PI/52;
    return [690+66*Math.cos(a),200+66*Math.sin(a)];
  }));
  const moon = await pixel(690,200);
  assert.notDeepEqual(moon,sky);
  await show('layers');
  await click('#layer-visible');
  assert.deepEqual(await pixel(690,200),sky);
  await click('#layer-visible');
  await change('#layer-opacity',.9);
  await click('#layer-alpha');
  const dimmed = await pixel(690,200);
  assert.notDeepEqual(dimmed,moon);
  await click('#layer-lock');
  assert.ok(await page.isDisabled('#rename-layer'));
  const n = await count();
  await click('#close-layers');
  await pick(690,200);
  assert.equal(await count(),n);
  assert.match(await page.textContent('#draw-status'),/锁定/);
  await show('layers');
  await click('#layer-lock');
  await click('[data-mode=erase]');
  await pick(450,180);
  assert.deepEqual(await pixel(690,200),dimmed);
  await pick(690,200);
  assert.deepEqual(await pixel(690,200),sky);
  await click('#draw-undo');
  assert.deepEqual(await pixel(690,200),dimmed);
  await click('#draw-redo');
  assert.deepEqual(await pixel(690,200),sky);
  await click('#draw-undo');
  await click('[data-mode=delete]');
  await pick(690,200);
  assert.deepEqual(await pixel(690,200),sky);
  await click('#draw-undo');
  assert.deepEqual(await pixel(690,200),dimmed);
  check('径向渐变 · 图层重命名、透明度、隐藏、锁定与指定图层擦除', {moon,dimmed});

  await click('#select-stroke');
  await fill('#ink-number',before+1);
  await page.locator('#ink-number').press('Enter');
  assert.match(await page.textContent('#selection-properties .sheet-meta'),/晚霞/);
  await click('#close-selection');
  await pick(690,200);
  assert.match(await page.textContent('#selection-title'),/^#\d+ · 先生 · 第 1 轮/);
  await click('#edit-appearance summary');
  await page.uncheck('#selected-no-stroke');
  await change('#selected-color','#fff1cd');
  await fill('#selected-width',4.25);
  await change('#selected-opacity',.63);
  await click('#apply-appearance');
  assert.match(await page.textContent('#selection-properties .sheet-meta'),/#fff1cd · 4.25 px · 63%/);
  await fill('#move-x',10);
  await fill('#move-y',-2);
  await fill('#scale-selection',104);
  await fill('#rotate-selection',18);
  await click('#apply-transform');
  assert.equal(await page.inputValue('#move-x'),'0');
  await select('#destination-layer','晚霞');
  await click('#move-layer');
  assert.equal(await page.inputValue('#destination-layer'),'晚霞');
  await click('#draw-undo');
  assert.equal(await page.inputValue('#destination-layer'),'月光');
  await click('#select-stroke');
  check('调整轮廓、平移、缩放、旋转、移层与撤销',await count());

  await newLayer('山影');
  await brush('solid',['#726094'],.58);
  await fill('#brush-blur',0);
  await click('#close-brush');
  await gesture([[44,355],[205,247],[285,321],[343,303],[476,380],[548,365],[623,403],[780,321],
    [818,339],[886,259],[956,317],[956,460],[44,460]]);
  await brush('solid',['#463c6b'],.88);
  await click('#close-brush');
  await gesture([[44,255],[214,344],[266,328],[467,416],[570,424],[724,402],[810,370],
    [850,375],[956,311],[956,460],[44,460]]);
  await newLayer('水色');
  await brush('linear',['#f5b896','#b17493','#695487','#3a3e72']);
  await click('#close-brush');
  await gesture([[44,457],[956,457],[956,662],[44,662]]);
  await show('brush');
  await page.waitForSelector('#inspector-message',{state:'hidden'});
  await click('#brush-panel summary');
  await capture('01-gradient');
  await click('#close-brush');
  await show('layers');
  await click('#layer-down');
  assert.equal(await page.inputValue('#layer-index'),'1');
  await click('#draw-undo');
  await show('layers');
  await capture('02-layers');
  await click('#close-layers');

  await brush('none');
  await select('#brush-cap','round');
  await click('#close-brush');
  await fill('[name=width]',3.5);
  await click('.palette summary');
  await fill('#custom-color','#ffe6ae');
  await page.locator('#custom-color').press('Enter');
  await click('[data-mode=pen]');
  await change('[name=opacity]',.58);
  for (let i=0;i<51;i++) {
    const spread = Math.sin(i*29.7)*Math.sin(i*3.14/51)*90;
    const x = 700+spread, y = 465+i*3.7, d = 12+(i*37)%46;
    await gesture([[x-d/2,y],[x+d/2,y]]);
  }
  assert.ok(await count()>64);
  check('真实鼠标连续作画，超过旧上限',await count());

  await newLayer('归鸟');
  await click('#close-layers');
  await click('.palette summary');
  await fill('#custom-color','#342c54');
  await page.locator('#custom-color').press('Enter');
  await click('[data-mode=pen]');
  await change('[name=opacity]',1);
  await fill('[name=width]',4);
  await gesture([[330,184],[352,187],[364,198]]);
  await gesture([[364,198],[376,186],[394,184]]);
  await click('#select-stroke');
  await pick(345,186);
  await click('#edit-path summary');
  await fill('#selection-path','330,182\n344,184\n356,190\n364,198');
  await click('#apply-path');
  await page.keyboard.down('Shift');
  await pick(380,186);
  await page.keyboard.up('Shift');
  assert.equal(await page.textContent('#selection-title'),'已选 2 笔');
  await click('#selection-properties details:has(#set-group) summary');
  await fill('#group-name','飞鸟');
  await click('#set-group');
  await pick(200,100);
  await pick(345,185);
  assert.equal(await page.textContent('#selection-title'),'已选 2 笔');
  await fill('#move-x',85);
  await fill('#move-y',-34);
  await fill('#scale-selection',75);
  await fill('#rotate-selection',-13);
  const prior = await count();
  await click('#copy-selection');
  assert.equal(await count(),prior+2);
  await click('#draw-undo');
  assert.equal(await count(),prior);
  await click('#draw-redo');
  assert.equal(await count(),prior+2);
  await gesture([[345,185],[358,193]]);
  assert.equal(await count(),prior+3);
  await capture('03-selection');
  check('路径、双选、组合、整组复制、单步撤销及重做、拖动',await count());
  const hash = await digest(), pending = await count();
  await page.reload();
  await page.waitForSelector('#select-stroke');
  assert.equal(await count(),pending);
  assert.equal(await digest(),hash);
  assert.match(await page.textContent('#draw-status'),/已恢复/);
  await capture('04-draft');
  check('重载后逐像素一致',hash);
  await page.setViewportSize({width:390,height:844});
  await show('brush');
  const mobile = await page.locator('#brush-panel').boundingBox();
  assert.ok(mobile.x>=0 && mobile.x+mobile.width<=390);
  await click('#close-brush');
  await page.setViewportSize({width:1440,height:960});
  const posted = page.waitForRequest(r=>r.url().endsWith('/human-turn'));
  await click('#draw-submit');
  const request = (await posted).postDataJSON();
  assert.equal(request.strokes.length,pending);
  assert.equal(request.strokes.find(s=>s.fill)?.fill.colors.length,4);
  assert.ok(request.strokes.find(s=>s.kind==='copy' && s.patch.group));
  await page.waitForURL(url=>url.pathname.endsWith('/turn'));
  assert.equal(await page.evaluate(()=>Object.keys(sessionStorage).some(k=>k.includes(':human:'))),false);
  check('正式交棒与本轮本标签草稿清除',pending);
  await page.waitForSelector('#select-stroke');
  await click('#select-stroke');
  await page.keyboard.down('Control');
  await pick(700,198);
  await page.keyboard.up('Control');
  assert.ok(await page.isHidden('#selection-panel'));
  await pick(700,198);
  assert.match(await page.textContent('#selection-properties'),/对方的笔迹只读/);
  assert.equal(await page.locator('#apply-transform').count(),0);
  await click('#select-stroke');
  await newLayer('晚星');
  assert.ok(await page.locator('#layer-list button:disabled').count()>=1);
  await click('#close-layers');
  const live = '#live-preview', dsl = '[name=dsl]';
  const last = await digest(live);
  await brush('radial',['#ffffff','#ffe9bd','#ffbd98'],.82);
  await select('#brush-direction','custom');
  for (const [i,v] of [830,110,43].entries()) await fill('#brush-coordinate-'+i,v);
  await click('#insert-brush');
  const head = await page.inputValue(dsl);
  assert.match(head,/ON 晚星/);
  assert.match(head,/RADIAL 830,110 43 0\.82 #ffffff #ffe9bd #ffbd98/);
  await page.waitForSelector('#goto-error');
  assert.equal(await digest(live),last);
  const star = head+'M 830,68\nQ 834,105 865,110\nQ 834,115 830,152\nQ 826,115 795,110\nQ 826,105 830,68';
  await fill(dsl,star);
  await page.waitForSelector('#goto-error',{state:'hidden'});
  const next = await digest(live);
  assert.notEqual(next,last);
  await fill(dsl,star+'\nQ 8');
  await page.waitForSelector('#goto-error');
  assert.match(await page.textContent('#preview-status'),/第 2 笔，第 \d+ 行/);
  assert.equal(await digest(live),next);
  await fill(dsl,star);
  await page.waitForSelector('#goto-error',{state:'hidden'});
  await click('#select-stroke');
  await pick(830,110);
  assert.match(await page.textContent('#selection-title'),/小龙 · 第 2 轮/);
  const targeted = await page.locator(dsl).evaluate(e=>e.value.slice(e.selectionStart,e.selectionEnd));
  assert.match(targeted,/RADIAL 830,110/);
  await click('#edit-appearance summary');
  await change('#selected-color','#aaccff');
  assert.equal(await page.textContent('#selected-pct'),'82%');
  assert.equal(await page.textContent('#selected-stroke-pct'),'100%');
  await click('#apply-appearance');
  assert.match(await page.inputValue(dsl),/COLOR #aaccff/);
  assert.equal(await digest(live),next);
  await click('#close-selection');
  await fill('#go-stroke',2);
  await click('#go-button');
  assert.equal(await page.locator('#selected-paths path').count(),2);
  check('小龙只读先生笔迹、面板插入画笔、保留有效预览、双向选中',await count());
  await capture('05-star');
  assert.deepEqual(errors,[]);
  check('Edge',browser.version());
  if (out) writeFileSync(join(out,'acceptance.json'),JSON.stringify(results,null,2));
} catch (error) {
  console.error(errors,await page.locator('body').innerText().then(s=>s.slice(0,1000)));
  throw error;
} finally {
  await browser.close();
  await app.close();
}
