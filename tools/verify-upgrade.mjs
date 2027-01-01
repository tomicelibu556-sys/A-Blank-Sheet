// Optional checkout-to-checkout verification. Only a synthetic temporary
// album is upgraded. The original local tag supplies code, never user data.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { createServer } from '../src/server.mjs';
import { openStore } from '../src/store.mjs';
import { page, verify, record, capture, image, pixels, preview, pass, loaded, draw, click } from './browser-session.mjs';

await verify(async()=>{
  await checkV4();
  const tag = 'baseline-before-color-layers-20261231';
  const root = mkdtempSync(join(tmpdir(),'sheet-v2-')), filePath = join(root,'demo.sqlite');
  const app = createServer({port:0, filePath});
  try {
    mkdirSync(join(root,'assets'));
    for (const name of ['protocol.mjs','dsl.mjs','svg.mjs','assets/scene.js','store.mjs'])
      writeFileSync(join(root,name),execFileSync('git',['show',tag+':src/'+name]));
    const module = name=>import(pathToFileURL(join(root,name)));
    const legacy=await module('store.mjs');
    const {renderCanvasSvg}=await module('svg.mjs');
    const {parseTurnDsl}=await module('dsl.mjs');
    const old=legacy.openStore({filePath});
    const {id}=old.createSheet({title:'旧版的信 · 模拟画作',first_turn:'xiaolong'});
    const xiao={sheet_id:id,action:'commitTurn',author:'xiaolong',expected_revision:0,op_id:randomUUID(),
      strokes:parseTurnDsl('PEN 松绿 12 0.6\nM 100,100\nQ 500,680 900,100\n\nPEN #785be4 8\nM 210,290\nL 790,290').strokes};
    const receipt=old.applyOperation(xiao);
    old.expandSheet({sheet_id:id,op_id:randomUUID(),author:'human',expected_revision:1,left:90,top:60});
    old.applyOperation({sheet_id:id,op_id:randomUUID(),author:'human',expected_revision:2,action:'commitTurn',
      strokes:[{kind:'freehand',color:'#dd845a',width:12,start_ms:0,points:[[590,140,0],[590,640,200]]}]});
    const before=old.getFrame(id);
    const oldSvg=renderCanvasSvg(before);
    old.close();
    const query=path=>{
      const db=new DatabaseSync(path,{readOnly:true});
      try {
        const tables=['operations','sheets','turns','strokes','paper_sizes'];
        return {version:db.prepare('PRAGMA user_version').get().user_version,
          tables:tables.map(name=>db.prepare('SELECT * FROM '+name+' ORDER BY rowid').all())};
      } finally { db.close(); }
    };
    const original=query(filePath);
    assert.equal(original.version,2);
    await app.start();
    const copy=readdirSync(join(root,'backups')).find(n=>n.endsWith('.sqlite'));
    assert.deepEqual(query(join(root,'backups',copy)),original);
    const migrated=query(filePath);
    assert.equal(migrated.version,6);
    assert.deepEqual(migrated.tables,original.tables);
    const db=openStore({filePath});
    try {
      assert.deepEqual(db.applyOperation(xiao),receipt);
      assert.deepEqual(db.getFrame(id),before);
    } finally {db.close();}
    // Render the old SVG through the same viewport and compare its pixels.
    const base=app.url+'/s/'+id;
    await page.route('**/v2-demo.svg',route=>route.fulfill({contentType:'image/svg+xml',body:oldSvg}));
    await page.goto(base+'/turn');
    await loaded();
    const migratedPixels=await pixels(image,[]);
    await page.locator(image).evaluate(el=>{el.src='/v2-demo.svg';});
    assert.deepEqual(await pixels(image,[]),migratedPixels);
    await page.reload();
    await loaded();
    await capture('01-legacy');
    record('真实旧版代码构建 v2 模拟画，备份全表、升级后五表、旧交棒回执及扩纸后像素相同',migratedPixels);
    await preview('EDIT 1\nCOLOR #ad396d\n\nLAYER NEW 光\n\nLAYER ORDER 光 -1\n\nON 光\nPEN NONE\nRADIAL 590,355 140 0.84 #fff2a2 #efba95\nM 460,355\nQ 590,144 720,355\nQ 590,566 460,355');
    await pass('xiaolong');
    assert.notEqual((await pixels(draw,[])).hash,migratedPixels.hash);
    await capture('02-continued');
    await click('#draw-finish');
    await page.locator('form[action$="/finish"] .primary').click();
    await page.waitForURL(/\/replay$/);
    await page.goto(base+'/replay?stroke=3');
    assert.deepEqual(await pixels(image,[]),migratedPixels);
    record('继续绘画、改色、新增渐变图层、交棒与结画，旧帧逐像素可还原',true);
  } finally {
    await app.close();
    rmSync(root,{recursive:true,force:true});
  }
});

// Recreate an actual v4 edit whose gap stayed on the page, and a v4 copy
// without a gap. Only the NEXT edit should take the visible gap along.
async function checkV4() {
  const release = '8f067f2b8bc0c40a68abf76cc04d05e9fd5c729c';
  const root = mkdtempSync(join(tmpdir(),'sheet-v4-')), filePath = join(root,'v4.sqlite');
  const app = createServer({port:0,filePath});
  try {
    mkdirSync(join(root,'assets'));
    for (const name of ['protocol.mjs','dsl.mjs','svg.mjs','assets/scene.js','store.mjs'])
      writeFileSync(join(root,name),execFileSync('git',['show',release+':src/'+name]));
    const from = name=>import(pathToFileURL(join(root,name)));
    const legacy = await from('store.mjs');
    const {renderCanvasSvg} = await from('svg.mjs');
    const {parseTurnDsl} = await from('dsl.mjs');
    const old = legacy.openStore({filePath});
    const {id}=old.createSheet({title:'会移动的缺口 · v4 模拟画作',first_turn:'xiaolong'});
    const first = {sheet_id:id,author:'xiaolong',expected_revision:0,action:'commitTurn',op_id:randomUUID(),
      strokes:parseTurnDsl('PEN 松绿 30\nM 100,200\nL 340,200\n\nERASE 48\nM 200,200\n\nEDIT 1\nMOVE 60,0\n\nCOPY 1\nMOVE 0,160').strokes};
    let receipt, before, svg;
    try {
      receipt=old.applyOperation(first);
      old.applyOperation({sheet_id:id,author:'human',expected_revision:1,action:'commitTurn',op_id:randomUUID(),
        strokes:[{kind:'freehand',points:[[720,90,0],[720,610,440]],start_ms:0,width:14,color:'#d37c4c'}]});
      old.setCover({sheet_id:id,hidden:true,version:0});
      old.setWatch({author:'xiaolong',enabled:true,version:0});
      old.saveNote({sheet_id:id,note_id:randomUUID(),author:'human',version:0,text:'旧版的墨迹'});
      before=old.getFrame(id);
      svg=renderCanvasSvg(before);
    } finally { old.close(); }
    function rows(path,version) {
      const db=new DatabaseSync(path,{readOnly:true});
      try {
        assert.equal(db.prepare('PRAGMA user_version').get().user_version,version);
        return ['sheets','operations','strokes','turns','paper_sizes','covers','notes','watch_settings','unseen_turns']
          .map(name=>db.prepare('SELECT * FROM '+name+' ORDER BY rowid').all());
      } finally { db.close(); }
    }
    const original=rows(filePath,4);
    await app.start();
    const backup=readdirSync(join(root,'backups')).find(name=>name.startsWith('before-v6-') && name.endsWith('.sqlite'));
    assert.deepEqual(rows(join(root,'backups',backup),4),original);
    assert.deepEqual(rows(filePath,6),original);
    const current=openStore({filePath});
    try {
      assert.deepEqual(current.getFrame(id),before);
      assert.deepEqual(current.applyOperation(first),receipt);
    } finally { current.close(); }
    assert.throws(()=>legacy.openStore({filePath}),e=>e.code==='DB_VERSION');
    const base=app.url+'/s/'+id;
    await page.route('**/v4-demo.svg',r=>r.fulfill({contentType:'image/svg+xml',body:svg}));
    await page.goto(base+'/turn');
    await loaded();
    const originalPixels=await pixels(image,[[200,200],[260,200],[200,360]]);
    assert.deepEqual(originalPixels.sample,['ffffff','0f766e','0f766e']);
    await page.locator(image).evaluate(el=>{el.src='/v4-demo.svg';});
    assert.deepEqual((await pixels(image,[])).hash,originalPixels.hash);
    await page.reload();
    await loaded();
    await preview('EDIT 1\nMOVE 0,70\n\nCOPY 1\nMOVE 270,0');
    const moved=await pixels(image,[[200,270],[260,270],[470,270],[530,270],[200,360],[720,270]]);
    assert.deepEqual(moved.sample,['ffffff','0f766e','ffffff','0f766e','0f766e','d37c4c']);
    await pass('xiaolong',true);
    await page.goto(base+'/replay?stroke=5');
    assert.equal((await pixels(image,[])).hash,originalPixels.hash);
    await page.goto(base+'/replay?stroke=7');
    assert.equal((await pixels(image,[])).hash,moved.hash);
    record('真实 v4 旧版九表、备份、重试回执、历史像素不变，旧程序拒读 v6，新编辑保留旧缺口',
      {before:originalPixels.hash,after:moved.hash});
  } finally {
    await app.close();
    rmSync(root,{recursive:true,force:true});
  }
}
