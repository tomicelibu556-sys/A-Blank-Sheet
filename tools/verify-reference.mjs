// In-memory studio, isolated browser and generated raster files only.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { app, page, verify, record, capture, click, draw, image, replay, loaded, box,
  pixels, png, pass, at, line, zoomAndPan } from './browser-session.mjs';

const layer = '#reference-layer', photo = layer+' canvas', panel = '#reference-panel';
const move = '#reference-move', hide = '#reference-toggle', dsl = '[name=dsl]';
const password = randomUUID(), marker = randomUUID();
const input = 'PEN #215068 14\nM 192,532\nQ 370,355 538,482\nQ 668,564 842,450';
const extra = '\n\nPEN #f68652 7\nM 730,220\nL 794,312';
async function raster(mimeType) {
  const data = await page.evaluate(type=>{
    const canvas = document.createElement('canvas');
    canvas.width = 540;
    canvas.height = 360;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffefcf';
    ctx.fillRect(0,0,540,360);
    ctx.fillStyle = '#f07855';
    ctx.beginPath();
    ctx.arc(380,132,76,0,Math.PI*2);
    ctx.fill();
    for (const [y,color] of [[186,'#578c8b'],[236,'#125268']]) {
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.moveTo(0,y);
      ctx.bezierCurveTo(240,y-115,310,y+110,540,y-25);
      ctx.lineTo(540,360);
      ctx.lineTo(0,360);
      ctx.fill();
    }
    return canvas.toDataURL(type).split(',')[1];
  },mimeType);
  return {name:marker+'.'+mimeType.split('/')[1],mimeType,buffer:Buffer.from(data,'base64')};
}
async function choose(file,valid=true) {
  if (await page.isHidden(panel)) await click('#reference-panel-button');
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'),click('#reference-import')]);
  await chooser.setFiles(file);
  await page.locator('#reference-import:enabled').waitFor();
  assert.ok(await page.locator('#reference-file').evaluate(e=>!e.form && !e.name && !e.files.length));
  assert.equal(await page.isVisible('#reference-message.warn'),!valid);
  if (valid) await page.locator(photo).waitFor();
}
async function geometry() {
  const p = await box('.paper'), b = await box(photo);
  return [1000*(b.x+b.width/2-p.x)/p.width,700*(b.y+b.height/2-p.y)/p.height,
    1000*b.width/p.width,700*b.height/p.height];
}
function near(actual,expected,tolerance=1.5) {
  for (const [i,n] of expected.entries())
    assert.ok(Math.abs(actual[i]-n)<tolerance,JSON.stringify({actual,expected}));
}
async function dragPhoto() {
  await click(move);
  await page.mouse.move(...await at('.paper',500,350));
  await page.mouse.down();
  await page.mouse.move(...await at('.paper',560,390),{steps:5});
  await page.mouse.up();
  await page.keyboard.press('Shift+ArrowRight');
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('Escape');
  assert.equal(await page.getAttribute(move,'aria-pressed'),'false');
  near(await geometry(),[570,389],3);
}
const stored = ()=>page.evaluate(()=>JSON.stringify([location.href,history.state,sessionStorage,localStorage]));
async function check() {
  await click('button[formaction$="/preview"]');
  await page.locator('[value=commitTurn]:enabled').waitFor();
  await page.locator(image).evaluate(e=>e.decode());
  assert.ok(await page.isVisible(photo));
}
await verify(async()=>{
  await page.goto(app.url);
  await page.fill('[name=title]','海边 · 私人参考图验收');
  await page.selectOption('[name=first_turn]','xiaolong');
  await page.selectOption('[name=size]','classic');
  await click('form .primary');
  await loaded();
  const base = page.url().slice(0,-5);
  const files = await Promise.all(['image/png','image/jpeg','image/webp'].map(raster));
  const requests = [], leaks = [];
  page.on('request',request=>{
    const body = request.postDataBuffer() ?? Buffer.alloc(0);
    if (request.url().includes(marker) || body.includes(marker) || body.includes(password) ||
        body.includes('reference-') || files.some(f=>body.includes(f.buffer) || body.includes(f.buffer.toString('base64'))))
      leaks.push(request.method());
    requests.push(request.method());
  });
  await page.fill(dsl,input);
  await page.locator('#live-preview').waitFor();
  await page.waitForFunction(()=>document.querySelector('#draft-state').textContent.includes('暂存'));
  const before = await stored(), original = await pixels('#live-preview',[]);
  await choose(files[0]);
  near(await geometry(),[500,350,1000,1000/1.5]);
  const reference = await pixels(photo,[]);
  await choose({...files[0],buffer:Buffer.from('<svg/>')},false);
  assert.deepEqual(await pixels(photo,[]),reference);
  await choose(files[1]);
  assert.notEqual((await pixels(photo,[])).hash,reference.hash);
  await choose(files[0]);
  await page.fill('#reference-scale','76');
  await page.fill('#reference-opacity','62');
  near(await geometry(),[500,350,760,760/1.5]);
  assert.equal(await page.locator(photo).evaluate(e=>getComputedStyle(e).opacity),'0.62');
  await capture('01-private-overlay');
  await click('#close-reference');
  const shown = await page.locator('.paper').screenshot();
  await click(hide);
  assert.ok(await page.isHidden(photo));
  assert.ok(!shown.equals(await page.locator('.paper').screenshot()));
  await click(hide);
  assert.deepEqual(await pixels('#live-preview',[]),original);
  assert.equal(await stored(),before);
  assert.deepEqual(requests,[]);
  record('导入、替换、缩放、显隐和透明度未发请求或写入网址与页签暂存，错误文件保留原图',true);

  await zoomAndPan(image);
  await dragPhoto();
  const placed = await geometry();
  await click('#fullscreen');
  await page.waitForFunction(()=>!!document.fullscreenElement);
  near(await geometry(),placed);
  await click('#fullscreen');
  await page.waitForFunction(()=>!document.fullscreenElement);
  await click('#fit');
  near(await geometry(),placed);
  assert.equal(await page.inputValue(dsl),input);
  await check();
  assert.equal(page.url(),base+'/turn');
  near(await geometry(),placed);
  await page.fill(dsl,input+extra);
  await page.locator('#live-preview').waitFor();
  const finalInk = await pixels('#live-preview',[]);
  await check();
  near(await geometry(),placed);
  const [sibling] = await Promise.all([page.waitForEvent('popup'),click('a[href*="/notes?"]')]);
  await sibling.goto(page.url());
  await sibling.locator('#reference-panel-button').waitFor();
  assert.equal(await sibling.locator(photo).count(),0);
  await sibling.close();
  assert.ok(!(await stored()).includes(marker));
  record('缩放平移、拖动微调、全屏和连续两次原地试画保持参考图位置，另一页无图',placed);

  await click('#private-draft');
  await page.fill('#draft-key',password);
  await page.fill('#draft-repeat',password);
  await click('#draft-accept');
  await page.locator('#private-draft[data-state=saved]').waitFor();
  await click('#private-draft');
  await click('#draft-leave');
  await page.waitForURL(app.url+'/');
  await page.goto(base+'/turn');
  await loaded();
  await click('#private-draft');
  await page.fill('#draft-key',password);
  await click('#draft-accept');
  await page.locator('#private-draft[data-state=saved]').waitFor();
  assert.equal(await page.inputValue(dsl),input+extra);
  assert.equal(await page.locator(photo).count(),0);
  await choose(files[2]);
  await click('#close-reference');
  await check();
  await pass('xiaolong');
  assert.equal(await page.locator(photo).count(),0);
  assert.deepEqual(await pixels(draw,[]),finalInk);
  record('加密续画仅恢复指令，重新导入 WebP 后核对交棒，对方画纸逐像素等于本轮原画',finalInk.hash);

  await choose(files[0]);
  await click('#close-reference');
  await page.goto(app.url);
  await page.goBack();
  await loaded();
  assert.equal(await page.locator(photo).count(),0);
  // Hold a decoded synthetic bitmap until the artist has removed it.
  await page.evaluate(()=>{
    const decode = window.createImageBitmap;
    window.createImageBitmap = async file=>{
      window.createImageBitmap = decode;
      const bitmap = await decode(file);
      return new Promise(resolve=>{ window.finishImport = ()=>resolve(bitmap); });
    };
  });
  await click('#reference-panel-button');
  await page.setInputFiles('#reference-file',files[0]);
  await page.waitForFunction(()=>!!window.finishImport);
  await click('#reference-remove');
  await page.evaluate(()=>window.finishImport());
  assert.equal(await page.locator(photo).count(),0);
  await choose(files[0]);
  await dragPhoto();
  assert.ok(await page.isDisabled('#draw-undo'));
  assert.deepEqual(await pixels(draw,[]),finalInk);
  await click('#reference-panel-button');
  await click(hide);
  await click('#reference-fit');
  assert.ok(await page.isHidden(photo));
  await click(hide);
  near(await geometry(),[500,350,1000,1000/1.5]);
  await click('#close-reference');
  await page.locator('#compare-last:enabled').waitFor();
  await page.hover('#compare-last');
  await page.mouse.down();
  assert.ok(await page.isHidden(photo));
  await page.mouse.up();
  assert.ok(await page.isVisible(photo));
  await page.emulateMedia({media:'print'});
  assert.ok(await page.isHidden(photo));
  await page.emulateMedia({media:'screen'});
  await click('.palette summary');
  await click('#eyedrop');
  await page.mouse.click(...await at(draw,192,532));
  assert.equal(await page.inputValue('#custom-color'),'#215068');
  record('移除后延迟解码不会恢复图片，打印不显示参考图，吸管只读正式画面',true);
  await page.fill('[name=width]','17');
  await line(150,275,680,275);
  const finished = await pixels(draw,[]);
  assert.notEqual(finished.hash,finalInk.hash);
  await capture('02-hand-drawing');
  assert.deepEqual(await pixels(null,[],await png('#draw-export','03-clean-export')),finished);
  await pass('human',true);
  assert.equal(await page.locator(layer).count(),0);
  await page.goto(base+'/animate?stroke=3');
  await loaded();
  await page.waitForFunction(()=>document.querySelector('#replay-status').textContent.includes('3 / 3'));
  assert.deepEqual(await pixels(replay,[]),finished);
  assert.deepEqual(await pixels(null,[],await png('#replay-export','04-replay-export')),finished);
  assert.deepEqual(leaks,[]);
  record('后退和移除清图，移动不落笔，对照时隐藏。手绘、成品回放、两次 PNG 逐像素一致，请求未含参考图',finished.hash);
});
