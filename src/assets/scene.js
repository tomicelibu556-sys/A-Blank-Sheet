import { BLENDS, inRange, isName, isSoft, isStyle, LIMITS } from '../protocol.mjs';

// Only mark newly normalized operations. Existing events keep their original
// paper-relative erasers, including old copies that started with no cuts.
export function currentInk(s) {
  return s.kind === 'edit' || s.kind === 'copy' ? { ...s, followCuts:true } : s;
}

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
  if (s.soft !== undefined && (s.erase || !isSoft(s.soft)))
    reject(seq,'局部柔化缩放后半径须为 1–1024，强度须为 0.25–48。');
  if (s.erase ? !inRange(s.width, 1, LIMITS.ERASER_MAX) : !isStyle(s) || (s.noStroke && !s.fill))
    reject(seq, '画笔、填色或缩放后的线宽、柔边和渐变半径无效。');
  if (s.group !== undefined && (!isName(s.group) || s.group === 'NONE')) reject(seq, '组合名称无效。');
  const check = (x, y) => {
    // Display-only masks can extend above or to the left of their anchor.
    const relative = s.erase && s.cutOnly;
    if (!inRange(x, relative ? -size.width : 0, size.width) ||
        !inRange(y, relative ? -size.height : 0, size.height)) reject(seq, '修改后的路径或渐变坐标超出纸面。');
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
    if (patch.soft === undefined) mapSoft(s,shift,1);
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

function mapSoft(s,xy,factor) {
  if (!s.soft) return;
  const [x,y] = xy(s.soft.x,s.soft.y);
  s.soft = { x,y,radius:s.soft.radius*factor,blur:s.soft.blur*factor };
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

// Include control points, square caps and the blur halo. An unrelated eraser
// should never travel out of a hidden layer alongside a copied mark.
export function bounds(s) {
  const {x=0,y=0} = s.clip ?? {};
  const r = s.width*(s.cap === 'square' ? Math.SQRT1_2 : .5) + ((s.blur ?? 0)+(s.soft?.blur ?? 0))*4;
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  coordinates(s,(a,b) => {
    left = Math.min(left,a);
    top = Math.min(top,b);
    right = Math.max(right,a);
    bottom = Math.max(bottom,b);
  });
  return {left:x+left-r,top:y+top-r,right:x+right+r,bottom:y+bottom+r};
}

// Canvas and SVG use the same six coefficients. The linear part is always a
// uniform scale and rotation, so a round eraser stays round after composition.
const identity = [1,0,0,1,0,0];
const clean = v => Math.abs(v - Math.round(v)) < 1e-9 ? Math.round(v) : v;

function composeCut([a,b,,,x,y], [c,d,,,u,v], seq) {
  const cos = a*c - b*d, sin = b*c + a*d;
  const dx = a*u - b*v + x, dy = b*u + a*v + y;
  // A dot with an explicit replacement width could otherwise be scaled
  // repeatedly until a mask overflows or the inverse becomes singular.
  if (!inRange(Math.hypot(cos,sin),1e-6,65536) || !inRange(dx,-1e9,1e9) || !inRange(dy,-1e9,1e9))
    reject(seq, '擦痕的累计变换过大或过小。');
  return [cos,sin,-sin,cos,dx,dy];
}

export function inverseCut(node, point) {
  if (!node.matrix) return point;
  const [a,b,,,x,y] = node.matrix, r = a*a + b*b;
  const u = point[0] - x, v = point[1] - y;
  return [(a*u+b*v)/r,(a*v-b*u)/r];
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
  // A style-only change must not uncover the clipped edges of an older paper.
  for (const s of shapes) {
    if (patch.soft === null) delete s.soft;
    else if (patch.soft) {
      s.soft = patch.soft;
      const dx = (event.clip?.x ?? 0) - (s.clip?.x ?? 0);
      const dy = (event.clip?.y ?? 0) - (s.clip?.y ?? 0);
      if (dx || dy) mapSoft(s,(x,y)=>[x+dx,y+dy],1);
    }
  }
  let matrix;
  if (transform) {
    const [cx,cy] = pivot ?? ((scale !== 1 || rotate) ? center(shapes) : [0,0]);
    const radians = rotate * Math.PI / 180;
    const cos = scale * Math.cos(radians), sin = scale * Math.sin(radians);
    // Suppress sub-pixel roundoff at 90° without snapping freehand samples.
    const xy = (x,y) => [
      clean(cx + (x-cx)*cos - (y-cy)*sin + dx),
      clean(cy + (x-cx)*sin + (y-cy)*cos + dy),
    ];
    // A later paper enlargement translates the edit's local pivot, too.
    const x = cx + (event.clip?.x ?? 0), y = cy + (event.clip?.y ?? 0);
    matrix = [clean(cos),clean(sin),clean(-sin),clean(cos),
      clean(x - x*cos + y*sin + dx), clean(y - x*sin - y*cos + dy)];
    for (const s of shapes) {
      mapPath(s,xy);
      mapFill(s,xy,scale);
      mapSoft(s,xy,scale);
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
  return { shapes, matrix };
}

const base = Object.freeze({ name:'base', author:null, order:0, seq:0, opacity:1, visible:true, locked:false });
const layerKey = (author, name) => author + ':' + name;
const byDepth = (a,b) => a.order - b.order || a.seq - b.seq;
const expansionLimit = 4_000_000;

// Names can be reused after a rename. Store only the source's stable layer
// id on a child, and keep reverse links private to this resolution.
function bindClip(clips, layer, source, seq) {
  if (source) {
    if (layer === source || byDepth(source,layer) >= 0)
      reject(seq, '剪贴来源必须是自己位于下方的其他图层。');
    if (source.clipTo !== undefined || clips.has(layer.seq))
      reject(seq, '剪贴蒙版不可嵌套，请先解除原有剪贴。');
  }
  if (layer.clipTo !== undefined) {
    const previous = clips.get(layer.clipTo);
    previous.children.delete(layer);
    if (!previous.children.size) clips.delete(layer.clipTo);
    delete layer.clipTo;
  }
  if (source) {
    layer.clipTo = source.seq;
    if (!clips.has(source.seq)) clips.set(source.seq, { source, children:new Set() });
    clips.get(source.seq).children.add(layer);
  }
}

function updateLayer(layers, orders, clips, event, charge) {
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
  } else if (op === 'clip') {
    const source = value === null ? null : isName(value) && value !== 'base' && layers.get(layerKey(author,value));
    if (value !== null && !source) reject(seq, '剪贴来源必须是自己已建立的图层，不能使用默认纸面。');
    bindClip(clips,layer,source,seq);
  } else if (op === 'blend' && typeof value === 'string' && Object.hasOwn(BLENDS,value)) {
    layer.blend = value;
  } else if (op === 'order' && Number.isInteger(value) && inRange(value,-100,100)) {
    const next = { order:value, seq:layer.seq };
    if (layer.clipTo !== undefined && byDepth(clips.get(layer.clipTo).source,next) >= 0)
      reject(seq, '剪贴图层必须保持在来源图层上方。');
    const children = clips.get(layer.seq)?.children;
    if (children && value > layer.order) {
      if (charge) charge(seq,children.size);
      for (const child of children) if (byDepth(next,child) >= 0)
        reject(seq, '来源图层必须保持在所有剪贴图层下方。');
    }
    const counts = orders.get(author);
    if (layer.order > 0) counts[layer.order]--;
    if (value > 0) counts[value]++;
    layer.order = value;
  } else if ((op === 'opacity' && inRange(value,0,1)) ||
      (['visible','locked'].includes(op) && typeof value === 'boolean')) layer[op] = value;
  else reject(seq, '图层设置无效。');
}

// The canvas caches the last clipping source. A,B,A needs a second pass
// through A, but A,A and A,ordinary,A reuse it. Validate every step of the
// pending turn, including states that disappear before the final frame.
function clipBudget(layers, records, hidden, charge) {
  const data = new Map(), bindings = new Map(), marks = new Map();
  const erasers = new Map(), anchors = new Map(), pending = new Set();
  let upper = 0, extra = 0, sources = 0, dirty = true, started = false;
  function state(layer) {
    if (!data.has(layer.seq))
      data.set(layer.seq,{ layer, children:0, paint:0, points:0, repeats:0, ids:new Set(), unused:0 });
    return data.get(layer.seq);
  }
  function bind(layer) {
    const old = bindings.get(layer), next = data.get(layer.clipTo);
    if (old === next) return;
    if (old) {
      if (--old.children) upper -= old.points;
      else { sources--; old.repeats = 0; }
    }
    if (next) {
      if (next.children++) upper += next.points;
      else sources++;
      if (next.children > 1 && next.uncertain) pending.add(next);
      bindings.set(layer,next);
    } else bindings.delete(layer);
    dirty = true;
  }
  function adjust(item, points, count, invalidate = true) {
    // A change to old masks invalidates only this source's deduction. A new
    // pen stroke is newer than all erasers and leaves existing masks alone.
    if (invalidate && item.masked) {
      points += item.unused;
      item.unused = 0;
      item.uncertain = true;
    }
    if (item.children > 1 && item.uncertain) pending.add(item);
    upper += points * Math.max(0,item.children-1);
    extra += points * item.repeats;
    item.points += points;
    const before = item.paint;
    item.paint += count;
    if ((before === 0) !== (item.paint === 0) && (item.children || bindings.has(item.layer))) dirty = true;
  }
  function measure(id, fresh = false) {
    const old = marks.get(id), { ink, layer } = records.get(id);
    if (ink.erase) {
      if (hidden.has(id)) erasers.delete(id);
      else erasers.set(id,ink);
    }
    const item = layer.seq && !hidden.has(id) && !ink.cutOnly && paintsInk(ink) ? state(layer) : null;
    if (old && old.item !== item) {
      old.item.ids.delete(id);
      adjust(old.item,-old.points,-old.paint);
    }
    if (!item) {
      marks.delete(id);
      return;
    }
    const paint = ink.erase ? 0 : 1;
    item.ids.add(id);
    if (ink.erase || ink.cuts) item.masked = true;
    let points = (ink.points ?? ink.commands).length;
    if (ink.cuts) for (const { seq } of ink.cuts) {
      if (hidden.has(seq)) continue;
      const cut = records.get(seq).ink;
      points += (cut.points ?? cut.commands).length;
    }
    if (old?.item === item)
      adjust(item,points-old.points,paint-old.paint,old.ink.cuts !== ink.cuts || old.ink.cutAfter !== ink.cutAfter);
    else adjust(item,points,paint,!fresh || (!!ink.erase && !item.paint));
    marks.set(id,{ item, points, paint, ink });
  }
  // Gross point counts include every eraser and every carried reference.
  // Near the limit use the renderer's mask graph to count only reachable
  // nodes, once per shared mask. The graph needs anchors but no copied paths.
  function refine(seq) {
    for (const item of pending) {
      if (item.children < 2 || !item.paint) continue;
      charge(seq,item.ids.size);
      const strokes = [...item.ids].sort((a,b)=>a-b).map(id=>marks.get(id).ink);
      for (const s of strokes) if (s.cuts) charge(seq,s.cuts.length);
      const seen = new Set();
      let points = 0;
      for (const run of runsForLayer(strokes,erasers,anchors,true)) {
        for (const s of run.strokes) points += (s.points ?? s.commands).length;
        for (let m = run.mask; m && !seen.has(m); m = m.next) {
          seen.add(m);
          points += (m.stroke.points ?? m.stroke.commands).length;
        }
      }
      item.uncertain = false;
      item.unused = item.points - points;
      adjust(item,-item.unused,0,false);
    }
    pending.clear();
  }
  function visible({ layer, paint }) {
    return paint && layer.visible && layer.opacity;
  }
  return (event, changed, layer) => {
    if (!started) {
      for (const l of layers.values()) state(l);
      for (const l of layers.values()) if (l.clipTo !== undefined) bind(l);
      for (const id of records.keys()) measure(id);
      started = true;
    } else if (layer) {
      const item = state(layer);
      if (event.op === 'clip') bind(layer);
      if ((item.children || layer.clipTo !== undefined) && ['visible','opacity','order'].includes(event.op))
        dirty = true;
    } else {
      for (const id of changed) measure(id,event.kind === 'freehand' || event.kind === 'vector');
      if (event.kind === 'restore') {
        const { ink, followers } = records.get(changed[0]);
        if (followers) for (const id of followers) {
          const mark = marks.get(id);
          if (!mark) continue;
          const points = (ink.points ?? ink.commands).length;
          mark.points -= points;
          adjust(mark.item,-points,0);
        }
      }
    }

    // Usually even the worst-case ordering is safe. Only sort when necessary,
    // reusing the last ordering when paths grow or change without a rebind.
    if (upper <= expansionLimit || sources < 2) return;
    if (pending.size) refine(event.seq);
    if (upper <= expansionLimit) return;
    if (dirty) {
      charge(event.seq,bindings.size);
      const active = [], seen = new Set();
      for (const [child,source] of bindings) {
        source.repeats = 0;
        if (visible(source) && visible(state(child))) active.push(child);
      }
      let last;
      extra = 0;
      for (const child of active.sort(byDepth)) {
        const source = bindings.get(child);
        if (source !== last && seen.has(source)) {
          source.repeats++;
          extra += source.points;
        }
        seen.add(source);
        last = source;
      }
      dirty = false;
    }
    if (extra > expansionLimit) reject(event.seq, '交错剪贴需要重复绘制过多路径，请将同一来源的剪贴图层排在一起。');
  };
}

// Structured input is normalized by dsl.mjs. Resolve in sequence, so locks,
// ownership and targets are checked at the exact point of every operation.
// Records reference layer objects by identity, never by a stale display name.
export function resolveScene(strokes, size, observe) {
  const layers = new Map(), orders = new Map(), records = new Map(), deletes = new Map();
  const clips = new Map();
  const hidden = new Set(), erasers = new Map(), boxes = new WeakMap();
  const referenceCost = 16;
  let turn, checkClips, expanded = 0;
  function charge(seq, amount) {
    expanded += amount;
    if (expanded > expansionLimit) reject(seq, '本轮展开的修改或复制过大，请分轮进行。');
  }
  // Active erasers in newest-first order, indexed by layer identity. A
  // RESTORE unlinks in constant time after checking its own dependents.
  // Moving one stroke never scans unrelated art or other layers.
  function register(record) {
    const key = layerKey(record.ink.author,record.layer.seq);
    const older = erasers.get(key);
    const entry = { key, seq:record.ink.seq, older };
    if (older) older.newer = entry;
    erasers.set(key,entry);
    record.entry = entry;
  }
  function unlink({ key, older, newer }) {
    if (newer) newer.older = older;
    else erasers.set(key,older);
    if (older) older.newer = newer;
  }
  function box(s) {
    if (!boxes.has(s)) boxes.set(s,bounds(s));
    return boxes.get(s);
  }
  function follow({ ink:source, layer }, ink, { seq, clip }, matrix, transforms) {
    const after = source.cutAfter ?? source.seq, cuts = [];
    function attach(id, transform, unclipped) {
      const record = records.get(id), cut = record.ink;
      // Small edits may duplicate a large eraser, or many single-point
      // references. Account for both the geometry and per-reference storage.
      charge(seq,Math.max(referenceCost,(cut.points ?? cut.commands).length));
      // A live reference survives moves, renames and reversible deletion.
      // The stable stroke id resolves its current layer when RESTORE runs.
      (record.followers ??= new Set()).add(ink.seq);
      const ref = {seq:id,matrix:transform};
      if (unclipped) ref.unclipped = true;
      cuts.push(ref);
    }
    const head = erasers.get(layerKey(ink.author,layer.seq));
    for (let e = head; e && e.seq > after; e = e.older) {
      const cut = records.get(e.seq).ink, a = box(source), b = box(cut);
      if (a.left <= b.right && a.right >= b.left && a.top <= b.bottom && a.bottom >= b.top) {
        // A later enlargement adds the same viewport to both events. It
        // must not retroactively crop a cut already moved off that edge.
        const old = cut.clip;
        attach(e.seq,matrix,old && clip && old.x === clip.x && old.y === clip.y &&
          old.width === clip.width && old.height === clip.height);
      } else charge(seq,1);
    }
    for (let i = (source.cuts?.length ?? 0)-1; i >= 0; --i) {
      const ref = source.cuts[i];
      if (hidden.has(ref.seq)) { charge(seq,1); continue; }
      if (!transforms.has(ref.matrix))
        transforms.set(ref.matrix,composeCut(matrix,ref.matrix,seq));
      attach(ref.seq,transforms.get(ref.matrix),ref.unclipped);
    }
    ink.cutAfter = seq;
    if (cuts.length) ink.cuts = cuts.reverse();
    else delete ink.cuts;
  }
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
    const writing = size && !observe && e.turn_no === strokes.at(-1).turn_no;
    if (e.turn_no !== turn) { turn = e.turn_no; expanded = 0; }
    if (kind === 'layer') {
      updateLayer(layers, orders, clips, e, writing && charge);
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
      if (r.followers) for (const id of r.followers) writable(records.get(id).layer,seq);
      hidden.add(e.target);
      if (deletion) {
        // A replay needs a fresh set of references for each reappearance.
        if (r.ink.cuts) charge(seq,referenceCost*r.ink.cuts.length);
        hidden.delete(deletion.target);
      } else if (r.entry) unlink(r.entry);
    } else if (kind === 'edit' || kind === 'copy') {
      const { targets, patch } = e;
      if (!Array.isArray(targets) || targets.length === 0 || new Set(targets).size !== targets.length ||
        !patch || ((kind === 'copy' || patch.points || patch.commands) && targets.length !== 1) ||
        (patch.points && patch.commands)) reject(seq, '修改对象或路径无效。');
      const originals = targets.map(id => target(e, id, kind === 'copy' ? '复制' : '修改'));
      // A tiny COPY or batch EDIT can expand a very large earlier path.
      // Limit that derived work, without counting ordinary drawing commands.
      for (const { ink } of originals)
        charge(seq,(patch.points ?? patch.commands ?? ink.points ?? ink.commands).length);
      const layer = patch.layer === undefined ? null : destination(e,patch.layer);
      const { shapes, matrix } = revise(e, originals.map(r=>r.ink), e.clip ?? size);
      const transforms = new Map();
      for (const [j, ink] of shapes.entries()) {
        const original = originals[j], next = layer ?? original.layer;
        if (e.followCuts === true && (matrix || next !== original.layer || kind === 'copy'))
          follow(original,ink,e,matrix ?? identity,transforms);
        else if (ink.cuts) charge(seq,referenceCost*ink.cuts.length);
        records.set(ink.seq,{ ink, layer:next });
      }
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
      const record = { ink:e, layer };
      if (e.erase && !e.cutOnly) register(record);
      records.set(seq,record);
    } else reject(seq, '未知绘画操作。');
    // A turn replay needs the same ownership, layer identities and revisions
    // as a full render. The observer reads the live maps synchronously, once
    // per operation, without re-resolving every prefix of a long turn.
    if (observe || (writing && (clips.size || checkClips))) {
      const layer = kind === 'layer' && layers.get(layerKey(author, e.op === 'rename' ? e.value : e.layer));
      const changed = layer ? [] : kind === 'edit' ? e.targets : kind === 'delete' ? [e.target]
        : kind === 'restore' ? [deletes.get(e.target)?.target ?? e.target] : [seq];
      if (observe) observe(e, changed, layer, records, hidden);
      else {
        checkClips ??= clipBudget(layers,records,hidden,charge);
        checkClips(e,changed,layer);
      }
    }
  }

  const visible = [];
  for (const [seq,{ ink,layer }] of records) {
    if (hidden.has(seq)) continue;
    visible.push((ink.layer ?? 'base') === layer.name ? ink : { ...ink, layer:layer.name });
  }
  return { strokes:visible, layers:[...layers.values()].sort(byDepth) };
}

// An eraser that is only visible as a carried hole needs no old position
// or layer. Anchor at the first sample, or at a local clipping rectangle
// if the eraser crossed an edge of an older sheet.
function localCut(ink, unclipped, anchorOnly = false) {
  const stroke = { ...ink }, { x = 0, y = 0 } = ink.clip ?? {};
  if (ink.clip && !unclipped) {
    const b = bounds(ink), right = x + ink.clip.width, bottom = y + ink.clip.height;
    if (b.left < x || b.top < y || b.right > right || b.bottom > bottom) {
      // Keep only the edges the brush reaches. For example a left-edge
      // cut must not reveal its former height on the paper. Leave a margin
      // outside the round caps and use integral origins for subpixel paths.
      const left = b.left < x ? x : Math.floor(b.left)-2;
      const top = b.top < y ? y : Math.floor(b.top)-2;
      const width = (b.right > right ? right : Math.ceil(b.right)+2) - left;
      const height = (b.bottom > bottom ? bottom : Math.ceil(b.bottom)+2) - top;
      stroke.clip = {x:0,y:0,width,height};
      if (!anchorOnly && (left !== x || top !== y)) mapPath(stroke,(a,b) => [a+(x-left),b+(y-top)]);
      return { stroke, x:left, y:top };
    }
  }
  delete stroke.clip;
  const [u,v] = ink.points?.[0] ?? ink.commands[0].slice(1);
  if (!anchorOnly && (u || v)) mapPath(stroke,(a,b) => [a-u,b-v]);
  return { stroke, x:x+u, y:y+v };
}

function placeCut(matrix, { x, y }) {
  if (!Array.isArray(matrix) || matrix.length !== 6 || !matrix.every(Number.isFinite))
    throw new TypeError('无效擦痕变换');
  const [a,b,c,d,u,v] = matrix;
  if (a !== d || b !== -c || !inRange(Math.hypot(a,b),1e-6,65536))
    throw new TypeError('无效擦痕变换');
  return [a || 0,b || 0,c || 0,d || 0,a*x+c*y+u,b*x+d*y+v];
}

// refs are private copies of the display references, never history events.
export function rebaseCut(ink, refs) {
  const local = localCut(ink,refs.every(ref=>ref.unclipped));
  for (const ref of refs) ref.matrix = placeCut(ref.matrix,local);
  return local.stroke;
}

// Each run shares the same mask. Later erasers are still suffixes in paint
// order. A moved stroke or copy may additionally have a transformed prefix.
function runsForLayer(strokes, sources, local, anchorOnly = false) {
  const erasers = new Map(), prefixes = new Map(), runs = [];
  function suffix(s) {
    const list = erasers.get(s.author);
    if (!list || s.cutAfter === undefined) return list?.at(-1);
    let lo = 0, hi = list.length;
    while (lo < hi) {
      const mid = (lo+hi) >>> 1;
      if (list[mid].stroke.seq > s.cutAfter) lo = mid+1;
      else hi = mid;
    }
    return list[lo-1];
  }
  for (let i = strokes.length - 1; i >= 0; --i) {
    const s = strokes[i];
    if (s.erase) {
      if (!erasers.has(s.author)) erasers.set(s.author,[]);
      const list = erasers.get(s.author);
      list.push({ stroke:s, next:list.at(-1) });
      continue;
    }
    let mask = suffix(s);
    for (let j = (s.cuts?.length ?? 0)-1; j >= 0; --j) {
      const ref = s.cuts[j], source = sources.get(ref.seq);
      if (!source || source.author !== s.author) continue;
      const id = ref.unclipped ? -ref.seq : ref.seq;
      if (!local.has(id)) local.set(id,localCut(source,ref.unclipped,anchorOnly));
      const cut = local.get(id), matrix = placeCut(ref.matrix,cut);
      // Reuse the entire mask for strokes moved together, including after
      // a JSON round trip where equal transforms no longer share identity.
      if (!prefixes.has(mask)) prefixes.set(mask,new Map());
      const choices = prefixes.get(mask), key = id + ':' + matrix.join(',');
      if (!choices.has(key)) choices.set(key,{stroke:cut.stroke,matrix,next:mask});
      mask = choices.get(key);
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

// Resolve bottom-up. A hidden, empty, or eraser-only source cannot reveal
// its children. Their original strokes remain editable in resolveScene.
export function visibleLayers(scene) {
  const layers = [base, ...scene.layers].filter(l => l.visible && l.opacity > 0).sort(byDepth);
  if (!layers.some(l => l.clipTo !== undefined)) return layers;
  const content = new Set(), available = new Map();
  for (const s of scene.strokes)
    if (s.layer && !s.erase && paintsInk(s)) content.add(layerKey(s.author,s.layer));
  return layers.filter(layer => {
    if (layer.clipTo !== undefined) {
      const source = available.get(layer.clipTo);
      return source && source.author === layer.author;
    }
    if (layer.seq && content.has(layerKey(layer.author,layer.name))) available.set(layer.seq,layer);
    return true;
  });
}

export function paintLayers(strokes) {
  const scene = resolveScene(strokes);
  const layers = visibleLayers(scene);
  const content = new Map(layers.map(l => [layerKey(l.author,l.name), []]));
  const sources = new Map(), local = new Map();
  for (const s of scene.strokes) {
    if (s.erase) sources.set(s.seq,s);
    if (s.cutOnly || !paintsInk(s)) continue;
    const key = !s.layer || s.layer === 'base' ? layerKey(null,'base') : layerKey(s.author,s.layer);
    content.get(key)?.push(s);
  }
  return layers.map(l => ({ ...l, runs:runsForLayer(content.get(layerKey(l.author,l.name)),sources,local) }));
}

export const paintingRuns = strokes => paintLayers(strokes).flatMap(l => l.runs);

// Preserve stable sequence numbers for editing without disclosing the other
// artist's earlier path revisions, hidden layers, or deleted strokes.
export function editingHistory(strokes, author) {
  const projected = new Map(), attached = new Set(), seen = new Set();
  for (const { runs, ...layer } of paintLayers(strokes)) {
    function include(s) {
      if (s.author === author) return;
      projected.set(s.seq, layer.name === 'base' ? s : { ...s, displayLayer:layer });
    }
    for (const run of runs) {
      for (const s of run.strokes) include(s);
      if (run.mask?.stroke.author !== author)
        for (let e = run.mask; e && !seen.has(e); e=e.next) {
          seen.add(e);
          if (e.matrix) attached.add(e.stroke.seq);
          else include(e.stroke);
        }
    }
  }
  const refs = new Map();
  for (const [seq,s] of projected) if (s.cuts) {
    const cuts = [];
    for (const ref of s.cuts) {
      if (!attached.has(ref.seq)) continue; // RESTORE removed this eraser.
      const copy = { ...ref };
      cuts.push(copy);
      if (projected.has(ref.seq)) continue;
      if (!refs.has(ref.seq)) refs.set(ref.seq,[]);
      refs.get(ref.seq).push(copy);
    }
    projected.set(seq,{...s,cuts});
  }
  return strokes.map(s => {
    if (s.author === author) return s;
    if (refs.has(s.seq)) {
      const { kind, seq, turn_no, author, width, clip, points, commands } = rebaseCut(s,refs.get(s.seq));
      return { kind, seq, turn_no, author, width, erase:true, cutOnly:true,
        ...(clip && {clip}), ...(points ? { points:points.map(([x,y])=>[x,y]) } : {commands}) };
    }
    return projected.get(s.seq) ?? { kind:'hidden', seq:s.seq, turn_no:s.turn_no };
  });
}

export function appendTurn(previous, pending, author) {
  const turn_no = (previous.at(-1)?.turn_no ?? 0) + 1;
  return previous.concat(pending.map((s, i) => ({ ...currentInk(s), author, turn_no, seq: previous.length + i + 1 })));
}

export const isEdit = s => s.erase || ['delete','restore','edit','copy','layer'].includes(s.kind);
