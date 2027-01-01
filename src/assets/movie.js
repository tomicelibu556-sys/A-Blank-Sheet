// Offline export of the committed replay, rendered on its own blank canvas.
import { buildTimeline, createReplayPainter } from './animate.js';
import { newPaper } from './paint.js';

const FPS = 25, MS = 1000/FPS;
const FIRST = 12, LAST = 30; // Hold blank for 480 ms and the final work for 1.2 s.
const MAX_FRAMES = 30*60*FPS, MAX_BYTES = 128*1024*1024;

export function movieSize({width, height}) {
  const scale = Math.min(1, 1920/Math.max(width,height), Math.sqrt(2073600/(width*height)));
  const even = side => 2*Math.floor(side*scale/2);
  return { width:even(width), height:even(height) };
}

// Reserve a separate frame even for a single dot or a fast delete/restore.
// Wall time, background tabs and encoder speed never drive the playhead.
export function moviePlan(timeline, speed) {
  if (!Number.isFinite(speed) || speed <= 0) throw new RangeError('无效的视频速度。');
  const frames = ms => Math.round(ms / (speed*MS));
  let total = FIRST, previous = 0;
  const steps = timeline.map(item => {
    const start = total + frames(item.start - previous);
    total = start + Math.max(1, frames(item.duration));
    previous = item.end;
    return { start, end:total };
  });
  total += LAST;
  return { total, duration:total * MS, steps };
}

class MovieError extends Error {}
const tooLarge = '视频超过 128 MiB，请提高速度后重试。';

// A single-track WebM. EBML IDs use their original width. Element lengths
// use four-byte VINTs (28 data bits), well above the file size limit.
function uint(n, width = n < 256 ? 1 : n < 65536 ? 2 : n < 16777216 ? 3 : 4) {
  const out = new Uint8Array(width);
  for (let i=width-1; i>=0; i--, n >>>= 8) out[i] = n;
  return out;
}

function element(id, ...parts) {
  const size = parts.reduce((n,p) => n + p.length, 0);
  const tag = uint(id), data = new Uint8Array(tag.length + 4 + size);
  let i = 0;
  for (const p of [tag,uint(0x10000000 + size),...parts]) {
    data.set(p,i);
    i += p.length;
  }
  return data;
}

// Canvas starts in sRGB. Carry the encoder's YUV matrix, range and transfer
// into the track, otherwise players may assume limited-range BT.601.
function colour(space = {}) {
  const code = name => ({bt709:1,bt470bg:5,smpte170m:6,'iec61966-2-1':13})[name] ?? 2;
  const range = space.fullRange == null ? 0 : space.fullRange ? 2 : 1;
  return element(0x55b0, element(0x55b1,uint(code(space.matrix))), element(0x55b9,uint(range)),
    element(0x55ba,uint(code(space.transfer))), element(0x55bb,uint(code(space.primaries))));
}

function webm({ width, height }, { total, duration }) {
  const text = s => new TextEncoder().encode(s);
  const header = element(0x1a45dfa3,
    element(0x4282,text('webm')), element(0x4287,uint(4)), element(0x4285,uint(2)));
  const time = new Uint8Array(8);
  new DataView(time.buffer).setFloat64(0,duration);
  const app = text('A Blank Sheet');
  const info = element(0x1549a966, element(0x2ad7b1,uint(1000000)), // 1 ms ticks
    element(0x4489,time), element(0x4d80,app), element(0x5741,app));
  const index = [], clusters = [];
  let blocks = [], base = 0, size = 0, payload = 0, received = 0, space;
  function flush() {
    if (!blocks.length) return;
    index.push({ base, size });
    const cluster = new Blob([element(0x1f43b675, element(0xe7,uint(base)), ...blocks)]);
    size += cluster.size;
    clusters.push(cluster);
    blocks = [];
  }
  function add(chunk,metadata) {
    space ??= metadata?.decoderConfig?.colorSpace;
    const ms = received*MS, key = chunk.type === 'key';
    if (chunk.timestamp !== ms*1000 || (!received && !key) || (!key && ms-base > 32767))
      throw new MovieError('浏览器未能按顺序编码全部画面，请重试。');
    if (key) {
      flush();
      base = ms;
    }
    payload += chunk.byteLength + 9;
    if (payload > MAX_BYTES) throw new MovieError(tooLarge);
    const data = new Uint8Array(chunk.byteLength);
    chunk.copyTo(data);
    // SimpleBlock: track 1, signed relative timestamp, flags, VP8 bitstream.
    blocks.push(element(0xa3,uint(0x81),uint(ms-base,2),uint(key ? 0x80 : 0),data));
    received++;
  }
  function finish() {
    if (received !== total) throw new MovieError('视频缺少部分画面，请重新生成。');
    flush();
    const tracks = element(0x1654ae6b, element(0xae,
      element(0xd7,uint(1)), element(0x73c5,uint(1)), element(0x83,uint(1)),
      element(0x86,text('V_VP8')), element(0x23e383,uint(MS*1000000)),
      element(0xe0,element(0xb0,uint(width)),element(0xba,uint(height)),colour(space ?? {}))));
    // Put the seek index before the clusters. Fixed-width positions keep
    // its size unchanged when we add its length to every segment offset.
    function cues(offset) {
      return element(0x1c53bb6b,...index.map(c => element(0xbb,
        element(0xb3,uint(c.base)), element(0xb7,element(0xf7,uint(1)),element(0xf1,uint(c.size+offset,4))))));
    }
    const offset = info.length + tracks.length + cues(0).length;
    if (size + offset + header.length + 8 > MAX_BYTES) throw new MovieError(tooLarge);
    return new Blob([header,uint(0x18538067),uint(0x10000000 + size + offset),
      info,tracks,cues(offset),...clusters], { type:'video/webm' });
  }
  return { add, finish };
}

const unsupported = '当前浏览器无法生成 WebM 视频。请用新版 Edge 或 Chrome 打开画册，或返回导出成品 PNG。';
function durationWarning(plan) {
  if (plan.total <= MAX_FRAMES) return '';
  if (plan.steps.length + FIRST + LAST > MAX_FRAMES)
    return '每笔至少保留一帧，这幅画的完整回放会超出 30 分钟的导出上限。';
  return '视频超过 30 分钟，请提高速度或跳过长停顿。';
}

export async function encodeMovie({ strokes, width, height }, timeline, plan, signal, progress) {
  const warning = durationWarning(plan);
  if (warning) throw new MovieError(warning);
  signal.throwIfAborted();
  const size = movieSize({width,height});
  const config = { ...size, codec:'vp8', framerate:FPS, latencyMode:'quality',
    bitrate:Math.max(1000000, size.width*size.height*3) };
  if (!globalThis.VideoFrame || !globalThis.VideoEncoder?.isConfigSupported ||
      !(await VideoEncoder.isConfigSupported(config)).supported) throw new MovieError(unsupported);
  signal.throwIfAborted();
  const file = webm(size, plan);
  let failure;
  const encoder = new VideoEncoder({
    output(chunk,metadata) {
      if (failure) return;
      try { file.add(chunk,metadata); } catch (e) { failure = e; }
    },
    error(e) { failure = e; }
  });
  function close() { if (encoder.state !== 'closed') encoder.close(); }
  signal.addEventListener('abort',close,{once:true});
  let paper, painter, output;
  try {
    encoder.configure(config);
    // Paint at the original resolution first so erasers, filters, clipping
    // and expanded sheets use exactly the same units as interactive replay.
    paper = newPaper({width,height});
    painter = createReplayPainter(paper, strokes);
    output = size.width === width && size.height === height ? paper : newPaper(size);
    const ctx = output.getContext('2d');
    const scale = Math.min(size.width/width, size.height/height);
    const w = width*scale, h = height*scale;
    if (output !== paper) {
      ctx.imageSmoothingQuality = 'high';
      ctx.fillStyle = '#fff';
      ctx.fillRect(0,0,size.width,size.height);
    }
    let completed = 0, last = -1, yieldAt = performance.now()+50;
    for (let i=0; i<plan.total; i++) {
      if (i === plan.steps[completed]?.end) completed++;
      const step = plan.steps[completed], item = timeline[completed];
      const drawing = step && i > step.start && (item.times || item.distances || strokes[completed].noStroke);
      if (completed !== last || drawing) {
        const elapsed = drawing ? item.duration*(i-step.start)/(step.end-step.start) : 0;
        painter.render(completed,item,elapsed);
        if (output !== paper) ctx.drawImage(paper,(size.width-w)/2,(size.height-h)/2,w,h);
        last = completed;
      }
      const frame = new VideoFrame(output,{timestamp:i*MS*1000, duration:MS*1000});
      try { encoder.encode(frame,{keyFrame:i%(FPS*2) === 0}); }
      finally { frame.close(); }
      // Bound queued image memory and yield to cancel even on large scenes.
      if (i%8 === 7 || i+1 === plan.total || performance.now() >= yieldAt) {
        await encoder.flush();
        signal.throwIfAborted();
        if (failure) throw failure;
        progress(i+1);
        signal.throwIfAborted();
        yieldAt = performance.now()+50;
      }
    }
    return file.finish();
  } finally {
    signal.removeEventListener('abort',close);
    close();
    painter?.dispose();
    if (paper) paper.width = 0;
    if (output && output !== paper) output.width = 0;
  }
}

function lengthLabel(ms) {
  const seconds = Math.ceil(ms/1000);
  return seconds < 60 ? seconds+' 秒' : Math.floor(seconds/60)+' 分 '+(seconds%60)+' 秒';
}

export function bindMovie(button, replay) {
  const dialog = document.createElement('dialog');
  if (typeof dialog.showModal !== 'function') {
    button.textContent = '请用新版浏览器导出视频';
    return;
  }
  dialog.id = 'movie';
  dialog.setAttribute('aria-labelledby','movie-title');
  dialog.innerHTML = `
    <h2 id="movie-title">导出回放视频</h2>
    <p>从白纸到成品，只收录双方正式交棒的笔迹和修改。视频在本机生成，每笔至少保留一帧。</p>
    <div class="movie-options">
      <label>速度 <select id="movie-speed"></select></label>
      <label><input type="checkbox" id="movie-skip" checked aria-describedby="movie-hint">跳过长停顿</label>
    </div>
    <small id="movie-hint"></small>
    <div id="movie-summary"></div>
    <progress hidden id="movie-progress" aria-label="生成视频"></progress>
    <output id="movie-status" aria-live="polite"></output>
    <div class="movie-actions">
      <button id="movie-close" type="button">关闭</button>
      <button id="movie-start" class="primary" type="button">生成视频</button>
      <a id="movie-save" hidden class="primary button" download="A-Blank-Sheet.webm">保存视频</a>
    </div>`;
  button.closest('main').append(dialog);
  const ui = name => dialog.querySelector('#movie-'+name);
  const speed = ui('speed'), skip = ui('skip'), progress = ui('progress');
  const start = ui('start'), save = ui('save'), close = ui('close'), status = ui('status');
  for (const v of [.5,1,2,4,8,16,32,64]) speed.add(new Option(v+'×',v));
  const { width, height } = movieSize(replay);
  let job, timeline, plan;
  function release() {
    if (save.hasAttribute('href')) URL.revokeObjectURL(save.href);
    save.removeAttribute('href');
    save.hidden = true;
    start.hidden = false;
  }
  function settings() {
    release();
    if (skip.checked) timeline = replay.timeline;
    else if (!timeline || timeline === replay.timeline) timeline = buildTimeline(replay.strokes,{skipPauses:false});
    plan = moviePlan(timeline, Number(speed.value));
    ui('hint').textContent = skip.checked ? '同一轮里的手绘停顿每次最多保留 0.6 秒，再按速度缩放。'
      : '同一轮里保留手绘采样间隔。两次交棒之间的等待时间始终略去。';
    ui('summary').textContent = `约 ${lengthLabel(plan.duration)} · ${width} × ${height} · WebM · 无声`;
    const message = !globalThis.VideoFrame || !globalThis.VideoEncoder?.isConfigSupported
      ? unsupported : durationWarning(plan);
    start.disabled = !!message;
    status.textContent = message;
  }
  function busy(value) {
    speed.disabled = skip.disabled = start.disabled = value;
    start.hidden = value || !save.hidden;
    close.textContent = value ? '取消生成' : '关闭';
    progress.hidden = !value;
  }
  function cancel() {
    job?.abort();
    job = undefined;
    busy(false);
    status.textContent = '已取消。';
  }
  function reset() {
    if (job) cancel();
    release();
    timeline = plan = undefined;
  }
  start.onclick = async () => {
    if (job) return;
    const task = new AbortController();
    job = task;
    busy(true);
    progress.max = plan.total;
    progress.value = 0;
    status.textContent = '正在生成…';
    try {
      const blob = await encodeMovie(replay, timeline, plan, task.signal, done => {
        progress.value = done;
        status.textContent = '正在生成 · '+Math.floor(done/plan.total*100)+'%';
      });
      if (task.signal.aborted) return;
      save.href = URL.createObjectURL(blob);
      save.hidden = false;
      status.textContent = '视频已生成，请在关闭前保存。';
      save.focus();
    } catch (error) {
      if (!task.signal.aborted) status.textContent = error instanceof MovieError ? error.message
        : '生成失败。请提高速度后重试，或用新版 Edge 或 Chrome 打开画册。';
    } finally {
      if (job === task) {
        job = undefined;
        busy(false);
      }
    }
  };
  close.onclick = () => job ? cancel() : dialog.close();
  dialog.onclose = reset;
  window.addEventListener('pagehide',() => { dialog.close(); reset(); });
  skip.onchange = speed.onchange = settings;
  button.disabled = false;
  button.onclick = () => {
    replay.pause();
    speed.value = replay.speed.value;
    settings();
    dialog.showModal();
  };
  if (location.hash === '#movie') button.click();
}
