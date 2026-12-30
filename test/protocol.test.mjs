import test from 'node:test';
import assert from 'node:assert/strict';

import { randomUUID } from 'node:crypto';
import * as p from '../src/protocol.mjs';

test('纸张、六色与双方默认画笔', () => {
  assert.deepEqual(p.CANVAS, { width: 1000, height: 700 });
  assert.deepEqual(p.PALETTE, ['#1b1f24','#6d4aff','#2563eb','#0f766e','#c2410c','#be185d']);
  assert.deepEqual(p.WIDTHS, [2,3,5]);
  assert.deepEqual(p.GUIDES, ['off','100','50']);
  assert.deepEqual(p.ZOOMS, [1,2]);
  assert.deepEqual(p.AUTHORS, ['human','xiaolong']);
  for (const [i, author] of p.AUTHORS.entries()) {
    assert.deepEqual(p.DEFAULT_STYLES[author], { color: p.PALETTE[i], width: 3 });
    assert.ok(Object.isFrozen(p.DEFAULT_STYLES[author]));
  }
  for (const color of p.PALETTE) for (const width of p.WIDTHS) assert.ok(p.isStyle({ color, width }));
  for (const s of [null, { color: '#fff', width: 3 }, { color: '#1b1f24', width: '2' }]) assert.ok(!p.isStyle(s));
});

test('v1 容量上限冻结', () => {
  assert.ok(Object.isFrozen(p.LIMITS));
  assert.deepEqual(p.LIMITS, {
    VECTOR_STROKES_PER_TURN: 32, VECTOR_SEGMENTS_PER_STROKE: 12, DSL_LENGTH: 16384,
    FORM_BODY_BYTES: 131072, HUMAN_BODY_BYTES: 4194304, HUMAN_POINTS_PER_STROKE: 20000,
    HUMAN_POINTS_PER_TURN: 50000, DRAFT_TTL_MS: 1800000, MAX_DRAFTS: 256, TITLE_LENGTH: 40,
  });
});

test('操作、画纸和草稿标识严格校验', () => {
  for (const check of [p.isOperationId, p.isSheetId]) {
    assert.ok(check(randomUUID()));
    for (const id of ['../', 'A'.repeat(32), [randomUUID()], randomUUID() + ' ']) assert.ok(!check(id));
  }
  assert.ok(p.isDraftId('f'.repeat(32)));
  assert.ok(!p.isDraftId(randomUUID()));
});
