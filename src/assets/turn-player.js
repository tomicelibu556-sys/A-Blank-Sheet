import './window-guard.js';
import { bindView } from './controls.js';
import { bindHold } from './hold.js';
import { createTurnFrames } from './turn-frames.js';
import { bindMoments } from './moments.js';

// Keep the image on the page until a deliberate action. While a slow request
// is in flight, a later seek or skip replaces the earlier play request.
export function turnPlayer(load, update) {
  let frames, pending, intent, animation, previous;
  let completed = 0, elapsed = 0, speed = 1;
  const report = (state,playing=false) => update({ state, completed, count: frames?.count }, elapsed, playing);
  function stop() {
    if (animation !== undefined) cancelAnimationFrame(animation);
    animation = previous = undefined;
  }

  function show(playing) {
    const end = completed === frames.count;
    const fraction = end ? 0 : elapsed / frames.duration(completed);
    frames.render(completed, fraction);
    if (playing && !end) animation = requestAnimationFrame(tick);
    report(end ? 'end' : playing ? 'playing' : 'paused', playing);
  }

  function tick(time) {
    animation = undefined;
    // Do not fast-forward over a surprise after a stalled browser frame.
    if (previous !== undefined) elapsed += Math.min(120, time - previous) * speed;
    previous = time;
    while (completed < frames.count && elapsed >= frames.duration(completed)) {
      elapsed -= frames.duration(completed++);
    }
    show(true);
  }

  function run({ action, position }) {
    stop();
    if (action === 'seek') {
      completed = Math.round(Math.min(1, Math.max(0, position)) * frames.count);
      elapsed = 0;
    } else if (action === 'restart' || completed === frames.count) {
      completed = elapsed = 0;
    }
    show(action !== 'seek');
  }

  async function request(action, position) {
    intent = { action, position };
    if (frames) return run(intent);
    if (pending) return;
    report('loading');
    const task = pending = new AbortController();
    const timer = setTimeout(() => task.abort(), 30000);
    try {
      const result = await load(task.signal);
      if (pending !== task) return;
      frames = result;
      run(intent);
    } catch (error) {
      if (pending === task) report(error.status === 409 ? 'stale' : 'error');
    } finally {
      clearTimeout(timer);
      if (pending === task) pending = undefined;
    }
  }

  function pause() {
    if (pending) {
      pending.abort();
      pending = undefined;
      report('before');
    } else if (animation !== undefined) {
      stop();
      report('paused');
    }
  }

  return {
    toggle() { return animation !== undefined || pending ? pause() : request('play'); },
    restart() { return request('restart'); },
    seek(position) { return request('seek', position); },
    setSpeed(factor) { speed = factor; },
    pause,
    compare(held) {
      if (!frames || completed !== frames.count) return;
      frames.render(held ? 0 : completed);
      report(held ? 'comparing' : 'end');
    }
  };
}

function bindPlayer(root) {
  const control = name => document.getElementById('turn-' + name);
  const embedded = root.dataset.embedded === '1';
  const controls = control('controls'), form = control('continue');
  const before = control('before'), canvas = control('canvas');
  controls.classList.add('tools');
  controls.setAttribute('role', 'group');
  controls.setAttribute('aria-label', '最近一轮回放');
  controls.innerHTML = `
    <button type="button" id="turn-play" class="primary">播放</button>
    <button type="button" id="turn-restart" disabled>重看</button>
    <input id="turn-progress" type="range" min="0" max="100" step="1" value="0"
           aria-label="本轮落笔进度" aria-valuetext="交棒前">
    <span id="turn-status" role="status">交棒前</span>
    <select id="turn-speed" aria-label="播放速度">
      <option value="0.5">0.5×</option><option value="1" selected>1×</option>
      <option value="2">2×</option><option value="4">4×</option><option value="8">8×</option>
    </select>
    <button type="button" id="turn-end">跳到最后</button>
    <button type="button" id="turn-compare" title="按住鼠标、空格或回车对比，松开还原" disabled>按住看交棒前</button>`;
  controls.append(form);
  const play = control('play'), restart = control('restart'), speed = control('speed');
  const status = control('status'), compare = control('compare'), end = control('end');
  const progress = control('progress');
  bindView(canvas);

  // bindView samples the canvas for its detail lens even on the first frame.
  function copyBefore() {
    if (canvas.hidden && before.naturalWidth)
      canvas.getContext('2d').drawImage(before, 0, 0, canvas.width, canvas.height);
  }
  before.addEventListener('load', copyBefore, { once: true });
  if (before.complete) copyBefore();

  async function load(signal) {
    const response = await fetch(root.dataset.url, { signal, cache: 'no-store' });
    if (!response.ok) throw Object.assign(new Error('回合读取失败'), { status: response.status });
    return createTurnFrames(await response.json(), canvas);
  }

  let lastState, lastStep, lastDrawing;
  function update({ state, completed, count }, elapsed, playing) {
    const drawing = state === 'playing' || (state === 'paused' && elapsed > 0);
    const current = drawing ? completed + 1 : completed;
    if (lastState === state && lastStep === current && lastDrawing === drawing) return;
    lastState = state;
    lastStep = current;
    lastDrawing = drawing;
    const comparing = state === 'comparing', done = state === 'end' || comparing;
    const loading = state === 'loading', failed = state === 'error', stale = state === 'stale';
    const focusRestart = done && document.activeElement === play;
    play.textContent = loading ? '取消' : state === 'playing' ? '暂停' :
      failed ? '重试' : state === 'paused' ? '继续' : '播放';
    play.hidden = done;
    play.disabled = stale;
    restart.disabled = count === undefined;
    restart.classList.toggle('primary', done);
    if (focusRestart) restart.focus({preventScroll:true});
    compare.disabled = !done;
    end.disabled = done || stale;
    if (stale && !embedded) control('enter').disabled = true;
    status.classList.toggle('warn', failed || stale);
    status.setAttribute('aria-live', state === 'playing' ? 'off' : 'polite');
    const label = stale ? '画纸已更新，请从画册重开' : loading ? '读取中…' :
      failed ? '未能读取，请重试' : count === undefined || comparing ? '交棒前' :
      count ? (drawing ? '第 ' : '') + current + ' / ' + count + ' 笔' : '本轮没有落笔';
    status.textContent = label;
    progress.setAttribute('aria-valuetext', label);
    moments.show(comparing || stale || failed ? 0 : completed, !!elapsed && drawing, playing);
    progress.disabled = stale || count === 0;
    if (count !== undefined) progress.max = String(count);
    if (!loading) progress.value = String(completed);
    if (count !== undefined) {
      before.hidden = true;
      canvas.hidden = false;
    }
  }

  const moments = bindMoments(()=>player.pause());
  const player = turnPlayer(load, update);
  const release = bindHold(compare, held => player.compare(held));
  play.onclick = () => { release(); player.toggle(); };
  restart.onclick = () => {
    release();
    player.restart();
    play.focus({preventScroll:true});
  };
  end.onclick = () => { release(); player.seek(1); };
  speed.onchange = () => player.setSpeed(Number(speed.value));
  progress.oninput = () => {
    const position = progress.valueAsNumber / +progress.max;
    release();
    player.seek(position);
  };
  function suspend() {
    release();
    player.pause();
  }
  document.addEventListener('visibilitychange', () => { if (document.hidden) suspend(); });
  window.addEventListener('pagehide', suspend);
  if (embedded) {
    function close() {
      suspend();
      parent.postMessage({ type: 'close-turn' }, location.origin);
    }
    form.addEventListener('submit', event => { event.preventDefault(); close(); });
    document.addEventListener('keydown', event => {
      if (event.key === 'Escape' && !document.fullscreenElement) close();
    });
  }
}

if (typeof document !== 'undefined') {
  const root = document.getElementById('turn-player');
  if (root) bindPlayer(root);
}
