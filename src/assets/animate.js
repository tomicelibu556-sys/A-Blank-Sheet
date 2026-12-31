import { paintScene, paintStroke, whitePaper, savePng } from './draw.js';
import { isEdit } from './scene.js';
import { bindView } from './controls.js';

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

export function buildTimeline(strokes) {
  let clock = 0, lastEnd = 0;
  return strokes.map((s, i) => {
    const human = s.kind === 'freehand';
    const sameTurn = i > 0 && s.turn_no === strokes[i - 1].turn_no;
    if (i) clock += sameTurn && human ? compressPause(s.start_ms - lastEnd) : sameTurn ? 120 : 450;
    const start = clock;
    let duration, lut, times;
    if (s.kind === 'delete' || s.kind === 'restore') {
      duration = 160;
    } else if (human) {
      let dt = 0, previous = 0;
      times = s.points.map(([, , sample]) => {
        dt += compressPause(sample - previous);
        previous = sample;
        return dt;
      });
      lastEnd = s.start_ms + previous;
      duration = Math.max(1, dt);
    } else {
      lut = buildArcLut(s);
      duration = Math.max(s.erase ? 100 : 1, lut.length / 0.32);
    }
    clock += duration;
    return { start, end: clock, duration, times, lut };
  });
}

export function prefixAt(points, keys, value) {
  let lo = 0, hi = keys.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (keys[mid] <= value) lo = mid + 1;
    else hi = mid;
  }
  const result = points.slice(0, lo);
  if (lo && lo < keys.length && value > keys[lo - 1]) {
    const t = (value - keys[lo - 1]) / (keys[lo] - keys[lo - 1]);
    const [x, y] = points[lo - 1], [a, b] = points[lo];
    result.push([x + (a - x) * t, y + (b - y) * t]);
  }
  return result;
}

export async function bindReplay(canvas) {
  const control = name => document.getElementById('replay-' + name);
  const status = control('status'), play = control('play'), progress = control('progress');
  const turn = control('turn'), speed = control('speed');
  const ctx = canvas.getContext('2d');
  const cache = whitePaper(canvas), ink = cache.getContext('2d');
  ctx.drawImage(cache, 0, 0);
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
  const count = strokes.length;
  let completed = 0, clock = 0, previous, frame = null;
  turn.add(new Option('跳到回合', ''));
  for (const t of turns)
    turn.add(new Option(`第 ${t.turn_no} 轮 · ${t.author === 'human' ? '先生' : '小龙'}`, t.first_seq - 1));

  function show() {
    ctx.drawImage(cache, 0, 0);
    const item = timeline[completed];
    const active = item && clock > item.start;
    if (active) {
      const s = strokes[completed], elapsed = clock - item.start;
      const { lut, times, duration } = item;
      if (lut || times) {
        const points = lut ? prefixAt(lut.points, lut.distances, lut.length * elapsed / duration)
          : prefixAt(s.points, times, elapsed);
        if (points.length) {
          const partial = { ...s, kind: 'freehand', commands: undefined, points };
          if (s.erase) paintScene(ctx, [...strokes.slice(0, completed), partial], canvas);
          else paintStroke(ctx, partial);
        }
      }
    }
    progress.value = completed;
    // During a pause between turns the last visible stroke still belongs to its author.
    const visible = strokes[active ? completed : completed - 1];
    const round = visible ? ` · 第 ${visible.turn_no} 轮 · ${visible.author === 'human' ? '先生' : '小龙'}` : ' · 白纸';
    const edit = visible?.erase ? '局部擦除' : visible?.kind === 'delete' ? '整笔删除'
      : visible?.kind === 'restore' ? '恢复' : '';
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
  function commitNext() {
    // Replace the animated prefix with the exact original path once.
    const stroke = strokes[completed++];
    if (isEdit(stroke)) paintScene(ink, strokes.slice(0, completed), cache);
    else paintStroke(ink, stroke);
  }
  function seek(n) {
    pause();
    if (n < completed || strokes.slice(completed, n).some(isEdit)) {
      paintScene(ink, strokes.slice(0, n), cache);
      completed = n;
    } else while (completed < n) commitNext();
    clock = timeline[n - 1]?.end ?? 0;
    show();
  }
  function tick(now) {
    clock += Math.max(0, now - previous) * Number(speed.value);
    previous = now;
    while (completed < count && clock >= timeline[completed].end) commitNext();
    show();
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
}

if (typeof document !== 'undefined') {
  const canvas = document.getElementById('replay-canvas');
  if (canvas) {
    bindView(canvas);
    bindReplay(canvas);
  }
}
