import { resolveScene } from './scene.js';
import { buildTimeline, prefixAt, vectorPrefix } from './animate.js';
import { paintScene, paintStroke, whitePaper } from './paint.js';

// A one-sample tap is a solid pen dot unless explicitly requested as a
// fill-only dot. This matches paintStroke, including zero-opacity taps.
const hasFill = s => s.fill?.opacity && (s.noStroke || s.points?.length !== 1);
const paints = s => s.erase || (!s.noStroke && s.opacity !== 0) || hasFill(s);

// Only paint data crosses the handoff. Never serialize a history event or a
// layer object: both can contain private names, timing and previous revisions.
function paintData(ink) {
  const { width, cap, blur, opacity, color, erase, fill, clip } = ink;
  const out = { width, cap, blur };
  if (erase) out.erase = true;
  else if (ink.noStroke || opacity === 0) out.noStroke = true;
  else Object.assign(out, { color, opacity });
  if (ink.closed || fill) out.closed = true;
  if (hasFill(ink)) out.fill = {
    type:fill.type, colors:[...fill.colors], coords:[...fill.coords], opacity:fill.opacity
  };
  if (clip) out.clip = { x:clip.x, y:clip.y, width:clip.width, height:clip.height };
  return out;
}

// A packet contains layer settings, replacement paint, or removals (slot
// alone). Keep paths separate so a style edit or copy can reuse the geometry.
export function makeTurnFrames(strokes, firstSeq, size) {
  if (!Number.isSafeInteger(firstSeq) || firstSeq < 1 || firstSeq > strokes.length ||
      strokes[firstSeq-1].turn_no !== strokes.at(-1).turn_no ||
      (firstSeq > 1 && strokes[firstSeq-2].turn_no === strokes.at(-1).turn_no))
    throw new RangeError('仅可回放最近一次交棒。');
  const base = [], steps = [], paths = [];
  const seen = new WeakMap(), artists = new Map(), layers = new Map(), active = new Map();
  const slots = new Set();
  let packet = base;
  function geometry(ink) {
    const path = ink.points ?? ink.commands;
    if (!seen.has(path)) {
      seen.set(path, paths.length);
      paths.push(ink.points ? path.map(([x,y]) => [x,y]) : path);
    }
    return seen.get(path);
  }
  function state(layer) {
    if (!layers.has(layer)) layers.set(layer, { deferred:new Set(), masks:new Map() });
    return layers.get(layer);
  }
  function layerStyle(layer) {
    if (!layer.seq) return;
    const meta = state(layer), opacity = layer.visible ? layer.opacity : 0;
    if (meta.opacity === opacity && (!opacity || meta.order === layer.order)) return;
    slots.add(layer.seq);
    packet.push({ slot:layer.seq, order:layer.order, opacity });
    Object.assign(meta, { order:layer.order, opacity });
  }
  function emit({ ink, layer }, draw) {
    layerStyle(layer);
    const slot = ink.seq;
    if (ink.erase) active.set(slot, null);
    slots.add(slot);
    if (!artists.has(ink.author)) artists.set(ink.author, artists.size);
    packet.push({ slot, layer:layer.seq, mask:artists.get(ink.author), path:geometry(ink),
      ...paintData(ink), ...(draw && { draw:true }) });
  }
  // Before the turn, only the final resolved records matter. During the
  // turn, defer changes on invisible layers until they actually become visible.
  function update(id, records, hidden, draw = false) {
    const old = active.get(id);
    if (old) {
      old.count--;
      active.delete(id);
    }
    const record = records.get(id);
    const { ink, layer } = record;
    if (!hidden.has(id) && paints(ink)) {
      const meta = state(layer);
      if (layer.visible && layer.opacity) {
        // A cut only affects earlier paint in its own layer by the same
        // artist. Keep unused cuts private until an earlier mark moves in.
        if (!meta.masks.has(ink.author)) meta.masks.set(ink.author, { count:0, cuts:[] });
        const mask = meta.masks.get(ink.author);
        if (ink.erase && !mask.count) {
          mask.cuts.push(id);
          return;
        }
        if (!ink.erase) {
          mask.count++;
          active.set(id, mask);
          while (mask.cuts.at(-1) > id) {
            const cut = mask.cuts.pop();
            if (!hidden.has(cut)) emit(records.get(cut));
          }
        }
        emit(record, draw);
        return;
      }
      meta.deferred.add(id);
    }
    if (old !== undefined) {
      active.delete(id);
      packet.push({ slot:id });
    }
  }
  resolveScene(strokes, size, (event, changed, layer, records, hidden) => {
    if (event.seq < firstSeq) {
      if (event.seq === firstSeq-1)
        for (const id of records.keys()) update(id, records, hidden);
      return;
    }
    packet = [];
    steps.push(packet);
    if (layer) {
      const meta = layers.get(layer);
      if (meta?.opacity !== undefined) layerStyle(layer);
      if (layer.visible && layer.opacity && meta?.deferred.size) {
        for (const id of [...meta.deferred].sort((a,b) => a-b))
          if (records.get(id).layer === layer) update(id, records, hidden);
        meta.deferred.clear();
      }
    } else {
      for (const id of changed)
        update(id, records, hidden, event.kind === 'vector' || event.kind === 'freehand');
    }
  });
  // Preserve relative depth (including restored marks and tied layers)
  // without disclosing the original history indices or gaps between them.
  const rank = new Map([...slots].sort((a,b) => a-b).map((id,i) => [id,i+1]));
  function renumber(change) {
    change.slot = rank.get(change.slot);
    if (change.layer) change.layer = rank.get(change.layer);
  }
  base.forEach(renumber);
  for (const step of steps) step.forEach(renumber);
  return { base, steps, paths };
}

function shape(path) {
  return typeof path[0][0] === 'string' ? { kind:'vector', commands:path } : { kind:'freehand', points:path };
}

function motion(change, path) {
  if (change.noStroke) return { duration:500 };
  const s = shape(path);
  let distances;
  if (s.commands) distances = buildTimeline([s])[0].distances;
  else {
    // The other artist's sampling times stay private. Animate by distance.
    distances = new Float64Array(path.length);
    for (let i = 1; i < path.length; i++)
      distances[i] = distances[i-1] + Math.hypot(path[i][0]-path[i-1][0], path[i][1]-path[i-1][1]);
  }
  return { distances, duration:Math.min(4500, Math.max(500, distances.at(-1)/.32)) };
}

function prefix(s, distances, fraction) {
  if (s.noStroke) return { ...s, fill:{ ...s.fill, opacity:s.fill.opacity*fraction } };
  const path = s.commands ? { commands:vectorPrefix(s.commands,distances,fraction) }
    : { points:prefixAt(s.points,distances,fraction*distances.at(-1)) };
  return { ...s, ...path, closed:false, fill:undefined };
}

export function createTurnFrames({ base, steps, paths }, canvas) {
  const ctx = canvas.getContext('2d'), cache = whitePaper(canvas), paper = cache.getContext('2d');
  const layers = new Map(), marks = new Map();
  const timeline = steps.map(step => {
    const change = step.find(c => c.draw);
    return change ? { change, ...motion(change, paths[change.path]) } : { duration:step.length ? 160 : 60 };
  });
  let completed = -1, top;
  function style({ slot, order, opacity }) {
    return { seq:slot, order, opacity, visible:opacity > 0 };
  }
  function mark({ slot, layer, path, mask, draw, ...ink }, packet) {
    const s = { ...ink, author:mask, seq:slot, ...shape(paths[path]) };
    if (layer) {
      s.layer = 'l' + layer;
      // A layer's very first visible mark can introduce its style in the
      // same packet. Partial rendering must not advance the settled state.
      s.displayLayer = layers.get(layer) ?? style(packet.find(c => c.slot === layer));
    }
    return s;
  }
  function apply(packet) {
    for (const c of packet) {
      if (c.order !== undefined)
        layers.set(c.slot, Object.assign(layers.get(c.slot) ?? {}, style(c)));
      else if (c.path !== undefined) marks.set(c.slot, mark(c, packet));
      else marks.delete(c.slot);
    }
  }
  function settled() {
    return [...marks.values()].sort((a,b) => a.seq-b.seq);
  }
  function overlay(s) {
    return !s.erase && (s.layer ?? 'base') === top.name && top.opacity === 1;
  }
  function seek(n) {
    if (completed === n) return;
    // During ordinary drawing only the new top stroke changes. Recompose
    // once on seeks, edits, mask or layer changes, and at the final frame.
    if (n === completed+1 && completed >= 0 && n < steps.length) {
      if (!steps[completed].length) {
        completed = n;
        return;
      }
      const change = timeline[completed].change;
      if (change && steps[completed].length === 1) {
        const s = mark(change, steps[completed]);
        if (overlay(s)) {
          marks.set(s.seq,s);
          paintStroke(paper,s);
          completed = n;
          return;
        }
      }
    }
    if (completed < 0 || n < completed) {
      layers.clear();
      marks.clear();
      apply(base);
      completed = 0;
    }
    while (completed < n) apply(steps[completed++]);
    top = paintScene(paper,settled(),canvas);
  }
  function render(n, fraction = 0) {
    n = Math.max(0, Math.min(steps.length, Math.floor(n) || 0));
    if (fraction >= 1 && n < steps.length) { n++; fraction = 0; }
    seek(n);
    const item = timeline[n];
    if (fraction > 0 && item?.change) {
      const s = prefix(mark(item.change, steps[n]), item.distances, fraction);
      if (overlay(s)) {
        ctx.drawImage(cache,0,0);
        paintStroke(ctx,s);
      } else paintScene(ctx,[...settled(),s],canvas);
    } else ctx.drawImage(cache,0,0);
  }
  return { count:steps.length, duration:i => timeline[i]?.duration ?? 0, render };
}
