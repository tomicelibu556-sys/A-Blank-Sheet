import { CANVAS, DEFAULT_STYLES, LIMITS, isStyle } from './protocol.mjs';

const number = String.raw`[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?`;
const pair = String.raw`(${number})(?:\s*,\s*|\s+)(${number})`;
const single = new RegExp(`^([ML])\\s+${pair}$`);
const curve = new RegExp(`^(Q)\\s+${pair}\\s+${pair}$`);
const inside = (x, y) => Number.isFinite(x) && Number.isFinite(y)
  && x >= 0 && x <= CANVAS.width && y >= 0 && y <= CANVAS.height;
const failure = (code, message, stroke_no = 1, line = 1) =>
  ({ ok: false, error: { code, message, stroke_no, line } });

// Also validate the structured representation at the storage boundary.
export function validateVectorStrokes(strokes, locations) {
  if (!Array.isArray(strokes) || !strokes.length || strokes.length > LIMITS.VECTOR_STROKES_PER_TURN)
    return failure('STROKE_COUNT', '每轮需要 1 至 32 笔。', strokes?.length > 32 ? 33 : 1, locations?.[32] ?? 1);
  for (const [i, stroke] of strokes.entries()) {
    const line = locations?.[i] ?? 1;
    const bad = (code, message, offset = 0) => failure(code, message, i + 1, line + offset);
    if (stroke?.kind !== 'vector' || !isStyle(stroke)) return bad('STYLE', '笔迹类型、颜色或线宽无效。');
    const c = stroke.commands;
    if (!Array.isArray(c) || c.length < 2) return bad('SEGMENT_COUNT', '起点之后需要 L 或 Q。');
    if (c.length > LIMITS.VECTOR_SEGMENTS_PER_STROKE + 1)
      return bad('SEGMENT_COUNT', '每笔最多 12 段。', LIMITS.VECTOR_SEGMENTS_PER_STROKE + 1);
    let moved = false;
    for (const [j, cmd] of c.entries()) {
      if (!Array.isArray(cmd) || (j === 0 ? cmd[0] !== 'M' : !['L', 'Q'].includes(cmd[0]))
          || cmd.length !== (cmd[0] === 'Q' ? 5 : 3))
        return bad('COMMAND', '首行用 M，后续各行用 L 或 Q。', j);
      for (let k = 1; k < cmd.length; k += 2) {
        if (!inside(cmd[k], cmd[k + 1])) return bad('BOUNDS', '坐标须在画纸范围内。', j);
        if (cmd[k] !== c[0][1] || cmd[k + 1] !== c[0][2]) moved = true;
      }
    }
    if (!moved) return bad('DEGENERATE', '整笔重合在一个点上。');
  }
  return { ok: true, strokes };
}

export function parseTurnDsl(raw, style = DEFAULT_STYLES.xiaolong) {
  if (typeof raw !== 'string' || raw.length > LIMITS.DSL_LENGTH)
    return failure('DSL_LENGTH', '指令须为不超过 16384 个字符的文本。');
  if (!isStyle(style)) return failure('STYLE', '颜色或线宽无效。');
  const strokes = [], locations = [];
  let commands;
  for (const [i, source] of raw.split(/\r\n?|\n/).entries()) {
    const line = source.trim();
    if (!line) {
      commands = null;
      continue;
    }
    if (!commands) {
      commands = [];
      locations.push(i + 1);
      strokes.push({ kind: 'vector', color: style.color, width: style.width, commands });
    }
    const match = single.exec(line) ?? curve.exec(line);
    if (!match) return failure('SYNTAX', '请检查指令和坐标格式。', strokes.length, i + 1);
    commands.push([match[1], ...match.slice(2).map(Number)]);
  }
  return validateVectorStrokes(strokes, locations);
}

const time = n => Number.isFinite(n) && n >= 0 && n <= Number.MAX_SAFE_INTEGER;

export function validateHumanStrokes(strokes) {
  if (!Array.isArray(strokes) || !strokes.length) return failure('EMPTY', '请先落笔。');
  let end = 0, count = 0;
  const clean = [];
  for (const [i, s] of strokes.entries()) {
    const bad = (code, message, point = 1) => failure(code, message, i + 1, point);
    if (s?.kind !== 'freehand' || !isStyle(s)) return bad('STYLE', '手绘笔迹类型、颜色或线宽无效。');
    const { color, width, points, start_ms } = s;
    if (!Array.isArray(points) || !points.length || points.length > LIMITS.HUMAN_POINTS_PER_STROKE
        || (count += points.length) > LIMITS.HUMAN_POINTS_PER_TURN)
      return bad('POINT_COUNT', '每笔需要 1 至 20000 个点，每轮最多 50000 个点。');
    if (!time(start_ms) || start_ms < end) return bad('TIME', '起笔时间无效或回退。');
    let elapsed = 0;
    for (const [j, p] of points.entries()) {
      if (!Array.isArray(p) || p.length !== 3 || !inside(p[0], p[1]))
        return bad('POINT', '采样点无效或超出画纸。', j + 1);
      if (!time(p[2]) || p[2] < elapsed || !time(start_ms + p[2]))
        return bad('TIME', '采样时间无效或回退。', j + 1);
      elapsed = p[2];
    }
    end = start_ms + elapsed;
    clean.push({ kind: 'freehand', color, width, start_ms, points });
  }
  return { ok: true, strokes: clean };
}

export function flattenStroke(stroke, tolerance = 0.2) {
  if (!Number.isFinite(tolerance) || tolerance <= 0) throw new RangeError('无效精度');
  if (stroke.kind === 'freehand') return stroke.points.map(([x, y]) => [x, y]);
  const vertices = [stroke.commands[0].slice(1)];
  const mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  function split(a, c, b, depth) {
    const left = mid(a, c), right = mid(c, b), m = mid(left, right);
    const chord = mid(a, b);
    // Maximum deviation from linear interpolation occurs at t = 1/2.
    const delta = Math.hypot(m[0] - chord[0], m[1] - chord[1]);
    const returns = a[0] === b[0] && a[1] === b[1] && delta > 0;
    if (depth >= 14 || (!returns && delta <= tolerance)) return vertices.push(b);
    split(a, left, m, depth + 1);
    split(m, right, b, depth + 1);
  }
  for (const [op, x, y, u, v] of stroke.commands.slice(1)) {
    if (op === 'L') vertices.push([x, y]);
    else split(vertices.at(-1), [x, y], [u, v], 0);
  }
  return vertices;
}
