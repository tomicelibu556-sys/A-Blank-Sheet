import { hasVisibleFill, paintsInk, rebaseCut, resolveScene } from './scene.js';
import { buildTimeline, prefixAt, upperBound, vectorPrefix } from './animate.js';
import { paintScene, paintStroke, whitePaper } from './paint.js';

// Only paint data crosses the handoff. Never serialize a history event or a
// layer object: both can contain private names, timing and previous revisions.
function paintData(ink) {
  const { width, cap, blur, opacity, color, erase, fill, clip } = ink;
  const out = { width, cap, blur };
  if (ink.soft) {
    const {x,y,radius,blur} = ink.soft;
    out.soft = {x,y,radius,blur};
  }
  if (erase) out.erase = true;
  else if (ink.noStroke || opacity === 0) out.noStroke = true;
  else Object.assign(out, { color, opacity });
  if (ink.closed || fill) out.closed = true;
  if (hasVisibleFill(ink)) out.fill = {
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
  const slots = new Set(), detached = new Map();
  const byId = new Map(), counted = new Map(), waiting = new Map();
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
    if (!layers.has(layer)) layers.set(layer, { count:0, deferred:new Set(), masks:new Map() });
    return layers.get(layer);
  }
  // Count paint independently of what has been published. An edit can move
  // several strokes at once, and a child can predate its source's first mark.
  function countInk(id, records, hidden) {
    const { ink, layer } = records.get(id);
    const next = layer.seq && !hidden.has(id) && !ink.erase && paintsInk(ink) ? layer : undefined;
    const old = counted.get(id);
    if (old === next) return;
    if (old) state(old).count--;
    if (next) {
      state(next).count++;
      counted.set(id,next);
    } else counted.delete(id);
  }
  function hasSource(layer) {
    return layer?.visible && layer.opacity && layers.get(layer)?.count;
  }
  // Only layers with deferred work need a callback. Once both layers have
  // appeared, changing source visibility hides/reveals all children through
  // the shared paint plan without repeating their paths or style packets.
  function show(layer) {
    if (!layer.visible || !layer.opacity) return false;
    if (layer.clipTo === undefined || hasSource(byId.get(layer.clipTo))) return true;
    if (!waiting.has(layer.clipTo)) waiting.set(layer.clipTo,new Set());
    waiting.get(layer.clipTo).add(layer);
    state(layer).waiting = layer.clipTo;
    return false;
  }
  function layerStyle(layer, visible = true) {
    if (!layer.seq) return;
    const meta = state(layer);
    // A newly bound invisible source must not get a slot. A previous binding
    // to that same source already suppresses the child during a hidden edit.
    if (!visible && (!meta.opacity || (layer.visible && layer.opacity && layer.clipTo === meta.clipTo))) return;
    const { order, opacity, clipTo, blend } = visible ? layer : { order:meta.order, opacity:0 };
    if (meta.opacity === opacity && meta.order === order && meta.clipTo === clipTo && meta.blend === blend) return;
    slots.add(layer.seq);
    const change = { slot:layer.seq, order, opacity };
    if (clipTo !== undefined) change.clipTo = clipTo;
    if (blend !== undefined) change.blend = blend;
    packet.push(change);
    Object.assign(meta, { order, opacity, clipTo, blend });
  }
  function emit({ ink, layer }, draw) {
    layerStyle(layer);
    const slot = ink.seq;
    slots.add(slot);
    if (!artists.has(ink.author)) artists.set(ink.author, artists.size);
    const paint = { path:geometry(ink), ...paintData(ink) };
    if (ink.erase) {
      active.set(slot, null);
      // A later reveal can make a previously detached cut visible in place.
      // Its earlier references then share this same path and coordinate system.
      if (detached.has(slot)) {
        Object.assign(detached.get(slot).change, paint);
        detached.delete(slot);
      }
    }
    const change = { slot, layer:layer.seq, mask:artists.get(ink.author), ...paint, ...(draw && { draw:true }) };
    if (ink.cutAfter > slot) change.cutAfter = ink.cutAfter;
    packet.push(change);
    return change;
  }
  function attachCuts(change, ink, records, hidden) {
    for (const { seq, matrix, unclipped } of ink.cuts) {
      if (hidden.has(seq)) continue;
      const ref = { slot:seq, matrix };
      if (unclipped) ref.unclipped = true;
      (change.cuts ??= []).push(ref);
      if (!active.has(seq)) {
        // A visible copy can depend on a cut from an entirely hidden layer.
        // Introduce only the eraser, never the source layer or original ink.
        const cut = { slot:seq, mask:change.mask, cutOnly:true };
        packet.push(cut);
        slots.add(seq);
        active.set(seq, null);
        detached.set(seq, { change:cut, ink:records.get(seq).ink, refs:[] });
      }
      detached.get(seq)?.refs.push(ref);
    }
  }
  function applies(mask, id, fresh) {
    if (!mask.after.size) return false;
    // A fresh eraser follows every active mark. When replay starts or a
    // layer reappears, avoid scanning all marks for each old eraser.
    if (fresh) return true;
    if (mask.oldest === undefined) {
      mask.oldest = Infinity;
      for (const after of mask.after.values()) mask.oldest = Math.min(mask.oldest,after);
    }
    return mask.oldest < id;
  }
  // Before the turn, only the final resolved records matter. During the
  // turn, defer changes on invisible layers until they actually become visible.
  function update(id, records, hidden, draw = false) {
    const old = active.get(id);
    if (old) {
      old.after.delete(id);
      old.oldest = undefined;
      active.delete(id);
    }
    const record = records.get(id);
    const { ink, layer } = record;
    if (!hidden.has(id) && paintsInk(ink)) {
      const meta = state(layer);
      if (show(layer)) {
        meta.deferred.delete(id);
        // Moving paint keeps its depth, but only later cuts in the destination
        // layer apply in place. Defer unused erasers even during a layer reveal.
        if (!meta.masks.has(ink.author)) meta.masks.set(ink.author, { after:new Map(), cuts:[] });
        const mask = meta.masks.get(ink.author);
        if (ink.erase && !applies(mask,id,draw)) {
          mask.cuts.push(id);
          return;
        }
        if (!ink.erase) {
          const after = ink.cutAfter ?? id;
          mask.after.set(id, after);
          if (mask.oldest !== undefined) mask.oldest = Math.min(mask.oldest, after);
          active.set(id, mask);
          while (mask.cuts.at(-1) > after) {
            const cut = mask.cuts.pop();
            if (!hidden.has(cut)) emit(records.get(cut));
          }
        }
        const change = emit(record, draw);
        if (ink.cuts) attachCuts(change, ink, records, hidden);
        return;
      }
      meta.deferred.add(id);
    }
    if (old !== undefined && (!ink.erase || hidden.has(id))) {
      active.delete(id);
      packet.push({ slot:id });
    }
  }
  function refresh(layer, records, hidden) {
    const meta = layers.get(layer);
    if (!meta) return;
    if (meta.waiting !== undefined) {
      waiting.get(meta.waiting)?.delete(layer);
      delete meta.waiting;
    }
    const visible = show(layer);
    if (meta.opacity !== undefined) layerStyle(layer,visible);
    if (visible && meta.deferred.size) {
      for (const id of [...meta.deferred].sort((a,b) => a-b))
        if (records.get(id).layer === layer) update(id, records, hidden);
      meta.deferred.clear();
    }
  }
  function reveal(layer, records, hidden) {
    const children = waiting.get(layer.seq);
    if (!children || !hasSource(layer)) return;
    waiting.delete(layer.seq);
    for (const child of children) refresh(child,records,hidden);
  }
  resolveScene(strokes, size, (event, changed, layer, records, hidden) => {
    if (layer) byId.set(layer.seq,layer);
    if (event.seq < firstSeq) {
      if (event.seq === firstSeq-1) {
        for (const id of records.keys()) countInk(id,records,hidden);
        for (const id of records.keys()) update(id, records, hidden);
      }
      return;
    }
    packet = [];
    steps.push(packet);
    if (layer) {
      refresh(layer,records,hidden);
      reveal(layer,records,hidden);
    } else {
      for (const id of changed) countInk(id,records,hidden);
      for (const id of changed)
        update(id, records, hidden, event.kind === 'vector' || event.kind === 'freehand');
      for (const id of changed) reveal(records.get(id).layer,records,hidden);
    }
  });
  for (const { change, ink, refs } of detached.values()) {
    const local = rebaseCut(ink, refs);
    Object.assign(change, { path:geometry(local) }, paintData(local));
  }
  // Preserve relative depth (including restored marks and tied layers)
  // without disclosing the original history indices or gaps between them.
  const ids = [...slots].sort((a,b) => a-b);
  const rank = new Map(ids.map((id,i) => [id,i+1]));
  function renumber(change) {
    change.slot = rank.get(change.slot);
    if (change.layer) change.layer = rank.get(change.layer);
    if (change.clipTo) change.clipTo = rank.get(change.clipTo);
    // An edit itself has no slot. Use the last visible slot at that instant.
    if (change.cutAfter) change.cutAfter = upperBound(ids,change.cutAfter);
    if (change.cuts) for (const ref of change.cuts) ref.slot = rank.get(ref.slot);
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
  function style({ slot, order, opacity, clipTo, blend }) {
    return { seq:slot, order, opacity, visible:opacity > 0, clipTo, blend };
  }
  function mark({ slot, layer, path, mask, draw, cuts, ...ink }, styles = layers) {
    const s = { ...ink, author:mask, seq:slot, ...shape(paths[path]) };
    if (cuts) s.cuts = cuts.map(({slot,...ref}) => ({seq:slot,...ref}));
    if (layer) {
      s.layer = 'l' + layer;
      s.displayLayer = styles.get(layer);
    }
    return s;
  }
  function apply(packet, target = marks, styles = layers) {
    for (const c of packet) {
      if (c.order !== undefined) styles.set(c.slot,style(c));
      else if (c.path !== undefined) target.set(c.slot, mark(c,styles));
      else target.delete(c.slot);
    }
  }
  function settled(target = marks, styles = layers) {
    // Styles are immutable so a preview can replace them without changing a
    // preceding frame. Refresh retained marks only after their layer changes.
    for (const [id,s] of target) if (s.displayLayer) {
      const layer = styles.get(s.displayLayer.seq);
      if (layer !== s.displayLayer) target.set(id,{ ...s, displayLayer:layer });
    }
    return [...target.values()].sort((a,b) => a.seq-b.seq);
  }
  function overlay(s) {
    return !s.erase && (s.layer ?? 'base') === top.name && top.canOverlay;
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
        const s = mark(change);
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
      if (steps[n].length > 1) {
        // The first pen mark on a source also reveals any waiting clipped
        // paint. Apply that packet to a preview as the source grows.
        const preview = new Map(marks), styles = new Map(layers), id = item.change.slot;
        apply(steps[n],preview,styles);
        preview.set(id,prefix(preview.get(id),item.distances,fraction));
        paintScene(ctx,settled(preview,styles),canvas);
        return;
      }
      const s = prefix(mark(item.change), item.distances, fraction);
      if (overlay(s)) {
        ctx.drawImage(cache,0,0);
        paintStroke(ctx,s);
      } else paintScene(ctx,[...settled(),s],canvas);
    } else ctx.drawImage(cache,0,0);
  }
  return { count:steps.length, duration:i => timeline[i]?.duration ?? 0, render };
}
