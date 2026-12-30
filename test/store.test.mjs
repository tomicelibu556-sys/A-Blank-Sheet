import test from 'node:test';
import assert from 'node:assert/strict';

import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { openStore, StoreError } from '../src/store.mjs';
import { parseTurnDsl } from '../src/dsl.mjs';

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'blank-store-'));
  const filePath = join(dir, 'test.sqlite');
  const db = openStore({ filePath });
  t.after(() => { db.close(); rmSync(dir, { recursive:true, force:true }); });
  return { db, filePath };
}
const dot = {kind:'freehand',color:'#1b1f24',width:2,start_ms:0,points:[[1,2,0]]};
const human = sheet_id => ({sheet_id, op_id:randomUUID(), action:'commitTurn', expected_revision:0,
  author:'human', strokes:[dot,dot], now:1000});
const error = (code, statusCode = 409) => e => e instanceof StoreError && e.code === code && e.statusCode === statusCode;

test('SQLite 初始化版本、WAL、四张 STRICT 表与索引', t => {
  const { filePath } = fixture(t);
  const sql = new DatabaseSync(filePath);
  try {
    assert.equal(sql.prepare('PRAGMA user_version').get().user_version,1);
    assert.equal(sql.prepare('PRAGMA journal_mode').get().journal_mode,'wal');
    assert.deepEqual(sql.prepare('PRAGMA table_list').all().filter(r=>r.strict).map(r=>r.name).sort(),
      ['operations','sheets','strokes','turns']);
    assert.equal(sql.prepare("SELECT count(*) n FROM sqlite_master WHERE type='index' AND name IN ('operations_create_once','sheets_album')").get().n,2);
    for (const v of [2,0]) {
      sql.exec('PRAGMA user_version=' + v);
      assert.throws(()=>openStore({filePath}),error('DB_VERSION',500));
    }
  } finally { sql.close(); }
});

test('自动标题、Unicode 码点、先手与创建幂等', t => {
  const { db } = fixture(t);
  const op_id = randomUUID();
  const a = db.createSheet({op_id});
  assert.deepEqual(db.createSheet({op_id,now:999}),a);
  assert.throws(()=>db.createSheet({op_id,title:'不同'}),error('OP_CONFLICT'));
  assert.equal(a.title,'白纸 #1');
  assert.equal(a.current_turn,'human');
  const b = db.createSheet({title:'🐉'.repeat(40),first_turn:'xiaolong'});
  assert.equal(b.current_turn,'xiaolong');
  assert.equal([...b.title].length,40);
  assert.throws(()=>db.createSheet({title:'🐉'.repeat(41)}),error('INVALID_INPUT',400));
  assert.throws(()=>db.createSheet({first_turn:'other'}));
  assert.equal(db.listSheets().length,2);
});

test('两次连接、旧回执优先于当前状态、跨轮笔序、成品恢复', t => {
  const { db, filePath } = fixture(t);
  const { id } = db.createSheet();
  const a = human(id), s = db.applyOperation(a);
  assert.equal(s.current_turn,'xiaolong');
  assert.throws(()=>db.getReplay(id),error('NOT_FINISHED'));
  const b = { ...human(id),author:'xiaolong',action:'commitAndFinish',expected_revision:1,
    strokes:parseTurnDsl('M 0 0\nQ 2 3 4 5').strokes };
  const other = openStore({filePath});
  try {
    assert.equal(other.applyOperation(b).status,'finished');
    assert.deepEqual(other.applyOperation({...a,now:9999}),s);
    assert.throws(()=>db.applyOperation({...a,strokes:[dot]}),error('OP_CONFLICT'));
    assert.throws(()=>db.applyOperation({...a,author:'xiaolong'}),error('OP_CONFLICT'));
    assert.throws(()=>db.applyOperation({...a,action:'finish'}),error('OP_CONFLICT'));
    assert.throws(()=>db.applyOperation({...a,strokes:[]}),error('OP_CONFLICT'));
    assert.throws(()=>db.applyOperation(human(id)),error('FINISHED'));
    assert.equal(db.getFrame(id,0).strokes.length,0);
    assert.equal(db.getFrame(id,2).strokes.length,2);
    assert.throws(()=>db.getFrame(id,4));
    const r = db.getReplay(id);
    assert.deepEqual(r.strokes.map(s=>s.seq),[1,2,3]);
    assert.deepEqual(r.turns.map(t=>[t.first_seq,t.last_seq]),[[1,2],[3,3]]);
    assert.deepEqual(r.strokes.at(-1).commands,b.strokes[0].commands);
  } finally { other.close(); }
});

test('旧版本、越权回合、非法手绘不留写入', t => {
  const { db } = fixture(t);
  const sheet = db.createSheet({first_turn:'xiaolong'});
  const op = human(sheet.id);
  assert.throws(()=>db.applyOperation({...op,expected_revision:10}),error('STALE_REVISION'));
  assert.throws(()=>db.applyOperation(op),error('WRONG_TURN'));
  assert.throws(()=>db.applyOperation({...op,strokes:[]}),error('EMPTY',422));
  assert.deepEqual(db.getSheet(sheet.id),sheet);
});

test('写笔中途异常会回滚，原编号可重试', t => {
  const { db,filePath } = fixture(t);
  const { id } = db.createSheet();
  const op = human(id);
  const sql = new DatabaseSync(filePath);
  try {
    sql.exec("CREATE TRIGGER stop BEFORE INSERT ON strokes WHEN NEW.seq=2 BEGIN SELECT RAISE(ABORT,'stop'); END;");
    assert.throws(()=>db.applyOperation(op),/stop/);
    for (const table of ['turns','strokes']) assert.equal(sql.prepare('SELECT count(*) n FROM '+table).get().n,0);
    assert.equal(db.getSheet(id).revision,0);
    sql.exec('DROP TRIGGER stop');
    assert.equal(db.applyOperation(op).stroke_count,2);
  } finally { sql.close(); }
});

test('独立结画不产生空回合', t => {
  const { db } = fixture(t);
  const { id } = db.createSheet();
  db.applyOperation(human(id));
  const op = {...human(id),action:'finish',author:'xiaolong',expected_revision:1,strokes:[]};
  assert.equal(db.applyOperation(op).current_turn,null);
  assert.equal(db.applyOperation(op).revision,2);
  assert.equal(db.getReplay(id).turns.length,1);
});
