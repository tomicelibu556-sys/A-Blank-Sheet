import { appendTurn, currentInk, resolveScene } from './assets/scene.js';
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
const albumSchema = `
  CREATE TABLE notes (
    sheet_id TEXT NOT NULL REFERENCES sheets(id), id TEXT NOT NULL,
    author TEXT NOT NULL CHECK(author IN ('human','xiaolong')), text TEXT NOT NULL,
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL, version INTEGER NOT NULL,
    PRIMARY KEY(sheet_id,id)
  ) STRICT;
  CREATE TABLE covers (
    sheet_id TEXT PRIMARY KEY REFERENCES sheets(id), hidden INTEGER NOT NULL CHECK(hidden IN (0,1)),
    version INTEGER NOT NULL
  ) STRICT;
  PRAGMA user_version=3;
`;
// A viewing preference belongs to the recipient. A pending reveal is tied to
// one actual handoff, independent of paper expansions and album changes.
const watchSchema = `
  CREATE TABLE watch_settings (
    author TEXT PRIMARY KEY CHECK(author IN ('human','xiaolong')),
    enabled INTEGER NOT NULL CHECK(enabled IN (0,1)), version INTEGER NOT NULL
  ) STRICT;
  CREATE TABLE unseen_turns (
    sheet_id TEXT PRIMARY KEY, turn_no INTEGER NOT NULL,
    recipient TEXT NOT NULL CHECK(recipient IN ('human','xiaolong')),
    FOREIGN KEY(sheet_id,turn_no) REFERENCES turns(sheet_id,turn_no)
  ) STRICT;
  PRAGMA user_version=4;
`;
// A version also identifies the first reader that understands a drawing event.
// v5 introduced stroke-relative erasure. v6 adds clipping and blending.
export const DB_VERSION = 7;
const studioSchema = `
  CREATE TABLE studio (singleton INTEGER PRIMARY KEY CHECK(singleton=1), id TEXT NOT NULL) STRICT;
  INSERT INTO studio VALUES(1,lower(hex(randomblob(16))));
  PRAGMA user_version=5;
`;
// A branch carries an immutable prefix of committed ink. Its notes and
// receipts are local to the new sheet, independent of the parent's.
const momentSchema = `
  CREATE TABLE origins (
    sheet_id TEXT PRIMARY KEY REFERENCES sheets(id),
    source_id TEXT NOT NULL, source_seq INTEGER NOT NULL CHECK(source_seq>0),
    FOREIGN KEY(source_id,source_seq) REFERENCES strokes(sheet_id,seq)
  ) STRICT;
  CREATE TABLE stroke_notes (
    sheet_id TEXT NOT NULL, seq INTEGER NOT NULL CHECK(seq>0), id TEXT NOT NULL,
    author TEXT NOT NULL CHECK(author IN ('human','xiaolong')), text TEXT NOT NULL,
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL, version INTEGER NOT NULL,
    PRIMARY KEY(sheet_id,id), FOREIGN KEY(sheet_id,seq) REFERENCES strokes(sheet_id,seq)
  ) STRICT;
  CREATE INDEX stroke_notes_at ON stroke_notes(sheet_id,seq);
  PRAGMA user_version=7;
`;
const selectSheet = `SELECT sheets.*, o.source_id, o.source_seq,
  (SELECT sheet_no FROM sheets parent WHERE parent.id=o.source_id) AS source_no,
  COALESCE(p.width, ${CANVAS.width}) AS width,
  COALESCE(p.height, ${CANVAS.height}) AS height FROM sheets
  LEFT JOIN origins o ON o.sheet_id=sheets.id
  LEFT JOIN paper_sizes p ON p.sheet_id = sheets.id AND p.after_seq = (
    SELECT MAX(after_seq) FROM paper_sizes WHERE sheet_id = sheets.id)`;
function sheetRecord({source_id,source_no,source_seq,...sheet}) {
  if (source_id) sheet.origin = {id:source_id, sheet_no:source_no, seq:source_seq};
  return sheet;
}
const originalPaper = { ...CANVAS, offset_x: 0, offset_y: 0 };

// Keep the original (even sub-pixel) path coordinates. A translated viewport
// preserves curve rasterization and clips caps exactly at the old paper edge.
function placeStroke(s, paper, latest) {
  if (paper === latest || (!s.points && !s.commands && !s.patch)) return s;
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
    if (!write && db.isTransaction) return fn();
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
  let studioId;
  try {
    db.exec('PRAGMA busy_timeout=1000; PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;');
    transaction(() => {
      const { user_version } = db.prepare('PRAGMA user_version').get();
      if (user_version === 0 && !db.prepare("SELECT 1 FROM sqlite_master WHERE type='table'").get())
        db.exec(schema);
      else if (user_version < 1 || user_version > DB_VERSION)
        throw new StoreError(500, 'DB_VERSION', '数据库版本不匹配。');
      if (user_version < 2) db.exec(paperSchema);
      if (user_version < 3) db.exec(albumSchema);
      if (user_version < 4) db.exec(watchSchema);
      if (user_version < 5) db.exec(studioSchema);
      if (user_version < 6) db.exec('PRAGMA user_version=6');
      if (user_version < 7) db.exec(momentSchema);
      studioId = db.prepare('SELECT id FROM studio WHERE singleton=1').get()?.id;
      if (!studioId) throw new StoreError(500, 'DB_VERSION', '画册标识缺失。');
    });
  } catch (error) {
    db.close();
    throw error;
  }

  function getSheet(id) {
    const row = isSheetId(id) && db.prepare(selectSheet + ' WHERE id=?').get(id);
    if (!row) throw new StoreError(404, 'NOT_FOUND', '找不到这张画纸。');
    return sheetRecord(row);
  }

  function listSheets() {
    return db.prepare(selectSheet + ' ORDER BY status, updated_at DESC, sheet_no DESC')
      .all().map(sheetRecord);
  }

  // Notes and cover preferences have their own revisions. They never take a
  // turn, alter a drawing's revision, or invalidate a private preview.
  function album() {
    return transaction(() => {
      const settings = new Map(db.prepare('SELECT * FROM covers').all().map(s => [s.sheet_id, s]));
      const pending = new Set(db.prepare('SELECT sheet_id FROM unseen_turns').all().map(s => s.sheet_id));
      return listSheets().map(s => ({ ...s, hidden: !!settings.get(s.id)?.hidden,
        pending: pending.has(s.id), cover_version: settings.get(s.id)?.version ?? 0 }));
    }, false);
  }

  function watchSettings() {
    const rows = new Map(db.prepare('SELECT * FROM watch_settings').all().map(r => [r.author, r]));
    return AUTHORS.map(author => ({author, enabled: !!rows.get(author)?.enabled, version: rows.get(author)?.version ?? 0}));
  }

  function setWatch({author, version, enabled}) {
    if (!validTurn(author, version) || typeof enabled !== 'boolean') invalid('接棒设置无效。');
    transaction(() => {
      const old = db.prepare('SELECT * FROM watch_settings WHERE author=?').get(author);
      if (old?.version === version + 1 && !!old.enabled === enabled) return;
      if ((old?.version ?? 0) !== version) conflict('STALE_WATCH', '接棒设置已有变化，请重新打开画册。');
      db.prepare(`INSERT INTO watch_settings VALUES(?,?,?) ON CONFLICT(author) DO UPDATE
        SET enabled=excluded.enabled, version=excluded.version`).run(author, Number(enabled), version + 1);
      if (!enabled) db.prepare('DELETE FROM unseen_turns WHERE recipient=?').run(author);
    });
  }

  function lastTurn(id) {
    const row = db.prepare(`SELECT t.*, u.recipient FROM turns t LEFT JOIN unseen_turns u USING(sheet_id,turn_no)
      WHERE t.sheet_id=? ORDER BY t.turn_no DESC LIMIT 1`).get(id);
    return row && {...row, pending: !!row.recipient};
  }

  function reveal({sheet_id: id, revision, turn_no}) {
    return transaction(() => {
      const sheet = getSheet(id);
      if (sheet.revision !== revision || !turn_no || sheet.turn_count !== turn_no)
        conflict('STALE_REVISION', '这张画纸已有新变化，请从画册重新接棒。');
      db.prepare('DELETE FROM unseen_turns WHERE sheet_id=? AND turn_no=?').run(id, turn_no);
      return sheet;
    });
  }

  function setCover({ sheet_id: id, version, hidden }) {
    if (typeof hidden !== 'boolean' || !Number.isSafeInteger(version) || version < 0) invalid('封面设置无效。');
    transaction(() => {
      getSheet(id);
      const old = db.prepare('SELECT * FROM covers WHERE sheet_id=?').get(id);
      if (old?.version === version + 1 && !!old.hidden === hidden) return;
      if ((old?.version ?? 0) !== version) conflict('STALE_COVER', '封面设置已有变化，请重新打开画册。');
      db.prepare(`INSERT INTO covers VALUES(?,?,?) ON CONFLICT(sheet_id) DO UPDATE
        SET hidden=excluded.hidden, version=excluded.version`).run(id, Number(hidden), version + 1);
    });
  }

  function notes(id) {
    getSheet(id);
    return db.prepare('SELECT * FROM notes WHERE sheet_id=? ORDER BY created_at DESC,rowid DESC').all(id);
  }

  function moment(id, seq, revision) {
    const sheet = getSheet(id);
    if (revision !== sheet.revision) conflict('STALE_REVISION','画纸已经更新，请重新打开回放。');
    if (!Number.isSafeInteger(seq) || seq < 1 || seq > sheet.stroke_count) invalid('请选择已完成的一笔。');
    const last = lastTurn(id);
    if (last?.pending) conflict('NOT_REVEALED','请先从画册接棒。');
    if (sheet.status !== 'finished' && seq < last.first_seq)
      conflict('NOT_FINISHED','结画前只可回看最近一轮。');
    const turn = db.prepare('SELECT author,turn_no FROM turns WHERE sheet_id=? AND ? BETWEEN first_seq AND last_seq').get(id,seq);
    return { sheet, seq, turn };
  }

  function strokeNotes(id, revision, at) {
    return transaction(()=>{
      const sheet = getSheet(id);
      const last = lastTurn(id);
      if (sheet.revision !== revision || last?.pending) conflict('STALE_REVISION','请从画册重新打开。');
      const first = sheet.status === 'finished' ? 1 : last?.first_seq ?? 1;
      return db.prepare(`SELECT * FROM stroke_notes WHERE sheet_id=? AND seq BETWEEN ? AND ?
          ORDER BY seq,created_at,rowid`).all(id,Math.max(first,at ?? first),at ?? sheet.stroke_count);
    },false);
  }

  function saveNote({ sheet_id: id, note_id, author, version, text, now, seq, revision }) {
    if (!AUTHORS.includes(author) || !isOperationId(note_id) || !Number.isSafeInteger(version) || version < 0 ||
        typeof text !== 'string' || !text.isWellFormed() || text.includes('\0') || !text.trim() ||
        [...text].length > 4000) invalid('便签需填写 1–4000 个字。');
    return transaction(() => {
      const pinned = seq !== undefined;
      if (pinned) moment(id,seq,revision);
      else getSheet(id);
      const at = timestamp(now);
      const table = pinned ? 'stroke_notes' : 'notes';
      const old = db.prepare('SELECT * FROM '+table+' WHERE sheet_id=? AND id=?').get(id, note_id);
      if (old && old.seq !== seq) invalid('便签所属笔序不可变更。');
      if (old && old.author !== author) throw new StoreError(403, 'NOT_AUTHOR', '只能修改自己写的便签。');
      if (old?.version === version + 1 && old.text === text) return;
      if ((old?.version ?? 0) !== version) conflict('STALE_NOTE', '便签已有修改。请保留本页文字，重新打开便签后再编辑。');
      if (old) db.prepare('UPDATE '+table+' SET text=?, updated_at=?, version=version+1 WHERE sheet_id=? AND id=?')
        .run(text, at, id, note_id);
      else if (pinned) db.prepare('INSERT INTO stroke_notes VALUES(?,?,?,?,?,?,?,1)').run(id, seq, note_id, author, text, at, at);
      else db.prepare('INSERT INTO notes VALUES(?,?,?,?,?,?,1)').run(id, note_id, author, text, at, at);
    });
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
  function mutate(id, op, payload, now, write) {
    if (!isOperationId(op)) invalid('操作编号无效。');
    // Validate and serialize large strokes before locking. A malformed retry can
    // never match an accepted request, but its existing receipt still takes priority.
    const candidate = payload instanceof StoreError ? null : payload;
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

  // Reuse the global create receipt. A retry can neither duplicate a branch
  // nor change the selected frame. The source is read-only throughout.
  function forkSheet({ sheet_id: source, seq, revision, title = '', op_id, now }) {
    if (!isSheetId(source) || typeof title !== 'string' || !title.isWellFormed() ||
      title.includes('\0') || [...title].length > LIMITS.TITLE_LENGTH) invalid('画名最多 40 字。');
    return mutate(null,op_id,{action:'createSheet',source,seq,revision,title},now,at=>{
      const {sheet,turn} = moment(source,seq,revision);
      // An unfinished parent exposes only its latest anonymous playback.
      // A finished child must never become a way to read that full history.
      if (sheet.status !== 'finished') conflict('NOT_FINISHED','请在原画结画后从逐笔回放另画。');
      const id = randomUUID(), next = turn.author === 'human' ? 'xiaolong' : 'human';
      const { lastInsertRowid } = db.prepare(`INSERT INTO sheets
        (id,title,first_turn,current_turn,status,turn_count,stroke_count,created_at,updated_at)
        VALUES(?,?,?,?,'active',?,?,?,?)`).run(id,title.trim(),sheet.first_turn,next,turn.turn_no,seq,at,at);
      if (!title.trim()) db.prepare('UPDATE sheets SET title=? WHERE id=?').run('白纸 #'+lastInsertRowid,id);
      db.prepare('INSERT INTO origins VALUES(?,?,?)').run(id,source,seq);
      db.prepare(`INSERT INTO turns SELECT ?,turn_no,author,first_seq,min(last_seq,?),committed_at
        FROM turns WHERE sheet_id=? AND first_seq<=?`).run(id,seq,source,seq);
      db.prepare(`INSERT INTO strokes SELECT ?,seq,turn_no,ink FROM strokes WHERE sheet_id=? AND seq<=?`).run(id,source,seq);
      // The replay shows old ink on today's paper. Preserve earlier clips,
      // collapsing all later expansions to the boundary before new ink.
      db.prepare(`INSERT INTO paper_sizes SELECT ?,after_seq,width,height,offset_x,offset_y
        FROM paper_sizes WHERE sheet_id=? AND after_seq<?`).run(id,source,seq);
      db.prepare(`INSERT INTO paper_sizes SELECT ?,?,width,height,offset_x,offset_y
        FROM paper_sizes WHERE sheet_id=? AND after_seq>=? ORDER BY after_seq DESC LIMIT 1`).run(id,seq,source,seq);
      db.prepare('INSERT INTO covers SELECT ?,1,1 FROM covers WHERE sheet_id=? AND hidden=1').run(id,source);
      return getSheet(id);
    });
  }

  // Run after structural validation, both for private preview and under the
  // commit lock. The author is taken from the turn, never from a client stroke.
  function validateEdits(id, author, strokes) {
    if (!strokes.length) return;
    const frame = getFrame(id);
    const previous = frame.strokes.length;
    try {
      resolveScene(appendTurn(frame.strokes, strokes, author), frame.sheet);
    } catch (error) {
      if (!Number.isSafeInteger(error.seq) || error.seq <= previous) throw error;
      const no = error.seq - previous;
      const issue = new StoreError(422, 'INVALID_TARGET', `第 ${no} 笔 · ${error.message}`);
      issue.stroke_no = no;
      throw issue;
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
    // Stamp only normalized storage records, never the operation fingerprint.
    // A retry of a pre-upgrade operation must return its original receipt.
    const inks = error ? [] : strokes.map(s => JSON.stringify(currentInk(s)));
    return mutate(id, op_id, error ?? { action, author, expected_revision, strokes }, now, at => {
      const sheet = getSheet(id);
      checkTurn(sheet, author, expected_revision);
      validateEdits(id, author, strokes);
      const finished = action !== 'commitTurn';
      const turn = sheet.turn_count + Number(inks.length > 0);
      const next = author === 'human' ? 'xiaolong' : 'human';
      let seq = sheet.stroke_count;
      if (inks.length) {
        db.prepare('INSERT INTO turns VALUES(?,?,?,?,?,?)').run(id, turn, author, seq + 1, seq + inks.length, at);
        const insert = db.prepare('INSERT INTO strokes VALUES(?,?,?,?)');
        for (const ink of inks) insert.run(id, ++seq, turn, ink);
        db.prepare('DELETE FROM unseen_turns WHERE sheet_id=?').run(id);
        db.prepare(`INSERT INTO unseen_turns SELECT ?,?,author FROM watch_settings
          WHERE author=? AND enabled=1`).run(id, turn, next);
      }
      db.prepare(`UPDATE sheets SET revision=revision+1,turn_count=?,stroke_count=?,status=?,
        current_turn=?,updated_at=?,finished_at=? WHERE id=?`)
        .run(turn, seq, finished ? 'finished' : 'active', finished ? null : next, at, finished ? at : null, id);
      return getSheet(id);
    });
  }

  return { studioId, createSheet, forkSheet, moment, strokeNotes, listSheets, getSheet, getFrame, getReplay, expandSheet, validateEdits,
    album, setCover, notes, saveNote, watchSettings, setWatch, lastTurn, reveal,
    applyOperation, close: () => db.close() };
}
