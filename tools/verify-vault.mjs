// Optional acceptance test. Only the temporary profile and SQLite file
// survive a restart. All application requests stay on our loopback origin.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { createServer } from '../src/server.mjs';

const { chromium } = createRequire(import.meta.url)('playwright');
const out = process.argv[2];
if (out) mkdirSync(out,{recursive:true});
const painting = readFileSync(new URL('../docs/look.txt',import.meta.url),'utf8').replaceAll('\r','').trim();
const keys = Array.from({length:3},() => randomBytes(24).toString('hex'));
const [dragon,human,wrong] = keys;
const redact = text => keys.reduce((s,k) => s.replaceAll(k,'[已隐藏]'),String(text));
const tempRoot = resolve(tmpdir());
const temp = mkdtempSync(join(tempRoot,'abs-vault-'));
const profile = join(temp,'edge'), filePath = join(temp,'studio.sqlite');
const checks = [], errors = [], posts = [], shots = [];
let context, app, browser, restarts = 0;
const record = (check,result=true) => { checks.push({check,result}); console.log(check); };

// Optionally create the encrypted commands with the actual v5/v6 UI, then
// restart on the very same ephemeral origin with today's assets and store.
const prior = process.argv.includes('--from-v5') ? 5 : process.argv.includes('--from-v6') ? 6 : 0;
async function legacyServer() {
  const release = prior === 6 ? '93cb9e9a41d42f631521bba0660cfe519b796d38' : '405a3bc5cc7b9cad5ea1785d8d93bc0aa94e2dff';
  const dir = join(temp,'legacy');
  const names = execFileSync('git',['ls-tree','-r','--name-only',release,'--','src',
    'docs/commands.md','docs/look.txt','docs/sunset.txt','docs/moonlight.txt'],{encoding:'utf8'}).trim().split(/\r?\n/);
  for (const name of names) {
    assert.match(name,/^(?:src\/(?:assets\/)?|docs\/)[\w-]+\.[a-z]+$/);
    const file = join(dir,name);
    mkdirSync(dirname(file),{recursive:true});
    writeFileSync(file,execFileSync('git',['show',release+':'+name]));
  }
  return (await import(pathToFileURL(join(dir,'src','server.mjs')))).createServer;
}
function identity(path,version) {
  const db=new DatabaseSync(path,{readOnly:true});
  try {
    assert.equal(db.prepare('PRAGMA user_version').get().user_version,version);
    return db.prepare('SELECT id FROM studio').get().id;
  } finally { db.close(); }
}
async function start(port=0,serve=createServer) {
  app = serve({port,filePath});
  await app.start();
  assert.notEqual(app.port,4420);
  context = await chromium.launchPersistentContext(profile,{
    channel:'msedge',headless:true,locale:'zh-CN',viewport:{width:1440,height:1000},
    args:['--disable-accelerated-2d-canvas','--disable-background-networking'],
  });
  browser = context.browser().version();
  context.setDefaultTimeout(12000);
  context.on('page',page => {
    page.on('pageerror',e => errors.push(redact(e)));
    page.on('console',m => {
      if (m.type()==='error' && !m.location().url.endsWith('/favicon.ico')) errors.push(redact(m.text()));
    });
  });
  await context.route('**/*',route => {
    const request = route.request(), url = new URL(request.url());
    const body = request.postData() ?? '';
    if (url.origin !== app.url || keys.some(k=>url.href.includes(k) || body.includes(k))) {
      errors.push('请求越出临时工作室或携带口令');
      return route.abort();
    }
    if (request.method()==='POST') posts.push(url.pathname.split('/').at(-1));
    return route.continue();
  });
}

async function restart() {
  const {port,url} = app;
  await context.close();
  await app.close();
  const old = prior && !restarts && identity(filePath,prior);
  await start(port);
  if (old) {
    const dir=join(temp,'backups');
    const copies=readdirSync(dir).filter(name=>/^before-v7-.*\.sqlite$/.test(name));
    assert.equal(copies.length,1);
    assert.equal(identity(join(dir,copies[0]),prior),old);
    assert.equal(identity(filePath,7),old);
    record('使用 v'+prior+' 程序加密暂存，v7 首次启动只生成一份备份，画册标识不变');
  }
  assert.equal(app.url,url);
  restarts++;
}

const live = '#live-preview', draw = '#draw-canvas', dsl = '[name=dsl]';
const ready = page => page.locator('#private-draft:visible').waitFor();
const saved = page => page.locator('#private-draft[data-state=saved]').waitFor();
async function open(url) {
  const page = await context.newPage();
  await page.goto(url);
  await ready(page);
  return page;
}
async function clean(page) {
  assert.ok(await page.evaluate(() =>
    !Object.keys(sessionStorage).some(k=>k.startsWith('sheet:')) && !localStorage.length &&
    [...document.querySelectorAll('input[type=password]')].every(input=>!input.value)));
}
async function capture(page,name) {
  await clean(page);
  if (!out) return;
  await page.mouse.move(2,2);
  await page.screenshot({path:join(out,name+'.png'),fullPage:true,animations:'disabled'});
  shots.push(name+'.png');
}
async function pixels(page,selector=draw) {
  return page.locator(selector).evaluate(async canvas => {
    const {data} = canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height);
    const digest = await crypto.subtle.digest('SHA-256',data);
    return Array.from(new Uint8Array(digest),n=>n.toString(16).padStart(2,'0')).join('');
  });
}
async function choose(page) {
  await page.click('#private-draft');
  await page.locator('#draft-key:visible').waitFor();
  return page.locator('#draft-list option').evaluateAll(opts=>opts.map(o=>o.value).filter(Boolean));
}
async function accept(page,key) {
  await page.fill('#draft-key',key);
  await page.click('#draft-accept');
  await page.locator('#private-box').waitFor({state:'hidden'});
  await saved(page);
  await clean(page);
}
async function enable(page,key) {
  assert.deepEqual(await choose(page),[]);
  await page.fill('#draft-repeat',key);
  await accept(page,key);
}
async function rejectWrong(page) {
  assert.equal((await choose(page)).length,1);
  await page.fill('#draft-key',wrong);
  await page.click('#draft-accept');
  await page.locator('#draft-message.warn').waitFor();
  assert.match(await page.textContent('#draft-message'),/口令/);
  await clean(page);
}
async function layer(page,name) {
  await page.click('#layers-panel-button');
  await page.fill('#new-layer-name',name);
  await page.click('#new-layer');
  assert.ok((await page.textContent('#layers-panel-button')).includes(name));
  await page.click('#close-layers');
}

async function commands() {
  const page = await context.newPage();
  await page.goto(app.url);
  await page.fill('[name=title]','星光引航 · 模拟画作');
  await page.selectOption('[name=first_turn]','xiaolong');
  await page.selectOption('[name=size]','classic');
  await page.click('form[action="/sheets"] button');
  await ready(page);
  const url = page.url();
  await enable(page,dragon);
  await layer(page,'星芒');
  const base = (await page.inputValue(dsl)).trim()+'\n\n'+painting;
  await page.fill(dsl,base);
  await page.locator('#preview-status').filter({hasText:'私密预览 · '+base.split('\n\n').length+' 笔'}).waitFor();
  const previous = await pixels(page,live);
  const partial = base+'\n\nON 星芒\nPEN #ffebc9 3 0.86\nM 758,116\nQ 801,';
  const batch = 'ON 星芒\nPEN NONE\nFILL #fff4d2\nM 848,45\nQ 849,66 863,67\nQ 849,68 848,89\nQ 847,68 833,67\nQ 847,66 848,45';
  await page.fill(dsl,partial);
  await page.locator('#goto-error').waitFor();
  await page.click('#append-open');
  await page.fill('#batch-text',batch);
  await saved(page);
  assert.equal(await pixels(page,live),previous);
  await clean(page);
  await restart();

  const next = await open(url);
  await rejectWrong(next);
  assert.equal(await next.inputValue(dsl),'');
  assert.equal(await next.inputValue('#batch-text'),'');
  assert.ok(await next.isHidden(live));
  await accept(next,dragon);
  assert.equal(await next.inputValue(dsl),partial);
  assert.equal(await next.inputValue('#batch-text'),batch);
  assert.match(await next.textContent('#layers-panel-button'),/星芒/);
  assert.ok(await next.isVisible('#goto-error'));
  assert.equal(await pixels(next,live),previous);
  await next.click('#goto-error');
  await capture(next,'01-commands');
  record('重启画室与 Edge 后，错口令看不到内容。解锁恢复小龙的当前层、半句指令、待合入批次和上次有效画面',previous);

  const complete = partial+'97 848,67';
  await next.fill(dsl,complete);
  await next.locator('#goto-error').waitFor({state:'hidden'});
  if (!await next.isVisible('#batch')) await next.click('#append-open');
  await next.click('#append-apply');
  await saved(next);
  const expected = complete+'\n\n'+batch;
  assert.equal(await next.inputValue(dsl),expected);
  const final = await pixels(next,live);
  assert.notEqual(final,previous);
  await next.reload();
  await ready(next);
  assert.equal(await next.inputValue(dsl),'');
  assert.equal((await choose(next)).length,1);
  await accept(next,dragon);
  assert.equal(await next.inputValue(dsl),expected);
  assert.equal(await next.inputValue('#batch-text'),'');
  assert.equal(await pixels(next,live),final);
  assert.deepEqual(posts,['sheets']);
  assert.equal(await next.locator('[value=commitTurn]:enabled').count(),0);
  await next.click('button[formaction$="/preview"]');
  await next.locator('[value=commitTurn]:enabled').waitFor();
  assert.equal(next.url(),url);
  assert.equal(await pixels(next,live),final);
  await clean(next);
  await next.click('[value=commitTurn]');
  await next.locator(draw).waitFor();
  await ready(next);
  assert.equal(await pixels(next),final);
  assert.deepEqual(posts,['sheets','preview','turn']);
  record('补完和合入后自动保存，刷新再解锁、手动试画、先生接棒三处逐像素一致',final);
  return {page:next,committed:final};
}

// Two arcs, one real pointer gesture per gull.
async function bird(page,x,y,scale) {
  const b = await page.locator(draw).boundingBox();
  const move = (u,v) => page.mouse.move(b.x+(x+u*scale)*b.width/1000,b.y+(y+v*scale)*b.height/700);
  await move(-34,-11);
  await page.mouse.down();
  for (let i=1;i<=24;i++) {
    const t = i/12-1;
    await move(34*t,-25*Math.abs(t)+14*t*t+3*t);
  }
  await page.mouse.up();
}

async function brushes({page,committed}) {
  const url = page.url();
  await layer(page,'归雁');
  await page.fill('[name=width]','5');
  await page.click('.palette summary');
  await page.fill('#custom-color','#3d345a');
  await page.press('#custom-color','Enter');
  await page.keyboard.press('Escape');
  await bird(page,158,284,1);
  await enable(page,human);
  await bird(page,213,311,.63);
  await bird(page,92,263,.52);
  const three = await pixels(page);
  await page.click('#draw-undo');
  const two = await pixels(page);
  assert.notEqual(two,three);
  assert.notEqual(two,committed);
  await saved(page);
  await clean(page);
  await restart();

  const first = await open(url);
  await rejectWrong(first);
  assert.equal(await pixels(first),committed);
  assert.ok(await first.isDisabled('#draw-submit'));
  await capture(first,'02-locked');
  await accept(first,human);
  assert.equal(await pixels(first),two);
  assert.match(await first.textContent('#layers-panel-button'),/归雁/);
  assert.equal(await first.inputValue('[name=width]'),'5');
  assert.equal(await first.inputValue('#picker'),'#3d345a');
  await first.click('#draw-redo');
  assert.equal(await pixels(first),three);
  await first.click('#draw-undo');
  assert.equal(await pixels(first),two);
  await first.click('#draw-redo');
  assert.equal(await pixels(first),three);
  await saved(first);
  record('第二次重启后，先生解锁前只看到交棒画面，解锁后恢复画笔、图层、手绘和撤销重做',{two,three});

  const second = await open(url);
  const [slot] = await choose(second);
  assert.ok(slot);
  await accept(second,human);
  assert.equal(await pixels(second),three);
  const writers = [first,second];
  await Promise.all([bird(first,414,294,.81),bird(second,864,280,1.2)]);
  await Promise.all(writers.map(saved));
  const labels = await Promise.all(writers.map(p=>p.textContent('#private-draft')));
  assert.equal(labels.filter(s=>s.includes('另存一份')).length,1);
  const separate = writers[labels.findIndex(s=>s.includes('另存一份'))];
  const hashes = await Promise.all(writers.map(p=>pixels(p)));
  assert.equal(new Set([...hashes,three]).size,3);
  await separate.bringToFront();
  await separate.click('#private-draft');
  assert.match(await separate.textContent('#draft-message'),/另一窗口/);
  await capture(separate,'03-fork');
  await separate.click('#draft-close');

  const reader = await open(url);
  const slots = await choose(reader);
  assert.equal(slots.length,2);
  assert.ok(slots.includes(slot));
  const recovered = [];
  for (const id of slots) {
    await reader.selectOption('#draft-list',id);
    await accept(reader,human);
    recovered.push(await pixels(reader));
    if (id===slots[0]) {
      await reader.reload();
      await ready(reader);
      await choose(reader);
    }
  }
  assert.deepEqual(recovered.sort(),hashes.sort());
  assert.deepEqual(posts,['sheets','preview','turn']);
  record('两个窗口同时续画同一稿，自动另存两份，逐一重新解锁后分别匹配各自画面',recovered);
}

try {
  await start(0,prior ? await legacyServer() : createServer);
  await brushes(await commands());
  assert.deepEqual(errors,[]);
  record('仅有建纸、手动试画、交棒三次 POST，口令未进入请求，活动页没有明文页签草稿',posts);
  if (out) writeFileSync(join(out,'vault.json'),JSON.stringify({browser,restarts,checks,shots},null,2));
} catch (error) {
  if (errors.length) console.error(errors);
  throw new Error(redact(error.stack));
} finally {
  await context?.close();
  await app?.close();
  if (dirname(temp)===tempRoot && /^abs-vault-[a-zA-Z0-9]{6}$/.test(basename(temp)))
    rmSync(temp,{recursive:true,maxRetries:4,retryDelay:250});
}
