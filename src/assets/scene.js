import { inRange, isName, isStyle, LIMITS } from '../protocol.mjs';

// History is append-only. All lookups use the original sequence number,
// including when a shape has moved, a layer was renamed, or a copy was edited.
export function editState(strokes) {
  const restored = new Set(), deleted = new Set();
  for (const s of strokes) if (s.kind === 'restore') restored.add(s.target);
  for (const s of strokes)
    if (s.kind === 'delete' && !restored.has(s.seq)) deleted.add(s.target);
  return { restored, deleted };
}

function reject(seq, message) {
  throw Object.assign(new Error(message), { seq });
}

function coordinates(s, visit) {
  if (s.points) {
    for (const [x, y] of s.points) visit(x, y);
  } else {
    for (const c of s.commands)
      for (let i = 1; i < c.length; i += 2) visit(c[i], c[i + 1]);
  }
}

function checkShape(s, size, seq) {
  if (s.erase ? !inRange(s.width, 1, LIMITS.ERASER_MAX) : !isStyle(s) || (s.noStroke && !s.fill))
    reject(seq, '画笔、填色或缩放后的线宽、柔边和渐变半径无效。');
  if (s.group !== undefined && (!isName(s.group) || s.group === 'NONE')) reject(seq, '组合名称无效。');
  const check = (x, y) => {
    if (!inRange(x, 0, size.width) || !inRange(y, 0, size.height)) reject(seq, '修改后的路径或渐变坐标超出纸面。');
  };
  if (s.kind === 'freehand') {
    if (!Array.isArray(s.points) || !s.points.length
      || s.points.some(p => !Array.isArray(p) || !inRange(p.length, 2, 3))) reject(seq, '手绘路径无效。');
  } else {
    if (!Array.isArray(s.commands) || s.commands.length < (s.erase ? 1 : 2)
      || s.commands.some((c, i) => !Array.isArray(c) || (i ? !['L','Q'].includes(c[0]) : c[0] !== 'M')
        || c.length !== (c[0] === 'Q' ? 5 : 3))) reject(seq, '矢量路径无效。');
  }
  coordinates(s, check);
  const c = s.fill?.coords;
  if (c?.length) check(c[0], c[1]);
  if (c?.length === 4) check(c[2], c[3]);
}

// Edits are stored in the coordinate system of the paper at edit time.
// A later enlargement offsets both the old path and its edit independently.
function localize(ink, event, patch) {
  const dx = (ink.clip?.x ?? 0) - (event.clip?.x ?? 0);
  const dy = (ink.clip?.y ?? 0) - (event.clip?.y ?? 0);
  const s = { ...ink };
  if (event.clip) s.clip = event.clip;
  else delete s.clip;
  if (patch.points) {
    s.kind = 'freehand';
    s.points = patch.points;
    delete s.commands;
  } else if (patch.commands) {
    s.kind = 'vector';
    s.commands = patch.commands;
    delete s.points;
    delete s.start_ms;
  }
  if (dx || dy) {
    const shift = (x,y) => [x+dx, y+dy];
    if (!patch.commands && !patch.points) mapPath(s,shift);
    if (patch.fill === undefined) mapFill(s,shift,1);
  }
  if (patch.fill) s.fill = patch.fill;
  return s;
}

function mapPath(s, xy) {
  if (s.points) s.points = s.points.map(([x,y,...t]) => [...xy(x,y), ...t]);
  else s.commands = s.commands.map(([op,x,y,u,v]) =>
    op === 'Q' ? [op, ...xy(x,y), ...xy(u,v)] : [op, ...xy(x,y)]);
}

function mapFill(s, xy, factor) {
  if (s.fill?.type === 'linear') {
    const [x,y,u,v] = s.fill.coords;
    s.fill = { ...s.fill, coords: [...xy(x,y), ...xy(u,v)] };
  } else if (s.fill?.type === 'radial') {
    const [x,y,r] = s.fill.coords;
    s.fill = { ...s.fill, coords: [...xy(x,y), r * factor] };
  }
}

function center(shapes) {
  let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity;
  for (const s of shapes) coordinates(s, (x,y) => {
    left = Math.min(left,x);
    right = Math.max(right,x);
    top = Math.min(top,y);
    bottom = Math.max(bottom,y);
  });
  return [(left+right)/2,(top+bottom)/2];
}

function revise(event, originals, size) {
  const { patch, seq } = event;
  const { dx = 0, dy = 0, scale = 1, rotate = 0, pivot } = patch;
  if (!inRange(dx,-8192,8192) || !inRange(dy,-8192,8192) || !inRange(scale,.001,1000) ||
      !inRange(rotate,-36000,36000) || (pivot !== undefined && (!Array.isArray(pivot) ||
        pivot.length !== 2 || !pivot.every(Number.isFinite) || (size &&
          (!inRange(pivot[0],0,size.width) || !inRange(pivot[1],0,size.height))))))
    reject(seq, '移动、缩放或旋转参数无效。');
  const transform = dx || dy || scale !== 1 || rotate;
  const rebase = transform || patch.points || patch.commands || patch.fill?.coords?.length;
  const shapes = originals.map(s => rebase ? localize(s, event, patch) : { ...s });
  if (transform) {
    const [cx,cy] = pivot ?? ((scale !== 1 || rotate) ? center(shapes) : [0,0]);
    const radians = rotate * Math.PI / 180;
    const cos = scale * Math.cos(radians), sin = scale * Math.sin(radians);
    // Suppress sub-pixel roundoff at 90° without snapping freehand samples.
    const clean = v => Math.abs(v - Math.round(v)) < 1e-9 ? Math.round(v) : v;
    const xy = (x,y) => [
      clean(cx + (x-cx)*cos - (y-cy)*sin + dx),
      clean(cy + (x-cx)*sin + (y-cy)*cos + dy),
    ];
    for (const s of shapes) {
      mapPath(s,xy);
      mapFill(s,xy,scale);
      s.width *= scale;
      if (s.blur) s.blur *= scale;
    }
  }
  for (const s of shapes) {
    if (event.kind === 'copy') {
      s.seq = event.seq;
      s.turn_no = event.turn_no;
      delete s.group;
    }
    if (patch.fill === null) delete s.fill;
    else if (patch.fill && !rebase) s.fill = patch.fill;
    if (patch.group === null) delete s.group;
    for (const key of ['width','color','opacity','blur','cap','closed','noStroke','group'])
      if (patch[key] !== undefined && patch[key] !== null) s[key] = patch[key];
    if (s.fill) s.closed = true;
    if (s.noStroke && patch.width === undefined) s.width = Math.min(200,Math.max(1,s.width));
    if (size) checkShape(s, s.clip ?? size, seq);
  }
  return shapes;
}

const base = Object.freeze({ name:'base', author:null, order:0, seq:0, opacity:1, visible:true, locked:false });
const layerKey = (author, name) => author + ':' + name;
const byDepth = (a,b) => a.order - b.order || a.seq - b.seq;
function updateLayer(layers, orders, event) {
  const { layer:name, author, op, value, seq } = event;
  const key = layerKey(author, name);
  const layer = layers.get(key);
  if (!isName(name) || name === 'base') reject(seq, '请使用独立图层名称，默认纸面不可修改。');
  if (op === 'new') {
    if (layer) reject(seq, '已有同名图层。');
    // Only positive depths affect NEW. Avoid rescanning every layer for each
    // creation on a sheet with many layers at the same depth.
    const counts = orders.get(author) ?? new Uint32Array(101);
    const order = Math.min(100,Math.max(1,counts.findLastIndex(n=>n>0)+1));
    counts[order]++;
    orders.set(author,counts);
    layers.set(key, { ...base, author, name, seq, order });
    return;
  }
  if (!layer) reject(seq, '请先建立自己的图层。');
  if (layer.locked && op !== 'locked') reject(seq, '请先解锁图层。');
  if (op === 'rename') {
    if (!isName(value) || value === 'base' || layers.has(layerKey(author, value)))
      reject(seq, '新图层名称无效或已存在。');
    layers.delete(key);
    layer.name = value;
    layers.set(layerKey(author, value), layer);
  } else if (op === 'order' && Number.isInteger(value) && inRange(value,-100,100)) {
    const counts = orders.get(author);
    if (layer.order > 0) counts[layer.order]--;
    if (value > 0) counts[value]++;
    layer.order = value;
  } else if ((op === 'opacity' && inRange(value,0,1)) ||
      (['visible','locked'].includes(op) && typeof value === 'boolean')) layer[op] = value;
  else reject(seq, '图层设置无效。');
}

// Structured input is normalized by dsl.mjs. Resolve in sequence, so locks,
// ownership and targets are checked at the exact point of every operation.
// Records reference layer objects by identity, never by a stale display name.
export function resolveScene(strokes, size, observe) {
  const layers = new Map(), orders = new Map(), records = new Map(), deletes = new Map();
  const hidden = new Set();
  let turn, expanded = 0;
  function writable(layer, seq) {
    if (!layer) reject(seq, '找不到自己的图层，请先新建。');
    if (layer.locked) reject(seq, '请先解锁图层「' + layer.name + '」。');
    return layer;
  }
  function destination(e, name = 'base') {
    return name === 'base' ? base : writable(layers.get(layerKey(e.author,name)), e.seq);
  }
  function target(e, id, action) {
    const r = records.get(id);
    if (!r || r.ink.author !== e.author || r.ink.erase || hidden.has(id))
      reject(e.seq, '只能' + action + '自己尚未删除的笔迹。');
    writable(r.layer, e.seq);
    return r;
  }
  for (let i = 0; i < strokes.length; i++) {
    const raw = strokes[i];
    if (raw.kind === 'hidden') continue;
    const e = raw.seq === undefined ? { ...raw, seq: i+1 } : raw;
    const { seq, author, kind } = e;
    if (e.turn_no !== turn) { turn = e.turn_no; expanded = 0; }
    if (kind === 'layer') {
      updateLayer(layers, orders, e);
    } else if (kind === 'delete') {
      target(e, e.target, '删除');
      hidden.add(e.target);
      deletes.set(seq,e);
    } else if (kind === 'restore') {
      const deletion = deletes.get(e.target);
      const r = records.get(deletion?.target ?? e.target);
      if (!r || hidden.has(e.target) || r.ink.author !== author || (!deletion && !r.ink.erase))
        reject(seq, '只能恢复自己尚未撤销的擦除或删除。');
      writable(r.layer,seq);
      hidden.add(e.target);
      if (deletion) hidden.delete(deletion.target);
    } else if (kind === 'edit' || kind === 'copy') {
      const { targets, patch } = e;
      if (!Array.isArray(targets) || targets.length === 0 || new Set(targets).size !== targets.length ||
        !patch || ((kind === 'copy' || patch.points || patch.commands) && targets.length !== 1) ||
        (patch.points && patch.commands)) reject(seq, '修改对象或路径无效。');
      const originals = targets.map(id => target(e, id, kind === 'copy' ? '复制' : '修改'));
      // A tiny COPY or batch EDIT can expand a very large earlier path.
      // Limit that derived work, without counting ordinary drawing commands.
      for (const { ink } of originals)
        expanded += (patch.points ?? patch.commands ?? ink.points ?? ink.commands).length;
      if (expanded > 4_000_000) reject(seq, '本轮展开的修改或复制过大，请分轮进行。');
      const layer = patch.layer === undefined ? null : destination(e,patch.layer);
      const revised = revise(e, originals.map(r=>r.ink), e.clip ?? size);
      for (const [j, ink] of revised.entries())
        records.set(ink.seq,{ ink, layer:layer ?? originals[j].layer });
    } else if (kind === 'freehand' || kind === 'vector') {
      let layer;
      if (e.displayLayer) {
        // Only the server's sanitized projection contains displayLayer. The
        // input schema never accepts this field from a drawing client.
        const key = layerKey(author,e.layer);
        layer = layers.get(key) ?? { ...e.displayLayer, name:e.layer, author };
        layers.set(key,layer);
      } else layer = destination(e,e.layer);
      if (size) checkShape(e,e.clip ?? size,seq);
      records.set(seq,{ ink:e, layer });
    } else reject(seq, '未知绘画操作。');
    // A turn replay needs the same ownership, layer identities and revisions
    // as a full render. The observer reads the live maps synchronously, once
    // per operation, without re-resolving every prefix of a long turn.
    if (observe) {
      const layer = kind === 'layer' && layers.get(layerKey(author, e.op === 'rename' ? e.value : e.layer));
      const changed = layer ? [] : kind === 'edit' ? e.targets : kind === 'delete' ? [e.target]
        : kind === 'restore' ? [deletes.get(e.target)?.target ?? e.target] : [seq];
      observe(e, changed, layer, records, hidden);
    }
  }

  const visible = [];
  for (const [seq,{ ink,layer }] of records) {
    if (hidden.has(seq)) continue;
    visible.push((ink.layer ?? 'base') === layer.name ? ink : { ...ink, layer:layer.name });
  }
  return { strokes:visible, layers:[...layers.values()].sort(byDepth) };
}

// Each run shares the same later erasers. A later stroke goes above an earlier
// cut, and overlapping strokes keep their original (interleaved) paint order.
function runsForLayer(strokes) {
  const erasers = new Map(), runs = [];
  for (let i = strokes.length - 1; i >= 0; --i) {
    const s = strokes[i];
    const mask = erasers.get(s.author);
    if (s.erase) {
      erasers.set(s.author, { stroke: s, next: mask });
      continue;
    }
    if (!runs.length || runs.at(-1).mask !== mask) runs.push({ strokes: [], mask });
    runs.at(-1).strokes.push(s);
  }
  for (const run of runs) run.strokes.reverse();
  return runs.reverse();
}

// A pen tap paints the pen dot, except for a fill-only brush. Fully invisible
// records stay editable but must not split mask runs or change compositing.
export const hasVisibleFill = s => s.fill?.opacity && (s.noStroke || s.points?.length !== 1);
export const paintsInk = s => s.erase || (!s.noStroke && s.opacity !== 0) || hasVisibleFill(s);

export function paintLayers(strokes) {
  const scene = resolveScene(strokes);
  const layers = [base, ...scene.layers].filter(l => l.visible && l.opacity > 0).sort(byDepth);
  const content = new Map(layers.map(l => [layerKey(l.author,l.name), []]));
  for (const s of scene.strokes) {
    if (!paintsInk(s)) continue;
    const key = !s.layer || s.layer === 'base' ? layerKey(null,'base') : layerKey(s.author,s.layer);
    content.get(key)?.push(s);
  }
  return layers.map(l => ({ ...l, runs:runsForLayer(content.get(layerKey(l.author,l.name))) }));
}

export const paintingRuns = strokes => paintLayers(strokes).flatMap(l => l.runs);

// Preserve stable sequence numbers for editing without disclosing the other
// artist's earlier path revisions, hidden layers, or deleted strokes.
export function editingHistory(strokes, author) {
  const projected = new Map();
  for (const { runs, ...layer } of paintLayers(strokes)) {
    function include(s) {
      if (s.author === author) return;
      projected.set(s.seq, layer.name === 'base' ? s : { ...s, displayLayer:layer });
    }
    for (const run of runs) {
      for (const s of run.strokes) include(s);
      if (run.mask?.stroke.author !== author)
        for (let e = run.mask; e && !projected.has(e.stroke.seq); e=e.next) include(e.stroke);
    }
  }
  return strokes.map(s => s.author === author ? s : projected.get(s.seq) ??
    { kind:'hidden', seq:s.seq, turn_no:s.turn_no });
}

export function appendTurn(previous, pending, author) {
  const turn_no = (previous.at(-1)?.turn_no ?? 0) + 1;
  return previous.concat(pending.map((s, i) => ({ ...s, author, turn_no, seq: previous.length + i + 1 })));
}

export const isEdit = s => s.erase || ['delete','restore','edit','copy','layer'].includes(s.kind);
