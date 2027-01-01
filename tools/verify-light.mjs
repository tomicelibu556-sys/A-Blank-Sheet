// Synthetic strokes only. browser-session starts a fresh Edge profile on an
// OS-assigned loopback port, with an in-memory sheet store.
import assert from 'node:assert/strict';
import { appendTurn, editingHistory } from '../src/assets/scene.js';
import { renderCanvasSvg, renderDraftSvg } from '../src/svg.mjs';
import { app, page, verify, record, capture, click, draw, image, replay, loaded,
  pixels, png, preview, pass, line } from './browser-session.mjs';

const sheet = {width:320,height:200};
const layer = (layer,op='new',value) => ({kind:'layer',layer,op,value});
const box = (layer,color,x,y,w,h,opacity=1) => ({
  kind:'vector',layer,width:1,color,noStroke:true,
  fill:{type:'solid',coords:[],colors:[color],opacity},
  commands:[['M',x,y],['L',x+w,y],['L',x+w,y+h],['L',x,y+h]]
});
const cut = (layer,x,y,width) => ({kind:'vector',layer,erase:true,width,commands:[['M',x,y]]});
const hash = async selector => (await pixels(selector,[])).hash;

// Independent reference colours for points well inside each shape.
function mix(base, paint, opacity, mode='normal') {
  return base.map((b,i) => {
    const f = paint[i];
    const c = mode === 'multiply' ? b*f/255 : mode === 'screen' ? b+f-b*f/255 : f;
    return b+(c-b)*opacity;
  });
}
function close(a,b,tolerance=2) {
  assert.ok(a.every((v,i)=>Math.abs(v-b[i])<=tolerance), JSON.stringify({actual:a,expected:b}));
}

async function probes() {
  const url = app.url+'/verify-light';
  await page.route(url, route=>route.fulfill({contentType:'text/html',body:'<main></main>'}));
  await page.goto(url);
  const body = appendTurn([],[
    layer('月'),layer('月','opacity',.5),box('月','#000000',32,16,180,164,.5),
    box('月','#000000',160,16,52,164,.5),cut('月',64,50,20),
    layer('影'),layer('影','order',3),layer('影','clip','月'),
    layer('影','blend','multiply'),layer('影','opacity',.8),
    box('影','#d07030',0,20,300,116),box('影','#d07030',80,20,200,116),cut('影',120,50,18),
    layer('光'),layer('光','clip','月'),layer('光','blend','screen'),layer('光','opacity',.65),
    box('光','#30a0ff',0,76,300,96),box('光','#30a0ff',80,76,200,96)
  ],'xiaolong');
  // A second artist's same-named layer sits between the source and its two
  // children. Its pixels affect the blend backdrop but never the mask.
  const strokes = appendTurn(body,[
    box('base','#306090',0,0,320,200),layer('月'),layer('月','order',2),
    box('月','#d28a41',136,0,22,200),box('月','#d28a41',234,0,66,200)
  ],'human');
  const probes = [[12,50],[48,50],[64,50],[96,50],[120,50],[146,50],[188,50],[250,50],
    [96,90],[146,90],[188,90],[96,150],[188,150],[250,150]];
  const soft = appendTurn([],[
    layer('柔边'),layer('柔边','opacity',.6),{...box('柔边','#000000',22,40,92,92),blur:8},
    cut('柔边',60,90,20),{kind:'edit',targets:[3],patch:{dx:50}}
  ],'xiaolong');
  // Cover the source with opaque white. A black wash reveals precisely its
  // alpha, even after a second source temporarily replaces the cached matte.
  const wash = appendTurn(soft,[
    layer('柔边','blend','screen'),
    layer('右'),box('右','#802010',255,30,36,90),
    layer('白'),box('白','#ffffff',0,0,320,200),
    layer('左上'),layer('左上','clip','柔边'),box('左上','#000000',0,0,320,90),
    layer('右上'),layer('右上','clip','右'),box('右上','#000000',0,0,320,90),
    layer('左下'),layer('左下','clip','柔边'),box('左下','#000000',0,90,320,110)
  ],'xiaolong');
  const points = [[20,85],[66,85],[80,85],[110,90],[150,80],[171,85],[210,85]];
  const result = await page.evaluate(async ({sheet,strokes,views,svg,draft,probes,soft,points,wash,alpha})=>{
    const {paintScene,layerCovers} = await import('/assets/paint.js');
    const {paintLayers} = await import('/assets/scene.js');
    const canvas = Object.assign(document.createElement('canvas'),sheet);
    const ctx = canvas.getContext('2d',{willReadFrequently:true});
    const sample = () => probes.map(([x,y])=>[...ctx.getImageData(x,y,1,1).data]);
    const read = async text => {
      const img = new Image();
      img.src = 'data:image/svg+xml,'+encodeURIComponent(text);
      await img.decode();
      ctx.clearRect(0,0,sheet.width,sheet.height);
      ctx.drawImage(img,0,0);
      return sample();
    };
    paintScene(ctx,strokes);
    const canvasPixels = sample(), snapshot = canvas.toDataURL();
    const same = views.map(view=>{
      paintScene(ctx,view);
      return canvas.toDataURL()===snapshot;
    });
    const source = paintLayers(soft).at(-1);
    const covers = points.map(([x,y])=>layerCovers(source,x,y,sheet));
    await read(alpha);
    const data = () => ctx.getImageData(0,0,sheet.width,sheet.height).data;
    const mask = data();
    paintScene(ctx,wash);
    const paint = data();
    let max = 0;
    for (let y=0;y<sheet.height;y++) for (let x=0;x<sheet.width;x++) {
      const i = (y*sheet.width+x)*4;
      const expected = x>=255 && x<291 && y>=30 && y<90 ? 0 : 255-mask[i+3];
      max = Math.max(max,Math.abs(expected-paint[i]));
    }
    return {canvasPixels,same,covers,max,svg:await read(svg),draft:await read(draft)};
  },{sheet,strokes,views:['human','xiaolong'].map(author=>editingHistory(strokes,author)),
    svg:renderCanvasSvg({sheet,strokes}),draft:renderDraftSvg({sheet,strokes:body}),probes,soft,points,
    wash,alpha:renderDraftSvg({sheet,strokes:soft})});
  assert.deepEqual(result.same,[true,true]);
  assert.ok(result.max<=2,'交错蒙版最大偏差 '+result.max);
  assert.deepEqual(result.covers,[false,true,true,false,true,true,false]);
  for (const [i,[x,y]] of probes.entries()) {
    const a = x<32 || x>212 || x===64 ? 0 : x>=160 ? .375 : .25;
    let color = x===146 || x===250 ? [210,138,65] : mix([48,96,144],[0,0,0],a);
    const shade = y<136 && x!==120 ? a*.8 : 0, light = y>=76 ? a*.65 : 0;
    color = mix(mix(color,[208,112,48],shade,'multiply'),[48,160,255],light,'screen');
    close(result.canvasPixels[i],[...color,255]);
    close(result.svg[i],[...color,255]);
    close([result.draft[i][3]],[255*(1-(1-a)*(1-shade)*(1-light))]);
  }
  record('半透明黑色来源、双色叠画、擦除、两位画者同名层和透明 SVG', {
    probes,canvas:result.canvasPixels,svg:result.svg,draftAlpha:result.draft.map(p=>p[3]),bothViews:result.same
  });
  record('交错蒙版逐像素核对、移动后的擦痕与柔边命中',{max:result.max,points,covers:result.covers});
}

// A deterministic drawing for the studio, with two clipped washes on the
// moon, a soft reflection on the water, and separate folds on the sails.
function nightSail() {
  const ops = [];
  let name = 'base';
  function add(layer, source, mode) {
    name = layer;
    ops.push('LAYER NEW '+name);
    if (source) ops.push('LAYER CLIP '+name+' '+source);
    if (mode) ops.push('LAYER BLEND '+name+' '+mode);
  }
  const mark = (brush,path) => ops.push('ON '+name+'\n'+brush+'\nM '+path.replaceAll(/ ([LQ]) /g,'\n$1 '));
  const fill = (color,path) => mark('PEN NONE\n'+(color.startsWith('#')?'FILL ':'')+color,path);
  const pen = (style,path) => mark('PEN '+style,path);
  const point = (x,y) => [x,y].map(n=>Math.round(10*n)/10).join(',');
  function circle(x,y,r) {
    const p = (a,s=r) => point(x+s*Math.cos(a),y+s*Math.sin(a));
    const t = Math.PI/8;
    return p(0)+Array.from({length:8},(_,i)=>' Q '+p((i*2+1)*t,r/Math.cos(t))+' '+p((i*2+2)*t)).join('');
  }
  fill('RADIAL 615,409 636 1 #ffd69e #71a3a1 #23536b #071833','0,0 L 1000,0 L 1000,700 L 0,700');
  for (let i=0; i<82; i++) {
    const x = 18+(i*601)%955, y = 16+(i*173)%264;
    pen('#fff4d6 '+(1+i%3*.55)+' '+(.4+i%5*.12),x+','+y+' L '+(x+.2)+','+y);
    if (i%11===1) {
      pen('#ffefcf 1 .8',point(x-5,y)+' L '+point(x+5,y));
      pen('#ffefcf 1 .8',point(x,y-7)+' L '+point(x,y+7));
    }
  }
  for (const r of [158,168,222]) pen('#ffe2aa 1 .36',circle(616,243,r));
  fill('#ffd592 .88\nBLUR 6',circle(220,127,10));
  fill('#fff8db','220,117 L 222,125 L 357,65 L 223,128 L 220,137 L 218,129 L 212,127 L 218,125');
  fill('#ffe4ab .32\nBLUR 35',circle(616,243,161));
  add('月');
  fill('RADIAL 574,149 265 1 #fff9d4 #ffe5a9 #ffbb72',circle(616,243,143));
  mark('ERASE 3','410,238 L 528,238');
  add('霞纹','月','multiply');
  fill('#df895e .42','409,163 Q 528,211 814,184 Q 528,232 409,163');
  fill('#d66355 .42','371,245 Q 639,331 842,203 L 860,450 L 325,460');
  fill('#de7752 .32','341,280 Q 623,356 865,241 L 829,412 L 451,405');
  add('月光','月','screen');
  pen('#ffd8a5 18 .6\nBLUR 9','389,208 Q 596,268 793,180');
  pen('#ffedae 2 .75','399,219 Q 596,274 788,193');
  add('山');
  for (const [x,y,r] of [[663,211,14],[706,189,10],[657,182,8],[621,218,8],[686,202,6]]) {
    fill('#293948',point(x-r,y-r*.35)+' Q '+point(x,y-r*.22)+' '+point(x,y+r*.11)+
      ' Q '+point(x+r*.28,y-r*.45)+' '+point(x+r,y-r*.5)+' Q '+point(x+r*.45,y-r*.32)+' '+
      point(x,y+r*.32)+' Q '+point(x-r*.55,y-r*.23)+' '+point(x-r,y-r*.35));
  }
  fill('LINEAR 0,237 0,432 1 #4f687c #b78f83 #f0b67c',
    '0,298 L 87,304 L 179,248 L 284,308 L 341,291 L 420,326 L 517,282 L 596,340 L 655,326 L 701,346 L 863,232 L 980,281 L 1000,267 L 1000,458 L 0,458');
  fill('#ffe1a4 .45','410,332 L 517,282 L 477,316 L 482,309 L 461,325 L 453,318');
  fill('#f6ce9a .48','700,347 L 863,232 L 811,290 L 811,278 L 772,315 L 781,300');
  fill('LINEAR 0,275 0,435 1 #1d465f #57818c #a5aca2',
    '0,301 L 206,264 L 316,351 L 339,344 L 486,398 L 575,373 L 690,416 L 745,380 L 769,383 L 900,304 L 1000,298 L 1000,452 L 0,452');
  fill('LINEAR 0,225 0,433 1 #0b2540 #28566b','0,195 L 121,274 L 162,283 L 257,343 L 298,378 L 464,421 L 589,432 L 0,438');
  fill('LINEAR 0,259 0,433 1 #0b2540 #214f60','1000,262 L 891,354 L 865,355 L 789,400 L 676,433 L 1000,439');
  for (let i=0;i<26;i++) {
    const x = 13+i*10, y = 204+x*.57, h = 13+((i*29)%41)*(1-i/30);
    fill('#102e46',point(x,y-h)+' L '+point(x-h*.18,y-h*.36)+' L '+point(x-h*.09,y-h*.39)+
      ' L '+point(x-h*.27,y+4)+' L '+point(x+h*.27,y+4)+' L '+point(x+h*.09,y-h*.39)+' L '+point(x+h*.19,y-h*.34));
  }
  add('江面');
  fill('RADIAL 621,427 510 1 #eba96f #629799 #216075 #0e314d #071832','0,432 L 1000,432 L 1000,700 L 0,700');
  fill('#0b2946 .6','0,432 L 535,432 L 242,463 L 121,517 L 0,547');
  fill('#0b2946 .6','1000,432 L 716,432 L 893,473 L 1000,537');
  add('波光','江面','screen');
  pen('#ffa755 91 .45\nBLUR 29','614,402 L 624,567');
  for (let i=0;i<94;i++) {
    const y = 432+i*2.68, x = 617+Math.sin(i*i)*(.55*i+17), w = 8+(i*19)%48;
    pen('#ffcb79 '+(1.2+i%3*.74)+' '+(.9-i*.008).toFixed(2),point(x-w,y)+' L '+point(x+w,y));
    const a = 23+(i*511)%880;
    pen('#88c6bf 1.5 .25',point(a,y+1)+' L '+point(a+12+i%43,y+1));
  }
  add('舟');
  fill('#0a253d .55','301,558 L 473,558 L 399,651 L 399,603 L 378,641');
  pen('#061730 4','391,311 L 391,553');
  fill('#ef6e42','391,311 Q 365,307 335,328 Q 370,321 391,328');
  fill('#061730','253,520 Q 373,558 515,521 L 466,559 L 299,559');
  pen('#f4ad70 2.4','256,521 Q 373,558 513,521');
  pen('#ffc476 2 .76','312,563 L 499,563');
  for (let i=0;i<24;i++) {
    const x = 312+(i*59)%127, y = 567+i*3;
    pen('#ff9c54 2 '+(.5-i*.016).toFixed(2),point(x,y)+' L '+point(x+18+i%11,y));
  }
  add('帆');
  fill('LINEAR 289,499 385,322 1 #f18c4f #ffd990 #fff6c5','384,322 Q 286,400 282,511 Q 347,508 386,533');
  fill('LINEAR 405,511 470,420 1 #ffb15c #ffde8b #ffe9ac','400,368 Q 457,423 483,514 Q 433,511 400,532');
  add('帆影','帆','multiply');
  fill('#b7504a .7','365,325 Q 305,440 328,546 L 208,538 L 267,342');
  fill('#c75148 .7','399,355 Q 432,449 426,543 L 399,542');
  for (let i=0;i<5;i++) {
    const y = 345+i*33;
    pen('#e86b41 2 .58',point(270,y)+' Q '+point(385,y-6)+' '+point(500,y+38));
  }
  add('帆光','帆','screen');
  pen('#ffcc79 19 .7\nBLUR 6','404,295 Q 343,404 364,560');
  pen('#fff3ae 3 .85','387,293 L 381,555');
  return ops;
}

// Compare the decoded server image against the current local preview. SVG
// and Canvas may round individual premultiplied colour channels differently.
async function proof(ops) {
  const text = ops.join('\n\n'), live = '#live-preview';
  await page.fill('[name=dsl]',text);
  await page.waitForFunction(n=>document.querySelector('#preview-status').textContent.includes(' · '+n+' 笔'),ops.length);
  const local = await hash(live);
  const url = await page.locator(live).evaluate(c=>c.toDataURL().split(',')[1]);
  await preview(text);
  const svg = await hash(image);
  const delta = await page.evaluate(async ({url,image})=>{
    const ref = await createImageBitmap(new Blob([Uint8Array.fromBase64(url)],{type:'image/png'}));
    const c = document.createElement('canvas');
    c.width = ref.width;
    c.height = ref.height;
    const ctx = c.getContext('2d',{willReadFrequently:false});
    function read(img) {
      ctx.drawImage(img,0,0);
      return ctx.getImageData(0,0,c.width,c.height).data;
    }
    const a = read(ref), b = read(document.querySelector(image));
    let max = 0, total = 0, over2 = 0;
    for (let i=0;i<a.length;i+=4) {
      const d = Math.max(Math.abs(a[i]-b[i]),Math.abs(a[i+1]-b[i+1]),Math.abs(a[i+2]-b[i+2]));
      max = Math.max(max,d);
      total += d;
      if (d>2) over2++;
    }
    return {max,mean:total/(c.width*c.height),over2};
  },{url,image});
  record('本地预览与服务器试画逐像素对照',{operations:ops.length,local,svg,delta});
  assert.ok(delta.mean<.3 && delta.max<=4);
  return {local,svg};
}
async function handoff(author,expected,finish=false) {
  await pass(author,finish);
  await click('#turn-end');
  await page.waitForSelector('#turn-compare:not(:disabled)');
  assert.equal(await hash('#turn-canvas'),expected);
  await click('#turn-enter');
  if (!finish) await loaded();
}

// Compare pointer selection against the actual clipped pixels. Rendering on
// white with black ink makes even a barely covered edge observable.
async function checkSelection() {
  const result = await page.evaluate(async()=>{
    const {paintScene} = await import('/assets/paint.js');
    const {appendTurn,paintLayers} = await import('/assets/scene.js');
    const {makeHitTest} = await import('/assets/inspector.js');
    const layer=(layer,op='new',value)=>({kind:'layer',layer,op,value});
    const pen=(x,y,blur=0)=>({kind:'freehand',layer:'A',color:'#ffffff',points:[[x,y],[x+46,y+14]],width:17,blur});
    const cut=(x,y)=>({kind:'freehand',layer:'A',erase:true,points:[[x,y]],width:14});
    const cases=[[pen(20,40),cut(52,51)],[pen(20,40,8),cut(52,51)],
      [pen(15,64,3),cut(39,67),{kind:'edit',targets:[2],patch:{dx:16}}],
      Array.from({length:10},(_,i)=>[pen(i*5+7,13+i*9,i%3),cut(i*5+28,17+i*9)]).flat(),
      [pen(107,40,4),cut(128,47)],
      [{...pen(12,37),points:[[12,37],[531,363]]},cut(122,107),cut(265,187),cut(390,274)],
      ...[.5,.2,.7].map(alpha=>[layer('A','opacity',alpha),
        {...pen(15,372),width:11,points:[[15,372],[538,25]]},cut(256,211)])];
    const result={points:0,missed:0,extra:0};
    for (const [i,strokes] of cases.entries()) {
      const width=i>=5 ? 550 : i===4 ? 256 : 128, height=i>=5 ? 420 : 128;
      const ctx=Object.assign(document.createElement('canvas'),{width,height}).getContext('2d',{willReadFrequently:true});
      const history=appendTurn([],[layer('A'),...strokes,layer('C'),layer('C','clip','A'),
        {kind:'vector',layer:'C',color:'#000000',width:1,noStroke:true,
          fill:{type:'solid',colors:['#000000'],opacity:1,coords:[]},
          commands:[['M',0,0],['L',width,0],['L',width,height],['L',0,height]]}],'human');
      const hit=makeHitTest(paintLayers(history),ctx);
      paintScene(ctx,history);
      const data=ctx.getImageData(0,0,width,height).data;
      const stride=i>=5 ? 1 : 3;
      for (let j=0;j<width*height;j+=stride) {
        const selected=!!hit([j%width+.5,Math.floor(j/width)+.5],'human','C');
        if (selected !== (data[4*j]<255)) result[selected?'extra':'missed']++;
        result.points++;
      }
    }
    return result;
  });
  record('斜线、柔边、移动擦痕、多组蒙版及采样分界的命中与可见像素对照',result);
  assert.equal(result.missed+result.extra,0);
}

await verify(async()=>{
  await probes();
  await checkSelection();
  await page.goto(app.url);
  for (const role of ['human','xiaolong']) {
    await click('#watch-'+role);
    await page.waitForSelector('#watch-'+role+'[aria-pressed=true]');
  }
  await page.fill('[name=title]','月下归帆 · 模拟画作');
  await page.selectOption('[name=first_turn]','xiaolong');
  await page.selectOption('[name=size]','classic');
  await click('form .primary');
  await loaded();
  const base = page.url().replace(/\/turn$/,'');
  const ops = nightSail();
  const first = await proof(ops);
  await capture('01-preview');
  await handoff('xiaolong',first.local);
  assert.equal(await hash(draw),first.local);
  assert.equal((await pixels(null,[],await png('#draw-export','02-sail'))).hash,first.local);
  await click('.palette summary');
  await page.fill('#custom-color','#fff3c6');
  await page.fill('[name=width]','2');
  await line(220,127,298,92);
  const middle = await hash(draw);
  assert.notEqual(middle,first.local);
  await handoff('human',middle);
  const edits = ['LAYER VISIBLE 月 off','LAYER VISIBLE 月 on','LAYER OPACITY 月 0.65','LAYER OPACITY 月 1',
    'LAYER CLIP 帆光 NONE','LAYER CLIP 帆光 帆','LAYER BLEND 帆光 normal','LAYER BLEND 帆光 screen',
    'ON 帆光\nPEN #ffcf84 6 .88\nM 398,334\nQ 453,435 484,539'];
  const final = await proof(edits);
  assert.notEqual(final.local,middle);
  await handoff('xiaolong',final.local,true);
  assert.equal(await hash(image),final.svg);
  await page.goto(base+'/replay?stroke='+ops.length);
  assert.equal(await hash(image),first.svg);
  const count = ops.length+1+edits.length;
  await page.goto(base+'/animate?stroke='+count);
  await loaded();
  await page.waitForFunction(n=>document.querySelector('#replay-status').textContent.includes(n+' / '+n),count);
  assert.equal(await hash(replay),final.local);
  const exported = await png('#replay-export','03-moonlight');
  assert.equal((await pixels(null,[],exported)).hash,final.local);
  await capture('04-replay');
  const steps = [];
  for (let n=ops.length; n<=count; n++) {
    await page.fill('#replay-progress',String(n));
    steps.push(await hash(replay));
  }
  assert.equal(steps[0],first.local);
  for (let i=1; i<steps.length-1; i++) {
    if (i%2) assert.equal(steps[i],middle);
    else assert.notEqual(steps[i],middle);
  }
  assert.equal(steps.at(-1),final.local);
  record('三次交棒、隐藏和恢复、解除和重新剪贴、切换混合、顶层加笔、正式回放与两次 PNG',{count,steps});
});
