import { appendTurn, editState, resolveScene, paintLayers, inverseCut } from './scene.js';
import { mapPoint, bindPalette, bindView, counter, readHistory } from './controls.js';
import { newPaper, paintStroke, paintScene, savePng } from './paint.js';
import { bindInspector, makeHitTest } from './inspector.js';
import { reflectAcross, mirrorBrushFill } from './symmetry.js';
import { tabDraft } from './drafts.js';
import { bindPrivateDraft } from './private-draft.js';
import { announceRevision, guardWindow } from './window-guard.js';
import { validateHumanStrokes } from '../dsl.mjs';
import { CANVAS, LIMITS, isOperationId, inRange } from '../protocol.mjs';

export { paintStroke, paintScene, whitePaper, savePng } from './paint.js';
export { mapPoint };
export function inBounds([x, y], { width = 1000, height = 700 } = {}) {
  return Number.isFinite(x) && Number.isFinite(y) && x >= 0 && y >= 0 && x <= width && y <= height;
}

export function pointerSamples(event) {
  const samples = event.getCoalescedEvents?.();
  return samples?.length ? samples : [event];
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

export function hitStroke(strokes, point, tolerance = 0, layer = 'base', size = CANVAS) {
  const layers = paintLayers(strokes);
  if (typeof Path2D !== 'undefined') {
    const hit = makeHitTest(layers, document.createElement('canvas').getContext('2d'),size);
    return hit(point,'human',layer,tolerance)?.seq;
  }
  // Headless callers of the original freehand helper may have no DOM.
  const current = layers.find(l=>l.name===layer && (!l.author || l.author==='human'));
  if (!current) return;
  if (current.clipTo !== undefined) {
    const source = layers.find(l=>l.seq===current.clipTo && l.author==='human');
    if (!source || !hitFreehand(source,point,0)) return;
  }
  return hitFreehand(current,point,tolerance);
}

function hitFreehand({runs}, point, tolerance) {
  for (let j=runs.length-1;j>=0;j--) {
    const run = runs[j];
    let masked = false;
    for (let m=run.mask; m; m=m.next) if (m.stroke.author==='human' && m.stroke.points &&
      touches(m.stroke, inverseCut(m,point))) { masked=true; break; }
    if (!masked) for (let i=run.strokes.length-1; i>=0; i--) {
      const s = run.strokes[i];
      if (s.author==='human' && s.points && s.opacity!==0 && touches(s,point,tolerance)) return s.seq;
    }
  }
}

const samples = group => group.reduce((n,s) => n + (s.points ?? s.patch?.points ?? []).length, 0);

export function bindDraw(canvas, previous = [], tools = {}) {
  const { sheetId, revision } = canvas.dataset;
  const turnLimit = Number(canvas.dataset.turnLimit ?? LIMITS.HUMAN_POINTS_PER_TURN);
  const byteLimit = Number(canvas.dataset.byteLimit ?? LIMITS.HUMAN_BODY_BYTES);
  const size = canvas.width ? canvas : CANVAS;
  const ctx = canvas.getContext('2d');
  const control = key => document.getElementById('draw-' + key);
  const status = control('status');
  const finish = control('finish');
  const confirmFinish = control('finish-confirm');
  const cancelFinish = control('finish-cancel');
  // One undo step can contain a pair of paths or several COPY actions.
  // Only the private tab knows the groups. The server receives ordinary actions.
  let steps = [], redo = [], strokes = [], history = previous;
  let { opId, csrf } = canvas.dataset;
  let pointer = null, origin, total = 0, busy = false, frame, backing, cached, axis, reflect;
  let attempted = null, draftWarning = '', brushState, submitted = false;
  const locked = () => busy || pointer !== null;
  const scene = () => history;
  const snapshot = () => ({steps, redo, attempted, opId, brushState:tools.snapshot?.()});
  const stale = () => tools.guard?.stale() || submitted;

  function rebuild() {
    strokes = steps.flat();
    history = appendTurn(previous, strokes, 'human');
    total = samples(strokes);
  }
  function persist() {
    if (!tools.draft || submitted || tools.vault?.parked()) return;
    if (tools.vault?.active()) {
      draftWarning = '';
      tools.vault.change();
      return;
    }
    draftWarning = tools.draft.save(snapshot()) ? '' :
      '本标签页未能保存最新草稿，刷新或离开前请先另存。';
  }
  function resume(draft = tools.draft?.load(), encrypted = false) {
    if (!draft) return;
    try {
      const groups = [...draft.steps, ...draft.redo.slice().reverse()];
      if (!groups.every(group=>Array.isArray(group) && group.length)) throw new Error();
      const raw = groups.flat();
      if (raw.length) {
        const checked = validateHumanStrokes(raw, size);
        if (!checked.ok || samples(raw)>turnLimit) throw new Error();
        resolveScene(appendTurn(previous,checked.strokes,'human'), size);
        let i = 0;
        for (const group of groups) for (let j=0; j<group.length; j++) group[j] = checked.strokes[i++];
      }
      steps = draft.steps;
      redo = draft.redo;
      brushState = draft.brushState;
      if (encrypted) {
        // The previous page may have closed while offline. Bind a fresh
        // attempt to the current page, after validating all undo groups.
        origin = undefined;
        attempted = null;
        opId = crypto.randomUUID();
        draftWarning = '';
      } else if (isOperationId(draft.opId)) {
        opId = draft.opId;
        attempted = draft.attempted;
      }
      rebuild();
      if (encrypted) return true;
      if (groups.length) return '已恢复本标签页尚未交棒的草稿。';
    } catch {
      if (encrypted) return false;
      return '上次草稿无法还原，当前仅显示已交棒的画面。';
    }
  }
  function refresh(message) {
    status.textContent = [message, draftWarning].filter(Boolean).join(' ');
    for (const key of ['undo', 'clear'])
      control(key).disabled = locked() || !strokes.length;
    for (const key of ['submit', 'submit-finish'])
      control(key).disabled = stale() || locked() || !strokes.length;
    control('redo').disabled = locked() || !redo.length;
    control('export').disabled = locked();
    tools.refresh?.(strokes.length, locked(), history);
  }
  function repaint(message) {
    if (frame) cancelAnimationFrame(frame);
    frame = null;
    paintScene(ctx, history, canvas);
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
    const group = steps.at(-1);
    fitFills(group);
    // Playback visits the two ordinary records in sequence. Allow the next
    // gesture to start immediately, keeping all original sample intervals.
    if (group.length === 2) origin -= group[0].points.at(-1)[2];
    persist();
    repaint(message);
  }
  function add(group) {
    changed();
    redo.length = 0;
    steps.push(group);
    rebuild();
  }
  function apply(action) {
    if (locked()) return false;
    const checked = validateHumanStrokes(Array.isArray(action) ? action : [action], size);
    if (!checked.ok) throw new Error(checked.error.message);
    if (total + samples(checked.strokes) > turnLimit) throw new Error('本轮采样点过多，请分轮修改。');
    resolveScene(appendTurn(previous, strokes.concat(checked.strokes), 'human'), size);
    add(checked.strokes);
    persist();
    repaint();
    return true;
  }
  function restore(target) {
    try { apply({ kind:'restore', target }); }
    catch (error) { refresh(error.message); }
  }
  function pen() {
    const erase = tools.mode === 'erase';
    const style = tools.style?.(erase) ?? {};
    if (erase) return { ...style, erase:true, width:tools.diameter() };
    const width = Number(document.querySelector('[name=width]').value);
    if (!inRange(width,1,200)) throw new Error('线宽应为 1–200 像素，可以用小数。');
    const color = document.querySelector('[name=color]:checked').value;
    const opacity = Number(document.querySelector('[name=opacity]').value);
    if (opacity < 1) style.opacity = opacity;
    tools.remember?.(color);
    return { ...style, color, width };
  }
  function fitFills([s,twin]) {
    const previousCoords = s.fill?.coords;
    const fitted = tools.fitFill?.(s);
    if (!twin || !s.fill) return true;
    const fill = mirrorBrushFill(s,axis,reflect,size,fitted);
    if (!fill) {
      s.fill.coords = previousCoords;
      return false;
    }
    // appendTurn shares each fill object with the in-progress frame.
    if (twin.fill) twin.fill.coords = fill.coords;
    else twin.fill = fill;
    return true;
  }
  function renderStroke(group) {
    if (!cached) return paintScene(ctx, history, canvas);
    ctx.drawImage(backing,0,0);
    for (const s of group) paintStroke(ctx,s);
  }
  canvas.addEventListener('pointerdown', event => {
    if (locked() || event.button !== 0) return;
    const rect = canvas.getBoundingClientRect();
    const point = mapPoint(event, rect, canvas);
    if (!inBounds(point, canvas)) return;
    let style;
    try {
      if (tools.mode === 'delete') {
        const layer = tools.style?.(true).layer ?? 'base';
        const target = tools.hit ? tools.hit(point,'human',layer)?.seq :
          hitStroke(history,point,3*size.width/rect.width,layer,size);
        if (!target) return refresh('请点在当前图层中自己可见的笔迹上。');
        return apply({kind:'delete',target});
      }
      if (total >= turnLimit) return refresh('本轮已达采样上限，请交棒。');
      style = pen();
      axis = !style.erase && tools.symmetry?.();
    } catch (e) { return refresh(e.message); }
    if (axis && total+2 > turnLimit) return refresh('剩余采样不足两笔，请关闭对称或先交棒。');
    reflect = axis && reflectAcross(axis);
    const other = reflect && reflect(...point);
    if (other && !inBounds(other,size)) return refresh('镜像起点超出纸面，请移动对称轴或换个起点。');
    const last = strokes.findLast(s => s.points);
    const previousEnd = last ? last.start_ms + last.points.at(-1)[2] : 0;
    // PointerEvent timestamps restart on reload. Continue at the previous
    // sampled end, without adding the time spent away from the paper.
    const start = last ? origin ?? event.timeStamp - previousEnd : event.timeStamp;
    const first = {kind:'freehand', ...style,
      start_ms:Math.max(previousEnd,event.timeStamp-start),points:[[...point,0]]};
    const group = [first];
    if (other) {
      const twin = {...first,points:[[...other,0]]};
      delete twin.fill;
      group.push(twin);
    }
    if (!fitFills(group)) return refresh('镜像渐变超出纸面，请调整渐变范围或对称轴。');
    origin = start;
    canvas.setPointerCapture(event.pointerId);
    pointer = event.pointerId;
    // A translucent path must be blended only once, including where it doubles
    // back. A new mark on the flat paper goes above the cached scene. Layers
    // and erasers must instead be composed in their actual paint order.
    cached = canvas.width && !style.erase && !style.layer &&
      !history.some(s=>s.kind==='layer' || s.displayLayer);
    if (cached) {
      backing ??= newPaper(canvas);
      backing.getContext('2d').drawImage(canvas, 0, 0);
    }
    add(group);
    renderStroke(group);
    refresh(other ? '对称落笔中…' : style.erase ? '擦除中…' : '落笔中…');
    if (total+group.length > turnLimit) end('本轮已达采样上限，请交棒。');
  });

  function sample(event) {
    if (pointer !== event.pointerId) return;
    const rect = canvas.getBoundingClientRect();
    const group = steps.at(-1), [s,twin] = group;
    for (const e of pointerSamples(event)) {
      const [x, y] = mapPoint(e, rect, canvas);
      if (!inBounds([x, y], canvas)) return end();
      const [px, py, dt] = s.points.at(-1);
      if (event.type === 'pointerup' && s.points.length === 1 && x === px && y === py) continue;
      const time = Math.max(dt, e.timeStamp - origin - s.start_ms);
      if (twin) {
        const other = reflect(x,y);
        if (!inBounds(other,size)) return end('镜像到达纸边，两笔已一起收笔。');
        twin.points.push([...other,time]);
        history.at(-1).start_ms = twin.start_ms = s.start_ms+time;
      }
      s.points.push([x,y,time]);
      total += group.length;
      if (total+group.length > turnLimit) return end('本轮已达采样上限，请交棒。');
    }
    if (event.type === 'pointermove' && !frame) frame = requestAnimationFrame(() => {
      frame = null;
      fitFills(group);
      renderStroke(group);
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
  function rewind(step) {
    if (locked()) return;
    changed();
    step();
    rebuild();
    persist();
    repaint();
  }
  control('undo').onclick = () => {
    if (steps.length) rewind(()=>redo.push(steps.pop()));
  };
  control('redo').onclick = () => {
    if (redo.length) rewind(()=>steps.push(redo.pop()));
  };
  control('clear').onclick = () => rewind(()=>{
    while (steps.length) redo.push(steps.pop());
  });
  control('export').onclick = () => savePng(scene(), canvas);
  finish.onclick = event => {
    if (stale()) return event.preventDefault();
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
  confirmFinish.onsubmit = async event => {
    event.preventDefault();
    if (stale() || locked() || confirmFinish.hidden) return;
    // This confirmation discards this window's work only on success. Keep
    // the canvas and its export controls alive on conflicts and network errors.
    persist();
    busy = true;
    refresh('正在结画…');
    let message;
    try {
      if (tools.vault?.active() && !await tools.vault.canSubmit()) {
        message = '加密保存未完成，请重试或先另存。';
        return;
      }
      const body = new URLSearchParams(new FormData(confirmFinish));
      body.set('reply','json');
      const response = await fetch(confirmFinish.action, {method:'POST', body});
      if (response.ok) {
        const result = await response.json();
        if (result.status !== 'finished') throw new Error();
        submitted = true;
        tools.draft?.clear();
        tools.vault?.submitting();
        announceRevision(sheetId, result.revision);
        return location.assign(result.location);
      }
      if (response.status === 409) tools.guard?.conflict();
      message = '未能结画，旧稿已留在本页。请先核对画纸。';
    } catch {
      message = '未能确认结画结果，笔迹已保留。请先核对画纸。';
    } finally {
      busy = false;
      refresh(message);
    }
  };

  async function submit(action) {
    if (stale() || busy || pointer !== null || !strokes.length) return;
    confirmFinish.hidden = true;
    if (attempted && attempted !== action) changed();
    const body = JSON.stringify({ csrf, op_id: opId, action, expected_revision: Number(revision), strokes });
    if (total > turnLimit || new TextEncoder().encode(body).byteLength > byteLimit)
      return refresh('本轮数据过大。请先导出 PNG 留存，撤销部分操作后分轮交棒。');
    attempted = action;
    persist();
    busy = true;
    let message;
    refresh('正在提交…');
    try {
      if (tools.vault?.active() && !await tools.vault.canSubmit()) {
        message = '加密保存未完成，请重试或先另存。';
        return;
      }
      const response = await fetch(`/api/sheets/${sheetId}/human-turn`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body,
      });
      const data = await response.json();
      if (response.ok && data.location) {
        submitted = true;
        tools.draft?.clear();
        tools.vault?.submitting();
        announceRevision(sheetId, data.revision);
        return location.assign(data.location);
      }
      if (response.status === 409 && ['STALE_REVISION','FINISHED','WRONG_TURN','OP_CONFLICT'].includes(data.code)) {
        tools.guard?.conflict();
        message = '本轮未提交，请先查看更新。';
      } else if (response.status === 403 && data.code === 'CSRF_EXPIRED' && data.csrf) {
        csrf = data.csrf;
        message = '服务已重启，笔迹已保留。请再次点击原按钮确认提交。';
      } else message = data.message ?? '提交失败，笔迹已保留。';
    } catch {
      message = '网络中断，笔迹已保留。请点击原按钮重试。';
    } finally {
      busy = false;
      refresh(message);
    }
  }
  control('submit').onclick = () => submit('commitTurn');
  control('submit-finish').onclick = () => submit('commitAndFinish');
  window.addEventListener('pagehide',()=>{
    if (!submitted && !tools.vault?.active() && (steps.length || redo.length)) persist();
  });
  repaint(resume());
  function onStale() {
    // The warning moves the paper. Finish any active gesture before more
    // samples arrive so its final segment cannot jump with the layout.
    end();
    confirmFinish.hidden = true;
    if (steps.length || redo.length) persist();
    refresh('这份旧稿仅在本页试画。');
  }
  function recover(data) {
    if (locked() || !resume(data,true)) return false;
    confirmFinish.hidden = true;
    repaint('已恢复加密草稿。可继续绘画。');
    return true;
  }
  return { locked, restore, apply, scene, brushState, hasChanges: () => strokes.length > 0, snapshot, onStale, recover };
}

function setup(canvas) {
  const byId = id => document.getElementById(id);
  const previous = readHistory();
  const diameter = byId('eraser'), list = byId('restore-list'), tip = byId('tip');
  const modes = document.querySelectorAll('[data-mode]');
  let inspector;
  const tools = {
    draft: tabDraft(canvas.dataset.sheetId,'human',canvas.dataset.revision),
    snapshot: () => inspector?.snapshot(),
    mode: 'pen',
    remember: bindPalette(canvas),
    diameter: () => +diameter.value,
    symmetry: () => inspector.symmetry(),
    style: erase => inspector.style(erase),
    fitFill: stroke => inspector.fitFill(stroke),
    hit: (...args) => inspector.hit(...args),
    refresh(n, busy, all) {
      counter(n);
      list.disabled = busy;
      if (busy) return;
      inspector?.refresh();
      const { restored } = editState(all);
      const edits = previous.filter(s => s.author === 'human' && (s.erase || s.kind === 'delete')
        && !restored.has(s.seq));
      list.replaceChildren(new Option('恢复以前的擦除', ''));
      for (const s of edits.reverse())
        list.add(new Option(`撤回 #${s.seq} · ${s.erase ? '局部擦除' : '整笔删 #' + s.target}`, s.seq));
      list.hidden = !edits.length;
    },
  };
  const draw = bindDraw(canvas, previous, tools);
  tools.guard = guardWindow({sheetId:canvas.dataset.sheetId, revision:canvas.dataset.revision,
    author:'human', snapshot:draw.snapshot, onStale:draw.onStale});
  const view = bindView(canvas, { drawing:true, locked:draw.locked,
    selecting:()=>inspector?.selecting(), hit:p=>inspector?.hit(p), moved:()=>tools.vault?.change() });
  inspector = bindInspector({ author:'human', surface:canvas, view, scene:draw.scene, apply:draw.apply,
    active:()=>!draw.locked(), status:message=>byId('draw-status').textContent=message });
  inspector.resume(draw.brushState);
  tools.vault = bindPrivateDraft({
    sheet:canvas.dataset.sheetId, role:'human', revision:canvas.dataset.revision, session:tools.draft,
    locked:draw.locked, hasWork:()=>draw.hasChanges() || !!draw.snapshot().redo.length,
    snapshot() {
      const {steps,redo,brushState} = draw.snapshot();
      return {steps,redo,brushState,viewport:view.position(),mode:tools.mode,
        diameter:diameter.value,grid:byId('grid').value};
    },
    resume(data) {
      if (!draw.recover(data)) return false;
      if (data.diameter) diameter.value = byId('diameter').textContent = data.diameter;
      inspector.resume(data.brushState);
      const grid = byId('grid');
      grid.value = data.grid ?? 'off';
      grid.onchange();
      view.restore(data.viewport);
      ([...modes].find(b=>b.dataset.mode===data.mode) ?? modes[0]).click();
      return true;
    },
  });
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
    tip.hidden = tools.mode !== 'erase' || view.panning() || inspector.selecting();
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
    if (tools.guard.stale() || draw.locked()) return event.preventDefault();
    if (draw.hasChanges() && !confirm('扩展会在新窗口打开。当前未提交的笔迹无法带到新纸。确定继续？'))
      return event.preventDefault();
    event.currentTarget.target = draw.hasChanges() ? '_blank' : '_self';
    event.currentTarget.rel = 'noopener noreferrer';
  };
}

if (typeof document !== 'undefined') {
  const canvas = document.getElementById('draw-canvas');
  if (canvas) setup(canvas);
}
