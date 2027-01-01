import test from 'node:test';
import assert from 'node:assert/strict';
import { buildTimeline } from '../src/assets/animate.js';
import { encodeMovie, moviePlan, movieSize } from '../src/assets/movie.js';

const pen = {kind:'freehand',author:'human',width:4,color:'#dc2626',turn_no:1,
  start_ms:20,points:[[0,0,0],[20,20,120],[60,60,5120]]};
const dot = {...pen,color:'#168050',start_ms:11140,points:[[40,32,0]]};
const vector = {kind:'vector',author:'xiaolong',turn_no:2,color:'#5234ca',width:4,
  commands:[['M',20,20],['Q',100,100,120,10]]};

test('视频计时可保留同轮的笔内和笔间停顿，交棒用原回放节奏，快慢设置互不影响',()=>{
  const strokes = [pen,dot,vector];
  const ordinary = buildTimeline(strokes);
  const kept = buildTimeline(strokes,{skipPauses:false});
  assert.deepEqual(ordinary[0].times,[0,120,720]);
  assert.deepEqual(kept[0].times,[0,120,5120]);
  assert.equal(ordinary[1].start-ordinary[0].end,600);
  assert.equal(kept[1].start-kept[0].end,6000);
  for (const items of [ordinary,kept]) assert.equal(items[2].start-items[1].end,450);
  assert.deepEqual(ordinary[2].distances,kept[2].distances);
  const a = moviePlan(ordinary,.5), b = moviePlan(ordinary,2), c = moviePlan(kept,2);
  assert.ok(a.total>b.total && c.total>b.total);
  assert.equal(a.steps[0].end-a.steps[0].start,4*(b.steps[0].end-b.steps[0].start));
  assert.deepEqual(buildTimeline(strokes),ordinary);
});

test('白纸和尾帧保持固定时长，极短的逐笔操作和旧记录各占独立帧',()=>{
  const old = {...pen,start_ms:undefined,points:[[12,15],[23,24]]};
  const steps = [old,dot,{kind:'delete',target:2},{kind:'restore',target:3},vector];
  const plan = moviePlan(buildTimeline(steps),64);
  assert.equal(plan.steps[0].start,12);
  assert.equal(plan.total-plan.steps.at(-1).end,30);
  assert.equal(plan.duration,plan.total*40);
  assert.deepEqual(plan.steps.map(s=>s.end),[13,14,15,16,17]);
  assert.equal(moviePlan([],1).duration,1680);
  for (const speed of [0,-1,NaN,Infinity]) assert.throws(()=>moviePlan([],speed),RangeError);
});

test('保留常用纸张尺寸，大纸按比例缩小，视频边长为偶数',()=>{
  for (const [width,height] of [[1000,700],[1600,1120],[1120,1600],[1400,1400]])
    assert.deepEqual(movieSize({width,height}),{width,height});
  for (const [w,h] of [[4096,2900],[3361,3551],[4095,129],[131,4096],[247,331]]) {
    const {width,height} = movieSize({width:w,height:h});
    assert.ok(width>0 && height>0 && width<=w && height<=h);
    assert.ok(width<=1920 && height<=1920 && width*height<=2073600);
    assert.equal(width%2+height%2,0);
    assert.ok(Math.abs(width/w - height/h) < 2/Math.min(w,h));
  }
});

test('超长未压缩时间在创建画纸和编码器前提示，速度提高后可缩短',async()=>{
  const timeline = buildTimeline([pen,{...dot,start_ms:3600000}],{skipPauses:false});
  const plan = moviePlan(timeline,1);
  await assert.rejects(encodeMovie({},timeline,plan,new AbortController().signal),/30 分钟/);
  assert.ok(moviePlan(timeline,4).duration < 30*60*1000);
  const crowded = moviePlan(Array(45000).fill({start:0,end:0,duration:1}),64);
  await assert.rejects(encodeMovie({},[],crowded,new AbortController().signal),/每笔至少/);
});

// Test encoder lifecycle independently of platform codec support. The browser
// check downloads and decodes a real VP8 stream, including intermediate edits.
function fixture(t,mode) {
  const old = ['VideoEncoder','VideoFrame','document'].map(key=>[key,globalThis[key]]);
  t.after(()=>{
    for (const [key,value] of old) {
      if (value === undefined) delete globalThis[key];
      else globalThis[key] = value;
    }
  });
  const canvases = [], frames = [], queued = [];
  const state = {frames,canvases,peak:0,closed:0};
  globalThis.document = {createElement(tag) {
    assert.equal(tag,'canvas');
    const ctx = {
      fillRect(){ this.marks = []; },
      drawImage(canvas){ this.marks = canvas.getContext().marks.slice(); },
      beginPath(){}, arc(){}, fill(){ this.marks.push(this.fillStyle); }
    };
    const canvas = {getContext:()=>ctx};
    canvases.push(canvas);
    return canvas;
  }};
  globalThis.VideoFrame = class {
    constructor(canvas,options) {
      this.marks = canvas.getContext().marks.slice();
      this.time = options.timestamp;
      frames.push(this);
    }
    close() { this.closed = true; }
  };
  globalThis.VideoEncoder = class {
    static async isConfigSupported() { return {supported:mode!=='unsupported'}; }
    constructor({output}) { this.output = output; }
    configure(config) { assert.equal(config.codec,'vp8'); }
    encode(frame,{keyFrame}) {
      queued.push({byteLength:1,type:keyFrame?'key':'delta',timestamp:frame.time,copyTo(){}});
      state.peak = Math.max(state.peak,queued.length);
    }
    async flush() {
      for (const chunk of queued.splice(0)) {
        if (mode==='missing' && chunk.timestamp===0) continue;
        if (mode==='oversize') chunk.byteLength = 128*1024*1024;
        this.output(chunk);
      }
    }
    close() { state.closed++; this.state = 'closed'; }
  };
  return state;
}

const replay = {width:320,height:200,strokes:[dot,{...dot,color:'#bbaaff',start_ms:11200}]};
const timed = buildTimeline(replay.strokes);
const plan = moviePlan(timed,64);

test('独立缓存从白纸开始，每一笔都被送入编码器，时间戳递增并释放所有帧',async t=>{
  const state = fixture(t);
  const file = await encodeMovie(replay,timed,plan,new AbortController().signal,()=>{});
  assert.equal(file.type,'video/webm');
  assert.deepEqual([...new Uint8Array(await file.slice(0,4).arrayBuffer())],[26,69,223,163]);
  assert.equal(state.frames.length,plan.total);
  assert.equal(state.frames[11].marks.length,0);
  assert.deepEqual(state.frames[13].marks,[dot.color]);
  assert.deepEqual(state.frames.at(-1).marks,[dot.color,'#bbaaff']);
  assert.ok(state.frames.every((f,i)=>f.closed && f.time===i*40000));
  assert.ok(state.peak<=8);
  assert.equal(state.closed,1);
  assert.equal(state.canvases.length,2);
  assert.ok(state.canvases.every(c=>c.width===0));
});

test('取消、缺帧、超大文件与不支持编码时都不交付残缺文件',async t=>{
  for (const [mode,pattern] of [['cancel',/abort/i],['missing',/顺序/],['oversize',/128 MiB/],['unsupported',/浏览器/]]) {
    await t.test(mode,async t=>{
      const state = fixture(t,mode), ac = new AbortController();
      await assert.rejects(encodeMovie({...replay,width:2555},timed,plan,ac.signal,()=>{
        if (mode==='cancel') ac.abort();
      }),pattern);
      assert.equal(state.closed,mode==='unsupported'?0:1);
      assert.ok(state.frames.every(f=>f.closed) && state.canvases.every(c=>c.width===0));
      assert.ok(state.frames.length <= 8);
    });
  }
});

test('无轮廓手绘按实际手绘时长渐入，跳过长停顿只压缩长间隔',()=>{
  const filled = {...pen,noStroke:true,fill:{type:'solid',opacity:.6,colors:['#dc2626'],coords:[]}};
  assert.equal(buildTimeline([filled],{skipPauses:false})[0].duration,5120);
  assert.equal(buildTimeline([filled])[0].duration,720);
  assert.equal(buildTimeline([{...filled,points:dot.points}])[0].duration,320);
});
