export const CANVAS = Object.freeze({ width: 1000, height: 700 });
export const isSize = size => [size?.width, size?.height].every(n => Number.isInteger(n) && n >= 128 && n <= 4096)
  && size.width * size.height <= 12_000_000;

export const COLOR_GROUPS = Object.freeze([
  { label: '黑白', colors: [['炭黑','#1b1f24'], ['深灰','#64748b'], ['银灰','#cbd5e1'], ['白色','#ffffff']] },
  { label: '红橙', colors: [['朱红','#dc2626'], ['珊瑚','#fb7185'], ['橙色','#f97316'], ['赭橙','#c2410c']] },
  { label: '黄棕', colors: [['棕色','#854d0e'], ['金色','#eab308'], ['柠黄','#fde047'], ['米色','#fef3c7']] },
  { label: '青绿', colors: [['草绿','#65a30d'], ['翠绿','#16a34a'], ['松绿','#0f766e'], ['薄荷','#5eead4']] },
  { label: '蓝色', colors: [['深蓝','#1e3a8a'], ['靛蓝','#2563eb'], ['湖蓝','#0891b2'], ['天蓝','#38bdf8']] },
  { label: '紫粉', colors: [['淡紫','#6d4aff'], ['紫罗兰','#9333ea'], ['莓红','#be185d'], ['粉色','#f9a8d4']] },
]);
const named = new Map(COLOR_GROUPS.flatMap(group => group.colors));
export const PALETTE = Object.freeze([...named.values()]);
const hex = value => typeof value === 'string' && /^#[\da-f]{6}$/i.test(value);
const aliases = new Map([
  ['black','炭黑'], ['gray','深灰'], ['white','白色'], ['red','朱红'], ['orange','橙色'], ['brown','棕色'],
  ['yellow','柠黄'], ['green','翠绿'], ['blue','靛蓝'], ['purple','淡紫'], ['pink','粉色'],
  ['黑色','炭黑'], ['灰色','深灰'], ['红色','朱红'], ['黄色','柠黄'], ['绿色','翠绿'], ['蓝色','靛蓝'], ['紫色','淡紫'],
]);
export function resolveColor(value) {
  if (typeof value !== 'string') return;
  if (hex(value)) return value.toLowerCase();
  return named.get(aliases.get(value.toLowerCase()) ?? value);
}

export const WIDTHS = Object.freeze([1, 2, 3, 5, 8, 12]);
export const AUTHORS = Object.freeze(['human', 'xiaolong']);
export const GUIDES = Object.freeze(['off', '100', '50']);
export const ZOOMS = Object.freeze([1, 2]);
export const DEFAULT_STYLES = Object.freeze({
  human: Object.freeze({ color: named.get('炭黑'), width: 3 }),
  xiaolong: Object.freeze({ color: named.get('淡紫'), width: 3 }),
});
export const LIMITS = Object.freeze({
  VECTOR_STROKES_PER_TURN: 64,
  VECTOR_SEGMENTS_PER_STROKE: 24,
  ERASER_MAX: 200,
  DSL_LENGTH: 131072,
  // A UTF-16 code unit can occupy 9 bytes in a percent-encoded UTF-8 form.
  FORM_BODY_BYTES: 1_200_000,
  HUMAN_BODY_BYTES: 4194304,
  HUMAN_POINTS_PER_STROKE: 20000,
  HUMAN_POINTS_PER_TURN: 50000,
  DRAFT_TTL_MS: 1800000,
  MAX_DRAFTS: 256,
  TITLE_LENGTH: 40,
});

export const isOperationId = id => typeof id === 'string' &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id);
export const isSheetId = isOperationId;
export const isDraftId = id => typeof id === 'string' && /^[0-9a-f]{32}$/.test(id);
export const isStyle = style => hex(style?.color) && WIDTHS.includes(style.width)
  && (style.opacity === undefined || (Number.isFinite(style.opacity) && style.opacity >= 0 && style.opacity <= 1));
