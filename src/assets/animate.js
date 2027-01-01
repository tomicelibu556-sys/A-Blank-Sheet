import { paintScene, paintStroke, whitePaper, savePng } from './paint.js';
import { isEdit } from './scene.js';
import { bindView } from './controls.js';
import { bindMoments } from './moments.js';

export const compressPause = ms => Math.min(600, Math.max(0, ms));

export function buildArcLut(stroke) {
  const points = [], distances = [];
  let length = 0;
  function append(x, y) {
    const last = points.at(-1);
    if (last) length += Math.hypot(x - last[0], y - last[1]);
    points.push([x, y]);
    distances.push(length);
  }
  for (const [op, x, y, u, v] of stroke.commands) {
    if (op !== 'Q') {
      append(x, y);
      continue;
    }
    const [a, b] = points.at(-1);
    // Even subdivision count includes the midpoint of a returning quadratic.
    const n = 2 * Math.max(1, Math.ceil(Math.sqrt(Math.hypot(a - 2*x + u, b - 2*y + v) / 1.6)));
    for (let i = 1; i <= n; i++) {
      const t = i / n, w = 1 - t;
      append(w*w*a + 2*w*t*x + t*t*u, w*w*b + 2*w*t*y + t*t*v);
    }
  }
  return { points, distances, length };
}

// Keep just one cumulative distance per command, even for very long paths.
// Only the currently animated quadratic needs a dense arc-length lookup.
function vectorDistances(stroke) {
  const c = stroke.commands;
  const distances = new Float64Array(c.length);
  for (let i = 1; i < c.length; i++) {
    const a = c[i-1].at(-2), b = c[i-1].at(-1);
    const [op,x,y,u,v] = c[i];
    if (op === 'L') distances[i] = distances[i-1] + Math.hypot(x-a,y-b);
    else {
      let length = 0, px = a, py = b;
      for (let j = 1; j <= 16; j++) {
        const t = j / 16, w = 1-t;
        const nx = w*w*a + 2*w*t*x + t*t*u, ny = w*w*b + 2*w*t*y + t*t*v;
        length += Math.hypot(nx-px,ny-py);
        px = nx;
        py = ny;
      }
      distances[i] = distances[i-1] + length;
    }
  }
  return distances;
}

export function upperBound(keys, value) {
  let lo = 0, hi = keys.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (keys[mid] <= value) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

export function vectorPrefix(commands, distances, fraction) {
  const value = fraction * distances.at(-1);
  const i = upperBound(distances,value);
  const prefix = commands.slice(0,i);
  if (i > 0 && i < commands.length && value > distances[i-1]) {
    const ratio = (value-distances[i-1]) / (distances[i]-distances[i-1]);
    const a = commands[i-1].at(-2), b = commands[i-1].at(-1);
    const [op,x,y,u,v] = commands[i];
    if (op === 'L') prefix.push(['L', a+(x-a)*ratio, b+(y-b)*ratio]);
    else {
      const lut = buildArcLut({commands:[['M',a,b],commands[i]]});
      const len = ratio * lut.length, d = lut.distances;
      const j = Math.min(upperBound(d,len), d.length-1);
      const t = (j-1 + (len-d[j-1]) / (d[j]-d[j-1] || 1)) / (d.length-1), w = 1-t;
      prefix.push(['Q',w*a+t*x, w*b+t*y, w*w*a+2*w*t*x+t*t*u, w*w*b+2*w*t*y+t*t*v]);
    }
  }
  return prefix;
}

export function buildTimeline(strokes, { skipPauses = true } = {}) {
  const pause = skipPauses ? compressPause : ms => Math.max(0,ms);
  let clock = 0, lastEnd;
  return strokes.map((s, i) => {
    const human = s.kind === 'freehand';
    const sameTurn = i > 0 && s.turn_no === strokes[i - 1].turn_no;
    if (!sameTurn) lastEnd = undefined;
    if (i) clock += human && lastEnd !== undefined && Number.isFinite(s.start_ms)
      ? pause(s.start_ms - lastEnd) : sameTurn ? 120 : 450;
    const start = clock;
    let duration, distances, times;
    if (s.kind !== 'freehand' && s.kind !== 'vector') {
      duration = 160;
    } else if (!human && s.noStroke && s.fill) {
      duration = 320;
    } else if (human) {
      let dt = 0, previous = 0;
      times = s.points.map(([, , sample = previous]) => {
        dt += pause(sample - previous);
        previous = sample;
        return dt;
      });
      // Filled contours fade in over the actual recorded drawing time.
      duration = Math.max(s.noStroke && s.fill ? 320 : 1, dt);
    } else {
      distances = vectorDistances(s);
      duration = Math.max(s.erase ? 100 : 1, distances.at(-1) / 0.32);
    }
    if (human) lastEnd = (s.start_ms ?? 0) + (s.points.at(-1)?.[2] ?? 0);
    clock += duration;
    return { start, end: clock, duration, times, distances };
  });
}

export function prefixAt(points, keys, value) {
  const lo = upperBound(keys,value);
  const result = points.slice(0, lo);
  if (lo && lo < keys.length && value > keys[lo - 1]) {
    const t = (value - keys[lo - 1]) / (keys[lo] - keys[lo - 1]);
    const [x, y] = points[lo - 1], [a, b] = points[lo];
    result.push([x + (a - x) * t, y + (b - y) * t]);
  }
  return result;
}

// The player and video export each own a cache. Only the committed strokes
// and their timing are shared, never the page, zoom, overlays or playhead.
export function createReplayPainter(canvas, strokes) {
  const ctx = canvas.getContext('2d');
  const cache = whitePaper(canvas), ink = cache.getContext('2d');
  let painted = 0;
  let top = { name:'base', author:null, canOverlay:true };
  function canOverlay(s) {
    return !isEdit(s) && (s.layer ?? 'base') === top.name && top.canOverlay
      && (top.author === null || s.author === top.author);
  }
  function render(completed, item, elapsed = 0) {
    // When playback skips several operations, recompose just the visible frame.
    if (completed !== painted) {
      if (completed < painted || !strokes.slice(painted, completed).every(canOverlay)) {
        top = paintScene(ink, strokes.slice(0, completed), cache);
        painted = completed;
      } else while (painted < completed) paintStroke(ink, strokes[painted++]);
    }
    ctx.drawImage(cache, 0, 0);
    if (item && elapsed > 0) {
      const s = strokes[completed];
      const { distances, times, duration } = item;
      const fraction = elapsed/duration;
      let partial;
      if (s.noStroke && s.fill)
        partial = { ...s, fill:{ ...s.fill, opacity:s.fill.opacity * fraction } };
      else if (distances) partial = { ...s, closed:false, fill:undefined,
        commands:vectorPrefix(s.commands,distances,fraction) };
      else if (times) {
        const points = prefixAt(s.points,times,elapsed);
        if (points.length) partial = { ...s, closed:false, fill:undefined, points };
      }
      if (partial) {
        if (canOverlay(s)) paintStroke(ctx,partial);
        else paintScene(ctx,[...strokes.slice(0,completed),partial],canvas);
      }
    }
  }
  return { render, dispose() { cache.width = 0; } };
}

export async function bindReplay(canvas) {
  const control = name => document.getElementById('replay-' + name);
  const status = control('status'), play = control('play'), progress = control('progress');
  const turn = control('turn'), speed = control('speed');
  let data;
  try {
    const response = await fetch(`/api/sheets/${canvas.dataset.sheetId}/replay`);
    if (!response.ok) throw new Error();
    data = await response.json();
  } catch {
    status.textContent = '读取失败，请刷新画纸。';
    return;
  }
  const { strokes, turns } = data;
  const timeline = buildTimeline(strokes);
  const painter = createReplayPainter(canvas, strokes);
  const moments = bindMoments(pause);
  const count = strokes.length;
  let completed = 0, clock = 0, previous, frame = null;
  turn.add(new Option('跳到回合', ''));
  for (const t of turns)
    turn.add(new Option(`第 ${t.turn_no} 轮 · ${t.author === 'human' ? '先生' : '小龙'}`, t.first_seq - 1));

  function show(playing=false) {
    const item = timeline[completed];
    const active = item && clock > item.start;
    painter.render(completed,item,active ? clock-item.start : 0);
    progress.value = completed;
    moments.show(completed, !!active, playing);
    // During a pause between turns the last visible stroke still belongs to its author.
    const visible = strokes[active ? completed : completed - 1];
    const round = visible ? ` · 第 ${visible.turn_no} 轮 · ${visible.author === 'human' ? '先生' : '小龙'}` : ' · 白纸';
    const edit = visible?.erase ? '局部擦除' : visible?.kind === 'delete' ? '整笔删除'
      : visible?.kind === 'restore' ? '恢复' : visible?.kind === 'layer' ? '整理图层'
      : visible?.kind === 'edit' ? '修改' : visible?.kind === 'copy' ? '复制' : '';
    status.textContent = `${completed} / ${count} 笔${round}${edit ? ' · ' + edit : active ? ' · 正在落笔' : ''}`;
    control('prev').disabled = !completed && !active;
    control('next').disabled = completed === count;
    play.disabled = !count;
  }
  function pause() {
    if (frame !== null) cancelAnimationFrame(frame);
    frame = null;
    play.textContent = '播放';
  }
  function seek(n) {
    pause();
    completed = n;
    clock = timeline[n - 1]?.end ?? 0;
    show();
  }
  function tick(now) {
    clock += Math.max(0, now - previous) * Number(speed.value);
    previous = now;
    while (completed < count && clock >= timeline[completed].end) completed++;
    show(true);
    if (completed === count) pause();
    else frame = requestAnimationFrame(tick);
  }

  play.onclick = () => {
    if (frame !== null) return pause();
    if (completed === count) seek(0);
    previous = performance.now();
    play.textContent = '暂停';
    frame = requestAnimationFrame(tick);
  };
  control('prev').onclick = () => {
    const partial = timeline[completed] && clock > timeline[completed].start;
    seek(partial ? completed : Math.max(0, completed - 1));
  };
  control('next').onclick = () => seek(Math.min(count, completed + 1));
  progress.oninput = () => seek(Number(progress.value));
  turn.onchange = () => {
    if (turn.value !== '') seek(Number(turn.value));
    turn.selectedIndex = 0;
  };
  document.addEventListener('visibilitychange', () => { if (document.hidden) pause(); });
  control('export').onclick = () => savePng(strokes, canvas);
  seek(Number(canvas.dataset.stroke));
  const movie = control('movie');
  if (movie?.addEventListener) {
    const { width, height } = canvas;
    try {
      const { bindMovie } = await import('./movie.js');
      bindMovie(movie, { width, height, strokes, timeline, speed, pause });
    } catch {
      movie.textContent = '视频工具未加载，请刷新';
    }
  }
}

if (typeof document !== 'undefined') {
  const canvas = document.getElementById('replay-canvas');
  if (canvas) {
    bindView(canvas);
    bindReplay(canvas);
  }
}
