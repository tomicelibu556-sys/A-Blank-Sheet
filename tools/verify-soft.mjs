// Synthetic marks only. browser-session uses an in-memory store, an
// OS-assigned loopback port and an isolated headless browser profile.
import assert from 'node:assert/strict';
import { appendTurn } from '../src/assets/scene.js';
import { renderCanvasSvg, renderDraftSvg } from '../src/svg.mjs';
import { app, page, verify, record, capture } from './browser-session.mjs';

const sheet = {width:320,height:200};
const soft = {x:160.5,y:100.5,radius:60,blur:10};
const line = {kind:'vector',color:'#000000',width:16,commands:[['M',14,100],['L',304,100]],soft};
const gradient = {...line,color:'#132b78',opacity:.6,blur:3,
  fill:{type:'linear',coords:[50,48,280,154],colors:['#ffa500','#9f1250','#1269bb'],opacity:.55},
  commands:[['M',30,151],['Q',145,8,285,120],['L',199,180]],
  soft:{x:162.75,y:84.5,radius:55.5,blur:9.25}};
const box = (color,opacity) => ({...line,soft:undefined,noStroke:true,
  fill:{type:'solid',coords:[],colors:[color],opacity},
  commands:[['M',0,0],['L',320,0],['L',320,200],['L',0,200]]});
const dot = (x,y,width) => ({kind:'freehand',color:'#224488',width,points:[[x,y]]});
const cut = (x,y,width) => ({...dot(x,y,width),erase:true});
const layer = (layer,op='new',value) => ({kind:'layer',layer,op,value});
const scene = (...ops)=>appendTurn([],ops,'human');
const neighbor = {...line,soft:undefined,color:'#ff0000',width:4,commands:[['M',85,140],['L',234,140]]};
const edge = {...line,clip:{x:80,y:34,width:160,height:128},commands:[['M',0,66],['L',160,66]],
  soft:{...soft,x:-7,y:66}};
const thin = {...line,width:3};
// Force the reverse-run path without changing any pixels near the target.
const runs = scene(thin,cut(155,100,12),...Array.from({length:10},(_,i)=>
  [dot(12+i*29,16,10),cut(12+i*29,16,4)]).flat());
const source = scene(layer('源'),layer('源','opacity',.65),{...line,layer:'源'},
  {...cut(148,100,14),layer:'源'},{kind:'edit',targets:[3],patch:{dx:10}});
const clipped = appendTurn(source,[layer('白'),{...box('#ffffff',1),layer:'白'},
  layer('墨'),layer('墨','clip','源'),{...box('#000000',1),layer:'墨'}],'human');
const far = {...line,color:'#1f3266',width:12,opacity:.55,cap:'butt',
  fill:{type:'solid',coords:[],colors:['#3321af'],opacity:1},
  commands:[['M',0,176],['Q',224,104,96,57],['L',0,0]],
  soft:{x:0,y:175.66574444063008,radius:36.5,blur:2.5}};
const cases = {
  '邻笔与过渡':scene(neighbor,line),
  '半透明平涂':scene({...box('#743989',.52),soft:{...soft,blur:4}}),
  '全笔柔边与渐变':scene(gradient),
  '扩纸前的边缘':scene(edge),
  '柔化圈外远端曲线':scene(far),
  '无轮廓远端曲线':scene({...far,noStroke:true}),
  '多组擦痕':runs,
  '图层剪贴':clipped,
  '墨点与方头':scene({...dot(82,100,55),soft:{...soft,x:91,radius:50}},
    {...dot(194,105,65),cap:'square',opacity:.6,soft:{...soft,x:218,radius:42}}),
  '最小半径和强度':scene({...line,soft:{...soft,y:92,radius:1,blur:.25}}),
  '最大半径和强度':scene({...line,soft:{...soft,radius:1024,blur:48}}),
};

await verify(async()=>{
  const url = app.url+'/verify-soft';
  // Load actual SVG documents with the same image policy as the studio.
  // This also checks that feImage resolves its local fragment in an <img>.
  const docs = Object.values(cases).map(strokes=>renderCanvasSvg({sheet,strokes}));
  docs.push(renderDraftSvg({sheet,strokes:source}));
  await page.route(url+'/*.svg',route=>route.fulfill({contentType:'image/svg+xml',
    headers:{'Content-Security-Policy':"default-src 'none'; img-src 'self'; style-src 'unsafe-inline'"},
    body:docs[Number(route.request().url().match(/(\d+)\.svg$/)[1])]}));
  await page.route(url,route=>route.fulfill({contentType:'text/html',body:
    '<meta charset="utf-8"><style>body{background:#eee;display:grid;grid-template-columns:repeat(3,320px);gap:16px;margin:32px}img{display:block;margin-top:8px}</style>'}));
  await page.setViewportSize({width:1056,height:800});
  await page.goto(url);
  const report = await page.evaluate(async ({sheet,cases,line,neighbor,source,reference})=>{
    const {paintScene,layerCovers,newPaper} = await import('/assets/paint.js');
    const {paintLayers} = await import('/assets/scene.js');
    const {width,height} = sheet;
    // Use the same raster backend for the scene and its temporary papers.
    const ctx = newPaper(sheet).getContext('2d',{willReadFrequently:false});
    const data = ()=>ctx.getImageData(0,0,width,height).data;
    const paint = strokes=>{ paintScene(ctx,strokes); return data(); };
    const svg = async (n,title)=>{
      const img = new Image();
      img.src = '/verify-soft/'+n+'.svg';
      await img.decode();
      if (title) {
        const card = document.createElement('div');
        card.append(title,img);
        document.body.append(card);
      }
      ctx.clearRect(0,0,width,height);
      ctx.drawImage(img,0,0);
      return data();
    };
    const delta = {}, canvas = {};
    const first = paint(cases['扩纸前的边缘']);
    for (const [i,[title,strokes]] of Object.entries(cases).entries()) {
      const a = canvas[title] = paint(strokes), b = await svg(i,title);
      let max = 0;
      for (let j=0;j<a.length;j++) max = Math.max(max,Math.abs(a[j]-b[j]));
      delta[title] = max;
    }
    const last = paint(cases['扩纸前的边缘']);
    const repeat = first.every((v,i)=>v===last[i]);
    const {x:cx,y:cy,radius,blur} = line.soft;
    const local = canvas['邻笔与过渡'], sharp = paint([neighbor,{...line,soft:undefined}]);
    const blurred = paint([neighbor,{...line,soft:undefined,blur}]);
    const direct = paint(reference), sourceLayer = paintLayers(source).at(-1);
    const alpha = await svg(Object.keys(cases).length);
    const errors = {outside:0,weight:0,flat:0,reverse:0,mask:0,missed:0};
    for (let y=0;y<height;y++) for (let x=0;x<width;x++) {
      const i = (y*width+x)*4, r = Math.hypot(x+.5-cx,y+.5-cy)/radius;
      const weight = Math.max(0,Math.min(1,(1-r)/.35));
      for (let c=i;c<i+3;c++) {
        if (r>=1) errors.outside = Math.max(errors.outside,Math.abs(local[c]-sharp[c]));
        const expected = sharp[c]*(1-weight)+blurred[c]*weight;
        errors.weight = Math.max(errors.weight,Math.abs(local[c]-expected));
        const flat = canvas['半透明平涂'];
        if (r<=1) errors.flat = Math.max(errors.flat,Math.abs(flat[c]-flat[c%4]));
        if (y>=40) errors.reverse = Math.max(errors.reverse,Math.abs(direct[c]-canvas['多组擦痕'][c]));
      }
      const coverage = 255-canvas['图层剪贴'][i];
      errors.mask = Math.max(errors.mask,Math.abs(coverage-alpha[i+3]));
      if (layerCovers(sourceLayer,x+.5,y+.5,sheet) !== (coverage>0)) errors.missed++;
    }
    const pixel = (name,x,y)=>canvas[name][(y*width+x)*4];
    return {delta,errors,repeat,center:pixel('邻笔与过渡',160,100),halo:pixel('多组擦痕',186,116),
      oldEdge:[79,80,225].map(x=>pixel('扩纸前的边缘',x,100)),
      carriedHole:[148,158].map(x=>pixel('图层剪贴',x,100))};
  },{sheet,cases,line,neighbor,source,reference:scene(thin,cut(155,100,12))});
  record('局部柔化逐像素核对',report);
  await capture('01-soft');
  const {errors,center,oldEdge,halo,carriedHole} = report;
  assert.equal(report.repeat,true);
  assert.ok(Math.max(...Object.values(report.delta))<=4);
  assert.equal(errors.outside,0);
  assert.ok(errors.weight<=2 && errors.flat<=2);
  assert.equal(errors.reverse,0);
  assert.ok(errors.mask<=2);
  assert.equal(errors.missed,0);
  assert.ok(center>50 && center<200 && halo<255);
  assert.ok(oldEdge[0]===255 && oldEdge[1]>50 && oldEdge[1]<255 && oldEdge[2]===0);
  assert.ok(carriedHole[0]<255 && carriedHole[1]===255);
});
