// Browser pixel checks using synthetic turns and an isolated in-memory store.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { openStore } from '../src/store.mjs';
import { makeTurnFrames } from '../src/assets/turn-frames.js';
import { app, page, verify, record, capture } from './browser-session.mjs';

const heart = {kind:'vector', color:'#dc2626', width:3.5, opacity:.8,
  commands:[['M',100,135],['Q',20,15,100,60],['Q',180,15,100,135]]};
const wash = {type:'linear', colors:['#441133','#aaffee'], opacity:.4, coords:[50,55,200,220]};
const line = {kind:'vector',color:'#333377',width:5,commands:[['M',50,100],['L',150,100]]};
const cut = {kind:'vector', width:6, erase:true, commands:[['M',70,50],['L',70,115]]};
const layer = (layer, op='new', value) => ({kind:'layer',layer,op,value});
const edit = (target, patch) => ({kind:'edit',targets:[target],patch});
let start = 0;
function pen(props = {}, points = [[50,100,0],[75,100,10],[150,100,130]]) {
  start += 200;
  return {kind:'freehand',color:'#1111ff',width:5,start_ms:start,points,...props};
}
const rub = props => pen({erase:true,width:6,...props},[[70,50,0],[70,115,100]]);

function samples() {
  const store = openStore({ filePath:':memory:' });
  try {
    let sheet = store.createSheet({first_turn:'xiaolong',width:280,height:250});
    const operation = () => ({sheet_id:sheet.id,op_id:randomUUID(),expected_revision:sheet.revision,
      author:sheet.current_turn});
    const save = (...strokes) => {
      sheet = store.applyOperation({...operation(),action:'commitTurn',strokes});
    };
    const frame = () => ({ ...store.getFrame(sheet.id), first:store.lastTurn(sheet.id).first_seq });
    save(layer('月'),{...heart,layer:'月',fill:wash},line,cut,
      layer('云'),{...cut,layer:'云'},layer('云','visible',false));
    save(layer('月'),pen({layer:'月'}),pen(),rub());
    sheet = store.expandSheet({...operation(),left:30,top:40,right:90,bottom:10});
    save(layer('月','rename','霞'),layer('霞','order',-1),layer('霞','opacity',.6),
      edit(2,{dx:10,dy:20}),edit(2,{layer:'云'}),layer('云','visible',true),
      {kind:'restore',target:6},{kind:'delete',target:3},{kind:'restore',target:19},
      {kind:'copy',targets:[2],patch:{layer:'霞',dx:10}},layer('霞','opacity',0),
      edit(21,{color:'#aabbcc'}),edit(21,{color:'#998877'}),layer('霞','opacity',1),
      {kind:'restore',target:4},{...line,layer:'云'},cut,line,heart,
      {...heart,fill:wash,noStroke:true},{...heart,fill:wash,blur:3,opacity:.65});
    const vector = frame();
    const triangle = [[70,70,0],[110,55,70],[150,100,130]];
    save(layer('光'),pen({layer:'光',fill:wash,noStroke:true},triangle),
      pen({layer:'光',fill:wash,blur:3,opacity:.65},triangle),pen({layer:'光',fill:wash,opacity:0},triangle),
      layer('光','opacity',.5),pen({layer:'光',blur:2}),rub({layer:'光'}),
      layer('光','visible',false),edit(34,{dx:45}),layer('光','visible',true),
      layer('光','order',-2),edit(35,{layer:'base'}),edit(36,{layer:'base'}),
      layer('光','visible',false),pen({layer:'光'}),layer('光','visible',true),
      pen({fill:wash,opacity:0},[[225,170,0]]),pen({fill:wash,noStroke:true},[[225,170,0]]),pen(),rub(),
      ...Array.from({length:20},(_,i) => i%2 ? rub() : pen({},[[10+3*i,70,0],[120+3*i,80,100]])));
    const freehand = frame();
    // Exercise the transition to reverse mask compositing, with and without
    // a transparent stroke immediately after the eighth erasure.
    const masks = [];
    for (const opacity of [.53,0]) {
      sheet = store.createSheet({first_turn:'xiaolong',width:128,height:128});
      const tinted = i => ({kind:'vector',color:i%2?'#151590':'#ef5033',width:11.5,opacity:.53,
        commands:[['M',10,50+2*i],['Q',64,87+i,100,50+i]]});
      const erase = i => ({...cut,commands:[['M',23+4*i,20],['L',24+4*i,95]]});
      save(...Array.from({length:8},(_,i)=>[tinted(i),erase(i)]).flat(),
        {...tinted(8),opacity},erase(9),edit(17,{opacity:1}),tinted(4));
      masks.push(['半透明笔迹与第九组擦除 · '+opacity,frame()]);
    }
    sheet = store.createSheet({first_turn:'xiaolong',width:400,height:300});
    save(heart);
    return [['跨轮改笔、扩纸与图层',vector],['手绘、透明度与交错擦除',freehand],...masks,['同一笔两段 Q',frame()]];
  } finally { store.close(); }
}

await verify(async () => {
  // This page only holds the visual test strip. Both rendering modules load
  // from the real static asset routes of the temporary local server.
  await page.setViewportSize({width:1440,height:560});
  const url = app.url + '/verify-frames';
  await page.route(url, route => route.fulfill({contentType:'text/html; charset=utf-8',body:`
    <style>
      body { background:#f6f3ed; color:#483e37; font:18px system-ui; padding:6vh 4vw }
      main { display:flex; gap:16px } figure { flex:1; margin:0; text-align:center }
      canvas { width:100%; display:block; border-radius:8px; margin:1em 0 }
    </style>
    <h1>同一笔，两道弯</h1><p>模拟画纸 · 两段二次曲线的落笔过程</p><main></main>`}));
  await page.goto(url);
  for (const [label,{strokes,first,sheet}] of samples()) {
    const {width,height} = sheet;
    const data = JSON.parse(JSON.stringify(makeTurnFrames(strokes,first,sheet)));
    const result = await page.evaluate(async ({strokes,first,width,height,data}) => {
      const {createTurnFrames} = await import('/assets/turn-frames.js');
      const {paintScene} = await import('/assets/paint.js');
      const create = () => Object.assign(document.createElement('canvas'),{width,height});
      const actual = create(), expected = create();
      const player = createTurnFrames(data,actual);
      const pixels = canvas => canvas.getContext('2d').getImageData(0,0,width,height).data;
      const steps = Array.from({length:player.count+1},(_,i) => i);
      const diffs = [], phases = [];
      let frames = 0;
      for (const n of [...steps,0,player.count,1,0,player.count]) {
        paintScene(expected.getContext('2d'),strokes.slice(0,first-1+n));
        player.render(n);
        const a = pixels(actual), b = pixels(expected);
        let count = 0;
        for (let i=0; i<a.length; i++) if (a[i] !== b[i]) count++;
        if (count) diffs.push({step:n,channels:count});
        frames++;
        if (n < player.count)
          for (const f of [.25,.75,.5]) player.render(n,f);
      }
      if (player.count === 1) for (const fraction of [0,.25,.5,.75,1]) {
        player.render(0,fraction);
        const rgba = pixels(actual);
        let left = 0, right = 0;
        for (let i=0; i<rgba.length; i+=4) if (rgba[i+1] < 230) {
          const x = i/4 % width;
          if (x < 97) left++;
          if (x > 103) right++;
        }
        phases.push({fraction,left,right});
        const figure = document.createElement('figure');
        const tile = Object.assign(document.createElement('canvas'),{width:144,height:144});
        tile.getContext('2d').drawImage(actual,28,5,144,144,0,0,144,144);
        figure.append(tile, fraction*100+'%');
        document.querySelector('main').append(figure);
      }
      return {frames,diffs,phases};
    },{strokes,first,width,height,data});
    record(label,result);
    assert.deepEqual(result.diffs,[]);
    assert.equal(result.frames,strokes.length-first+7);
    if (strokes.length === 1) {
      const [blank,quarter,half,later,end] = result.phases;
      assert.equal(blank.left + blank.right + quarter.right + half.right,0);
      assert.ok(quarter.left > 0 && quarter.left < half.left);
      assert.ok(later.right > 0 && later.right < end.right);
      assert.equal(end.left,half.left);
    }
  }
  await capture('heart-phases');
});
