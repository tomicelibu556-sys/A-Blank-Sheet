export function mapPoint(event, rect) {
  return [(event.clientX - rect.left) / rect.width * 1000,
    (event.clientY - rect.top) / rect.height * 700];
}

export function inBounds([x, y]) {
  return Number.isFinite(x) && Number.isFinite(y) && x >= 0 && y >= 0 && x <= 1000 && y <= 700;
}

export function pointerSamples(event) {
  const samples = event.getCoalescedEvents?.();
  return samples?.length ? samples : [event];
}

export function paintStroke(ctx, stroke) {
  ctx.beginPath();
  ctx.lineCap = ctx.lineJoin = 'round';
  ctx.lineWidth = stroke.width;
  ctx.strokeStyle = ctx.fillStyle = stroke.color;
  if (stroke.kind === 'freehand') {
    const [[x, y]] = stroke.points;
    if (stroke.points.length === 1) {
      ctx.arc(x, y, stroke.width / 2, 0, 2 * Math.PI);
      ctx.fill();
      return;
    }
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

export function whitePaper() {
  const paper = document.createElement('canvas');
  paper.width = 1000;
  paper.height = 700;
  const ctx = paper.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, paper.width, paper.height);
  return paper;
}

export function savePng(strokes, background) {
  const paper = whitePaper();
  const ctx = paper.getContext('2d');
  if (background) ctx.drawImage(background, 0, 0);
  for (const s of strokes) paintStroke(ctx, s);
  const link = document.createElement('a');
  link.download = 'A-Blank-Sheet.png';
  link.href = paper.toDataURL('image/png');
  link.click();
}

export function bindDraw(canvas) {
  const { sheetId, revision, strokeLimit, turnLimit } = canvas.dataset;
  const ctx = canvas.getContext('2d');
  const control = key => document.getElementById('draw-' + key);
  const status = control('status');
  const finish = control('finish');
  const confirmFinish = control('finish-confirm');
  const cancelFinish = control('finish-cancel');
  const original = new Image();
  const strokes = [];
  let pointer = null, origin, total = 0, loaded = false, busy = false;
  let { opId, csrf } = canvas.dataset;
  let attempted = null;

  function refresh(message) {
    status.textContent = message ?? `本轮 ${strokes.length} 笔`;
    for (const key of ['undo', 'clear', 'submit', 'submit-finish'])
      control(key).disabled = busy || !loaded || !strokes.length || pointer !== null;
    control('export').disabled = !loaded || pointer !== null;
  }
  function repaint() {
    ctx.drawImage(original, 0, 0);
    for (const stroke of strokes) paintStroke(ctx, stroke);
    refresh();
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
    repaint();
    if (message) refresh(message);
  }

  refresh('正在铺纸…');
  original.onload = () => { loaded = true; repaint(); };
  original.onerror = () => refresh('画纸读取失败，请刷新页面。');
  original.src = `/s/${sheetId}/canvas.svg?rev=${revision}`;

  canvas.addEventListener('pointerdown', event => {
    if (!loaded || busy || event.button !== 0 || pointer !== null || total >= Number(turnLimit)) return;
    const point = mapPoint(event, canvas.getBoundingClientRect());
    if (!inBounds(point)) return;
    canvas.setPointerCapture(event.pointerId);
    pointer = event.pointerId;
    changed();
    if (!strokes.length) origin = event.timeStamp;
    const last = strokes.at(-1);
    const previousEnd = last ? last.start_ms + last.points.at(-1)[2] : 0;
    const stroke = {
      kind: 'freehand', color: document.querySelector('[name=color]:checked').value,
      width: Number(document.querySelector('[name=width]').value),
      start_ms: Math.max(previousEnd, event.timeStamp - origin), points: [[...point, 0]],
    };
    strokes.push(stroke);
    total++;
    paintStroke(ctx, stroke);
    refresh('落笔中…');
    if (total >= Number(turnLimit)) end('本轮已达采样上限，请交棒。');
  });

  function sample(event) {
    if (pointer !== event.pointerId) return;
    const rect = canvas.getBoundingClientRect();
    const s = strokes.at(-1);
    const segment = [s.points.at(-1)];
    for (const e of pointerSamples(event)) {
      const [x, y] = mapPoint(e, rect);
      if (!inBounds([x, y])) return end();
      const [px, py, dt] = s.points.at(-1);
      // A stationary release closes a tap without manufacturing a second sample.
      if (event.type === 'pointerup' && s.points.length === 1 && x === px && y === py) continue;
      const p = [x, y, Math.max(dt, e.timeStamp - origin - s.start_ms)];
      s.points.push(p);
      segment.push(p);
      total++;
      if (total >= Number(turnLimit)) return end('本轮已达采样上限，请交棒。');
      if (s.points.length >= Number(strokeLimit)) return end('此笔已达采样上限，请重新落笔。');
    }
    if (segment.length > 1) paintStroke(ctx, { ...s, points: segment });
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
    changed();
    total -= strokes.pop().points.length;
    repaint();
  };
  control('clear').onclick = () => {
    changed();
    total = strokes.length = 0;
    repaint();
  };
  control('export').onclick = () => savePng(strokes, original);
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
}

if (typeof document !== 'undefined') {
  const canvas = document.getElementById('draw-canvas');
  if (canvas) bindDraw(canvas);
}
