// Real download and independent browser decode. browser-session only uses an
// in-memory drawing, ephemeral loopback listener and fresh headless profile.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildTimeline } from '../src/assets/animate.js';
import { moviePlan, movieSize } from '../src/assets/movie.js';
import { app, browser, page, verify, record, capture, click, draw, replay, loaded, pixels, png,
  preview, pass } from './browser-session.mjs';

const out = process.argv[2];
const red = [218,48,52], green = [28,145,88], blue = [42,79,189], white = [255,255,255];
const probes = [[48,40],[250,40],[280,80],[48,120],[160,120],[250,120],[160,174]];

// Post synthetic sample times for a repeatable long pause in and between strokes.
async function human(strokes, action) {
  const url = await page.locator(draw).evaluate(async ({dataset:d}, {strokes,action}) => {
    const res = await fetch(`/api/sheets/${d.sheetId}/human-turn`, { method:'POST',
      headers:{'Content-Type':'application/json'}, body:JSON.stringify({strokes, action,
        csrf:d.csrf, op_id:d.opId, expected_revision:Number(d.revision)}) });
    const result = await res.json();
    if (!res.ok) throw new Error(result.message);
    return result.location;
  }, {strokes,action});
  await page.goto(app.url+url);
}

async function drawing() {
  await page.goto(app.url);
  await page.fill('[name=title]','两道彩虹 · 模拟回放');
  await page.selectOption('[name=size]','custom');
  await page.fill('[name=width]','320');
  await page.fill('[name=height]','200');
  await click('form .primary');
  await loaded();
  const base = page.url().replace(/\/draw$/,'');
  await human([
    {kind:'freehand',width:24,color:'#da3034',start_ms:0,points:[[32,40,0],[152,40,480],[272,40,5480]]},
    {kind:'freehand',width:28,color:'#1c9158',start_ms:11200,points:[[280,80,0]]}
  ],'commitTurn');
  await loaded();
  await preview('PEN #ff00ff 36\nM 24,174\nL 296,174');
  await preview('PEN #2a4fbd 24\nM 32,120\nL 272,120\n\nERASE 36\nM 160,120\n\nRESTORE 4');
  await pass('xiaolong');
  await human([{kind:'delete',target:1},{kind:'restore',target:6}],'commitAndFinish');
  await page.goto(base+'/notes?author=xiaolong');
  await page.getByLabel('新便签').fill('模拟便签 · 仅限画册');
  await page.getByRole('button',{name:'留下便签'}).click();
  await page.getByText('模拟便签 · 仅限画册',{exact:true}).first().waitFor();
  await page.goto(base+'/replay?stroke=1');
  await click('#moment-pin');
  await page.getByLabel('新笔迹便签').fill('红色起笔 · 模拟便签');
  await click('#comment button.primary');
  await page.locator('#messages p').waitFor();
  await page.goto(base+'/replay?stroke=1');
  const [response] = await Promise.all([
    page.waitForResponse(r=>new URL(r.url()).pathname.endsWith('/replay') && r.request().resourceType()==='fetch'),
    click('a[href$="#movie"]')
  ]);
  const { strokes, turns } = await response.json();
  assert.equal(turns.length,3);
  assert.equal(strokes.length,7);
  assert.doesNotMatch(JSON.stringify(strokes),/ff00ff|模拟便签/);
  await page.waitForSelector('#movie[open]');
  assert.match(await page.textContent('#moment-card'),/红色起笔/);
  return strokes;
}

async function download(name) {
  await click('#movie-start');
  await page.waitForFunction(()=>document.querySelector('#movie-progress').hidden);
  assert.ok(await page.isVisible('#movie-save'),await page.textContent('#movie-status'));
  const [file] = await Promise.all([page.waitForEvent('download'),click('#movie-save')]);
  assert.equal(file.suggestedFilename(),'A-Blank-Sheet.webm');
  if (out) await file.saveAs(join(out,name+'.webm'));
  const bytes = readFileSync(await file.path());
  assert.equal(bytes.subarray(0,4).toString('hex'),'1a45dfa3');
  for (const s of ['模拟便签','两道彩虹','ff00ff','xiaolong','start_ms','<html'])
    assert.equal(bytes.includes(s),false,s);
  return bytes;
}

// Decode the actual downloaded WebM in a second page. No page screenshots,
// encoder input, or replay internals are used as a substitute for video frames.
async function decode(bytes, times, points = probes) {
  const viewer = await browser.newPage();
  try {
    return await viewer.evaluate(async ({source,times,probes})=>{
      const blob = new Blob([Uint8Array.fromBase64(source)],{type:'video/webm'});
      const video = document.createElement('video');
      const url = URL.createObjectURL(blob);
      function wait(event) {
        return new Promise((resolve,reject)=>{
          const timer = setTimeout(()=>reject(new Error('timeout: '+event)),4000);
          video.onerror = () => reject(new Error(video.error.message));
          video['on'+event] = () => { clearTimeout(timer); resolve(); };
        });
      }
      try {
        const ready = wait('loadeddata');
        video.src = url;
        await ready;
        const width = video.videoWidth, height = video.videoHeight;
        const canvas = Object.assign(document.createElement('canvas'),{width,height});
        const ctx = canvas.getContext('2d',{willReadFrequently:true});
        const samples = [];
        for (const time of times) {
          const seek = wait('seeked');
          video.currentTime = time/1000;
          await seek;
          ctx.drawImage(video,0,0);
          samples.push(probes.map(([x,y])=>Array.from(ctx.getImageData(x,y,1,1).data.slice(0,3))));
        }
        return {width,height,ms:Math.round(video.duration*1000),samples};
      } finally { URL.revokeObjectURL(url); }
    }, {source:bytes.toString('base64'),times,probes:points});
  } finally { await viewer.close(); }
}

function check(result,plan,expected,size={width:320,height:200}) {
  assert.equal(result.ms,plan.duration);
  assert.deepEqual([result.width,result.height],[size.width,size.height]);
  const channels = expected.flat(2);
  const errors = result.samples.flat(2).map((v,i)=>Math.abs(v-channels[i]));
  assert.equal(result.samples.length,expected.length);
  assert.ok(Math.max(...errors)<=12,JSON.stringify({result,expected}));
}

async function fork() {
  await page.fill('#replay-progress','4');
  await click('#moment-fork');
  await click('#fork-submit');
  await loaded();
  await click('#expand');
  await page.fill('[name=right]','2201');
  await page.fill('[name=bottom]','1225');
  await click('form[action$="/expand"] .primary');
  await loaded();
  await human([{kind:'freehand',width:80,color:'#1c9158',start_ms:0,
    points:[[1320,900,0],[2100,900,560]]}],'commitAndFinish');
  const [response] = await Promise.all([
    page.waitForResponse(r=>new URL(r.url()).pathname.endsWith('/replay') && r.request().resourceType()==='fetch'),
    click('a[href$="#movie"]')
  ]);
  const {sheet,strokes} = await response.json();
  assert.equal(strokes.length,5);
  assert.deepEqual([sheet.width,sheet.height],[2521,1425]);
  const size = movieSize(sheet), plan = moviePlan(buildTimeline(strokes),4);
  await page.setViewportSize({width:390,height:760});
  await page.selectOption('#movie-speed','4');
  await capture('06-narrow');
  const bytes = await download('07-fork');
  const points = [[48,40],[48,120],[160,120],[1700,900]].map(([x,y])=>
    [Math.round(x*size.width/sheet.width),Math.round(y*size.height/sheet.height)]);
  const times = [10,plan.steps[2].end*40+10,plan.steps[3].end*40+10,plan.duration-20];
  const result = await decode(bytes,times,points);
  check(result,plan,[[white,white,white,white],[red,blue,blue,white],
    [red,blue,white,white],[red,blue,white,green]],size);
  record('从擦除处另画，扩纸到奇数边长，下载和解码验证旧笔序与新接棒',
    {bytes:bytes.length,points,times,...result});
}

await verify(async()=>{
  const strokes = await drawing();
  await capture('01-settings');
  assert.equal(await page.inputValue('#replay-progress'),'1');
  await click('#movie-close');
  await page.selectOption('#grid','50');
  await click('#in');
  // A bright reference/annotation over the viewport must never affect ink.
  await page.locator('.paper').evaluate(paper=>{
    const overlay = document.createElement('div');
    overlay.style.cssText = 'position:absolute;inset:80% 0 0;background:fuchsia';
    overlay.textContent = '模拟参考图和便签';
    paper.append(overlay);
  });
  const hash = async () => (await pixels(replay,[])).hash;
  const playback = await hash();
  await click('#replay-movie');
  await page.uncheck('#movie-skip');
  const raw = await page.textContent('#movie-summary');
  await page.check('#movie-skip');
  assert.notEqual(await page.textContent('#movie-summary'),raw);
  // Cancel upon the first non-empty batch even on fast machines.
  await page.evaluate(()=>{
    const p = document.querySelector('#movie-progress');
    const observer = new MutationObserver(()=>{
      if (!p.value) return;
      observer.disconnect();
      document.querySelector('#movie-close').click();
    });
    observer.observe(p,{attributes:true,attributeFilter:['value']});
    document.querySelector('#movie-start').click();
  });
  await page.waitForSelector('#movie-start:visible');
  assert.match(await page.textContent('#movie-status'),/取消/);
  assert.equal(await page.getAttribute('#movie-save','href'),null);
  const plan = moviePlan(buildTimeline(strokes),1);
  const bytes = await download('02-replay');
  await capture('03-ready');
  const times = [10, plan.steps[0].start*40 + 260, ...plan.steps.map(step=>step.end*40+10),
    plan.duration-20, 100];
  const blank = probes.map(()=>white);
  const before = [red,red,green,white,white,white,white];
  const final = [red,red,green,blue,blue,blue,white];
  const decoded = await decode(bytes,times);
  check(decoded,plan,[blank,[red,...blank.slice(1)],[red,red,...blank.slice(2)],before,final,
    [red,red,green,blue,white,blue,white],final,[white,white,green,blue,blue,blue,white],final,final,blank]);
  record('三轮七笔，下载后解码白纸、半笔、交棒、擦除、恢复、删除、成品，再回到白纸',
    {bytes:bytes.length,times,...decoded});
  await page.selectOption('#movie-speed','4');
  assert.equal(await page.getAttribute('#movie-save','href'),null);
  await page.uncheck('#movie-skip');
  const original = moviePlan(buildTimeline(strokes,{skipPauses:false}),4);
  const second = await download('04-untrimmed');
  const decoded2 = await decode(second,[10,2200,original.duration-20]);
  check(decoded2,original,[blank,[red,red,...blank.slice(2)],final]);
  record('四倍速，保留长停顿',{bytes:second.length,...decoded2});
  await click('#movie-close');
  await page.waitForSelector('#movie-save:not([href])',{state:'attached'});
  assert.equal(await page.inputValue('#replay-progress'),'1');
  assert.equal(await page.inputValue('#replay-speed'),'1');
  assert.equal(await hash(),playback);
  await click('#replay-next');
  assert.equal(await page.inputValue('#replay-progress'),'2');
  await page.evaluate(()=>Object.defineProperty(window,'VideoEncoder',{value:undefined}));
  await click('#replay-movie');
  assert.ok(await page.isDisabled('#movie-start'));
  assert.match(await page.textContent('#movie-status'),/浏览器/);
  await page.keyboard.press('Escape');
  const result = await pixels(null,[[48,40],[160,120],[160,174]],await png('#replay-export','05-final'));
  assert.deepEqual(result.sample,['da3034','2a4fbd','ffffff']);
  record('取消、重新生成、释放下载链接、独立播放位置和不支持时的 PNG',result);
  await fork();
});
