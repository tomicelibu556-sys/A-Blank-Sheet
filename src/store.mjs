import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { AUTHORS, CANVAS, isOperationId, isSheetId, isSize, LIMITS } from './protocol.mjs';
import { validateHumanStrokes, validateVectorStrokes } from './dsl.mjs';

export class StoreError extends Error {
  constructor(statusCode, code, message) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
  }
}

const schema = `
  CREATE TABLE sheets (
    sheet_no INTEGER PRIMARY KEY,
    id TEXT UNIQUE NOT NULL,
    title TEXT NOT NULL,
    first_turn TEXT NOT NULL CHECK(first_turn IN ('human','xiaolong')),
    current_turn TEXT CHECK(current_turn IN ('human','xiaolong')),
    status TEXT NOT NULL CHECK(status IN ('active','finished')),
    revision INTEGER NOT NULL DEFAULT 0,
    turn_count INTEGER NOT NULL DEFAULT 0,
    stroke_count INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL, finished_at TEXT
  ) STRICT;
  CREATE INDEX sheets_album ON sheets(status, updated_at DESC, sheet_no DESC);
  CREATE TABLE turns (
    sheet_id TEXT NOT NULL REFERENCES sheets(id),
    turn_no INTEGER NOT NULL, author TEXT NOT NULL CHECK(author IN ('human','xiaolong')),
    first_seq INTEGER NOT NULL, last_seq INTEGER NOT NULL, committed_at TEXT NOT NULL,
    PRIMARY KEY(sheet_id,turn_no)
  ) STRICT;
  CREATE TABLE strokes (
    sheet_id TEXT NOT NULL, seq INTEGER NOT NULL, turn_no INTEGER NOT NULL,
    ink TEXT NOT NULL CHECK(json_valid(ink)),
    PRIMARY KEY(sheet_id,seq),
    FOREIGN KEY(sheet_id,turn_no) REFERENCES turns(sheet_id,turn_no)
  ) STRICT;
  CREATE TABLE operations (
    sheet_id TEXT NOT NULL REFERENCES sheets(id), op_id TEXT NOT NULL,
    action TEXT NOT NULL, request_hash TEXT NOT NULL, receipt TEXT NOT NULL, created_at TEXT NOT NULL,
    PRIMARY KEY(sheet_id,op_id)
  ) STRICT;
  CREATE UNIQUE INDEX operations_create_once ON operations(op_id) WHERE action='createSheet';
  PRAGMA user_version=1;
`;

// A size applies to strokes *after* its marker. No marker means original v1 paper.
const paperSchema = `
  CREATE TABLE paper_sizes (
    sheet_id TEXT NOT NULL REFERENCES sheets(id),
    after_seq INTEGER NOT NULL CHECK(after_seq >= 0),
    width INTEGER NOT NULL, height INTEGER NOT NULL,
    offset_x INTEGER NOT NULL, offset_y INTEGER NOT NULL,
    PRIMARY KEY(sheet_id,after_seq)
  ) STRICT;
  PRAGMA user_version=2;
`;
const selectSheet = `SELECT sheets.*, COALESCE(p.width, ${CANVAS.width}) AS width,
  COALESCE(p.height, ${CANVAS.height}) AS height FROM sheets
  LEFT JOIN paper_sizes p ON p.sheet_id = sheets.id AND p.after_seq = (
    SELECT MAX(after_seq) FROM paper_sizes WHERE sheet_id = sheets.id)`;
const originalPaper = { ...CANVAS, offset_x: 0, offset_y: 0 };

// Keep the original (even sub-pixel) path coordinates. A translated viewport
// preserves curve rasterization and clips caps exactly at the old paper edge.
function placeStroke(s, paper, latest) {
  if (paper === latest || (!s.points && !s.commands)) return s;
  const x = latest.offset_x - paper.offset_x, y = latest.offset_y - paper.offset_y;
  s.clip = { x, y, width: paper.width, height: paper.height };
  return s;
}

const invalid = message => { throw new StoreError(400, 'INVALID_INPUT', message); };
const conflict = (code, message) => { throw new StoreError(409, code, message); };
const timestamp = now => new Date(now ?? Date.now()).toISOString();
const validTurn = (author, revision) => AUTHORS.includes(author) && Number.isSafeInteger(revision) && revision >= 0;

function checkTurn(sheet, author, revision) {
  if (sheet.status !== 'active') conflict('FINISHED', '这幅画已完成。');
  if (revision !== sheet.revision) conflict('STALE_REVISION', '画纸已更新，请重新打开。');
  if (sheet.current_turn !== author) conflict('WRONG_TURN', '请等待对方交棒。');
}

export function openStore({ filePath }) {
  if (filePath !== ':memory:') mkdirSync(dirname(filePath), { recursive: true });
  const db = new DatabaseSync(filePath);
  function transaction(fn, write = true) {
    db.exec(write ? 'BEGIN IMMEDIATE' : 'BEGIN');
    try {
      const value = fn();
      db.exec('COMMIT');
      return value;
    } catch (error) {
      if (db.isTransaction) db.exec('ROLLBACK');
      throw error;
    }
  }
  try {
    db.exec('PRAGMA busy_timeout=1000; PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;');
    transaction(() => {
      const { user_version } = db.prepare('PRAGMA user_version').get();
      if (user_version === 0 && !db.prepare("SELECT 1 FROM sqlite_master WHERE type='table'").get())
        db.exec(schema);
      else if (user_version !== 1 && user_version !== 2)
        throw new StoreError(500, 'DB_VERSION', '数据库版本不匹配。');
      if (user_version < 2) db.exec(paperSchema);
    });
  } catch (error) {
    db.close();
    throw error;
  }

  function getSheet(id) {
    const row = isSheetId(id) && db.prepare(selectSheet + ' WHERE id=?').get(id);
    if (!row) throw new StoreError(404, 'NOT_FOUND', '找不到这张画纸。');
    return { ...row };
  }

  function listSheets() {
    return db.prepare(selectSheet + ' ORDER BY status, updated_at DESC, sheet_no DESC')
      .all().map(row => ({ ...row }));
  }

  function getFrame(id, strokeSeq) {
    // One snapshot for size, margins and ink, even during a concurrent expansion.
    return transaction(() => {
      const sheet = getSheet(id);
      const n = strokeSeq === undefined ? sheet.stroke_count : strokeSeq;
      if (!Number.isSafeInteger(n) || n < 0 || n > sheet.stroke_count) invalid('笔序超出范围。');
      const sizes = db.prepare('SELECT * FROM paper_sizes WHERE sheet_id=? ORDER BY after_seq').all(id);
      const latest = sizes.at(-1) ?? originalPaper;
      let index = 0, paper = originalPaper;
      const strokes = db.prepare(`SELECT seq, s.turn_no, author, ink FROM strokes s
        JOIN turns USING(sheet_id,turn_no) WHERE sheet_id=? AND seq<=? ORDER BY seq`)
        .all(id, n).map(({ ink, ...meta }) => {
          while (index < sizes.length && sizes[index].after_seq < meta.seq) paper = sizes[index++];
          return { ...placeStroke(JSON.parse(ink), paper, latest), ...meta };
        });
      return { sheet, strokes };
    }, false);
  }

  function getReplay(id) {
    if (getSheet(id).status !== 'finished') conflict('NOT_FINISHED', '结画后才能回放。');
    const turns = db.prepare('SELECT * FROM turns WHERE sheet_id=? ORDER BY turn_no')
      .all(id).map(row => ({ ...row }));
    return { ...getFrame(id), turns };
  }

  // The clock is deliberately outside the fingerprint. Retries receive the original snapshot.
  function mutate(id, op, payload, now, write, retryPayload) {
    if (!isOperationId(op)) invalid('操作编号无效。');
    // Validate and serialize large strokes before locking. A malformed retry can
    // never match an accepted request, but its existing receipt still takes priority.
    const candidate = payload instanceof StoreError ? retryPayload : payload;
    const hash = !candidate ? null : createHash('sha256').update(JSON.stringify(candidate)).digest('hex');
    return transaction(() => {
      const previous = id === null
        ? db.prepare("SELECT * FROM operations WHERE op_id=? AND action='createSheet'").get(op)
        : db.prepare('SELECT * FROM operations WHERE sheet_id=? AND op_id=?').get(id, op);
      if (previous) {
        if (previous.request_hash !== hash) conflict('OP_CONFLICT', '同一操作编号已用于其他内容。');
        const receipt = JSON.parse(previous.receipt);
        return receipt.width === undefined ? { ...receipt, ...CANVAS } : receipt;
      }
      if (payload instanceof StoreError) throw payload;
      const at = timestamp(now);
      const result = write(at);
      db.prepare('INSERT INTO operations VALUES(?,?,?,?,?,?)')
        .run(result.id, op, payload.action, hash, JSON.stringify(result), at);
      return result;
    });
  }

  function createSheet({ title = '', first_turn = 'human', op_id = randomUUID(), now,
    width = CANVAS.width, height = CANVAS.height } = {}) {
    const valid = AUTHORS.includes(first_turn) && typeof title === 'string' && title.isWellFormed()
      && !title.includes('\0') && [...title].length <= LIMITS.TITLE_LENGTH && isSize({ width, height });
    // A v1 request must still match its saved receipt after upgrade.
    const custom = width !== CANVAS.width || height !== CANVAS.height;
    const payload = valid ? { action: 'createSheet', title, first_turn, ...(custom ? { width, height } : {}) } :
      new StoreError(400, 'INVALID_INPUT', '标题、先手或画纸尺寸无效。');
    return mutate(null, op_id, payload, now, at => {
      const id = randomUUID();
      const { lastInsertRowid } = db.prepare(`INSERT INTO sheets
        (id,title,first_turn,current_turn,status,created_at,updated_at) VALUES(?,?,?,?,'active',?,?)`)
        .run(id, title.trim(), first_turn, first_turn, at, at);
      if (!title.trim()) db.prepare('UPDATE sheets SET title=? WHERE id=?').run(`白纸 #${lastInsertRowid}`, id);
      if (custom) db.prepare('INSERT INTO paper_sizes VALUES(?,0,?,?,0,0)').run(id, width, height);
      return getSheet(id);
    });
  }

  function expandSheet({ sheet_id: id, op_id, author, expected_revision, now,
    left = 0, right = 0, top = 0, bottom = 0 }) {
    if (!isSheetId(id)) invalid('画纸编号无效。');
    const edges = [left, right, top, bottom];
    const payload = validTurn(author, expected_revision)
      && edges.every(n => Number.isSafeInteger(n) && n >= 0) && edges.some(n => n > 0)
      ? { action: 'expandSheet', author, expected_revision, left, right, top, bottom }
      : new StoreError(400, 'INVALID_INPUT', '请至少向一边扩展，边距须为非负整数。');
    return mutate(id, op_id, payload, now, at => {
      const sheet = getSheet(id);
      checkTurn(sheet, author, expected_revision);
      const width = sheet.width + left + right, height = sheet.height + top + bottom;
      if (!isSize({ width, height })) invalid('扩展后的尺寸超过画纸上限。');
      const previous = db.prepare(`SELECT offset_x,offset_y FROM paper_sizes
        WHERE sheet_id=? ORDER BY after_seq DESC LIMIT 1`).get(id) ?? originalPaper;
      db.prepare(`INSERT INTO paper_sizes VALUES(?,?,?,?,?,?)
        ON CONFLICT(sheet_id,after_seq) DO UPDATE SET width=excluded.width,height=excluded.height,
          offset_x=excluded.offset_x,offset_y=excluded.offset_y`)
        .run(id, sheet.stroke_count, width, height, previous.offset_x + left, previous.offset_y + top);
      db.prepare('UPDATE sheets SET revision=revision+1,updated_at=? WHERE id=?').run(at, id);
      return getSheet(id);
    });
  }

  // Run after structural validation, both for private preview and under the
  // commit lock. The author is taken from the turn, never from a client stroke.
  function validateEdits(id, author, strokes) {
    if (!strokes.some(s => s.kind === 'delete' || s.kind === 'restore')) return;
    const mine = new Map(), inactive = new Set();
    function remember(seq, s) {
      mine.set(seq, s);
      if (s.kind === 'delete') inactive.add(s.target);
      if (s.kind === 'restore') {
        inactive.add(s.target);
        const effect = mine.get(s.target);
        if (effect.kind === 'delete') inactive.delete(effect.target);
      }
    }
    const last = getSheet(id).stroke_count;
    const history = db.prepare(`SELECT seq, json_extract(ink,'$.kind') AS kind,
      json_extract(ink,'$.erase') AS erase, json_extract(ink,'$.target') AS target
      FROM strokes JOIN turns USING(sheet_id,turn_no)
      WHERE sheet_id=? AND author=? AND seq<=? ORDER BY seq`);
    for (const s of history.iterate(id, author, last)) remember(s.seq, s);
    for (const [i, s] of strokes.entries()) {
      if (s.kind === 'delete' || s.kind === 'restore') {
        const target = mine.get(s.target);
        const valid = target && !inactive.has(s.target) && (s.kind === 'delete'
          ? !target.erase && ['vector', 'freehand'].includes(target.kind)
          : target.erase || target.kind === 'delete');
        if (!valid) throw new StoreError(422, 'INVALID_TARGET', `第 ${i + 1} 笔 · ` +
          (s.kind === 'delete' ? '只能删除自己尚未删除的笔迹。' : '只能恢复自己尚未撤销的擦除或删除。'));
      }
      remember(last + i + 1, s);
    }
  }

  function applyOperation({ sheet_id: id, op_id, action, author, expected_revision, strokes = [], now }) {
    if (!isSheetId(id)) invalid('画纸编号无效。');
    let error;
    if (!validTurn(author, expected_revision) || !['commitTurn', 'commitAndFinish', 'finish'].includes(action))
      error = new StoreError(400, 'INVALID_INPUT', '无效操作。');
    else if (action === 'finish') {
      if (!Array.isArray(strokes) || strokes.length)
        error = new StoreError(400, 'INVALID_INPUT', '单独结画不能附加笔迹。');
    } else {
      const canvas = getSheet(id);
      const parsed = author === 'human' ? validateHumanStrokes(strokes, canvas)
        : validateVectorStrokes(strokes, undefined, canvas);
      if (!parsed.ok) error = new StoreError(422, parsed.error.code, parsed.error.message);
      else strokes = parsed.strokes;
    }
    // v1 limited samples but not freehand stroke count. Recreate only the
    // fingerprint of an oversized v1 retry. It can never enter the write path.
    let retryPayload;
    if (author === 'human' && error?.code === 'STROKE_COUNT' && strokes.length <= LIMITS.HUMAN_POINTS_PER_TURN &&
        strokes.every(s => s?.kind === 'freehand' && s.erase === undefined && s.opacity === undefined)) {
      retryPayload = { action, author, expected_revision, strokes: strokes.map(({kind,color,width,start_ms,points}) =>
        ({kind,color,width,start_ms,points})) };
    }
    const inks = error ? [] : strokes.map(s => JSON.stringify(s));
    return mutate(id, op_id, error ?? { action, author, expected_revision, strokes }, now, at => {
      const sheet = getSheet(id);
      checkTurn(sheet, author, expected_revision);
      validateEdits(id, author, strokes);
      const finished = action !== 'commitTurn';
      const turn = sheet.turn_count + Number(inks.length > 0);
      let seq = sheet.stroke_count;
      if (inks.length) {
        db.prepare('INSERT INTO turns VALUES(?,?,?,?,?,?)').run(id, turn, author, seq + 1, seq + inks.length, at);
        const insert = db.prepare('INSERT INTO strokes VALUES(?,?,?,?)');
        for (const ink of inks) insert.run(id, ++seq, turn, ink);
      }
      const next = author === 'human' ? 'xiaolong' : 'human';
      db.prepare(`UPDATE sheets SET revision=revision+1,turn_count=?,stroke_count=?,status=?,
        current_turn=?,updated_at=?,finished_at=? WHERE id=?`)
        .run(turn, seq, finished ? 'finished' : 'active', finished ? null : next, at, finished ? at : null, id);
      return getSheet(id);
    }, retryPayload);
  }

  return { createSheet, listSheets, getSheet, getFrame, getReplay, expandSheet, validateEdits,
    applyOperation, close: () => db.close() };
}
