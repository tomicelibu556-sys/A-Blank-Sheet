import test from 'node:test';
import assert from 'node:assert/strict';
import { turnPlayer } from '../src/assets/turn-player.js';
import { bindHold } from '../src/assets/hold.js';

function clock(t) {
  let id = 0;
  const callbacks = new Map();
  globalThis.requestAnimationFrame = callback => {
    callbacks.set(++id, callback);
    return id;
  };
  globalThis.cancelAnimationFrame = token => callbacks.delete(token);
  t.after(() => {
    delete globalThis.requestAnimationFrame;
    delete globalThis.cancelAnimationFrame;
  });
  return time => {
    const jobs = [...callbacks.values()];
    callbacks.clear();
    assert.equal(jobs.length, 1);
    jobs[0](time);
  };
}

function turn(load) {
  const renders = [], changes = [];
  const frames = {
    count: 2, duration: index => [500, 600][index],
    render: (completed, fraction = 0) => renders.push([completed, fraction])
  };
  const player = turnPlayer(signal => load(frames, signal), state => changes.push(state));
  return { player, renders, changes };
}

test('按下播放才读取本轮，暂停保留半笔，变速续看和重看不重复读取', async t => {
  const tick = clock(t);
  let requests = 0;
  const { player, renders, changes } = turn(frames => { requests++; return frames; });
  player.setSpeed(1);
  player.pause();
  player.compare(true);
  assert.equal(requests, 0);
  assert.equal(renders.length, 0);

  await player.toggle();
  assert.deepEqual(renders[0], [0, 0]);
  tick(1000);
  tick(1100);
  assert.deepEqual(renders.at(-1), [0, .2]);
  player.toggle();
  assert.equal(changes.at(-1).state, 'paused');
  player.setSpeed(4);
  await player.toggle();
  tick(9000);
  assert.deepEqual(renders.at(-1), [0, .2]);
  tick(9100);
  assert.deepEqual(renders.at(-1), [1, 0]);
  tick(9200);
  assert.deepEqual(renders.at(-1), [1, 2/3]);
  tick(9250);
  assert.deepEqual(changes.at(-1), { state:'end', completed:2, count:2 });
  assert.deepEqual(renders.at(-1), [2, 0]);
  await player.restart();
  assert.deepEqual(renders.at(-1), [0, 0]);
  assert.equal(changes.at(-1).state, 'playing');
  player.pause();
  assert.equal(requests, 1);
});

test('弱网下可直接跳到最后，按住对比和松开还原都不改变进度', async () => {
  const pending = Promise.withResolvers();
  const { player, renders, changes } = turn(async frames => { await pending.promise; return frames; });
  const loading = player.toggle();
  await player.seek(.5);
  await player.seek(1);
  assert.equal(renders.length, 0);
  pending.resolve();
  await loading;
  player.compare(true);
  assert.deepEqual(changes.at(-1), { state:'comparing', completed:2, count:2 });
  player.compare(false);
  assert.deepEqual(renders, [[2, 0], [0, 0], [2, 0]]);
  await player.seek(.5);
  player.compare(true);
  assert.deepEqual(renders.at(-1), [1, 0]);
  assert.equal(changes.at(-1).state, 'paused');
});

test('取消请求后的迟到响应不会揭晓画面，读取失败后可以重试', async () => {
  let first, calls = 0;
  const pending = Promise.withResolvers();
  const { player, renders, changes } = turn(async (frames, signal) => {
    if (++calls === 1) {
      first = signal;
      await pending.promise;
    } else if (calls === 2) throw new Error('offline');
    return frames;
  });
  const loading = player.seek(1);
  player.pause();
  assert.ok(first.aborted);
  await player.seek(1);
  assert.equal(changes.at(-1).state, 'error');
  pending.resolve();
  await loading;
  assert.equal(renders.length, 0);
  await player.seek(.5);
  assert.deepEqual(renders, [[1, 0]]);
});

test('旧窗口读取已变化的画纸时不以新回合替代原有回合', async () => {
  const { player, renders, changes } = turn(() => {
    throw Object.assign(new Error('revision'), {status:409});
  });
  await player.toggle();
  assert.equal(changes.at(-1).state, 'stale');
  assert.deepEqual(renders, []);
});

test('多点触摸、按键重复、丢失捕获、切换窗口和隐藏页面都能正确结束对比', () => {
  const doc = new EventTarget(), win = doc.defaultView = new EventTarget();
  const button = Object.assign(new EventTarget(), {
    ownerDocument: doc,
    setAttribute(key, value) { this[key] = value; },
    setPointerCapture(pointerId) { this.captured = pointerId; }
  });
  const states = [];
  const release = bindHold(button, held => states.push(held));
  function emit(target, type, fields) {
    target.dispatchEvent(Object.assign(new Event(type), fields));
  }
  emit(button, 'pointerdown', { pointerId:1, button:0 });
  assert.equal(button.captured, 1);
  emit(button, 'pointerdown', { pointerId:2, button:0 });
  emit(win, 'pointerup', { pointerId:2 });
  assert.equal(button['aria-pressed'], 'true');
  emit(button, 'lostpointercapture', { pointerId:1 });
  emit(win, 'pointerup', { pointerId:1 });
  emit(button, 'keydown', { key:' ' });
  emit(button, 'keydown', { key:' ', repeat:true });
  emit(win, 'keyup', { key:' ' });
  emit(button, 'keydown', { key:'Enter' });
  emit(win, 'blur');
  emit(button, 'pointerdown', { pointerId:3, button:0 });
  doc.hidden = true;
  emit(doc, 'visibilitychange');
  release();
  assert.equal(button['aria-pressed'], 'false');
  assert.deepEqual(states, [true,false,true,false,true,false,true,false]);
});
