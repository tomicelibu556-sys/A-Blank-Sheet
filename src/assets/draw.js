import { appendTurn, editState, isEdit, paintingRuns } from './scene.js';
import { mapPoint, bindPalette, bindView, counter } from './controls.js';

export { mapPoint };
export function inBounds([x, y], { width = 1000, height = 700 } = {}) {
  return Number.isFinite(x) && Number.isFinite(y) && x >= 0 && y >= 0 && x <= width && y <= height;
}

export function pointerSamples(event) {
  const samples = event.getCoalescedEvents?.();
  return samples?.length ? samples : [event];
}

export function paintStroke(ctx, stroke) {
  if (stroke.clip) {
    const { x, y, width, height } = stroke.clip;
    ctx.save();
    ctx.beginPath();
    ctx.rect(x, y, width, height);
    ctx.clip();
    ctx.translate(x, y);
  }
  ctx.beginPath();
  ctx.lineCap = ctx.lineJoin = 'round';
  ctx.lineWidth = stroke.width;
  ctx.strokeStyle = ctx.fillStyle = stroke.erase ? '#000' : stroke.color;
  ctx.globalAlpha = stroke.opacity ?? 1;
  if (stroke.erase) ctx.globalCompositeOperation = 'destination-out';
  if (stroke.points?.length === 1 || stroke.commands?.length === 1) {
    const [x, y] = stroke.points?.[0] ?? stroke.commands[0].slice(1);
    ctx.arc(x, y, stroke.width / 2, 0, 2 * Math.PI);
    ctx.fill();
  } else {
    if (stroke.kind === 'freehand') {
      const [[x, y]] = stroke.points;
      ctx.moveTo(x, y);
      for (let i = 1; i < stroke.points.length; i++) {
        const p = stroke.points[i];
        ctx.lineTo(p[0], p[1]);
      }
    } else {
      for (const [op, ...args] of stroke.commands) {
        if (op === 'M') ctx.moveTo(...args);
        else if (op === 'L') ctx.lineTo(...args);
        else ctx.quadraticCurveTo(...args);
      }
    }
    ctx.stroke();
  }
  ctx.globalAlpha = 1;
  if (stroke.erase) ctx.globalCompositeOperation = 'source-over';
  if (stroke.clip) ctx.restore();
}

function newPaper({ width = 1000, height = 700 } = {}) {
  const paper = document.createElement('canvas');
  paper.width = width;
  paper.height = height;
  return paper;
}

function clear(ctx, { width = 1000, height = 700 } = {}) {
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, width, height);
}

export function whitePaper(size) {
  const paper = newPaper(size);
  clear(paper.getContext('2d'), paper);
  return paper;
}

// Build an independent alpha mask just as SVG does. Cutting directly into
// translucent paint can give its antialiased edges different coverage.
let layer, mask;
export function paintScene(ctx, strokes, size = ctx.canvas) {
  clear(ctx, size);
  for (const run of paintingRuns(strokes)) {
    if (!run.mask) {
      for (const s of run.strokes) paintStroke(ctx, s);
      continue;
    }
    if (!layer || layer.width !== size.width || layer.height !== size.height) {
      layer = newPaper(size);
      mask = newPaper(size);
    }
    const tmp = layer.getContext('2d'), alpha = mask.getContext('2d');
    tmp.clearRect(0, 0, size.width, size.height);
    for (const s of run.strokes) paintStroke(tmp, s);
    clear(alpha, size);
    for (let e = run.mask; e; e = e.next) paintStroke(alpha, e.stroke);
    tmp.globalCompositeOperation = 'destination-in';
    tmp.drawImage(mask, 0, 0);
    tmp.globalCompositeOperation = 'source-over';
    ctx.drawImage(layer, 0, 0);
  }
}

export function savePng(strokes, size) {
  const paper = newPaper(size);
  paintScene(paper.getContext('2d'), strokes, paper);
  const link = document.createElement('a');
  link.download = 'A-Blank-Sheet.png';
  link.href = paper.toDataURL('image/png');
  link.click();
}

function touches(s, [x,y], tolerance = 0) {
  const box = s.clip;
  if (box && (x < box.x || y < box.y || x > box.x + box.width || y > box.y + box.height)) return false;
  if (box) { x -= box.x; y -= box.y; }
  const limit = (s.width / 2 + tolerance) ** 2;
  let [a,b] = s.points[0];
  for (const [u,v] of s.points) {
    const dx = u - a, dy = v - b;
    const t = Math.max(0, Math.min(1, ((x-a)*dx + (y-b)*dy) / (dx*dx + dy*dy || 1)));
    if ((x-a-t*dx)**2 + (y-b-t*dy)**2 <= limit) return true;
    a = u;
    b = v;
  }
  return false;
}

export function hitStroke(strokes, point, tolerance) {
  const { deleted, restored } = editState(strokes);
  for (let i = strokes.length - 1; i >= 0; i--) {
    const s = strokes[i];
    if (s.author !== 'human' || !s.points || restored.has(s.seq) || deleted.has(s.seq)) continue;
    if (s.erase) {
      if (touches(s, point)) return;
    } else if (s.opacity !== 0 && touches(s, point, tolerance)) return s.seq;
  }
}

export function bindDraw(canvas, previous = [], tools = {}) {
  const { sheetId, revision, strokeLimit, turnLimit } = canvas.dataset;
  const ctx = canvas.getContext('2d');
  const control = key => document.getElementById('draw-' + key);
  const status = control('status');
  const finish = control('finish');
  const confirmFinish = control('finish-confirm');
  const cancelFinish = control('finish-cancel');
  const strokes = [], redo = [];
  const max = tools.max ?? 64;
  const scene = () => appendTurn(previous, strokes, 'human');
  let pointer = null, origin, total = 0, busy = false, frame, backing;
  let { opId, csrf } = canvas.dataset;
  let attempted = null;
  const locked = () => busy || pointer !== null;

  function refresh(message) {
    status.textContent = message ?? '';
    for (const key of ['undo', 'clear', 'submit', 'submit-finish'])
      control(key).disabled = locked() || !strokes.length;
    control('redo').disabled = locked() || !redo.length;
    control('export').disabled = locked();
    tools.refresh?.(strokes.length, locked(), scene());
  }
  function repaint(message) {
    if (frame) cancelAnimationFrame(frame);
    frame = null;
    paintScene(ctx, scene(), canvas);
    refresh(message);
  }
  function changed() {
    confirmFinish.hidden = true;
    if (attempted) opId = crypto.randomUUID();
    attempted = null;
  }
  function end(message) {
    if (pointer === null) return;
    const id = pointer;
    pointer = null;
    if (canvas.hasPointerCapture(id)) canvas.releasePointerCapture(id);
    repaint(message);
  }
  function add(stroke) {
    changed();
    redo.length = 0;
    strokes.push(stroke);
  }
  function restore(target) {
    if (locked() || strokes.length >= max) return;
    add({ kind: 'restore', target });
    repaint();
  }

  canvas.addEventListener('pointerdown', event => {
    if (locked() || event.button !== 0) return;
    if (strokes.length >= max) return refresh('本轮已满，请撤销或交棒。');
    const rect = canvas.getBoundingClientRect();
    const point = mapPoint(event, rect, canvas);
    if (!inBounds(point, canvas)) return;
    if (tools.mode === 'delete') {
      const target = hitStroke(scene(), point, 3 * canvas.width / rect.width);
      if (!target) return refresh('请点在自己可见的笔迹上。');
      add({ kind: 'delete', target });
      return repaint();
    }
    if (total >= Number(turnLimit)) return refresh('本轮已达采样上限，请交棒。');
    canvas.setPointerCapture(event.pointerId);
    pointer = event.pointerId;
    const last = strokes.findLast(s => s.points);
    if (!last) origin = event.timeStamp;
    const previousEnd = last ? last.start_ms + last.points.at(-1)[2] : 0;
    const style = tools.mode === 'erase' ? { erase: true, width: tools.diameter() } : {
      color: document.querySelector('[name=color]:checked').value,
      width: Number(document.querySelector('[name=width]').value),
    };
    if (!style.erase) {
      const opacity = Number(document.querySelector('[name=opacity]').value);
      if (opacity < 1) style.opacity = opacity;
      tools.remember?.(style.color);
    }
    // A translucent path must be blended only once, including where it doubles
    // back on itself. Cache the completed paper instead of replaying past turns
    // for every pointer sample.
    if (!style.erase && canvas.width) {
      backing ??= newPaper(canvas);
      backing.getContext('2d').drawImage(canvas, 0, 0);
    }
    add({ kind: 'freehand', ...style,
      start_ms: Math.max(previousEnd, event.timeStamp - origin), points: [[...point, 0]] });
    total++;
    if (style.erase) repaint('擦除中…');
    else {
      paintStroke(ctx, strokes.at(-1));
      refresh('落笔中…');
    }
    if (total >= Number(turnLimit)) end('本轮已达采样上限，请交棒。');
  });

  function sample(event) {
    if (pointer !== event.pointerId) return;
    const rect = canvas.getBoundingClientRect();
    const s = strokes.at(-1);
    for (const e of pointerSamples(event)) {
      const [x, y] = mapPoint(e, rect, canvas);
      if (!inBounds([x, y], canvas)) return end();
      const [px, py, dt] = s.points.at(-1);
      if (event.type === 'pointerup' && s.points.length === 1 && x === px && y === py) continue;
      s.points.push([x, y, Math.max(dt, e.timeStamp - origin - s.start_ms)]);
      total++;
      if (total >= Number(turnLimit)) return end('本轮已达采样上限，请交棒。');
      if (s.points.length >= Number(strokeLimit)) return end('此笔已达采样上限，请重新落笔。');
    }
    if (event.type === 'pointermove' && !frame) frame = requestAnimationFrame(() => {
      frame = null;
      if (s.erase) paintScene(ctx, scene(), canvas);
      else {
        ctx.drawImage(backing, 0, 0);
        paintStroke(ctx, s);
      }
    });
  }
  canvas.addEventListener('pointermove', sample);
  canvas.addEventListener('pointerup', event => {
    if (event.pointerId !== pointer) return;
    sample(event);
    end();
  });
  for (const name of ['pointercancel', 'lostpointercapture'])
    canvas.addEventListener(name, e => { if (pointer === e.pointerId) end(); });
  window.addEventListener('blur', () => end());
  control('undo').onclick = () => {
    if (locked() || !strokes.length) return;
    changed();
    const s = strokes.pop();
    total -= s.points?.length ?? 0;
    redo.push(s);
    repaint();
  };
  control('redo').onclick = () => {
    if (locked() || !redo.length) return;
    changed();
    const s = redo.pop();
    total += s.points?.length ?? 0;
    strokes.push(s);
    repaint();
  };
  control('clear').onclick = () => {
    changed();
    redo.push(...strokes.reverse());
    total = strokes.length = 0;
    repaint();
  };
  control('export').onclick = () => savePng(scene(), canvas);
  finish.onclick = event => {
    if (!strokes.length) return;
    event.preventDefault();
    if (busy || pointer !== null) return;
    confirmFinish.hidden = false;
    cancelFinish.focus();
  };
  cancelFinish.onclick = () => {
    confirmFinish.hidden = true;
    finish.focus();
  };

  async function submit(action) {
    if (busy || pointer !== null || !strokes.length) return;
    confirmFinish.hidden = true;
    if (attempted && attempted !== action) changed();
    attempted = action;
    busy = true;
    refresh('正在提交…');
    try {
      const response = await fetch(`/api/sheets/${sheetId}/human-turn`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ csrf, op_id: opId, action, expected_revision: Number(revision), strokes }),
      });
      const data = await response.json();
      if (response.ok) return location.assign(data.location);
      if (response.status === 403 && data.code === 'CSRF_EXPIRED' && data.csrf) {
        csrf = data.csrf;
        refresh('服务已重启，笔迹已保留。请再次点击原按钮确认提交。');
      } else refresh(data.message ?? '提交失败，笔迹已保留。');
    } catch {
      refresh('网络中断，笔迹已保留。请点击原按钮重试。');
    } finally {
      busy = false;
      refresh(status.textContent);
    }
  }
  control('submit').onclick = () => submit('commitTurn');
  control('submit-finish').onclick = () => submit('commitAndFinish');
  repaint();
  return { locked, restore, hasChanges: () => strokes.length > 0 };
}

function setup(canvas) {
  const byId = id => document.getElementById(id);
  const previous = JSON.parse(byId('committed').content.textContent);
  const diameter = byId('eraser'), list = byId('restore-list'), tip = byId('tip');
  const modes = document.querySelectorAll('[data-mode]');
  const tools = {
    max: +byId('count').dataset.max,
    mode: 'pen',
    remember: bindPalette(canvas),
    diameter: () => +diameter.value,
    refresh(n, busy, all) {
      counter(n);
      list.disabled = busy || n >= tools.max;
      if (busy) return;
      const { restored } = editState(all);
      const edits = previous.filter(s => s.author === 'human' && isEdit(s)
        && s.kind !== 'restore' && !restored.has(s.seq));
      list.replaceChildren(new Option('恢复以前的擦除', ''));
      for (const s of edits.reverse())
        list.add(new Option(`撤回 #${s.seq} · ${s.erase ? '局部擦除' : '整笔删 #' + s.target}`, s.seq));
      list.hidden = !edits.length;
    },
  };
  const draw = bindDraw(canvas, previous, tools);
  const view = bindView(canvas, { drawing: true, locked: draw.locked });
  list.onchange = () => { if (list.value) draw.restore(+list.value); };
  diameter.oninput = () => { byId('diameter').textContent = diameter.value; };
  for (const button of modes) button.onclick = () => {
    view.pen();
    tools.mode = button.dataset.mode;
    for (const b of modes) b.ariaPressed = String(b === button);
    byId('eraser-settings').hidden = tools.mode !== 'erase';
    tip.hidden = true;
  };
  canvas.addEventListener('pointermove', e => {
    tip.hidden = tools.mode !== 'erase' || view.panning();
    if (tip.hidden) return;
    const rect = tip.parentElement.getBoundingClientRect();
    const size = diameter.value / canvas.width * canvas.getBoundingClientRect().width;
    Object.assign(tip.style, { width: size+'px', height: size+'px',
      left: (e.clientX - rect.left)+'px', top: (e.clientY - rect.top)+'px' });
  });
  canvas.addEventListener('pointerleave', () => { tip.hidden = true; });
  document.addEventListener('keydown', e => {
    if (!(e.ctrlKey || e.metaKey) || e.target.closest('input,select,textarea')) return;
    const key = e.key.toLowerCase();
    if (key === 'z' || key === 'y') {
      e.preventDefault();
      byId(key === 'y' || e.shiftKey ? 'draw-redo' : 'draw-undo').click();
    }
  });
  byId('expand').onclick = event => {
    if (draw.locked() || (draw.hasChanges() && !confirm('扩展会离开本页，丢弃本轮未提交的笔迹。确定继续？')))
      event.preventDefault();
  };
}

if (typeof document !== 'undefined') {
  const canvas = document.getElementById('draw-canvas');
  if (canvas) setup(canvas);
}
