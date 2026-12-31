import { CANVAS, LIMITS, isSize, isStyle } from './protocol.mjs';
import { paintingRuns } from './assets/scene.js';

function wrap(sheet, body) {
  if (!isSize(sheet)) throw new TypeError('无效纸张');
  const { width, height } = sheet;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${body}</svg>`;
}

function ink(s) {
  if (s.erase ? !Number.isInteger(s.width) || s.width < 1 || s.width > LIMITS.ERASER_MAX : !isStyle(s))
    throw new TypeError('无效画笔');
  const color = s.erase ? '#000000' : s.color;
  const opacity = s.erase || s.opacity === undefined ? '' : ` opacity="${s.opacity}"`;
  if (s.points?.length === 1 || s.commands?.length === 1) {
    const [x, y] = s.points?.[0] ?? s.commands[0].slice(1);
    if (!Number.isFinite(x) || !Number.isFinite(y)) throw new TypeError('无效墨点');
    return `<circle cx="${x}" cy="${y}" r="${s.width / 2}" fill="${color}"${opacity}/>`;
  }
  let d;
  if (s.kind === 'freehand') d = s.points.map(([x, y], i) => `${i ? 'L' : 'M'} ${x} ${y}`).join(' ');
  else if (s.kind === 'vector') d = s.commands.map(c => c.join(' ')).join(' ');
  if (!d || /[^MLQ0-9eE+.\- ]/.test(d)) throw new TypeError('无效路径');
  return `<path d="${d}" fill="none" stroke="${color}" stroke-width="${s.width}" stroke-linecap="round" stroke-linejoin="round"${opacity}/>`;
}

function compose(strokes, sheet, background) {
  const { width, height } = sheet;
  const rect = `<rect width="${width}" height="${height}" fill="#ffffff"/>`;
  const masks = new Map(), clips = new Map(), definitions = [], layers = [];
  function shape(s) {
    if (!s.clip) return ink(s);
    const { x, y, width, height } = s.clip;
    if (![x, y, width, height].every(Number.isSafeInteger)) throw new TypeError('无效边界');
    const key = [x, y, width, height].join(',');
    if (!clips.has(key)) {
      const id = 'c' + clips.size;
      definitions.push(`<clipPath id="${id}"><rect x="${x}" y="${y}" width="${width}" height="${height}"/></clipPath>`);
      clips.set(key, id);
    }
    return `<g clip-path="url(#${clips.get(key)})"><g transform="translate(${x} ${y})">${ink(s)}</g></g>`;
  }
  // Refer to each eraser path once, even if many later layers share it.
  const cuts = new Map();
  for (const run of paintingRuns(strokes)) {
    const path = run.strokes.map(shape).join('');
    if (!run.mask) { layers.push(path); continue; }
    if (!masks.has(run.mask)) {
      const uses = [];
      for (let e = run.mask; e; e = e.next) {
        if (!cuts.has(e)) {
          const id = 'e' + cuts.size;
          definitions.push(`<g id="${id}">${shape(e.stroke)}</g>`);
          cuts.set(e, id);
        }
        uses.push(`<use href="#${cuts.get(e)}"/>`);
      }
      const id = 'm' + masks.size;
      masks.set(run.mask, id);
      definitions.push(`<mask id="${id}" maskUnits="userSpaceOnUse" x="0" y="0" width="${width}" height="${height}">${rect}${uses.join('')}</mask>`);
    }
    layers.push(`<g mask="url(#${masks.get(run.mask)})">${path}</g>`);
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
