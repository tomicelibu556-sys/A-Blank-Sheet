import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { AUTHORS, isOperationId, isSheetId, LIMITS } from './protocol.mjs';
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

const invalid = message => { throw new StoreError(400, 'INVALID_INPUT', message); };
const conflict = (code, message) => { throw new StoreError(409, code, message); };
const timestamp = now => new Date(now ?? Date.now()).toISOString();

export function openStore({ filePath }) {
  if (filePath !== ':memory:') mkdirSync(dirname(filePath), { recursive: true });
  const db = new DatabaseSync(filePath);
  function transaction(fn) {
    db.exec('BEGIN IMMEDIATE');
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
      else if (user_version !== 1)
        throw new StoreError(500, 'DB_VERSION', '数据库版本不匹配。');
    });
  } catch (error) {
    db.close();
    throw error;
  }

  function getSheet(id) {
    const row = isSheetId(id) && db.prepare('SELECT * FROM sheets WHERE id=?').get(id);
    if (!row) throw new StoreError(404, 'NOT_FOUND', '找不到这张画纸。');
    return { ...row };
  }

  function listSheets() {
    return db.prepare('SELECT * FROM sheets ORDER BY status, updated_at DESC, sheet_no DESC')
      .all().map(row => ({ ...row }));
  }

  function getFrame(id, strokeSeq) {
    const sheet = getSheet(id);
    const n = strokeSeq === undefined ? sheet.stroke_count : strokeSeq;
    if (!Number.isSafeInteger(n) || n < 0 || n > sheet.stroke_count) invalid('笔序超出范围。');
    const strokes = db.prepare(`SELECT seq, s.turn_no, author, ink FROM strokes s
      JOIN turns USING(sheet_id,turn_no) WHERE sheet_id=? AND seq<=? ORDER BY seq`)
      .all(id, n).map(({ ink, ...meta }) => ({ ...JSON.parse(ink), ...meta }));
    return { sheet, strokes };
  }

  function getReplay(id) {
    if (getSheet(id).status !== 'finished') conflict('NOT_FINISHED', '结画后才能回放。');
    const turns = db.prepare('SELECT * FROM turns WHERE sheet_id=? ORDER BY turn_no')
      .all(id).map(row => ({ ...row }));
    return { ...getFrame(id), turns };
  }

  // The clock is deliberately outside the fingerprint. Retries receive the original snapshot.
  function mutate(id, op, payload, now, write) {
    if (!isOperationId(op)) invalid('操作编号无效。');
    // Validate and serialize large strokes before locking. A malformed retry can
    // never match an accepted request, but its existing receipt still takes priority.
    const hash = payload instanceof StoreError ? null :
      createHash('sha256').update(JSON.stringify(payload)).digest('hex');
    return transaction(() => {
      const previous = id === null
        ? db.prepare("SELECT * FROM operations WHERE op_id=? AND action='createSheet'").get(op)
        : db.prepare('SELECT * FROM operations WHERE sheet_id=? AND op_id=?').get(id, op);
      if (previous) {
        if (previous.request_hash !== hash) conflict('OP_CONFLICT', '同一操作编号已用于其他内容。');
        return JSON.parse(previous.receipt);
      }
      if (payload instanceof StoreError) throw payload;
      const at = timestamp(now);
      const result = write(at);
      db.prepare('INSERT INTO operations VALUES(?,?,?,?,?,?)')
        .run(result.id, op, payload.action, hash, JSON.stringify(result), at);
      return result;
    });
  }

  function createSheet({ title = '', first_turn = 'human', op_id = randomUUID(), now } = {}) {
    const valid = AUTHORS.includes(first_turn) && typeof title === 'string' && title.isWellFormed()
      && !title.includes('\0') && [...title].length <= LIMITS.TITLE_LENGTH;
    const payload = valid ? { action: 'createSheet', title, first_turn } :
      new StoreError(400, 'INVALID_INPUT', '标题或先手无效。');
    return mutate(null, op_id, payload, now, at => {
      const id = randomUUID();
      const { lastInsertRowid } = db.prepare(`INSERT INTO sheets
        (id,title,first_turn,current_turn,status,created_at,updated_at) VALUES(?,?,?,?,'active',?,?)`)
        .run(id, title.trim(), first_turn, first_turn, at, at);
      if (!title.trim()) db.prepare('UPDATE sheets SET title=? WHERE id=?').run(`白纸 #${lastInsertRowid}`, id);
      return getSheet(id);
    });
  }

  function applyOperation({ sheet_id: id, op_id, action, author, expected_revision, strokes = [], now }) {
    if (!isSheetId(id)) invalid('画纸编号无效。');
    let error;
    if (!AUTHORS.includes(author) || !Number.isSafeInteger(expected_revision)
        || expected_revision < 0 || !['commitTurn', 'commitAndFinish', 'finish'].includes(action))
      error = new StoreError(400, 'INVALID_INPUT', '无效操作。');
    else if (action === 'finish') {
      if (!Array.isArray(strokes) || strokes.length)
        error = new StoreError(400, 'INVALID_INPUT', '单独结画不能附加笔迹。');
    } else {
      const parsed = author === 'human' ? validateHumanStrokes(strokes) : validateVectorStrokes(strokes);
      if (!parsed.ok) error = new StoreError(422, parsed.error.code, parsed.error.message);
      else strokes = parsed.strokes.map(s => author === 'human' ? s :
        { kind: 'vector', color: s.color, width: s.width, commands: s.commands });
    }
    const inks = error ? [] : strokes.map(s => JSON.stringify(s));
    return mutate(id, op_id, error ?? { action, author, expected_revision, strokes }, now, at => {
      const sheet = getSheet(id);
      if (sheet.status !== 'active') conflict('FINISHED', '这幅画已完成。');
      if (expected_revision !== sheet.revision) conflict('STALE_REVISION', '画纸已更新，请重新打开。');
      if (sheet.current_turn !== author) conflict('WRONG_TURN', '请等待对方交棒。');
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
    });
  }

  return { createSheet, listSheets, getSheet, getFrame, getReplay, applyOperation, close: () => db.close() };
}
