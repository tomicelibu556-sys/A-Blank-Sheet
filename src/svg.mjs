import { CANVAS, isStyle } from './protocol.mjs';

const { width, height } = CANVAS;
const wrap = body => `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${body}</svg>`;

function ink(s) {
  if (!isStyle(s)) throw new TypeError('无效画笔');
  let d;
  if (s.kind === 'freehand') {
    if (s.points.length === 1) {
      const [[x, y]] = s.points;
      if (!Number.isFinite(x) || !Number.isFinite(y)) throw new TypeError('无效墨点');
      return `<circle cx="${x}" cy="${y}" r="${s.width / 2}" fill="${s.color}"/>`;
    }
    d = s.points.map(([x, y], i) => `${i ? 'L' : 'M'} ${x} ${y}`).join(' ');
  } else if (s.kind === 'vector') d = s.commands.map(c => c.join(' ')).join(' ');
  if (!d || /[^MLQ0-9eE+.\- ]/.test(d)) throw new TypeError('无效路径');
  return `<path d="${d}" fill="none" stroke="${s.color}" stroke-width="${s.width}" stroke-linecap="round" stroke-linejoin="round"/>`;
}

export function renderCanvasSvg({ strokes }) {
  return wrap(`<rect width="${width}" height="${height}" fill="#ffffff"/>` + strokes.map(ink).join(''));
}

export function renderDraftSvg({ strokes }) {
  return wrap(strokes.map(ink).join(''));
}

export function renderGuideSvg({ step }) {
  if (![100, 50].includes(step)) throw new RangeError('无效网格');
  let lines = '', labels = '';
  for (let x = step; x < width; x += step) {
    lines += `M${x} 0V${height}`;
    if (x % 100 === 0) labels += `<text x="${x + 4}" y="14">${x}</text>`;
  }
  for (let y = step; y < height; y += step) {
    lines += `M0 ${y}H${width}`;
    if (y % 100 === 0) labels += `<text x="4" y="${y - 4}">${y}</text>`;
  }
  return wrap(`<path d="${lines}" stroke="#64748b" stroke-opacity=".24"/><g font-family="sans-serif" font-size="12" fill="#64748b">${labels}</g>`);
}
