import assert from 'node:assert/strict';
import { app,page,verify,record,capture,click,draw,image,replay,loaded,pixels,png,preview,pass,line,at } from './browser-session.mjs';

const open = async (canvas,x,y)=>{
  await click('#select-stroke');
  await page.mouse.click(...await at(canvas,x,y));
  await click('#edit-soft summary');
  await protectPath('#apply-soft');
};
async function protectPath(action) {
  const path = '#selection-path';
  await click('#edit-path summary');
  await page.waitForFunction(()=>document.getElementById('selection-path').value.length>0);
  const text = await page.inputValue(path), draft = text+'\n1';
  await page.fill(path,draft);
  await click(action);
  assert.match(await page.innerText('#inspector-message'),/修改路径/);
  assert.equal(await page.inputValue(path),draft);
  await page.fill(path,text);
  await click('#edit-path summary');
}
const hash = async selector=>(await pixels(selector,[])).hash;
const go = async (canvas,x,y)=>{
  await page.fill('#soft-radius','135');
  await page.fill('#soft-blur','14');
  await click('#spot-center');
  await page.mouse.click(...await at(canvas,x,y));
  for(const [axis,n] of [['x',x],['y',y]]) {
    const el = '#soft-'+axis;
    assert.ok(Math.abs(+(await page.inputValue(el))-n)<2);
    await page.fill(el,String(n));
  }
  await page.locator('#selected-paths circle').waitFor();
  await click('#apply-soft');
};
await verify(async()=>{
  await page.goto(app.url);
  await page.fill('[name=title]','一片月影 · 模拟画作');
  await page.selectOption('[name=size]','classic');
  await click('form .primary');
  await loaded();
  const base=page.url().replace(/\/draw$/,'');
  await page.fill('[name=width]','22');
  await line(180,280,820,280);
  await line(180,330,820,330);
  const before=await pixels(draw,[[220,280],[500,280],[500,330]]);
  await open(draw,304,280);
  await go(draw,500,280);
  const softened=await pixels(draw,[[220,280],[500,280],[500,330]]);
  assert.notEqual(softened.sample[1],before.sample[1]);
  for(const i of [0,2]) assert.equal(softened.sample[i],before.sample[i]);
  await capture('01-position');
  await protectPath('#clear-soft');
  await click('#clear-soft');
  assert.equal(await hash(draw),before.hash);
  await click('#draw-undo');
  assert.equal(await hash(draw),softened.hash);
  await click('#draw-redo');
  assert.equal(await hash(draw),before.hash);
  await click('#draw-undo');
  await page.keyboard.press('Escape');
  await pass('human');
  await preview('PEN #d99633 18\nM 185,400\nL 815,400');
  await open(image,315,400);
  await go(image,500,400);
  const text=await page.inputValue('[name=dsl]');
  assert.match(text,/EDIT 4\nSOFTEN 500,400 135 14/);
  await page.keyboard.press('Escape');
  await preview(text);
  const draft=await hash(image);
  await capture('02-preview');
  await pass('xiaolong',true);
  const published=await hash(image);
  assert.equal(published,draft);
  await page.goto(base+'/last?rev=2');
  await click('#turn-end');
  await page.locator('#turn-canvas').waitFor();
  const recent=await hash('#turn-canvas');
  await page.goto(base+'/animate?stroke=5');
  await page.locator('#moment-fork').waitFor();
  const final=await hash(replay);
  assert.equal(final,recent);
  assert.equal(final,(await pixels(null,[],await png('#replay-export','finished'))).hash);
  await click('#replay-prev');
  assert.notEqual(await hash(replay),final);
  await click('#replay-prev');
  assert.equal(await hash(replay),softened.hash);
  await capture('03-first-turn');
  record('同一处的另一笔保持清晰、定中心、移除、撤重、追加指令、私密试画、交棒和两种回放与 PNG',
    {before,softened,draft,published,final,recent});
});
