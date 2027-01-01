import { BLENDS, CANVAS, DEFAULT_STYLES, LIMITS, inRange, isFill, isName, isSize, isStyle, resolveColor } from './protocol.mjs';
import { mirrorVector } from './assets/symmetry.js';

const inside = (x, y, canvas) => inRange(x, 0, canvas.width) && inRange(y, 0, canvas.height);
const time = n => inRange(n, 0, Number.MAX_SAFE_INTEGER);
const seq = n => Number.isSafeInteger(n) && n > 0;
const failure = (code, message, stroke_no = 1, line = 1) =>
  ({ ok: false, error: { code, message, stroke_no, line } });

// Both the text parser and the JSON endpoint use the same structural checks.
// A field identifies the source line in text, an offset the path segment or sample.
class Invalid extends Error {}
function invalid(code, message, field, offset = 0) {
  throw Object.assign(new Invalid(message), { code, field, offset });
}
function report(e, index, first, fields) {
  if (!(e instanceof Invalid)) throw e;
  return failure(e.code, e.message, index + 1, (fields?.get(e.field) ?? first) + e.offset);
}

function path(commands, canvas, erase = false) {
  if (!Array.isArray(commands) || !commands.length)
    invalid('COMMAND', '请用 M 指定起点。', 'commands');
  if (commands.length === 1 && !erase)
    invalid('SEGMENT_COUNT', '起点之后需要 L 或 Q。', 'commands');
  let moved = false;
  for (const [j, cmd] of commands.entries()) {
    if (!Array.isArray(cmd) || (j === 0 ? cmd[0] !== 'M' : !['L', 'Q'].includes(cmd[0]))
        || cmd.length !== (cmd[0] === 'Q' ? 5 : 3))
      invalid('COMMAND', '第一行用 M，后续各行用 L 或 Q。', 'commands', j);
    for (let k = 1; k < cmd.length; k += 2) {
      if (!inside(cmd[k], cmd[k + 1], canvas))
        invalid('BOUNDS', '坐标须在画纸范围内。', 'commands', j);
      if (cmd[k] !== commands[0][1] || cmd[k + 1] !== commands[0][2]) moved = true;
    }
  }
  if (!moved && commands.length > 1) invalid('DEGENERATE', '整笔重合在一个点上。', 'commands');
  return commands;
}

function checkSamples(points, canvas, budget, start) {
  if (!Array.isArray(points) || !points.length
      || (budget.count += points.length) > LIMITS.HUMAN_POINTS_PER_TURN)
    invalid('POINT_COUNT', '请至少指定一个点，每次最多提交 ' + LIMITS.HUMAN_POINTS_PER_TURN + ' 个采样点。', 'points');
  const timed = start !== undefined;
  if (timed && (!time(start) || start < budget.end)) invalid('TIME', '起笔时间无效或回退。');
  let elapsed = 0;
  for (const [j, p] of points.entries()) {
    if (!Array.isArray(p) || p.length !== (timed ? 3 : 2) || !inside(p[0], p[1], canvas))
      invalid('POINT', '采样点无效或超出画纸。', 'points', j);
    if (timed) {
      if (!time(p[2]) || p[2] < elapsed || !time(start + p[2]))
        invalid('TIME', '采样时间无效或回退。', 'points', j);
      elapsed = p[2];
    }
  }
  if (timed) budget.end = start + elapsed;
  return points;
}

function fillPaint(value, canvas) {
  if (!isFill(value)) invalid('FILL', '请检查填色、透明度及渐变范围，渐变需 2–8 色。', 'fill');
  const { type, colors, opacity, coords } = value;
  if ((type !== 'solid' && !inside(coords[0], coords[1], canvas))
      || (type === 'linear' && !inside(coords[2], coords[3], canvas)))
    invalid('BOUNDS', '渐变端点和圆心须在画纸内。', 'fill');
  return { type, colors: [...colors], opacity, coords: [...coords] };
}

const validGroup = group => isName(group) && group !== 'NONE';
function appearance(s, canvas, editing = false) {
  const out = {};
  for (const key of ['color', 'width', 'opacity', 'cap', 'blur', 'closed', 'noStroke', 'layer', 'group']) {
    if (s[key] !== undefined) out[key] = s[key];
  }
  if (out.layer !== undefined && !isName(out.layer)) invalid('LAYER', '图层名无效。', 'layer');
  if (out.group !== undefined && !(editing && out.group === null) && !validGroup(out.group))
    invalid('GROUP', '组名无效。', 'group');
  if (!isStyle(editing ? { ...DEFAULT_STYLES.xiaolong, ...out } : out))
    invalid('STYLE', '颜色、线宽、笔端、不透明度或柔边无效。', 'pen');
  if (s.soft !== undefined) {
    if (editing && s.soft === null) out.soft = null;
    else {
      const { x,y,radius,blur } = s.soft ?? {};
      if (!inside(x,y,canvas) || !inRange(radius,1,1024) || !inRange(blur,.25,48))
        invalid('SOFTEN','局部柔化需纸内的中心、1–1024 的半径和 0.25–48 的强度。','soft');
      out.soft = { x,y,radius,blur };
    }
  }
  if (s.fill !== undefined) {
    if (editing && s.fill === null) out.fill = null;
    else {
      out.fill = fillPaint(s.fill, canvas);
      out.closed = true;
    }
  }
  if (out.noStroke && !out.fill && (!editing || out.fill === null))
    invalid('STYLE', '无轮廓的图形需要填色。', 'pen');
  return out;
}

function brush(s, canvas) {
  if (s.erase === true) {
    const { width, layer } = s;
    if (!Number.isInteger(width) || !inRange(width, 1, LIMITS.ERASER_MAX))
      invalid('STYLE', '橡皮擦直径须为 1 至 200 的整数。', 'erase');
    if (layer !== undefined && !isName(layer)) invalid('LAYER', '图层名无效。', 'layer');
    return layer === undefined ? { erase: true, width } : { erase: true, width, layer };
  }
  if (s.erase !== undefined && s.erase !== false) invalid('STYLE', '工具类型无效。');
  return appearance(s, canvas);
}

function layerAction({ layer, op, value }) {
  if (!isName(layer) || layer === 'base') invalid('LAYER', '请使用 1–32 个字母、数字、汉字、下划线或短横线，base 留给默认层。');
  if (op === 'new' && value === undefined) return { kind: 'layer', layer, op };
  if (op === 'clip' && value !== null && (!isName(value) || value === 'base' || value === layer))
    invalid('LAYER', '剪贴来源须为另一个独立图层，解除请写 NONE。');
  if (op === 'blend' && (typeof value !== 'string' || !Object.hasOwn(BLENDS,value)))
    invalid('LAYER', '混合模式可用 normal（正常）、multiply（正片叠底）或 screen（滤色）。');
  const ok = (op === 'rename' && isName(value) && value !== 'base')
    || op === 'clip' || op === 'blend'
    || ((op === 'visible' || op === 'locked') && typeof value === 'boolean')
    || (op === 'opacity' && inRange(value, 0, 1))
    || (op === 'order' && Number.isInteger(value) && inRange(value, -100, 100));
  if (!ok) invalid('LAYER', '图层指令或参数无效。');
  return { kind: 'layer', layer, op, value };
}

function editAction({ kind, targets, patch }, canvas, budget) {
  if (!Array.isArray(targets) || !targets.length || (kind === 'copy' && targets.length !== 1)
      || !targets.every(seq) || targets.includes(undefined) || new Set(targets).size !== targets.length)
    invalid('TARGET', '笔序应为不重复的正整数，复制每次只选一笔。');
  if (!patch || typeof patch !== 'object' || Array.isArray(patch) || patch.erase !== undefined)
    invalid('PATCH', '编辑内容无效。');
  const clean = appearance(patch, canvas, true);
  for (const [key, min, max] of [['dx',-8192,8192], ['dy',-8192,8192], ['scale',0.001,1000], ['rotate',-36000,36000]]) {
    if (patch[key] === undefined) continue;
    if (!inRange(patch[key], min, max)) invalid('TRANSFORM', '变换数值须在 ' + min + ' 至 ' + max + ' 之间。', key);
    clean[key] = patch[key];
  }
  if (patch.pivot !== undefined) {
    if (!Array.isArray(patch.pivot) || patch.pivot.length !== 2 || !inside(...patch.pivot, canvas))
      invalid('TRANSFORM', '变换中心须在画纸内。', 'pivot');
    if (clean.scale === undefined && clean.rotate === undefined)
      invalid('TRANSFORM', 'PIVOT 需要搭配 SCALE 或 ROTATE。', 'pivot');
    clean.pivot = [...patch.pivot];
  }
  if (patch.commands !== undefined || patch.points !== undefined) {
    if (targets.length !== 1 || (patch.commands !== undefined && patch.points !== undefined))
      invalid('PATCH', '每次只能替换一笔的一条路径。', 'commands');
    if (patch.commands !== undefined) clean.commands = path(patch.commands, canvas);
    else clean.points = checkSamples(patch.points, canvas, budget);
  }
  if (kind === 'edit' && !Object.keys(clean).length) invalid('PATCH', '请写出要修改的部分。');
  return { kind, targets: [...targets], patch: clean };
}

// Never copy author, seq, turn, clip or other client metadata into stored ink.
// Preserve the v1/v2 JSON field order so request fingerprints can be retried.
function normalize(s, vector, canvas, budget) {
  if (s?.kind === (vector ? 'vector' : 'freehand')) {
    const style = brush(s, canvas);
    if (vector) return { kind: s.kind, ...style, commands: path(s.commands, canvas, style.erase) };
    if (s.start_ms === undefined) invalid('TIME', '缺少起笔时间。');
    return { kind: s.kind, ...style, start_ms: s.start_ms, points: checkSamples(s.points, canvas, budget, s.start_ms) };
  }
  if (!s || s.erase !== undefined) invalid('TARGET', '操作无效。');
  if (s.kind === 'layer') return layerAction(s);
  if (s.kind === 'edit' || s.kind === 'copy') return editAction(s, canvas, budget);
  if ((s.kind === 'delete' || s.kind === 'restore') && seq(s.target)) return { kind: s.kind, target: s.target };
  invalid('TARGET', '请指定有效的笔迹、操作及笔序。');
}

function validate(strokes, vector, canvas, locations) {
  if (!isSize(canvas)) return failure('SIZE', '画纸尺寸无效。');
  if (!Array.isArray(strokes) || !strokes.length) return failure(vector ? 'STROKE_COUNT' : 'EMPTY', '请先落笔。');
  const clean = [], budget = { count: 0, end: 0 };
  for (const [i, s] of strokes.entries()) {
    try { clean.push(normalize(s, vector, canvas, budget)); }
    catch (e) { return report(e, i, locations?.[i] ?? 1); }
  }
  return { ok: true, strokes: clean };
}

export function validateVectorStrokes(strokes, locations, canvas = CANVAS) {
  return validate(strokes, true, canvas, locations);
}

export function validateHumanStrokes(strokes, canvas = CANVAS) {
  return validate(strokes, false, canvas);
}

const number = String.raw`[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?`;
const pair = String.raw`(${number})(?:\s*,\s*|\s+)(${number})`;
const single = new RegExp(`^([ML])\\s+${pair}$`);
const curve = new RegExp(`^(Q)\\s+${pair}\\s+${pair}$`);
const move = new RegExp(`^(MOVE|PIVOT)\\s+${pair}$`);
const soften = new RegExp(`^SOFTEN\\s+${pair}\\s+(${number})\\s+(${number})$`);
const mirror = new RegExp(`^MIRROR\\s+${pair}\\s+(${number})$`);
const linear = new RegExp(`^LINEAR\\s+${pair}\\s+${pair}\\s+(${number})\\s+(.+)$`);
const radial = new RegExp(`^RADIAL\\s+${pair}\\s+(${number})\\s+(${number})\\s+(.+)$`);
const numeric = new RegExp(`^${number}$`);
const scalar = token => typeof token === 'string' && numeric.test(token) ? Number(token) : NaN;
const enabled = token => token?.toLowerCase() === 'on' ? true : token?.toLowerCase() === 'off' ? false : null;

function standalone(line) {
  const target = /^(DELETE|RESTORE)\s+(\d+)$/.exec(line);
  if (target) return { kind: target[1].toLowerCase(), target: Number(target[2]) };
  if (!/^LAYER\s/.test(line)) return;
  const [, action, layer, arg, extra] = line.split(/\s+/);
  if (extra) invalid('LAYER', '多余的图层参数。');
  const op = action.toLowerCase();
  let value = arg;
  if (op === 'visible' || op === 'locked') value = enabled(arg);
  if (op === 'order' || op === 'opacity') value = scalar(arg);
  if (op === 'blend') value = Object.keys(BLENDS).find(mode => BLENDS[mode] === arg) ?? arg?.toLowerCase();
  // NONE is also a legal legacy name. @NONE addresses that layer literally.
  if (op === 'clip') value = arg === 'NONE' ? null : arg?.replace(/^@/,'');
  return { kind: 'layer', layer, op, value };
}

function parseBlock(lines, first, style, fields, canvas) {
  const standaloneAction = standalone(lines[0]);
  if (standaloneAction) {
    if (lines.length > 1) invalid('SYNTAX', '整笔操作须单独成笔，请用空行分隔。', undefined, 1);
    return standaloneAction;
  }
  const edit = /^(EDIT|COPY)\s+(\d+(?:\s*,\s*\d+)*)$/.exec(lines[0]);
  const patch = {}, seen = new Set();
  let i = edit ? 1 : 0;
  function problem(message) { invalid('SYNTAX', message, undefined, i); }
  function put(field, obj) {
    if (seen.has(field)) problem('同一笔中重复设置了 ' + lines[i].split(/\s+/)[0] + '。');
    if (field === 'erase' && (edit || [...seen].some(k => k !== 'layer')))
      problem('橡皮擦只能搭配 ON 和路径。');
    if (seen.has('erase') && field !== 'layer') problem('橡皮擦只能搭配 ON 和路径。');
    seen.add(field);
    fields.set(field, first + i);
    for (const [k, value] of Object.entries(obj)) {
      patch[k] = value;
      fields.set(k, first + i);
    }
  }

  for (; i < lines.length; i++) {
    const line = lines[i];
    const [op, ...args] = line.split(/\s+/);
    if (['M','L','Q'].includes(op)) {
      const match = single.exec(line) ?? curve.exec(line);
      if (!match) problem('请检查 ' + op + ' 的坐标格式。');
      if (!patch.commands) {
        patch.commands = [];
        fields.set('commands', first + i);
      }
      patch.commands.push([match[1], ...match.slice(2).map(Number)]);
      continue;
    }
    if (line === 'Z' && patch.commands && i === lines.length - 1 && !patch.erase) {
      patch.closed = true;
      continue;
    }
    if (patch.commands) problem('M 之后每行写 L 或 Q，最后可用 Z 闭合。不同笔之间请空行。');
    if (op === 'PEN' && args.length === 1 && args[0] === 'NONE') {
      put('pen', { noStroke: true });
    } else if (op === 'COLOR' && args.length === 1 && resolveColor(args[0])) {
      put('pen', { color: resolveColor(args[0]) });
    } else if (op === 'PEN') {
      const color = resolveColor(args[0]);
      const width = args.length >= 2 ? scalar(args[1]) : undefined;
      const opacity = args.length >= 3 ? scalar(args[2]) : undefined;
      if (args.length > 3 || !color || (width !== undefined && !inRange(width, 1, 200))
          || (opacity !== undefined && !inRange(opacity, 0, 1)))
        problem('PEN 后写色名或六位 HEX，可接 1–200 的线宽和 0–1 的不透明度。');
      put('pen', { color, ...(width === undefined ? {} : { width }), ...(opacity === undefined ? {} : { opacity }) });
      if (edit || style.noStroke) patch.noStroke = false;
    } else if (op === 'MIRROR') {
      if (edit) problem('MIRROR 只用于新画的一笔。');
      const match = mirror.exec(line);
      if (!match) problem('用 MIRROR 轴心X,轴心Y 角度，例如 MIRROR 500,350 90。');
      const [,x,y,angle] = match.map(Number);
      if (!inside(x,y,canvas) || !inRange(angle,-36000,36000))
        problem('对称轴须经过纸内的点，角度须在 −36000 到 36000 度之间。');
      put('mirror', { mirror:{x,y,angle} });
    } else if (op === 'ERASE' && args.length === 1 && /^\d+$/.test(args[0])) {
      put('erase', { erase: true, width: Number(args[0]) });
    } else if (op === 'FILL' && inRange(args.length, 1, 2)) {
      if (args.length === 1 && args[0] === 'NONE' && edit) put('fill', { fill: null });
      else put('fill', { fill: { type: 'solid', coords: [], colors: [resolveColor(args[0])],
        opacity: args.length === 2 ? scalar(args[1]) : 1 } });
    } else if (op === 'LINEAR' || op === 'RADIAL') {
      const match = (op === 'LINEAR' ? linear : radial).exec(line);
      if (!match) problem(op === 'LINEAR' ? '用 LINEAR 起点 终点 不透明度 色1 色2 …。'
        : '用 RADIAL 圆心 半径 不透明度 色1 色2 …。');
      put('fill', { fill: { type: op.toLowerCase(), coords: match.slice(1,-2).map(Number),
        opacity: Number(match.at(-2)), colors: match.at(-1).split(/\s+/).map(resolveColor) } });
    } else if (op === 'ON' && args.length === 1) put('layer', { layer: args[0] });
    else if (op === 'GROUP' && args.length === 1)
      put('group', { group: edit && args[0] === 'NONE' ? null : args[0] });
    else if (op === 'CAP' && args.length === 1 && ['round','butt','square'].includes(args[0]))
      put('cap', { cap: args[0] });
    else if (op === 'BLUR' && args.length === 1 && inRange(scalar(args[0]), 0, 48))
      put('blur', { blur: scalar(args[0]) });
    else if (op === 'SOFTEN') {
      if (edit && line === 'SOFTEN NONE') put('soft',{soft:null});
      else {
        const match = soften.exec(line);
        if (!match) problem('用 SOFTEN 中心坐标 半径 强度，例如 SOFTEN 500,350 100 8。');
        const [,x,y,radius,blur] = match.map(Number);
        put('soft',{soft:{x,y,radius,blur}});
      }
    }
    else if (op === 'WIDTH' && args.length === 1 && inRange(scalar(args[0]), 1, 200))
      put('width', { width: scalar(args[0]) });
    else if (op === 'OPACITY' && args.length === 1 && inRange(scalar(args[0]), 0, 1))
      put('opacity', { opacity: scalar(args[0]) });
    else if (op === 'STROKE' && args.length === 1 && enabled(args[0]) !== null)
      put('stroke', { noStroke: !enabled(args[0]) });
    else if (line === 'CLOSE' || line === 'OPEN') put('closed', { closed: line === 'CLOSE' });
    else if (edit && (op === 'MOVE' || op === 'PIVOT')) {
      const parsed = move.exec(line);
      if (!parsed) problem(op + ' 后需要一对坐标。');
      const [, , x, y] = parsed;
      if (op === 'MOVE') put('move', { dx: Number(x), dy: Number(y) });
      else put('pivot', { pivot: [Number(x), Number(y)] });
    } else if (edit && (op === 'SCALE' || op === 'ROTATE') && args.length === 1) {
      put(op.toLowerCase(), { [op.toLowerCase()]: scalar(args[0]) });
    } else problem('请检查指令和参数格式。');
  }
  if (edit) return { kind: edit[1].toLowerCase(), targets: edit[2].split(',').map(Number), patch };
  if (patch.erase) return { kind: 'vector', ...patch, layer: patch.layer ?? style.layer };
  return { ...style, ...patch, kind: 'vector', commands: patch.commands };
}

export function parseTurnDsl(raw, style = DEFAULT_STYLES.xiaolong, canvas = CANVAS) {
  if (typeof raw !== 'string' || raw.length > LIMITS.DSL_LENGTH)
    return failure('DSL_LENGTH', '指令须为不超过 ' + LIMITS.DSL_LENGTH + ' 个字符的文本。');
  if (!isSize(canvas)) return failure('SIZE', '画纸尺寸无效。');
  if (!isStyle(style)) return failure('STYLE', '颜色、线宽、笔端、填色或不透明度无效。');
  const lines = raw.split(/\r\n?|\n/).map(line => line.trim());
  const strokes = [], locations = [], budget = { count: 0, end: 0 };
  for (let i = 0; i < lines.length;) {
    if (!lines[i]) { i++; continue; }
    const first = i + 1;
    const fields = new Map();
    let end = i + 1;
    while (lines[end]) end++;
    try {
      const parsed = parseBlock(lines.slice(i, end), first, style, fields, canvas);
      // MIRROR compiles one block to one ordinary path. Check both sides,
      // preserving physical line numbers for control points and gradients.
      let stroke = normalize(parsed, true, canvas, budget);
      if (fields.has('mirror')) {
        try { stroke = normalize(mirrorVector(stroke, parsed.mirror), true, canvas, budget); }
        catch (e) {
          if (e instanceof Invalid) e.message = '镜像后' + e.message;
          throw e;
        }
      }
      strokes.push(stroke);
      locations.push(first);
    } catch (e) { return report(e, strokes.length, first, fields); }
    i = end;
  }
  if (!strokes.length) return failure('STROKE_COUNT', '请先落笔。');
  return { ok: true, strokes, locations };
}

// Serialize only explicit settings. Ordinary edit directives preserve omitted
// fields on the target instead of borrowing the current brush.
export function formatStyle(s, editing = false) {
  const lines = [];
  if (s.layer !== undefined) lines.push('ON ' + s.layer);
  if (s.erase) return [...lines, 'ERASE ' + s.width].join('\n');
  if (s.group !== undefined) lines.push('GROUP ' + (s.group ?? 'NONE'));
  const penColor = s.color !== undefined && !(editing && s.noStroke === undefined);
  if (penColor) {
    const pen = ['PEN', s.color];
    if (s.width !== undefined) {
      pen.push(s.width);
      if (s.opacity !== undefined) pen.push(s.opacity);
    }
    lines.push(pen.join(' '));
    if (s.noStroke) lines.push('STROKE off');
    if (!editing && s.noStroke === false) lines.push('STROKE on');
  } else {
    if (s.color !== undefined) lines.push('COLOR ' + s.color);
    if (s.noStroke === true) lines.push('PEN NONE');
    if (s.noStroke === false) lines.push('STROKE on');
    if (s.width !== undefined) lines.push('WIDTH ' + s.width);
  }
  if (s.opacity !== undefined && (s.width === undefined || !penColor)) lines.push('OPACITY ' + s.opacity);
  if (s.cap !== undefined) lines.push('CAP ' + s.cap);
  if (s.blur !== undefined) lines.push('BLUR ' + s.blur);
  if (s.soft === null) lines.push('SOFTEN NONE');
  else if (s.soft) lines.push(`SOFTEN ${s.soft.x},${s.soft.y} ${s.soft.radius} ${s.soft.blur}`);
  if (s.fill === null) lines.push('FILL NONE');
  if (s.fill) {
    const { type, colors, opacity, coords: [x,y,a,b] } = s.fill;
    if (type === 'solid') lines.push(['FILL', colors[0], opacity].join(' '));
    else lines.push([type.toUpperCase(), x + ',' + y, type === 'linear' ? a + ',' + b : a, opacity, ...colors].join(' '));
  } else if (s.closed !== undefined) lines.push(s.closed ? 'CLOSE' : 'OPEN');
  return lines.join('\n');
}

export function formatAction(action) {
  const { kind, layer, op, value, targets, patch } = action;
  if (kind === 'layer') {
    const lines = ['LAYER', op.toUpperCase(), layer];
    if (op === 'clip') lines.push(value === null ? 'NONE' : value === 'NONE' ? '@NONE' : value);
    else if (value !== undefined) lines.push(typeof value === 'boolean' ? (value ? 'on' : 'off') : value);
    return lines.join(' ');
  }
  if (kind === 'delete' || kind === 'restore') return kind.toUpperCase() + ' ' + action.target;
  const editing = kind === 'edit' || kind === 'copy';
  const s = editing ? patch : action;
  if (s.points) throw new TypeError('手绘采样点不能直接写成小龙指令。');
  const lines = [];
  if (editing) lines.push(kind.toUpperCase() + ' ' + targets.join(','));
  const head = formatStyle(s, editing);
  if (head) lines.push(head);
  if (kind === 'vector' && s.mirror)
    lines.push('MIRROR ' + s.mirror.x + ',' + s.mirror.y + ' ' + s.mirror.angle);
  if (s.scale !== undefined) lines.push('SCALE ' + s.scale);
  if (s.rotate !== undefined) lines.push('ROTATE ' + s.rotate);
  if (s.pivot) lines.push('PIVOT ' + s.pivot.join(','));
  if (s.dx !== undefined || s.dy !== undefined) lines.push('MOVE ' + (s.dx ?? 0) + ',' + (s.dy ?? 0));
  for (const [command, x, y, a, b] of s.commands ?? [])
    lines.push(command + ' ' + x + ',' + y + (command === 'Q' ? ' ' + a + ',' + b : ''));
  return lines.join('\n');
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
