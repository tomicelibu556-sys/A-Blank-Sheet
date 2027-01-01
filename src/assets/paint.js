import { BLENDS } from '../protocol.mjs';
import { bounds, paintLayers } from './scene.js';

function fillStyle(ctx, { type, coords, colors }) {
  if (type === 'solid') return colors[0];
  const [x,y,r] = coords;
  const gradient = type === 'linear' ? ctx.createLinearGradient(...coords)
    : ctx.createRadialGradient(x,y,0,x,y,r);
  colors.forEach((color,i) => gradient.addColorStop(i / (colors.length - 1), color));
  return gradient;
}

export function paintStroke(ctx, stroke) {
  if (stroke.soft && !stroke.erase) return soften(ctx, stroke);
  ink(ctx, stroke);
}

function ink(ctx, stroke) {
  if (stroke.clip) {
    const { x, y, width, height } = stroke.clip;
    ctx.save();
    ctx.beginPath();
    ctx.rect(x, y, width, height);
    ctx.clip();
    ctx.translate(x, y);
  }
  ctx.beginPath();
  ctx.lineJoin = 'round';
  ctx.lineCap = stroke.cap ?? 'round';
  ctx.lineWidth = stroke.width;
  ctx.strokeStyle = ctx.fillStyle = stroke.erase ? '#000' : stroke.color;
  ctx.globalAlpha = stroke.opacity ?? 1;
  if (stroke.erase) ctx.globalCompositeOperation = 'destination-out';
  if (stroke.blur) ctx.filter = `blur(${stroke.blur}px)`;
  if (stroke.points?.length === 1 || stroke.commands?.length === 1) {
    const [x, y] = stroke.points?.[0] ?? stroke.commands[0].slice(1);
    const radius = stroke.width / 2;
    if (stroke.cap === 'square') ctx.rect(x-radius, y-radius, stroke.width, stroke.width);
    else ctx.arc(x, y, radius, 0, 2 * Math.PI);
    if (stroke.noStroke && stroke.fill) {
      ctx.globalAlpha = stroke.fill.opacity;
      ctx.fillStyle = fillStyle(ctx, stroke.fill);
    }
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
    if (stroke.closed || stroke.fill) ctx.closePath();
    if (stroke.fill) {
      ctx.globalAlpha = stroke.fill.opacity;
      ctx.fillStyle = fillStyle(ctx, stroke.fill);
      ctx.fill();
      ctx.globalAlpha = stroke.opacity ?? 1;
    }
    if (!stroke.noStroke) ctx.stroke();
  }
  ctx.globalAlpha = 1;
  if (stroke.blur) ctx.filter = 'none';
  if (stroke.erase) ctx.globalCompositeOperation = 'source-over';
  if (stroke.clip) ctx.restore();
}

export function newPaper({ width = 1000, height = 700 } = {}) {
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
let layer, group, matte;
const masks = [];
function buffer(canvas, size) {
  return canvas && canvas.width === size.width && canvas.height === size.height ? canvas : newPaper(size);
}

// Isolate this mark, including its existing fill, opacity and whole-pen blur.
// A full-size source keeps diagonal antialiasing identical to the normal
// brush. Only clear and copy its bounds, and blur just the local patch.
let mark, patch;
function soften(ctx, stroke) {
  const { x, y, radius, blur } = stroke.soft;
  const {x:dx=0, y:dy=0, width:paperWidth, height:paperHeight} = stroke.clip ?? ctx.canvas;
  const rect = runBounds([stroke], ctx.canvas);
  const [left,top,w,h] = rect;
  const u = Math.max(left, dx, dx+Math.floor(x-radius));
  const v = Math.max(top, dy, dy+Math.floor(y-radius));
  const width = Math.min(left+w, dx+paperWidth, dx+Math.ceil(x+radius)) - u;
  const height = Math.min(top+h, dy+paperHeight, dy+Math.ceil(y+radius)) - v;
  if (width <= 0 || height <= 0) return ink(ctx, stroke);

  mark = buffer(mark, ctx.canvas);
  const src = mark.getContext('2d');
  src.clearRect(...rect);
  ink(src, stroke);
  if (!patch || patch.width < width || patch.height < height)
    patch = newPaper({width:Math.max(width,patch?.width ?? 0),height:Math.max(height,patch?.height ?? 0)});
  const dst = patch.getContext('2d');
  // Keep the blur's sampling grid independent of a larger previous patch.
  dst.save();
  dst.beginPath();
  dst.rect(0,0,width,height);
  dst.clip();
  dst.clearRect(0,0,width,height);
  dst.filter = `blur(${blur}px)`;
  dst.drawImage(mark, ...rect, left-u, top-v, w, h);
  dst.filter = 'none';

  // Interpolate premultiplied RGBA. Overlaying these two pieces with
  // source-over would thin even a solid colour in the transition ring.
  const cx = x+dx-u, cy = y+dy-v;
  const fade = dst.createRadialGradient(cx,cy,0,cx,cy,radius);
  fade.addColorStop(.65, '#000');
  fade.addColorStop(1, '#0000');
  dst.fillStyle = fade;
  dst.globalCompositeOperation = 'destination-in';
  dst.fillRect(0,0,width,height);
  dst.restore();
  src.save();
  src.translate(u,v);
  src.fillStyle = fade;
  src.globalCompositeOperation = 'destination-out';
  src.fillRect(0,0,width,height);
  src.globalCompositeOperation = 'lighter';
  src.drawImage(patch,0,0,width,height,0,0,width,height);
  src.restore();
  ctx.drawImage(mark,...rect,...rect);
}

function ordinary(head) {
  while (head?.matrix) head = head.next;
  return head;
}

// Walking backwards, a recently moved early stroke can skip cuts required
// by the strokes above it. Find the suffix still shared by all remaining
// runs of that artist, so even a very long later eraser is painted once.
function sharedTails(runs) {
  const latest = new Map(), tails = new Map();
  for (const run of runs) {
    const suffix = ordinary(run.mask);
    if (!suffix) continue;
    const prior = latest.get(suffix.stroke.author);
    if (prior && prior.stroke.seq > suffix.stroke.seq) tails.set(run,prior);
    else latest.set(suffix.stroke.author,suffix);
  }
  return tails;
}

function ordinaryMask(head, shared, size, cursors) {
  const author = head.stroke.author;
  if (!cursors.has(author)) cursors.set(author,{index:1+cursors.size*2});
  const state = cursors.get(author);
  const tail = shared ?? head;
  const base = masks[state.index] = buffer(masks[state.index],size);
  const ctx = base.getContext('2d');
  if (!state.head) clear(ctx,size);
  for (let e = tail; e !== state.head; e = e.next) paintStroke(ctx,e.stroke);
  state.head = tail;
  if (!shared) return base;
  // Only out-of-order runs need a second cursor. Keep ordinary interleaved
  // strokes incremental even when an early edit delays the shared cursor.
  const i = state.index+1;
  const branch = masks[i] = buffer(masks[i],size);
  const dst = branch.getContext('2d');
  if (!state.branch || state.branch.stroke.seq < head.stroke.seq || state.branch.stroke.seq > tail.stroke.seq) {
    dst.clearRect(0,0,size.width,size.height);
    dst.drawImage(base,0,0);
    state.branch = tail;
  }
  for (let e = head; e !== state.branch; e = e.next) paintStroke(dst,e.stroke);
  state.branch = head;
  return branch;
}

function alphaMask(head, size, cursors, rect, shared) {
  const suffix = ordinary(head);
  let tail;
  if (cursors && suffix) {
    tail = ordinaryMask(suffix,shared,size,cursors);
    if (suffix === head) return tail;
  }
  // Never accumulate a carried cut in another stroke's mask.
  const scratch = masks[0] = buffer(masks[0],size);
  const ctx = scratch.getContext('2d');
  if (tail) {
    ctx.clearRect(...rect);
    ctx.drawImage(tail,...rect,...rect);
  } else {
    ctx.fillStyle = '#fff';
    ctx.fillRect(...rect);
  }
  for (let e = head; e !== (tail ? suffix : undefined); e = e.next) {
    if (e.matrix) {
      ctx.save();
      ctx.transform(...e.matrix);
      paintStroke(ctx,e.stroke);
      ctx.restore();
    } else paintStroke(ctx,e.stroke);
  }
  return scratch;
}

// Bounds include control points, square caps and the soft-edge halo. Avoid
// clearing and copying a whole large sheet for every small masked stroke.
function runBounds(strokes, size) {
  let left = size.width, top = size.height, right = 0, bottom = 0;
  for (const s of strokes) {
    const b = bounds(s);
    left = Math.min(left, b.left-2);
    top = Math.min(top, b.top-2);
    right = Math.max(right, b.right+2);
    bottom = Math.max(bottom, b.bottom+2);
  }
  const x = Math.max(0, Math.floor(left)), y = Math.max(0, Math.floor(top));
  return [x,y,Math.min(size.width,Math.ceil(right))-x,Math.min(size.height,Math.ceil(bottom))-y];
}

function drawRuns(ctx, runs, size, reverse) {
  const cursors = reverse ? new Map() : null;
  const tails = reverse ? sharedTails(runs) : null;
  for (let i=0; i<runs.length; i++) {
    const run = runs[reverse ? runs.length-1-i : i];
    if (!run.mask && (!reverse || i === 0)) {
      for (const s of run.strokes) paintStroke(ctx, s);
      continue;
    }
    layer = buffer(layer,size);
    const tmp = layer.getContext('2d');
    const rect = reverse ? runBounds(run.strokes,size) : [0,0,size.width,size.height];
    tmp.clearRect(...rect);
    for (const s of run.strokes) paintStroke(tmp, s);
    if (run.mask) {
      const mask = alphaMask(run.mask,size,cursors,rect,tails?.get(run));
      if (reverse) {
        tmp.save();
        tmp.beginPath();
        tmp.rect(...rect);
        tmp.clip();
      }
      tmp.globalCompositeOperation = 'destination-in';
      tmp.drawImage(mask, ...rect, ...rect);
      if (reverse) tmp.restore();
      else tmp.globalCompositeOperation = 'source-over';
    }
    if (reverse) ctx.globalCompositeOperation = 'destination-over';
    ctx.drawImage(layer, ...rect, ...rect);
  }
  if (reverse) ctx.globalCompositeOperation = 'source-over';
}

const directRunLimit = 8;
const reverseRuns = runs => runs.length > directRunLimit && runs.some(r=>r.mask);

// Reuse the renderer's single full-size matte. Re-rasterizing a diagonal on
// a smaller canvas can change antialiasing, even with a generous margin.
// Weak keys let the inspector drop all references to the previous drawing.
let matteOwner = new WeakSet();
function sourceMask(source,size) {
  if (!matteOwner.has(source) || matte.width !== size.width || matte.height !== size.height) {
    matte = buffer(matte,size);
    flatten(matte,source.runs,size);
    matteOwner = new WeakSet([source]);
  }
  return matte;
}

function clipLayer(ctx,source,size,x=0,y=0) {
  ctx.globalAlpha = source.opacity;
  ctx.globalCompositeOperation = 'destination-in';
  ctx.drawImage(sourceMask(source,size),x,y);
  ctx.globalCompositeOperation = 'source-over';
  ctx.globalAlpha = 1;
}

// Use the same destination-in rounding as actual ink, and only read back
// a small region per immutable source for nearby pointer events.
const samples = new WeakMap();
let probe;
export function layerCovers(source, x, y, size) {
  if (!source?.runs.length || !source.opacity || x < 0 || y < 0 || x >= size.width || y >= size.height) return false;
  const side = 64, left = Math.floor(x/side)*side, top = Math.floor(y/side)*side;
  let sample = samples.get(source);
  if (!sample || sample.left !== left || sample.top !== top || sample.width !== size.width || sample.height !== size.height) {
    probe ??= newPaper({width:side,height:side}).getContext('2d',{willReadFrequently:true});
    clear(probe,probe.canvas);
    clipLayer(probe,source,size,-left,-top);
    const { data } = probe.getImageData(0,0,side,side);
    sample = { left,top,width:size.width,height:size.height,data };
    samples.set(source,sample);
  }
  const index = (Math.floor(y)-top)*side + Math.floor(x)-left;
  return sample.data[index*4+3] > 0;
}

function flatten(paper, runs, size) {
  const dst = paper.getContext('2d');
  dst.clearRect(0, 0, size.width, size.height);
  drawRuns(dst, runs, size, reverseRuns(runs));
  return dst;
}

export function paintScene(ctx, strokes, size = ctx.canvas) {
  clear(ctx, size);
  const layers = paintLayers(strokes);
  const sources = new Map();
  for (const current of layers) {
    const { seq, author, runs, opacity, clipTo, blend = 'normal' } = current;
    if (!runs.length) continue;
    if (typeof blend !== 'string' || !Object.hasOwn(BLENDS,blend)) throw new TypeError('无效图层混合模式');
    if (clipTo == null && seq > 0) sources.set(seq, current);
    const source = sources.get(clipTo);
    if (clipTo != null && (!source || source.author !== author)) continue;
    // Small scenes need no extra compositing buffer for the reverse pass.
    if (!source && blend === 'normal' && opacity === 1 && !reverseRuns(runs)) {
      drawRuns(ctx, runs, size);
      continue;
    }
    // Clip, opacity and blend each apply once to the flattened layer.
    group = buffer(group,size);
    const dst = flatten(group, runs, size);
    if (source) clipLayer(dst,source,size);
    ctx.globalAlpha = opacity;
    if (blend !== 'normal') ctx.globalCompositeOperation = blend;
    ctx.drawImage(group, 0, 0);
    if (blend !== 'normal') ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;
  }
  // Replay can draw new ink on the top opaque layer without recomposing
  // earlier layers. Keep only the metadata, not the resolved geometry.
  const { name, author, opacity, runs, clipTo, blend = 'normal' } = layers.at(-1);
  // A new stroke can add a run. Beyond the threshold a layer is flattened
  // offscreen, so drawing over the previous white composite rounds differently.
  // The first stroke on an empty source may reveal other layers above it.
  const canOverlay = opacity === 1 && blend === 'normal' && clipTo == null &&
    (name === 'base' || runs.length > 0) && runs.length < directRunLimit;
  return { name, author, opacity, canOverlay };
}

export function savePng(strokes, size) {
  const paper = newPaper(size);
  paintScene(paper.getContext('2d'), strokes, paper);
  const link = document.createElement('a');
  link.download = 'A-Blank-Sheet.png';
  link.href = paper.toDataURL('image/png');
  link.click();
}
