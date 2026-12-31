import { CANVAS, DEFAULT_STYLES, LIMITS, isStyle, isSize, resolveColor } from './protocol.mjs';

const number = String.raw`[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?`;
const pair = String.raw`(${number})(?:\s*,\s*|\s+)(${number})`;
const single = new RegExp(`^([ML])\\s+${pair}$`);
const curve = new RegExp(`^(Q)\\s+${pair}\\s+${pair}$`);
const pen = new RegExp(`^PEN\\s+(\\S+)(?:\\s+(\\d+)(?:\\s+(${number}))?)?$`);
const eraser = /^ERASE\s+(\d+)$/;
const edit = /^(DELETE|RESTORE)\s+(\d+)$/;
const inside = (x, y, canvas) => Number.isFinite(x) && Number.isFinite(y)
  && x >= 0 && x <= canvas.width && y >= 0 && y <= canvas.height;
const failure = (code, message, stroke_no = 1, line = 1) =>
  ({ ok: false, error: { code, message, stroke_no, line } });
const { VECTOR_STROKES_PER_TURN: maxStrokes, VECTOR_SEGMENTS_PER_STROKE: maxSegments } = LIMITS;
const tooMany = line => failure('STROKE_COUNT', `每轮最多 ${maxStrokes} 笔。`, maxStrokes + 1, line);
const validDiameter = n => Number.isInteger(n) && n >= 1 && n <= LIMITS.ERASER_MAX;

// Project only protocol fields. In particular a client must not set author, seq or paper offsets.
function brush(s) {
  const { erase, color, width, opacity } = s;
  if (erase === true) return validDiameter(width) ? { erase, width } : null;
  if ((erase !== undefined && erase !== false) || !isStyle(s)) return null;
  return opacity === undefined ? { color, width } : { color, width, opacity };
}

const isEdit = s => s?.kind === 'delete' || s?.kind === 'restore';
function checkEdit(s, clean, bad) {
  if (s.erase !== undefined || !Number.isSafeInteger(s.target) || s.target <= 0)
    return bad('TARGET', '请指定有效的笔序。');
  clean.push({ kind: s.kind, target: s.target });
}

// Also validate the structured representation at the storage boundary.
export function validateVectorStrokes(strokes, locations, canvas = CANVAS) {
  if (!isSize(canvas)) return failure('SIZE', '画纸尺寸无效。');
  if (!Array.isArray(strokes) || !strokes.length) return failure('STROKE_COUNT', '请先落笔。');
  if (strokes.length > maxStrokes) return tooMany(locations?.[maxStrokes] ?? 1);
  const clean = [];
  for (const [i, stroke] of strokes.entries()) {
    const line = locations?.[i] ?? 1;
    const bad = (code, message, offset = 0) => failure(code, message, i + 1, line + offset);
    if (isEdit(stroke)) {
      const error = checkEdit(stroke, clean, bad);
      if (error) return error;
      continue;
    }
    const style = stroke?.kind === 'vector' && brush(stroke);
    if (!style) return bad('STYLE', '笔迹类型、画笔或橡皮擦尺寸无效。');
    const c = stroke.commands;
    if (!Array.isArray(c) || !c.length) return bad('COMMAND', '请用 M 指定起点。');
    if (c.length === 1 && !style.erase) return bad('SEGMENT_COUNT', '起点之后需要 L 或 Q。');
    if (c.length > maxSegments + 1)
      return bad('SEGMENT_COUNT', `每笔最多 ${maxSegments} 段。`, maxSegments + 1);
    let moved = false;
    for (const [j, cmd] of c.entries()) {
      if (!Array.isArray(cmd) || (j === 0 ? cmd[0] !== 'M' : !['L', 'Q'].includes(cmd[0]))
          || cmd.length !== (cmd[0] === 'Q' ? 5 : 3))
        return bad('COMMAND', '首行用 M，后续各行用 L 或 Q。', j);
      for (let k = 1; k < cmd.length; k += 2) {
        if (!inside(cmd[k], cmd[k + 1], canvas)) return bad('BOUNDS', '坐标须在画纸范围内。', j);
        if (cmd[k] !== c[0][1] || cmd[k + 1] !== c[0][2]) moved = true;
      }
    }
    if (!moved && c.length > 1) return bad('DEGENERATE', '整笔重合在一个点上。');
    clean.push({ kind: 'vector', ...style, commands: c });
  }
  return { ok: true, strokes: clean };
}

export function parseTurnDsl(raw, style = DEFAULT_STYLES.xiaolong, canvas = CANVAS) {
  if (typeof raw !== 'string' || raw.length > LIMITS.DSL_LENGTH)
    return failure('DSL_LENGTH', `指令须为不超过 ${LIMITS.DSL_LENGTH} 个字符的文本。`);
  if (!isStyle(style)) return failure('STYLE', '颜色、线宽或透明度无效。');
  const strokes = [], locations = [];
  let current;
  for (const [i, source] of raw.split(/\r\n?|\n/).entries()) {
    const line = source.trim();
    if (!line) {
      current = null;
      continue;
    }
    if (!current) {
      if (strokes.length === maxStrokes) return tooMany(i + 1);
      locations.push(i + 1);
      const action = edit.exec(line);
      if (action) {
        current = { kind: action[1].toLowerCase(), target: Number(action[2]) };
        strokes.push(current);
        continue;
      }
      const p = pen.exec(line), e = eraser.exec(line);
      if (e && !validDiameter(Number(e[1])))
        return failure('STYLE', `橡皮擦直径须为 1 至 ${LIMITS.ERASER_MAX} 的整数。`, strokes.length + 1, i + 1);
      const selected = p ? {
        color: resolveColor(p[1]), width: p[2] === undefined ? style.width : Number(p[2]),
        opacity: p[3] === undefined ? style.opacity : Number(p[3]),
      } : style;
      if (p && !isStyle(selected))
        return failure('STYLE', '请检查颜色、线宽和透明度。', strokes.length + 1, i + 1);
      const tool = e ? { erase: true, width: Number(e[1]) } : {
        color: selected.color, width: selected.width, opacity: selected.opacity,
      };
      current = { kind: 'vector', ...tool, commands: [] };
      strokes.push(current);
      if (e || p) continue;
    }
    if (isEdit(current)) return failure('SYNTAX', '整笔操作须单独成笔，请用空行分隔。', strokes.length, i + 1);
    const match = single.exec(line) ?? curve.exec(line);
    if (!match) return failure('SYNTAX', '请检查指令和坐标格式。', strokes.length, i + 1);
    if (!current.commands.length) locations[strokes.length - 1] = i + 1;
    current.commands.push([match[1], ...match.slice(2).map(Number)]);
  }
  return validateVectorStrokes(strokes, locations, canvas);
}

const time = n => Number.isFinite(n) && n >= 0 && n <= Number.MAX_SAFE_INTEGER;

export function validateHumanStrokes(strokes, canvas = CANVAS) {
  if (!isSize(canvas)) return failure('SIZE', '画纸尺寸无效。');
  if (!Array.isArray(strokes) || !strokes.length) return failure('EMPTY', '请先落笔。');
  if (strokes.length > maxStrokes) return tooMany(1);
  let end = 0, count = 0;
  const clean = [];
  for (const [i, s] of strokes.entries()) {
    const bad = (code, message, point = 1) => failure(code, message, i + 1, point);
    if (isEdit(s)) {
      const error = checkEdit(s, clean, bad);
      if (error) return error;
      continue;
    }
    const style = s?.kind === 'freehand' && brush(s);
    if (!style) return bad('STYLE', '手绘笔迹类型、画笔或橡皮擦尺寸无效。');
    const { points, start_ms } = s;
    if (!Array.isArray(points) || !points.length || points.length > LIMITS.HUMAN_POINTS_PER_STROKE
        || (count += points.length) > LIMITS.HUMAN_POINTS_PER_TURN)
      return bad('POINT_COUNT', '每笔需要 1 至 20000 个点，每轮最多 50000 个点。');
    if (!time(start_ms) || start_ms < end) return bad('TIME', '起笔时间无效或回退。');
    let elapsed = 0;
    for (const [j, p] of points.entries()) {
      if (!Array.isArray(p) || p.length !== 3 || !inside(p[0], p[1], canvas))
        return bad('POINT', '采样点无效或超出画纸。', j + 1);
      if (!time(p[2]) || p[2] < elapsed || !time(start_ms + p[2]))
        return bad('TIME', '采样时间无效或回退。', j + 1);
      elapsed = p[2];
    }
    end = start_ms + elapsed;
    clean.push({ kind: 'freehand', ...style, start_ms, points });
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
