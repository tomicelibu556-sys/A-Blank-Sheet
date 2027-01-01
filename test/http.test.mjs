import test from 'node:test';
import assert from 'node:assert/strict';

import { request } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createServer } from '../src/server.mjs';
import { LIMITS } from '../src/protocol.mjs';

const meta = (site = 'same-origin',mode = 'navigate',dest = 'document') =>
  ({'sec-fetch-site':site,'sec-fetch-mode':mode,'sec-fetch-dest':dest});
const img = meta('same-origin','no-cors','image');
const xhr = meta('same-origin','cors','empty');
const hidden = s => Object.fromEntries(Array.from(s.matchAll(/type="hidden" name="([^"]+)" value="([^"]*)"/g),
  ([,name,value])=>[name,value]));
const attr = (s,k) => s.match(new RegExp(`data-${k}="([^"]+)"`))[1];
const dsl = 'M 0 0\nQ 100 200 300 400';
const dot = {kind:'freehand',color:'#1b1f24',width:3,start_ms:0,points:[[1,2,0]]};
const bodyFor = s => ({op_id:attr(s,'op-id'),csrf:attr(s,'csrf'),expected_revision:Number(attr(s,'revision')),
  action:'commitTurn',strokes:[dot]});

async function fixture(t, options={}) {
  const dir = mkdtempSync(join(tmpdir(),'blank-http-'));
  const app = createServer({filePath:join(dir,'test.sqlite'),port:0,...options});
  t.after(async()=>{await app.close();rmSync(dir,{recursive:true,force:true});});
  assert.equal(app.server.listening,false);
  await app.start();
  async function exchange(path,method,headers,body,status) {
    const r = await new Promise((accept,reject)=>{
      const req = request(app.url+path,{method,headers},accept);
      req.on('error',reject);
      req.end(body);
    });
    const text = await r.setEncoding('utf8').toArray().then(chunks=>chunks.join(''));
    assert.equal(r.statusCode,status,`${method} ${path} · ${text.slice(-250)}`);
    assert.equal(r.headers['cache-control'],'no-store');
    assert.equal(r.headers['x-content-type-options'],'nosniff');
    return {text, headers:r.headers, location:r.headers.location, fields:hidden(text),
      cookie:r.headers['set-cookie']?.[0].split(';')[0]};
  }
  const get = (path,status=200,headers=meta())=>exchange(path,'GET',headers,undefined,status);
  const form = (path,data,status=303,cookie,headers={})=>exchange(path,'POST',
    {...meta(),origin:app.url,'content-type':'application/x-www-form-urlencoded',
      ...(cookie?{cookie}:{}),...headers},typeof data==='string'?data:new URLSearchParams(data).toString(),status);
  const api = async (path,data,status=200,headers={})=>JSON.parse((await exchange(path,'POST',
    {...xhr,origin:app.url,'content-type':'application/json',...headers},
    typeof data==='string'?data:JSON.stringify(data),status)).text);
  async function create(first_turn='human') {
    const home = await get('/');
    const {location} = await form('/sheets',{...home.fields,first_turn});
    const id = location.split('/')[2];
    const view = await get(location);
    return {...view,id,base:'/s/'+id,human:'/api/sheets/'+id+'/human-turn',replay:'/api/sheets/'+id+'/replay'};
  }
  return {app,get,form,api,create,exchange};
}

test('首页导航、健康检查、模块和同源限制',async t=>{
  const {app,get,exchange} = await fixture(t);
  assert.equal(JSON.parse((await get('/health',200,{})).text).port,app.port);
  const home = await get('/',200,meta('cross-site'));
  assert.match(home.headers['content-security-policy'],/script-src 'none'/);
  for (const name of ['draw','animate']) {
    const result = await get('/assets/'+name+'.js',200,meta('same-origin','cors','script'));
    assert.match(result.headers['content-type'],/javascript/);
    assert.match(result.text,/export function/);
  }
  await get('/',403,{});
  await get('/',403,{...meta(),host:'localhost'});
  await get('/assets/draw.js',403,meta('cross-site','no-cors','script'));
  await get('/assets/unknown.js',404);
  await exchange('/','PUT',meta(),'',405);
});

test('本机绑定、端口冲突不会自动换端口',async t=>{
  assert.throws(()=>createServer({host:'0.0.0.0'}));
  const {app} = await fixture(t);
  const other = createServer({port:app.port,filePath:':memory:'});
  await assert.rejects(other.start(),{code:'EADDRINUSE'});
  await other.close();
});

test('建纸幂等、Unicode 标题、表单来源、CSRF 与容量',async t=>{
  const {get,form} = await fixture(t);
  const {fields} = await get('/');
  await form('/sheets',fields,403,null,{origin:'null'});
  await form('/sheets',fields,403,null,{'sec-fetch-site':'same-site'});
  await form('/sheets',fields,415,null,{'content-type':'text/plain'});
  await form('/sheets',{...fields,csrf:''},403);
  await form('/sheets','a=1&a=2',400);
  await form('/sheets','a=%FF',400);
  await form('/sheets','a'.repeat(131073),413);
  await form('/sheets',{...fields,title:'龙'.repeat(41)},400);
  const data = {...fields,title:'🐉'.repeat(40)};
  const a = await form('/sheets',data);
  assert.equal((await form('/sheets',data)).location,a.location);
  await form('/sheets',{...fields,title:'别名'},409);
  assert.ok((await get('/')).text.includes(data.title));
});

test('先生交棒、小龙试画提交并结画、逐笔与动画回放',async t=>{
  const {get,create,form,api} = await fixture(t);
  const s = await create();
  const {base} = s;
  assert.match(s.headers['content-security-policy'],/script-src 'self'; connect-src 'self'/);
  assert.match((await get(base+'/turn')).text,/请稍候/);
  for (const route of ['/animate','/frame.svg?stroke=0','/replay'])
    assert.match((await get(base+route,409)).text,/NOT_FINISHED/);
  assert.match((await get(s.replay,409,xhr)).text,/NOT_FINISHED/);
  await get(base+'/canvas.svg?rev=0',200,img);
  await get(base+'/canvas.svg?rev=00',400,img);
  const body = bodyFor(s.text);
  const result = await api(s.human,body);
  assert.equal(result.location,base+'/turn');
  assert.deepEqual(await api(s.human,body),result);
  assert.equal((await api(s.human,{...body,strokes:[dot,dot]},409)).code,'OP_CONFLICT');
  await get(base+'/canvas.svg?rev=0',409,img);
  assert.match((await get(base+'/canvas.svg?rev=1',200,img)).text,/<circle/);
  const turn = await get(result.location);
  assert.match(turn.headers['set-cookie'][0],/HttpOnly; SameSite=Strict/);
  const {cookie} = turn;
  const input = {dsl,width:5,color:'#be185d'};
  const pr = await form(base+'/preview',{...turn.fields,...input},303,cookie);
  const draft = await get(pr.location,200,{...meta(),cookie});
  assert.equal(draft.headers['referrer-policy'],'origin');
  assert.match((await get(pr.location+'.svg',200,{...img,cookie})).text,/#be185d/);
  const confirm = {...draft.fields,...input,action:'commitAndFinish'};
  for (let i=0;i<2;i++) assert.equal((await form(base+'/turn',confirm,303,cookie)).location,base+'/replay');
  const r = JSON.parse((await get(s.replay,200,xhr)).text);
  assert.equal(r.turns.length,2);
  assert.deepEqual(r.strokes.map(s=>s.kind),['freehand','vector']);
  assert.doesNotMatch((await get(base+'/frame.svg?stroke=0',200,img)).text,/circle|path/);
  assert.match((await get(base+'/frame.svg?stroke=2',200,img)).text,/circle.*path/);
  await get(base+'/frame.svg?stroke=3',400,img);
  await get(base+'/replay?stroke=-1',400);
  assert.match((await get(base+'/replay?stroke=0')).text,/frame.svg\?stroke=0/);
  assert.match((await get(base+'/animate')).text,/animate.js/);
  assert.deepEqual(await api(s.human,body),result);
});

test('草稿按会话隔离、网格与缩放保留试画、到期删除',async t=>{
  let time = 0;
  const {create,form,get} = await fixture(t,{draftTtlMs:10,now:()=>time});
  const {base,fields,cookie} = await create('xiaolong');
  const p = await form(base+'/preview',{...fields,dsl},303,cookie);
  const other = await get(base+'/turn');
  for (const path of [p.location,p.location+'.svg']) {
    await get(path,404);
    await get(path,404,{...meta(),cookie:other.cookie});
  }
  const d = await get(p.location,200,{...meta(),cookie});
  await form(base+'/turn',{...d.fields,dsl,action:'commitTurn'},409,other.cookie);
  const v = await form(base+'/view',{...d.fields,dsl,set_guide:50,set_zoom:2},303,cookie);
  const view = await get(v.location,200,{...meta(),cookie});
  assert.match(view.text,/double.*guide.svg\?step=50.*私密试画/s);
  assert.match(view.text,/commitAndFinish/);
  for (const step of [50,100]) await get(base+'/guide.svg?step='+step,200,img);
  await get(base+'/guide.svg?step=25',400,img);
  time=10;
  await form(base+'/turn',{...view.fields,dsl,action:'commitTurn'},409,cookie);
  await get(v.location,404,{...meta(),cookie});
});

test('浏览器提交的 CRLF 换行与编辑区采用相同的字符上限',async t=>{
  const {create,form,get} = await fixture(t);
  const {base,fields,cookie} = await create('xiaolong');
  const full = dsl.padEnd(LIMITS.DSL_LENGTH, ' ').replaceAll('\n','\r\n');
  const draft = await form(base+'/preview',{...fields,dsl:full},303,cookie);
  await get(draft.location+'.svg',200,{...img,cookie});
  await form(base+'/preview',{...fields,dsl:full+' '},400,cookie);
});

test('试画 A → 缩放 B → 改 DSL 切网格 C，旧试画不能抢先交棒',async t=>{
  const {create,form,get} = await fixture(t);
  const {base,fields,cookie} = await create('xiaolong');
  const a = await form(base+'/preview',{...fields,dsl},303,cookie);
  const pageA = await get(a.location,200,{...meta(),cookie});
  const b = await form(base+'/view',{...pageA.fields,dsl,set_zoom:2},303,cookie);
  const pageB = await get(b.location,200,{...meta(),cookie});
  await get(b.location+'.svg',200,{...img,cookie});
  await get(a.location,404,{...meta(),cookie});
  const edited = dsl+'\nL 9 9';
  const c = await form(base+'/view',{...pageB.fields,dsl:edited,set_guide:50},303,cookie);
  const pageC = await get(c.location,200,{...meta(),cookie});
  assert.match(pageC.text,/double.*guide.svg\?step=50/s);
  assert.doesNotMatch(pageC.text,/commitTurn|私密试画.*\.svg/);
  for (const [draft,page] of [[a,pageA],[b,pageB]]) {
    await get(draft.location+'.svg',404,{...img,cookie});
    await form(base+'/turn',{...page.fields,dsl,action:'commitTurn'},409,cookie);
  }
  const next = await form(base+'/preview',{...pageC.fields,dsl:edited},303,cookie);
  const current = await get(next.location,200,{...meta(),cookie});
  await form(base+'/turn',{...current.fields,dsl:edited,action:'commitTurn'},303,cookie);
});

test('从空表单再次试画只替换同一画纸、同一会话的草稿',async t=>{
  const {create,form,get} = await fixture(t);
  const {base,fields,cookie} = await create('xiaolong');
  const other = await create('xiaolong');
  const first = await form(base+'/preview',{...fields,dsl},303,cookie);
  const sessionDraft = await form(base+'/preview',{...fields,dsl},303,other.cookie);
  const sheetDraft = await form(other.base+'/preview',{...other.fields,dsl},303,cookie);
  await form(base+'/turn',{...fields,dsl,draft_id:sheetDraft.location.split('/').at(-1),action:'commitTurn'},409,cookie);
  const latest = await form(base+'/preview',{...fields,dsl},303,cookie);
  await get(first.location+'.svg',404,{...img,cookie});
  await get(sessionDraft.location+'.svg',200,{...img,cookie:other.cookie});
  await get(sheetDraft.location+'.svg',200,{...img,cookie});
  await get(latest.location+'.svg',200,{...img,cookie});
});

test('先生原页确认仅结画，使用独立表单且不提交本轮笔迹',async t=>{
  const {create,form,get} = await fixture(t);
  const {base,fields,text,replay} = await create();
  assert.notEqual(fields.op_id,attr(text,'op-id'));
  assert.notEqual(fields.csrf,attr(text,'csrf'));
  assert.equal((await form(base+'/finish',fields)).location,base+'/replay?receipt=1');
  assert.deepEqual(JSON.parse((await get(replay,200,xhr)).text).strokes,[]);
});

for (const change of [{dsl:dsl+'\nL 9 9'},{color:'#2563eb'},{width:2},{opacity:.4}]) {
  test('视图变更立即作废旧预览 · '+Object.keys(change)[0],async t=>{
    const {create,get,form} = await fixture(t);
    const {base,fields,cookie} = await create('xiaolong');
    const p = await form(base+'/preview',{...fields,dsl},303,cookie);
    const d = await get(p.location,200,{...meta(),cookie});
    const v = await form(base+'/view',{...d.fields,dsl,...change,set_zoom:2},303,cookie);
    const page = await get(v.location,200,{...meta(),cookie});
    assert.doesNotMatch(page.text,/commitTurn|\/d\/\w+\.svg/);
    await get(p.location+'.svg',404,{...img,cookie});
    await get(v.location+'.svg',404,{...img,cookie});
  });
}

test('试画报错保留指令，提交时再次核对预览，支持 32 笔交棒与独立结画',async t=>{
  const {create,get,form} = await fixture(t);
  const {base,fields,cookie,replay} = await create('xiaolong');
  assert.match((await form(base+'/preview',{...fields,dsl:'M 2 2'},422,cookie)).text,/第 1 笔/);
  const full = Array(32).fill(dsl).join('\n\n');
  const preview = async () => {
    const p = await form(base+'/preview',{...fields,dsl:full},303,cookie);
    const d = await get(p.location,200,{...meta(),cookie});
    return {...d.fields,dsl:full,action:'commitTurn'};
  };
  await form(base+'/turn',{...await preview(),width:2},422,cookie);
  assert.equal((await form(base+'/turn',await preview(),303,cookie)).location,base+'/draw');
  const finish = await get(base+'/finish');
  await form(base+'/finish',finish.fields);
  await form(base+'/finish',finish.fields);
  assert.equal(JSON.parse((await get(replay,200,xhr)).text).strokes.length,32);
});

test('服务重启回填 CSRF，原操作号重发，JSON 来源及容量限制',async t=>{
  const {app,create,api} = await fixture(t);
  const s = await create(), body = bodyFor(s.text);
  await api(s.human,'{',400);
  await api(s.human,' '.repeat(LIMITS.HUMAN_BODY_BYTES+1),413);
  await api(s.human,{...body,strokes:[{...dot,points:[[0,999,0]]}]},422);
  await app.close();
  await app.start();
  const denied = await api(s.human,body,403,{origin:'null'});
  assert.equal(denied.csrf,undefined);
  const refresh = await api(s.human,body,403);
  assert.equal(refresh.code,'CSRF_EXPIRED');
  assert.notEqual(refresh.csrf,body.csrf);
  const done = await api(s.human,{...body,csrf:refresh.csrf,action:'commitAndFinish'});
  assert.equal(done.status,'finished');
  assert.equal(done.stroke_count,1);
});

test('草稿内存容量 256，超限只淘汰最早的一份', async t=>{
  const {create,form,get} = await fixture(t);
  const {base,fields} = await create('xiaolong');
  const drafts = [];
  for (let i=0;i<257;i++) {
    drafts.push(await form(base+'/view',{...fields,dsl:String(i)}));
  }
  for (const i of [0,1,256])
    await get(drafts[i].location,i===0?404:200,{...meta(),cookie:drafts[i].cookie});
});

test('手绘超过原整轮与单笔采样仍可回放，拒绝多出的第 400001 点', async t=>{
  const {create,api,get} = await fixture(t);
  const s = await create();
  const strokes = [200000,200000].map((n,i)=>({
    ...dot,start_ms:i*200000,points:Array.from({length:n},(_,j)=>[j%1001,j%701,j]),
  }));
  const body = {...bodyFor(s.text),action:'commitAndFinish',strokes};
  await api(s.human,{...body,strokes:[...strokes,{...dot,start_ms:400000}]},422);
  await api(s.human,body);
  const result = JSON.parse((await get(s.replay,200,xhr)).text);
  assert.deepEqual(result.strokes.map(s=>s.points),strokes.map(s=>s.points));
});

test('四种新纸、经典尺寸、手绘、网格与画册共享同一坐标范围', async t => {
  const {get,form} = await fixture(t);
  for (const [size,w,h] of [['landscape',1600,1120],['portrait',1120,1600],['square',1400,1400],
    ['classic',1000,700],['custom',820,1500]]) {
    const { fields } = await get('/');
    const { location } = await form('/sheets',{...fields,size,width:820,height:1500});
    const page = await get(location);
    assert.ok(page.text.includes(`id="draw-canvas" width="${w}" height="${h}"`));
    for (const suffix of ['canvas.svg?rev=0','guide.svg?step=100']) {
      const svg = await get(location.replace(/draw$/,suffix),200,img);
      assert.ok(svg.text.includes(`viewBox="0 0 ${w} ${h}"`));
    }
  }
  const { fields } = await get('/');
  for (const config of [{size:'unknown'},{size:'custom',width:8192,height:200},{size:'custom',width:512}])
    await form('/sheets',{...fields,...config},400);
});

test('64 种颜色 × 24 段 Q，长表单、预览、交棒、结画与读回',async t=>{
  const {create,get,form} = await fixture(t);
  const {base,cookie,fields,replay} = await create('xiaolong');
  const full = Array.from({length:64},(_,i) => 'PEN #' + (0x543210+i).toString(16) + ' ' +
    [1,2,3,5,8,12][i%6] + ' ' + (i+1)/64 + '\r\nM 0,0' +
    '\r\nQ 999.12345678901200,456.12345678901200 765.12345678901200,678.12345678901200'.repeat(24)).join('\r\n\r\n');
  const payload = { ...fields,dsl:full };
  assert.ok(new URLSearchParams(payload).toString().length > 131072);
  await form(base+'/preview','a'.repeat(LIMITS.FORM_BODY_BYTES+1),413,cookie);
  const pr = await form(base+'/preview',payload,303,cookie);
  const d = await get(pr.location,200,{...meta(),cookie});
  const integrity = d.text.match(/src="\/assets\/controls.js" integrity="(sha256-[^"]+)"/)[1];
  const csp = d.headers['content-security-policy'];
  assert.ok(csp.includes(`script-src '${integrity}' http://127.0.0.1:`));
  assert.match(csp,/\/assets\/editor\.js .*; connect-src 'none'/);
  assert.doesNotMatch(csp,/script-src 'self'|\/assets\/(?:draw|animate)\.js/);
  assert.doesNotMatch(d.text,/localStorage|sessionStorage/);
  assert.match(d.text,/本轮 64 笔/);
  const preview = (await get(pr.location+'.svg',200,{...img,cookie})).text;
  assert.doesNotMatch((await get(base+'/canvas.svg?rev=0',200,img)).text,/#543210/);
  await form(base+'/turn',{...d.fields,dsl:full,action:'commitAndFinish'},303,cookie);
  const {strokes} = JSON.parse((await get(replay,200,xhr)).text);
  assert.equal(strokes.length,64);
  assert.equal(new Set(strokes.map(s=>s.color)).size,64);
  assert.ok(strokes.every((s,i)=>s.commands.length===25 && s.opacity===(i+1)/64));
  for (const path of ['/canvas.svg?rev=1','/frame.svg?stroke=64'])
    assert.equal((await get(base+path,200,img)).text,preview);
});

test('扩纸需独立令牌，旧版试画无法交棒，不能删除或恢复对方，擦除试画使用完整画面',async t=>{
  const {create,get,form,api} = await fixture(t);
  const s = await create(), {base} = s;
  await api(s.human,bodyFor(s.text));
  const turn = await get(base+'/turn');
  const {cookie} = turn;
  const pr = await form(base+'/preview',{...turn.fields,dsl},303,cookie);
  const d = await get(pr.location,200,{...meta(),cookie});
  const expand = await get(base+'/expand');
  const margins = {...expand.fields,left:200,right:100,top:50,bottom:150};
  await form(base+'/expand',{...margins,csrf:turn.fields.csrf},403,cookie);
  await form(base+'/expand',{...margins,author:'human'},409,cookie);
  for(let i=0;i<2;++i) assert.equal((await form(base+'/expand',margins,303,cookie)).location,base+'/turn');
  await get(pr.location+'.svg',409,{...img,cookie});
  await form(base+'/turn',{...d.fields,dsl,action:'commitTurn'},409,cookie);
  const fresh = await get(base+'/turn',200,{...meta(),cookie});
  for(const raw of ['DELETE 1','RESTORE 1','M 0,0\nL 1301,900']) {
    const bad = await form(base+'/preview',{...fresh.fields,dsl:raw},422,cookie);
    assert.match(bad.text,/第 1 笔/);
  }
  const edit = 'PEN 湖蓝 8 0.5\nM 201,52\nL 1300,900\n\nERASE 25\nM 201,52';
  const p = await form(base+'/preview',{...fresh.fields,dsl:edit},303,cookie);
  const ready = await get(p.location,200,{...meta(),cookie});
  const preview = (await get(p.location+'.svg',200,{...img,cookie})).text;
  assert.match(preview,/viewBox="0 0 1300 900".*<mask .*translate\(200 50\).*#1b1f24.*#0891b2/);
  await form(base+'/turn',{...ready.fields,dsl:edit,action:'commitTurn'},303,cookie);
  const h = await get(base+'/draw');
  assert.doesNotMatch(h.text,/start_ms|turn_no/);
  assert.equal((await get(base+'/canvas.svg?rev=3',200,img)).text,preview);
  for(const [kind,target] of [['delete',2],['restore',3]]) {
    const denied = await api(s.human,{...bodyFor(h.text),strokes:[{kind,target}]},422);
    assert.equal(denied.code,'INVALID_TARGET');
  }
  const body = {...bodyFor(h.text),action:'commitAndFinish',
    strokes:[{kind:'freehand',erase:true,width:30,points:[[201,52,0]],start_ms:0}]};
  await api(s.human,body);
  assert.equal((await get(base+'/frame.svg?stroke=3',200,img)).text,preview);
  await get(base+'/expand',409);
});

function formFields(page,action) {
  return [...page.text.matchAll(/<form\b[^>]*>[\s\S]*?<\/form>/g)]
    .filter(([html])=>html.includes('action="'+action+'"')).map(([html])=>hidden(html));
}

test('便签令牌绑定画纸、署名、便签和版本，保留换行并转义文字',async t=>{
  const {get,form,create} = await fixture(t);
  const a = await create(), b = await create(), url = a.base+'/notes';
  await get(url+'?author=other',400);
  const [fields] = formFields(await get(url+'?author=xiaolong'),url);
  const payload = {...fields,text:'落日\r\n</textarea><script>42</script>'};
  await form(b.base+'/notes',payload,403);
  for (const change of [{author:'human'},{version:'1'},{note_id:b.id},{note_token:a.fields.csrf}])
    await form(url,{...payload,...change},403);
  await form(url,payload,403,null,{origin:'null'});
  await form(url,{...payload,text:' '},400);
  assert.equal((await form(url,payload)).location,url+'?author=xiaolong');
  await form(url,payload);
  const owner = await get(url+'?author=xiaolong'), visitor = await get(url+'?author=human');
  for (const page of [owner,visitor]) {
    assert.match(page.text,/<strong>小龙<\/strong>/);
    assert.match(page.text,/落日\n&lt;\/textarea&gt;&lt;script&gt;42&lt;\/script&gt;/);
    assert.doesNotMatch(page.text,/<script\b/);
    assert.equal(page.text.match(/<article>/g).length,1);
  }
  assert.equal(formFields(visitor,url).length,1);
  const [,edit] = formFields(owner,url);
  assert.equal(edit.note_id,fields.note_id);
  assert.equal(edit.version,'1');
  const updated = {...edit,text:'晚霞'};
  await form(url,{...updated,author:'human'},403);
  await form(url,updated);
  await form(url,updated);
  assert.match((await form(url,{...edit,text:'迟来的保存'},409)).text,/STALE_NOTE/);
  const fresh = await get(url);
  assert.match(fresh.text,/晚霞/);
  assert.doesNotMatch(fresh.text,/迟来的保存|落日/);
  assert.doesNotMatch((await get(b.base+'/notes')).text,/晚霞|落日/);
});

test('画册按作品隐藏封面，重启后仍无原图地址，主动打开和恢复封面正常',async t=>{
  const {app,get,form,api,create} = await fixture(t);
  const a = await create(), b = await create();
  await api(a.human,{...bodyFor(a.text),action:'commitAndFinish'});
  const url = a.base+'/cover', source = a.base+'/canvas.svg?rev=1';
  const home = await get('/'), [hide] = formFields(home,url);
  assert.ok(home.text.includes(source));
  assert.equal(hide.hidden,'1');
  await form(b.base+'/cover',hide,403);
  await form(url,{...hide,hidden:'0'},403);
  await form(url,{...hide,cover_version:1},403);
  await form(url,{...hide,cover_token:home.fields.csrf},403);
  await form(url,hide,403,null,{'sec-fetch-site':'cross-site'});
  assert.equal((await form(url,hide)).location,'/');
  await form(url,hide);
  await app.close();
  await app.start();
  const saved = await get('/');
  assert.ok(!saved.text.includes(a.base+'/canvas.svg'));
  assert.ok(saved.text.includes(b.base+'/canvas.svg?rev=0'));
  assert.equal(saved.text.match(/<img\b/g).length,1);
  assert.ok(saved.text.includes('href="'+a.base+'/replay"'));
  assert.match(saved.text,/class="blank-cover"/);
  assert.match((await get(source,200,img)).text,/<circle/);
  assert.match((await get(a.base+'/replay')).text,/frame.svg\?stroke=1/);
  const [show] = formFields(saved,url);
  assert.equal(show.hidden,'0');
  assert.equal(show.cover_version,'1');
  await form(url,show);
  assert.ok((await get('/')).text.includes(source));
});

test('写便签、隐藏封面不影响私密试画、交棒、结画和正式像素来源',async t=>{
  const {get,form,api,create} = await fixture(t);
  const {base,fields,cookie,human,replay} = await create('xiaolong');
  const input = {dsl:'PEN #078382 3\n'+dsl};
  const {location} = await form(base+'/preview',{...fields,...input},303,cookie);
  const preview = async () => (await get(location+'.svg',200,{...img,cookie})).text;
  const svg = await preview();
  const draft = await get(location,200,{...meta(),cookie});
  const url = base+'/notes', [note] = formFields(await get(url),url);
  await form(url,{...note,text:'落笔之前'});
  await form(base+'/cover',formFields(await get('/'),base+'/cover')[0]);
  assert.equal(await preview(),svg);
  await get(location+'.svg',404,img);
  for (const path of ['/',base+'/draw',url])
    assert.doesNotMatch((await get(path)).text,/#078382|\/d\/[0-9a-f]{32}/);
  assert.doesNotMatch((await get(base+'/canvas.svg?rev=0',200,img)).text,/#078382/);
  await form(base+'/turn',{...draft.fields,...input,action:'commitTurn'},303,cookie);
  assert.equal((await get(base+'/canvas.svg?rev=1',200,img)).text,svg);
  const turn = await get(base+'/draw');
  await api(human,{...bodyFor(turn.text),action:'commitAndFinish'});
  const before = await get(replay,200,xhr);
  const [reply] = formFields(await get(url+'?author=human'),url);
  await form(url,{...reply,text:'下一幅画见'});
  assert.equal((await get(replay,200,xhr)).text,before.text);
  assert.equal((await get(base+'/frame.svg?stroke=1',200,img)).text,svg);
  const journal = await get(url);
  assert.match(journal.text,/下一幅画见/);
  assert.match(journal.text,/落笔之前/);
  assert.doesNotMatch((await get('/')).text,/canvas\.svg|下一幅画见|落笔之前/);
  await get(base+'/finish',409);
});

test('先看落笔的封面、入口与读取时机，限定最新一轮并校验版本及签名',async t=>{
  const {get,form,api,create,app} = await fixture(t);
  const watch = async author => formFields(await get('/'),'/watch').find(w=>w.watch_author===author);
  const s = await create(), b = await create();
  const {base, human} = s;
  await get(base+'/before.svg?rev=0',404,img);
  assert.match((await get(base+'/last')).text,/还没有交棒/);
  const x = await watch('xiaolong');
  await form('/watch',{...x,watch_author:'human'},403);
  await form('/watch',{...x,watch_value:'0'},403);
  await form('/watch',x,403,null,{origin:'null'});
  await form('/watch',x);
  await form('/watch',await watch('human'));
  const previous = (await get(base+'/canvas.svg?rev=0',200,img)).text;
  const ink = {...dot,start_ms:808095,points:[[16,32,0],[31,44,8291]],color:'#6f2581'};
  const input = {...bodyFor(s.text),strokes:[ink]};
  const result = await api(human,input);
  await app.close();
  await app.start();
  const url = '/api/sheets/'+s.id+'/last?rev=1';
  assert.equal((await get(base+'/before.svg?rev=1',200,img)).text,previous);
  const album = await get('/');
  assert.ok(album.text.includes(base+'/before.svg?rev=1'));
  assert.ok(!album.text.includes(base+'/canvas.svg'));
  assert.ok(album.text.includes(b.base+'/canvas.svg'));
  for (const route of ['turn','draw','expand','finish','last']) {
    const gate = await get(base+'/'+route);
    assert.match(gate.text,/id="turn-player"/);
    assert.doesNotMatch(gate.text,/id="committed"|#6f2581|canvas\.svg|id="turn-editor"|draft_id|expected_revision/);
    assert.match(gate.headers['content-security-policy'],/frame-ancestors 'none'/);
  }
  const gate = await get(result.location);
  await get(base+'/canvas.svg?rev=1',409,img);
  await get(url,403,meta('cross-site','cors','empty'));
  await get(url.replace('rev=1','rev=0'),409,xhr);
  await get(url.replace('rev=1',''),400,xhr);
  const frame = meta('same-origin','navigate','iframe');
  await get(base+'/turn',403,frame);
  await get(base+'/last',403,frame);
  const embedded = await get(base+'/last?embedded=1&rev=1',200,frame);
  assert.match(embedded.headers['content-security-policy'],/frame-ancestors 'self'/);
  assert.ok(!embedded.fields.reveal_token);
  const packet = await get(url,200,xhr);
  assert.doesNotMatch(packet.text,/808095|8291|start_ms|turn_no|committed_at/);
  assert.match(packet.text,/#6f2581/);
  assert.equal(JSON.parse(packet.text).steps.length,1);
  assert.ok((await get(result.location)).fields.reveal_token);
  const open = gate.fields;
  await form(b.base+'/reveal',open,403);
  await form(base+'/reveal',{...open,reveal_turn:2},403);
  await form(base+'/reveal',{...open,reveal_revision:0},403);
  await form(base+'/reveal',open,403,null,{origin:'null'});
  assert.equal((await form(base+'/reveal',open)).location,base+'/turn');
  const editor = await get(result.location);
  assert.equal(editor.fields.expected_revision,'1');
  assert.match(editor.headers['content-security-policy'],/connect-src 'none'/);
  const next = {...editor.fields,dsl:'PEN #fa1199 3\n'+dsl};
  const draft = await form(base+'/preview',next,303,editor.cookie);
  assert.doesNotMatch((await get(url,200,xhr)).text,/#fa1199/);
  const checked = await get(draft.location,200,{...meta(),cookie:editor.cookie});
  const turn = {...checked.fields,dsl:next.dsl,action:'commitAndFinish',clientReceipt:checked.fields.op_id};
  const done = await form(base+'/turn',turn,303,editor.cookie);
  assert.equal(done.location,base+'/replay?receipt=1#committed='+turn.clientReceipt);
  await form(base+'/reveal',open,409);
  await get(url,409,xhr);
  await get(s.replay,409,xhr);
  await get(base+'/frame.svg?stroke=2',409,img);
  const second = await get(base+'/replay');
  assert.ok(second.fields.reveal_token);
  assert.doesNotMatch(second.text,/frame\.svg|#fa1199/);
  const latest = await get(url.replace('rev=1','rev=2'),200,xhr);
  assert.equal(JSON.parse(latest.text).steps.length,1);
  assert.match(latest.text,/#fa1199/);
  assert.doesNotMatch((await get(base+'/before.svg?rev=2',200,img)).text,/#fa1199/);
  await form(base+'/reveal',second.fields);
  assert.equal(JSON.parse((await get(s.replay,200,xhr)).text).turns.length,2);
  await get(base+'/finish',409);
});

test('失联窗口提交旧版表单只回显本人原文，禁止把新画或草稿交给其他窗口',async t=>{
  const {get,form,create} = await fixture(t);
  const {base,fields,cookie} = await create('xiaolong');
  const old = await form(base+'/preview',{...fields,dsl},303,cookie);
  const stale = await get(old.location,200,{...meta(),cookie});
  const other = await get(base+'/turn');
  const secret='PEN #f84a13 8\n'+dsl;
  const winner = await form(base+'/preview',{...other.fields,dsl:secret},303,other.cookie);
  const good = await get(winner.location,200,{...meta(),cookie:other.cookie});
  await form(base+'/turn',{...good.fields,dsl:secret,action:'commitTurn'},303,other.cookie);
  for (const route of ['turn','preview','view']) {
    const conflict=await form(base+'/'+route,{...stale.fields,action:'commitTurn',dsl:'我的旧稿</textarea><b>88</b>'},409,cookie);
    assert.match(conflict.text,/id="turn-conflict"/);
    assert.match(conflict.text,/我的旧稿&lt;\/textarea&gt;&lt;b&gt;88&lt;\/b&gt;/);
    assert.match(conflict.headers['content-security-policy'],/connect-src 'none'/);
    assert.doesNotMatch(conflict.text,/#f84a13|canvas\.svg|id="committed"|name="csrf"/);
  }
  assert.doesNotMatch((await get(base+'/draw')).text,/我的旧稿/);
  assert.doesNotMatch((await form(base+'/preview',{...fields,csrf:'',dsl:'我的旧稿'},403,cookie)).text,/我的旧稿/);
});

test('同一会话两个小龙窗口分别核对，不会让先试画者的交棒失效',async t=>{
  const {create,form,get} = await fixture(t);
  const {base,fields,cookie} = await create('xiaolong');
  const other = await get(base+'/turn',200,{...meta(),cookie});
  const a = {...fields,dsl,clientPreview:fields.op_id};
  const b = {...other.fields,dsl:'M 2,2\nL 300,400',clientPreview:other.fields.op_id};
  const preview = async data=> (await form(base+'/preview',data,303,cookie)).location;
  const first = await preview(a), second = await preview(b);
  const replaced = await preview(b);
  await get(second,404,{...meta(),cookie});
  await get(replaced,200,{...meta(),cookie});
  const ready = await get(first,200,{...meta(),cookie});
  assert.equal(ready.fields.clientPreview,a.clientPreview);
  await form(base+'/turn',{...ready.fields,dsl,action:'commitTurn'},303,cookie);
  await get(replaced,409,{...meta(),cookie});
  await get(replaced,404);
});

test('扩纸和结画绑定来源画纸的版本，过期窗口不会拿到下一位的确认表单', async t=>{
  const {create,api,form,get} = await fixture(t);
  const s = await create(), links = ['finish','expand'];
  const confirmations = [];
  for (const name of links) {
    assert.ok(s.text.includes('href="'+s.base+'/'+name+'?rev=0"'));
    confirmations.push(await get(s.base+'/'+name+'?rev=0'));
  }
  await api(s.human,bodyFor(s.text));
  const turn = await get(s.base+'/turn');
  for (const [i,name] of links.entries()) {
    const path = s.base+'/'+name;
    assert.ok(turn.text.includes('href="'+path+'?rev=1"'));
    const wrong = await get(path+'?rev=0',409);
    const posted = await form(path,{...confirmations[i].fields,left:'42'},409);
    for (const page of [wrong,posted]) {
      assert.match(page.text,/id="window-guard"/);
      assert.doesNotMatch(page.text,/<form|canvas\.svg|name="csrf"/);
    }
    const current = await get(path+'?rev=1');
    assert.equal(current.fields.author,'xiaolong');
    assert.equal(current.fields.expected_revision,'1');
  }
});

test('手绘原页单独结画仍只用结画令牌，回执不带未提交笔迹',async t=>{
  const {create,form,get} = await fixture(t);
  const s=await create();
  const body={...s.fields,reply:'json'};
  await form(s.base+'/finish',{...body,csrf:attr(s.text,'csrf')},403);
  const result=await form(s.base+'/finish',body,200);
  const receipt=JSON.parse(result.text);
  assert.equal(receipt.status,'finished');
  assert.equal(receipt.location,s.base+'/replay');
  assert.equal(receipt.revision,1);
  assert.equal(receipt.stroke_count,0);
  assert.equal((await form(s.base+'/finish',body,200)).text,result.text);
  assert.deepEqual(JSON.parse((await get(s.replay,200,xhr)).text).strokes,[]);
});

test('加密时仅关闭同一会话的指定普通试画，内嵌核对不再提供草稿页面',async t=>{
  const {create,get,form}=await fixture(t);
  const {base,fields,cookie}=await create('xiaolong');
  const framed=meta('same-origin','navigate','iframe');
  const old=await form(base+'/preview',{...fields,dsl},303,cookie);
  const close={...fields,checks:old.location.split('/').at(-1)};
  const foreign=(await get(base+'/turn')).cookie;
  await form(base+'/retire-preview',close,200,foreign,framed);
  await form(base+'/retire-preview',close,400,cookie);
  await form(base+'/retire-preview',{...close,csrf:''},403,cookie,framed);
  assert.ok((await get(old.location,200,{...meta(),cookie})).text.includes(dsl));
  const retired=await form(base+'/retire-preview',close,200,cookie,framed);
  assert.match(retired.headers['content-security-policy'],/frame-ancestors 'self'.*script-src 'none'; connect-src 'none'/);
  assert.doesNotMatch(retired.text,/textarea|dsl|<script/);
  await get(old.location,404,{...meta(),cookie});
  await get(old.location+'.svg',404,{...img,cookie});
  const input={...fields,dsl,inlineCheck:'1',clientPreview:fields.op_id};
  const check=await form(base+'/preview',input,200,cookie,framed);
  const token=check.text.match(/name="checked" content="([a-f0-9]{32})"/)[1];
  const url=base+'/d/'+token;
  assert.doesNotMatch(check.text,/textarea|dsl|<script/);
  await get(url,404,{...meta(),cookie});
  await get(url+'.svg',404,{...meta(),cookie});
  await get(url+'.svg',404,{...img,cookie:foreign});
  const prior=await get(url+'.svg',200,{...img,cookie});
  const archive=await get(base+'/drafts?author=xiaolong');
  assert.match(archive.headers['content-security-policy'],/frame-ancestors 'none'.*connect-src 'none'/);
  assert.doesNotMatch(archive.text,/name="csrf"|name="op_id"|name="dsl"|id="committed"/);
  await get(base+'/drafts?author=other',400);
  await form(base+'/turn',{...fields,dsl,draft_id:token,action:'commitTurn'},303,cookie);
  assert.equal((await get(base+'/canvas.svg?rev=1',200,img)).text,prior.text);
});

test('笔迹便签与另画的签名绑定原画和笔序，重复点击不多开，留言不进画面和回放数据',async t=>{
  const {get,create,form,api} = await fixture(t);
  const source = await create(), other = await create(), {base} = source;
  await api(source.human,{...bodyFor(source.text),action:'commitAndFinish',strokes:[dot,dot]});
  const url = base+'/moment?stroke=1&rev=1&author=xiaolong';
  await get(base+'/moment?stroke=1&rev=0',409);
  await get(base+'/moment?stroke=0&rev=1',400);
  const page = await get(url);
  const [fields] = formFields(page,base+'/pin');
  const [start] = formFields(page,base+'/fork');
  const write = {...fields,text:'两颗心</template><script>1</script>'};
  await form(other.base+'/pin',write,403);
  for (const change of [{stroke:'2'},{revision:'2'},{author:'human'},{version:'1'},{note_id:other.id}])
    await form(base+'/pin',{...write,...change},403);
  await form(base+'/pin',write);
  const updated = await get(url);
  assert.match(updated.text,/两颗心&lt;\/template&gt;&lt;script&gt;/);
  const [,edit] = formFields(updated,base+'/pin');
  await form(base+'/pin',{...edit,text:'两颗心都看到了'});
  const stale = await form(base+'/pin',{...edit,text:'旧窗口的草稿'},409);
  assert.match(stale.text,/旧窗口的草稿/);
  const replay = await get(base+'/replay?stroke=1');
  assert.match(replay.text,/两颗心都看到了/);
  assert.doesNotMatch((await get(source.replay,200,xhr)).text,/两颗心/);
  assert.doesNotMatch((await get(base+'/moment.svg?rev=1&stroke=1',200,img)).text,/两颗心/);
  for (const change of [{stroke:'2'},{revision:'0'},{op_id:other.id},{fork_token:fields.pin_token}])
    await form(base+'/fork',{...start,...change},403);
  await form(other.base+'/fork',start,403);
  const {location} = await form(base+'/fork',start);
  assert.equal((await form(base+'/fork',start)).location,location);
  assert.notEqual(location,base+'/turn');
  assert.match((await get(location)).text,/第 1 笔<\/a> 另画/);
  assert.doesNotMatch((await get(location)).text,/两颗心/);
});
