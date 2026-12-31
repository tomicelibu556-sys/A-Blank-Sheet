// All writes here are scoped to the in-memory server in browser-session.mjs.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { app, browser, page, advance, verify, record, capture, click, draw, image, replay, loaded,
  pixels, png, preview, pass, at, line } from './browser-session.mjs';

const picture = readFileSync(new URL('../docs/sunset.txt',import.meta.url),'utf8').replaceAll('\r','').trim();
const art = picture.split(/\n\s*\n/);
const live = '#live-preview', dsl = '[name=dsl]', check = 'button[formaction$="/preview"]';
const get = () => page.inputValue(dsl);
const waitInk = n => page.waitForFunction(n=>document.querySelector('#preview-status')?.textContent.includes('· '+n+' 笔'),n);
const failLine = () => page.locator('#preview-status[role=alert]').waitFor();
async function append(text) {
  await click('#append-open');
  await page.fill('#batch-text',text);
  await click('#append-apply');
  assert.equal(await page.isHidden('#batch'),true,await page.innerText('#batch-note'));
}
async function snapshot(selector) {
  return page.locator(selector).evaluate(el=>el.toDataURL().split(',')[1]);
}
async function difference(selector, reference) {
  return page.evaluate(async ({selector,reference})=>{
    const img = document.querySelector(selector);
    if (img.decode) await img.decode();
    const canvas = document.createElement('canvas');
    const bmp = await createImageBitmap(new Blob([Uint8Array.fromBase64(reference)],{type:'image/png'}));
    const {width,height} = bmp;
    canvas.width=width;
    canvas.height=height;
    // Use the studio's normal raster path for both sources. Forcing CPU
    // readback on just the SVG changes Edge's subpixel antialiasing.
    const ctx = canvas.getContext('2d',{willReadFrequently:false});
    function data(value) {
      ctx.drawImage(value,0,0);
      return ctx.getImageData(0,0,width,height).data;
    }
    const a = data(img), b = data(bmp);
    let changed=0, over8=0, max=0, sum=0;
    for(let i=0;i<a.length;i+=4) {
      const delta=Math.max(Math.abs(a[i]-b[i]),Math.abs(a[i+1]-b[i+1]),Math.abs(a[i+2]-b[i+2]));
      sum+=delta;
      if(delta) changed++;
      if(delta>8) over8++;
      max=Math.max(max,delta);
    }
    return {changed,over8,max,mean:sum/(width*height)};
  },{selector,reference});
}
async function create(title) {
  await page.goto(app.url);
  await page.fill('[name=title]', title);
  await page.selectOption('[name=first_turn]', 'xiaolong');
  await page.selectOption('[name=size]', 'classic');
  await click('form .primary');
  await loaded();
  return page.url().replace(/\/turn$/,'');
}

await verify(async()=>{
  const base = await create('银龙与月光 · 模拟画作');
  const requests = [];
  const watch = req=>{ if(req.method()==='POST') requests.push(req.url()); };
  page.on('request',watch);
  const first = art.slice(0,100).join('\n\n');
  await page.fill(dsl,first);
  await waitInk(100);
  const partial = await pixels(live,[]);
  await page.press('[name=width]','Enter');
  assert.equal(page.url(),base+'/turn');
  assert.equal(await page.isVisible(live),true);
  assert.deepEqual(await pixels(live,[]),partial);
  const broken = first+'\n\nPEN #aa00ff 2.5\nM 12,13\nQ 4';
  await page.fill(dsl,broken);
  await failLine();
  assert.match(await page.innerText('#preview-status'),new RegExp('第 101 笔，第 '+broken.split('\n').length+' 行'));
  assert.deepEqual(await pixels(live,[]),partial);
  await click('#goto-error');
  assert.equal(await page.locator(dsl).evaluate(e=>e.value.substring(e.selectionStart,e.selectionEnd)),'Q 4');
  await capture('01-error');
  await page.reload();
  await failLine();
  assert.equal(await get(),broken);
  assert.deepEqual(await pixels(live,[]),partial);
  await page.fill(dsl,first);
  await waitInk(100);
  await click('#append-open');
  await page.fill('#batch-text','M 1,2\nL');
  await click('#append-apply');
  assert.equal(await get(),first);
  await page.reload();
  await loaded();
  assert.equal(await page.inputValue('#batch-text'),'M 1,2\nL');
  await append(art.slice(100,200).join('\n\n'));
  await append(art.slice(200).join('\n\n'));
  assert.equal(await get(),picture);
  await waitInk(art.length);
  const auto = await snapshot(live);
  const autoPixels = await pixels(live,[]);
  assert.deepEqual(requests,[]);
  page.off('request',watch);
  const other = await browser.newPage();
  await other.goto(base+'/turn');
  await other.locator('#code-box.highlight').waitFor();
  assert.equal(await other.inputValue(dsl),'');
  assert.equal(await other.locator('template#committed').evaluate(t=>t.content.textContent),'[]');
  await other.goto(app.url);
  assert.match(await other.innerText('.card'),/0 笔/);
  record('分批追加、错误定位、刷新恢复、另一会话为空、自动预览未发出 POST',{batches:[100,100,art.length-200],autoPixels});
  await page.fill('#go-stroke','43');
  await click('#go-button');
  assert.equal(await page.locator(dsl).evaluate(e=>e.value.substring(e.selectionStart,e.selectionEnd)),art[42]);
  await page.fill('#find-text','RADIAL');
  await click('#find-next');
  assert.equal(await page.locator(dsl).evaluate(e=>e.value.substring(e.selectionStart,e.selectionEnd)),'RADIAL');
  await click('#fold-all');
  await page.locator('#outline summary').nth(2).click();
  await page.locator('#outline summary').nth(3).click();
  await page.locator('#outline summary').nth(2).click();
  assert.equal(await page.locator('#outline details[open]').count(),1);
  await click('#fold-all');
  await click('#jump summary');
  await page.fill('#jump-x','590');
  await page.fill('#jump-y','320');
  await click('#jump-go');
  await click('#lens');
  await page.mouse.move(...await at(image,590,320));
  await page.locator('#detail-lens').waitFor({state:'visible'});
  await page.locator('#hover-note').waitFor();
  await capture('02-lens');
  await click('#lens');
  await click('#fit');
  await click(check);
  await page.waitForURL(/\/d\//);
  await loaded();
  const priv = page.url(), delta=await difference(image,auto);
  record('晚霞实时 Canvas 与手动试画 SVG 像素差异',delta);
  assert.ok(delta.mean<0.3 && delta.max<=4);
  await capture('03-sunset');
  const serverPixels = await pixels(image,[]);
  const posts = [];
  const listener = req => { if (req.method()==='POST') posts.push(req.url()); };
  page.on('request',listener);
  await page.press('[name=width]','Enter');
  assert.equal(await page.isEnabled('button[value=commitTurn]'),true);
  assert.equal(page.url(),priv);
  assert.deepEqual(await pixels(image,[]),serverPixels);
  page.off('request',listener);
  assert.deepEqual(posts,[]);
  record('线宽输入框回车不会触发静态表单或丢掉核对结果',true);
  assert.equal((await other.goto(priv)).status(),404);
  assert.ok(!(await other.content()).includes('LAYER NEW'));
  await other.close();
  advance(31*60*1000);
  const expired=await page.reload();
  assert.equal(expired.status(),404);
  await click('#resume-draft');
  await loaded();
  assert.equal(await get(),picture);
  assert.deepEqual(await pixels(live,[]),autoPixels);
  await click(check);
  await page.locator('#draft-notice').waitFor();
  await loaded();
  await pass('xiaolong');
  assert.deepEqual(await pixels(draw,[]),autoPixels);
  assert.equal(await page.evaluate(()=>Object.keys(sessionStorage).some(k=>k.includes(':xiaolong:'))),false);
  record('手动试画过期后由同一页签恢复，交棒后清理本轮暂存',true);
  // A human mark over the sky. Edit the sky across turns and check the
  // previous revision by replaying both sides of the edit.
  await page.fill('[name=width]','17.5');
  await line(480,100,540,100,8);
  const human=await pixels(draw,[[510,100]]);
  const beforeEdit=await snapshot(draw);
  await page.reload();
  await loaded();
  assert.deepEqual(await pixels(draw,[[510,100]]),human);
  await pass('human');
  const humanSeq=art.length+1;
  await page.fill(dsl,'EDIT '+humanSeq+'\nMOVE 20,0');
  await failLine();
  assert.match(await page.innerText('#preview-status'),/自己/);
  const edits='EDIT 3\nLINEAR 0,0 0,435 1 #043459 #ef92a1 #fbb080\n\nLAYER OPACITY 暮色 0.92';
  await page.fill(dsl,edits);
  await waitInk(2);
  await click('#remove-last');
  await waitInk(1);
  await click('#redo-last');
  await waitInk(2);
  assert.equal(await get(),edits);
  assert.deepEqual((await pixels(live,[[510,100]])).sample,human.sample);
  const last=await snapshot(live);
  const finalPixels=await pixels(live,[]);
  assert.notEqual(finalPixels.hash,human.hash);
  await preview(edits);
  const finalSVG=await pixels(image,[]);
  await pass('xiaolong',true);
  assert.deepEqual(await pixels(image,[]),finalSVG);
  await page.goto(base+'/replay?stroke='+art.length);
  assert.deepEqual(await pixels(image,[]),serverPixels);
  await page.goto(base+'/replay?stroke='+humanSeq);
  const oldDiff=await difference(image,beforeEdit);
  assert.ok(oldDiff.mean<0.3 && oldDiff.max<=4);
  await page.goto(base+'/animate?stroke='+(humanSeq+2));
  await loaded();
  await page.waitForFunction(n=>document.querySelector('#replay-status').textContent.includes(n+' / '+n),humanSeq+2);
  assert.deepEqual(await pixels(replay,[]),finalPixels);
  const exported=await png('#replay-export','04-lake');
  assert.deepEqual(await pixels(null,[],exported),finalPixels);
  await click('#replay-prev');
  await click('#replay-prev');
  assert.deepEqual(await pixels(replay,[[510,100]]),human);
  record('跨轮编辑并保护先生笔迹、历史按笔还原，最终 Canvas 与 PNG 全像素一致',{oldDiff,finalPixels});
  await page.goto(base+'/notes?author=xiaolong');
  await page.fill('[name=text]','今晚试了一片晚霞。\n月光刚好落到船头。');
  await click('form button.primary');
  await page.locator('.journal article').waitFor();
  await click('article summary');
  await page.fill('article textarea','今晚试了一片晚霞。\n月光刚好落到船头，我们再添两颗星星。');
  await click('article button.primary');
  await page.goto(base+'/notes?author=human');
  assert.equal(await page.locator('article textarea').count(),0);
  await page.fill('[name=text]','星星已经藏在水里了。');
  await click('form button.primary');
  await page.locator('article').nth(1).waitFor();
  await capture('05-notes');
  await page.goto(app.url);
  assert.deepEqual(await pixels('.card img',[]),finalSVG);
  const finalDiff=await difference('.card img',last);
  assert.ok(finalDiff.mean<0.3 && finalDiff.max<=4);
  const requestsForArt=[];
  page.on('request',r=>{if(r.url().includes('/canvas.svg')) requestsForArt.push(r.url());});
  await click('.cover-action');
  await page.locator('.blank-cover').waitFor();
  await page.reload();
  assert.equal(await page.locator('.card img').count(),0);
  assert.deepEqual(requestsForArt,[]);
  await capture('06-cover');
  await click('.card');
  assert.deepEqual(await pixels(image,[]),finalSVG);
  record('画册与回放 SVG 一致，隐藏后重载不请求画面，署名便签独立',finalDiff);

  const stress = await create('长路径与橡皮 · 模拟画作');
  const curves = Array.from({length:128},(_,i)=>
    'PEN #'+(0x1077bd+i*55824).toString(16)+' 2.5 0.77\nM 50,'+(50+i*4)+
    Array.from({length:48},(_,j)=>'\nQ '+(60+j*16)+','+(52+i*4)+' '+(66+j*16)+','+(50+i*4)).join(''));
  const start = performance.now();
  await append(curves.slice(0,65).join('\n\n'));
  await append(curves.slice(65).join('\n\n'));
  const mask = Array.from({length:15},(_,i)=>
    'PEN #d28b33 8\nM 30,'+(600+i*6)+'\nL 930,'+(600+i*6)+'\n\nERASE 16\nM '+(i*47+100)+',10\nL '+(i*47+100)+',675');
  await append(mask.join('\n\n'));
  const composed=await snapshot(live);
  await click(check);
  await page.locator('#draft-notice').waitFor();
  const diff=await difference(image,composed);
  record('128 笔各 48 Q 加 15 对画线擦除，私密预览到服务核对',{diff,ms:Math.round(performance.now()-start)});
  assert.ok(diff.mean<0.01 && diff.max<=2);
  await pass('xiaolong',true);
  await page.goto(stress+'/animate?stroke=158');
  await loaded();
  await page.waitForFunction(()=>document.querySelector('#replay-status').textContent.includes('158 / 158'));
  const summary=await page.evaluate(async()=>{
    const id=document.querySelector('#replay-canvas').dataset.sheetId;
    const {turns,strokes}=await (await fetch('/api/sheets/'+id+'/replay')).json();
    return [turns.length,strokes.length,strokes.filter(s=>s.commands?.length===49).length,new Set(strokes.slice(0,128).map(s=>s.color)).size];
  });
  assert.deepEqual(summary,[1,158,128,128]);
  assert.equal((await difference(replay,composed)).changed,0);
  record('一次交棒后的回合数、操作数、完整长曲线数与不同颜色数',summary);
});
