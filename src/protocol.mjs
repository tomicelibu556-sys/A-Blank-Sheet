export const CANVAS = Object.freeze({ width: 1000, height: 700 });
export const PALETTE = Object.freeze(['#1b1f24', '#6d4aff', '#2563eb', '#0f766e', '#c2410c', '#be185d']);
export const WIDTHS = Object.freeze([2, 3, 5]);
export const AUTHORS = Object.freeze(['human', 'xiaolong']);
export const GUIDES = Object.freeze(['off', '100', '50']);
export const ZOOMS = Object.freeze([1, 2]);
export const DEFAULT_STYLES = Object.freeze({
  human: Object.freeze({ color: PALETTE[0], width: 3 }),
  xiaolong: Object.freeze({ color: PALETTE[1], width: 3 }),
});
export const LIMITS = Object.freeze({
  VECTOR_STROKES_PER_TURN: 32,
  VECTOR_SEGMENTS_PER_STROKE: 12,
  DSL_LENGTH: 16384,
  FORM_BODY_BYTES: 131072,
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
export const isStyle = style => PALETTE.includes(style?.color) && WIDTHS.includes(style?.width);
