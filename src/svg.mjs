import { BLENDS, CANVAS, LIMITS, inRange, isSize, isStyle } from './protocol.mjs';
import { bounds, paintLayers } from './assets/scene.js';

function wrap(sheet, body) {
  if (!isSize(sheet)) throw new TypeError('无效纸张');
  const { width, height } = sheet;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${body}</svg>`;
}

function pigment(fill, definitions) {
  const { type, coords:[x,y,u,v], colors } = fill;
  if (type === 'solid') return colors[0];
  const tag = type === 'linear' ? 'linearGradient' : 'radialGradient';
  const bounds = type === 'linear' ? `x1="${x}" y1="${y}" x2="${u}" y2="${v}"`
    : `cx="${x}" cy="${y}" r="${u}"`;
  const id = 'g' + definitions.length;
  const stops = colors.map((c,i) => `<stop offset="${i / (colors.length-1)}" stop-color="${c}"/>`);
  definitions.push(`<${tag} id="${id}" gradientUnits="userSpaceOnUse" ${bounds}>${stops.join('')}</${tag}>`);
  return `url(#${id})`;
}

function ink(s, definitions, sheet) {
  if (s.erase ? !inRange(s.width, 1, LIMITS.ERASER_MAX) : !isStyle(s)) throw new TypeError('无效画笔');
  const body = brush(s, definitions, sheet);
  if (!s.soft || s.erase) return body;

  // Blend the complete mark with its blurred copy in premultiplied sRGB.
  // The gradient lives in the same local coordinates as the path, inside
  // any old sheet clip. The filter references only this document's ink.
  const { x, y, radius, blur } = s.soft;
  const { x:dx=0, y:dy=0, width, height } = s.clip ?? sheet;
  const box = bounds(s);
  const left = Math.max(0,Math.floor(box.left-dx)-2), top = Math.max(0,Math.floor(box.top-dy)-2);
  const right = Math.min(width,Math.ceil(box.right-dx)+2), bottom = Math.min(height,Math.ceil(box.bottom-dy)+2);
  if (x+radius <= left || y+radius <= top || x-radius >= right || y-radius >= bottom) return body;
  const id = 's' + definitions.length;
  const area = `x="0" y="0" width="${width}" height="${height}"`;
  const region = `x="${left}" y="${top}" width="${right-left}" height="${bottom-top}"`;
  definitions.push(
    `<radialGradient id="${id}g" gradientUnits="userSpaceOnUse" cx="${x}" cy="${y}" r="${radius}">` +
      '<stop offset=".65"/><stop offset="1" stop-opacity="0"/></radialGradient>',
    `<rect id="${id}r" ${area} fill="url(#${id}g)"/>`,
    // Crop the source too. Otherwise a round cap beyond the paper could
    // still contribute to the blur, even though the output is clipped.
    `<clipPath id="${id}c"><rect ${area}/></clipPath>`,
    `<filter id="${id}" filterUnits="userSpaceOnUse" ${region} color-interpolation-filters="sRGB">` +
      `<feGaussianBlur stdDeviation="${blur}" result="blurred"/>` +
      `<feImage href="#${id}r" ${area} result="fade"/>` +
      '<feComposite in="SourceGraphic" in2="fade" operator="out" result="sharp"/>' +
      '<feComposite in="blurred" in2="fade" operator="in" result="soft"/>' +
      '<feComposite in="sharp" in2="soft" operator="arithmetic" k2="1" k3="1"/></filter>');
  // Align the source to its integral filter bounds. A fractional path-sized
  // source can shift antialiasing on distant curves outside the soft area.
  return `<g filter="url(#${id})"><rect ${region} fill="transparent"/><g clip-path="url(#${id}c)">${body}</g></g>`;
}

function brush(s, definitions, sheet) {
  const color = s.erase ? '#000000' : s.color;
  const style = !s.erase && s.fill;
  const cap = s.erase ? 'round' : s.cap ?? 'round';
  const fill = style ? pigment(style,definitions) : 'none';
  const opacity = s.erase || s.opacity === undefined ? '' : ` opacity="${s.opacity}"`;
  let effect = '';
  if (!s.erase && s.blur) {
    const { width, height } = s.clip ?? sheet;
    const id = 'b' + definitions.length;
    definitions.push(`<filter id="${id}" filterUnits="userSpaceOnUse" x="0" y="0" width="${width}" height="${height}" color-interpolation-filters="sRGB"><feGaussianBlur stdDeviation="${s.blur}"/></filter>`);
    effect = ` filter="url(#${id})"`;
  }
  if (s.points?.length === 1 || s.commands?.length === 1) {
    const [x, y] = s.points?.[0] ?? s.commands[0].slice(1);
    if (!Number.isFinite(x) || !Number.isFinite(y)) throw new TypeError('无效墨点');
    const r = s.width / 2;
    const attr = s.noStroke && style ? `fill="${fill}" opacity="${style.opacity}"` : `fill="${color}"${opacity}`;
    return cap === 'square'
      ? `<rect x="${x-r}" y="${y-r}" width="${s.width}" height="${s.width}" ${attr}${effect}/>`
      : `<circle cx="${x}" cy="${y}" r="${r}" ${attr}${effect}/>`;
  }
  let d;
  if (s.kind === 'freehand') d = s.points.map(([x, y], i) => `${i ? 'L' : 'M'} ${x} ${y}`).join(' ');
  else if (s.kind === 'vector') d = s.commands.map(c => c.join(' ')).join(' ');
  if (!d || /[^MLQ0-9eE+.\- ]/.test(d)) throw new TypeError('无效路径');
  if (s.closed || style) d += ' Z';
  const line = `stroke="${color}" stroke-width="${s.width}" stroke-linecap="${cap}" stroke-linejoin="round"`;
  if (style && !s.noStroke && !effect)
    return `<path d="${d}" fill="${fill}" fill-opacity="${style.opacity}" ${line} stroke-opacity="${s.opacity ?? 1}"/>`;
  const body = style ? `<path d="${d}" fill="${fill}" fill-opacity="${style.opacity}"${effect}/>` : '';
  if (style && s.noStroke) return body;
  // Separate passes preserve independent transparency and soft edges.
  return body + `<path d="${d}" fill="none" ${line}${opacity}${effect}/>`;
}

function compose(strokes, sheet, background) {
  const { width, height } = sheet;
  const rect = `<rect width="${width}" height="${height}" fill="#ffffff"/>`;
  const masks = new Map(), clips = new Map(), definitions = [], layers = [];
  function shape(s) {
    if (!s.clip) return ink(s, definitions, sheet);
    const { x, y, width, height } = s.clip;
    if (![x, y, width, height].every(Number.isSafeInteger)) throw new TypeError('无效边界');
    const key = [x, y, width, height].join(',');
    if (!clips.has(key)) {
      const id = 'c' + clips.size;
      definitions.push(`<clipPath id="${id}"><rect x="${x}" y="${y}" width="${width}" height="${height}"/></clipPath>`);
      clips.set(key, id);
    }
    return `<g clip-path="url(#${clips.get(key)})"><g transform="translate(${x} ${y})">${ink(s, definitions, sheet)}</g></g>`;
  }
  // Each mask is a suffix of one artist's erasers on one layer. Reuse
  // balanced groups of 1, 2, 4, ... paths across overlapping masks, keeping
  // reference depth logarithmic and avoiding a quadratic SVG document.
  const suffixes = new Map(), paths = new Map();
  let cutId = 0;
  const use = id => `<use href="#${id}"/>`;
  function cutGroup(body) {
    const id = 'e' + cutId++;
    definitions.push(`<g id="${id}">${body}</g>`);
    return id;
  }
  function eraser(node) {
    if (!node.matrix) return cutGroup(shape(node.stroke));
    // Keep the curve and its original paper clip together. A long eraser
    // copied to many positions needs just one path in the document.
    if (!paths.has(node.stroke)) paths.set(node.stroke,cutGroup(shape(node.stroke)));
    const ref = use(paths.get(node.stroke));
    return cutGroup(`<g transform="matrix(${node.matrix.join(' ')})">${ref}</g>`);
  }
  function maskUses(head) {
    const pending = [];
    let p = head;
    while (p && !suffixes.has(p)) {
      pending.push(p);
      p = p.next;
    }
    let tail = suffixes.get(p);
    while (pending.length) {
      const node = pending.pop();
      let size = 1, id = eraser(node);
      while (tail?.size === size) {
        id = cutGroup(use(id) + use(tail.id));
        size *= 2;
        tail = tail.next;
      }
      tail = { id, size, next:tail };
      suffixes.set(node,tail);
    }
    let refs = '';
    for (let part = tail; part; part = part.next) refs += use(part.id);
    return refs;
  }
  function renderRun(run) {
    const path = run.strokes.map(shape).join('');
    if (!run.mask) return path;
    if (!masks.has(run.mask)) {
      const uses = maskUses(run.mask);
      const id = 'm' + masks.size;
      masks.set(run.mask, id);
      definitions.push(`<mask id="${id}" maskUnits="userSpaceOnUse" x="0" y="0" width="${width}" height="${height}">${rect}${uses}</mask>`);
    }
    return `<g mask="url(#${masks.get(run.mask)})">${path}</g>`;
  }
  const plan = paintLayers(strokes);
  const targets = new Set();
  for (const l of plan) if (l.clipTo != null && l.runs.length) targets.add(l.clipTo);
  const sources = new Map();
  for (const { seq, author, runs, opacity, clipTo, blend = 'normal' } of plan) {
    if (!inRange(opacity,0,1)) throw new TypeError('无效图层透明度');
    if (typeof blend !== 'string' || !Object.hasOwn(BLENDS,blend)) throw new TypeError('无效图层混合模式');
    const source = sources.get(clipTo);
    if (clipTo != null && (!source || source.author !== author)) continue;
    let group = runs.map(renderRun).join('');
    if (opacity !== 1) group = `<g opacity="${opacity}">${group}</g>`;
    if (source) group = `<g mask="url(#${source.id})">${group}</g>`;
    else if (seq > 0 && targets.has(seq) && runs.length) {
      // Reference only this layer's ink, cuts and opacity. Its blend with
      // earlier layers belongs outside the reference, as does white paper.
      const id = 'a' + sources.size, inkId = 'l' + sources.size;
      sources.set(seq, { id, author });
      group = `<g id="${inkId}">${group}</g>`;
      definitions.push(`<mask id="${id}" mask-type="alpha" maskUnits="userSpaceOnUse" x="0" y="0" width="${width}" height="${height}">${use(inkId)}</mask>`);
    }
    if (blend !== 'normal') group = `<g style="mix-blend-mode:${blend}">${group}</g>`;
    layers.push(group);
  }
  return wrap(sheet, (definitions.length ? `<defs>${definitions.join('')}</defs>` : '') +
    (background ? rect : '') + layers.join(''));
}

export function renderCanvasSvg({ strokes, sheet = CANVAS }) {
  return compose(strokes, sheet, true);
}

export function renderDraftSvg({ strokes, sheet = CANVAS }) {
  return compose(strokes, sheet, false);
}

export function renderGuideSvg({ step, sheet = CANVAS }) {
  if (![100, 50].includes(step) || !isSize(sheet)) throw new RangeError('无效网格');
  const { width, height } = sheet;
  let lines = '', labels = '';
  for (let x = step; x < width; x += step) {
    lines += `M${x} 0V${height}`;
    if (x % 100 === 0) labels += `<text x="${x + 4}" y="14">${x}</text>`;
  }
  for (let y = step; y < height; y += step) {
    lines += `M0 ${y}H${width}`;
    if (y % 100 === 0) labels += `<text x="4" y="${y - 4}">${y}</text>`;
  }
  return wrap(sheet, `<path d="${lines}" stroke="#64748b" stroke-opacity=".24"/><g font-family="sans-serif" font-size="12" fill="#64748b">${labels}</g>`);
}
