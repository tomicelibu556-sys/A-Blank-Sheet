import test from 'node:test';
import assert from 'node:assert/strict';

import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { openStore, StoreError } from '../src/store.mjs';
import { parseTurnDsl } from '../src/dsl.mjs';

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'blank-store-'));
  const filePath = join(dir, 'test.sqlite');
  const connections = [];
  function connect(open) {
    const db = open ? open({ filePath }) : new DatabaseSync(filePath);
    connections.push(db);
    return db;
  }
  t.after(() => {
    for (const db of connections) db.close();
    rmSync(dir, { recursive:true, force:true });
  });
  return { db: connect(openStore), filePath, connect };
}
const dot = {kind:'freehand',color:'#1b1f24',width:2,start_ms:0,points:[[1,2,0]]};
const human = sheet_id => ({sheet_id, op_id:randomUUID(), action:'commitTurn', expected_revision:0,
  author:'human', strokes:[dot,dot], now:1000});
const error = (code, statusCode = 409) => e => e instanceof StoreError && e.code === code && e.statusCode === statusCode;

test('SQLite 初始化版本、WAL、十二张 STRICT 表与索引', t => {
  const { filePath } = fixture(t);
  const sql = new DatabaseSync(filePath);
  try {
    assert.equal(sql.prepare('PRAGMA user_version').get().user_version,7);
    assert.equal(sql.prepare('PRAGMA journal_mode').get().journal_mode,'wal');
    assert.deepEqual(sql.prepare('PRAGMA table_list').all().filter(r=>r.strict).map(r=>r.name).sort(),
      ['covers','notes','operations','origins','paper_sizes','sheets','stroke_notes','strokes','studio','turns','unseen_turns','watch_settings']);
    assert.equal(sql.prepare("SELECT count(*) n FROM sqlite_master WHERE type='index' AND name IN ('operations_create_once','sheets_album')").get().n,2);
    for (const v of [8,0]) {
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

test('v1 迁移只新增表，旧画作、原始采样和旧回执不重写，可幂等续画', t => {
  const { db, connect } = fixture(t);
  const create = { title: '旧纸', op_id: randomUUID() };
  const sheet = db.createSheet(create);
  const op = human(sheet.id), committed = db.applyOperation(op);
  const frame = db.getFrame(sheet.id);
  const sql = connect();
  // Recreate v1 on this test database. Its four tables use the same schema.
  sql.exec(`DROP TABLE stroke_notes; DROP TABLE origins; DROP TABLE studio; DROP TABLE unseen_turns; DROP TABLE watch_settings; DROP TABLE paper_sizes; DROP TABLE notes; DROP TABLE covers;
    UPDATE operations SET receipt=json_remove(receipt,'$.width','$.height');
    PRAGMA user_version=1;`);
  const rows = () => ['sheets','turns','strokes','operations'].map(table =>
    sql.prepare('SELECT * FROM ' + table + ' ORDER BY rowid').all());
  const before = rows();
  const upgraded = connect(openStore);
  assert.equal(sql.prepare('PRAGMA user_version').get().user_version,7);
  assert.deepEqual(upgraded.getFrame(sheet.id), frame);
  assert.deepEqual(upgraded.createSheet(create), sheet);
  assert.deepEqual(upgraded.applyOperation(op), committed);
  assert.deepEqual(rows(), before);
  assert.equal(upgraded.applyOperation({ ...human(sheet.id), author:'xiaolong', expected_revision:1,
    strokes: parseTurnDsl('M 10,20\nL 20,30').strokes }).stroke_count, 3);
  assert.deepEqual(sql.prepare('PRAGMA foreign_key_check').all(), []);
});

test('自定义尺寸与扩展校验当前回合、旧版本、容量及幂等，不虚增笔序或交棒', t => {
  const { db } = fixture(t);
  for (const [width,height] of [[0,300], [250.5,400], [300,127], [4096,4096], [4097,400]])
    assert.throws(() => db.createSheet({width,height}), error('INVALID_INPUT',400));
  const config = {op_id:randomUUID(), width:500, height:1300};
  const sheet = db.createSheet(config);
  assert.deepEqual(db.createSheet(config), sheet);
  assert.throws(() => db.createSheet({...config,width:300}),error('OP_CONFLICT'));
  assert.deepEqual(db.listSheets(), [sheet]);
  const op = {sheet_id:sheet.id,op_id:randomUUID(),author:'human',expected_revision:0,left:32};
  for (const patch of [{left:0},{left:-1},{right:0.5},{top:'3'},{bottom:3000},{left:4096}])
    assert.throws(() => db.expandSheet({...op,...patch}),error('INVALID_INPUT',400));
  assert.throws(() => db.expandSheet({...op,author:'xiaolong'}),error('WRONG_TURN'));
  assert.throws(() => db.expandSheet({...op,expected_revision:1}),error('STALE_REVISION'));
  assert.deepEqual(db.getSheet(sheet.id), sheet);
  const enlarged = db.expandSheet(op);
  assert.deepEqual(enlarged, {...sheet,width:532,revision:1,updated_at:enlarged.updated_at});
  assert.deepEqual(db.expandSheet(op), enlarged);
  assert.throws(() => db.expandSheet({...op,left:33}),error('OP_CONFLICT'));
  assert.throws(() => db.applyOperation(human(sheet.id)), error('STALE_REVISION'));
  const finish = {...human(sheet.id), action:'commitAndFinish', expected_revision:1};
  const sample = point => db.applyOperation({...finish,strokes:[{...dot,points:[point]}]});
  assert.throws(() => sample([533,1,0]), error('POINT',422));
  assert.equal(sample([532,1300,0]).stroke_count, 1);
  assert.deepEqual(db.expandSheet(op), enlarged);
  assert.throws(() => db.expandSheet({...op,op_id:randomUUID()}), error('FINISHED'));
});

test('分次四边扩展只平移既有坐标与控制点，保留边缘裁剪、擦除、原笔迹和回放', t => {
  const { db, connect } = fixture(t);
  const sql = connect();
  const { id } = db.createSheet();
  const first = {...dot, points:[[0,0,0],[1000,700,13.5]]};
  db.applyOperation({...human(id),strokes:[first]});
  const raw = () => sql.prepare('SELECT ink FROM strokes WHERE sheet_id=? ORDER BY seq').all(id);
  const original = raw();
  const expand = (author,expected_revision,margins) => db.expandSheet({
    sheet_id:id, op_id:randomUUID(), author, expected_revision, ...margins,
  });
  expand('xiaolong',1,{left:30,right:40,top:50,bottom:60});
  const paper = expand('xiaolong',2,{left:4,top:8});
  assert.deepEqual(raw(),original);
  assert.deepEqual([paper.width,paper.height],[1074,818]);
  assert.equal(sql.prepare('SELECT COUNT(*) n FROM paper_sizes').get().n,1);
  const dsl = 'PEN #324567 5 0.4\nM 0,0\nQ 300,400 1074,818\n\nERASE 8\nM 4,4\nL 4,6';
  const second = parseTurnDsl(dsl,undefined,paper).strokes;
  db.applyOperation({...human(id), expected_revision:3,author:'xiaolong',strokes:second});
  const before = raw();
  expand('human',4,{left:100,top:200,right:10,bottom:20});
  assert.deepEqual(raw(),before);
  db.applyOperation({...human(id),expected_revision:5,strokes:[dot],action:'commitAndFinish'});
  const other = connect(openStore);
  const {sheet, strokes, turns} = other.getReplay(id);
  assert.deepEqual([sheet.width,sheet.height],[1184,1038]);
  assert.deepEqual(turns.map(s=>s.first_seq),[1,2,4]);
  assert.deepEqual(strokes[0].clip,{x:134,y:258,width:1000,height:700});
  assert.deepEqual(strokes[0].points,first.points);
  assert.deepEqual(strokes[1].clip,{x:100,y:200,width:1074,height:818});
  assert.deepEqual(strokes[1].commands,second[0].commands);
  assert.equal(strokes[1].opacity,0.4);
  assert.equal(strokes[2].erase,true);
  assert.deepEqual(strokes[2].commands,second[1].commands);
  assert.deepEqual(strokes[2].clip, strokes[1].clip);
  assert.deepEqual(strokes[3].points,dot.points);
  assert.equal(strokes[3].clip,undefined);
  assert.deepEqual(other.getFrame(id,1),{sheet,strokes:strokes.slice(0,1)});
  assert.deepEqual(raw().slice(0,3),before);
});

test('试画和提交同样保护对方，跨轮擦除、整笔删除与恢复保留完整历史', t => {
  const { db } = fixture(t);
  const { id } = db.createSheet();
  const del = target => ({kind:'delete',target}), restore = target => ({kind:'restore',target});
  const erase = {kind:'freehand',erase:true,width:20,start_ms:0,points:[[1,2,0]]};
  const op = (author,expected_revision,strokes) => ({...human(id),author,expected_revision,strokes});
  const reject = request => {
    const { author, strokes } = request;
    assert.throws(() => db.validateEdits(id,author,strokes),error('INVALID_TARGET',422));
    assert.throws(() => db.applyOperation(request),error('INVALID_TARGET',422));
  };
  db.applyOperation(op('human',0,[dot,erase]));
  reject(op('xiaolong',1,[del(1)]));
  reject(op('xiaolong',1,[restore(2)]));
  reject(op('xiaolong',1,[del(4)]));
  const vector = parseTurnDsl('M 0,0\nL 2,2').strokes[0];
  const second = op('xiaolong',1,[vector,del(3)]);
  db.validateEdits(id,'xiaolong',second.strokes);
  db.applyOperation(second);
  reject(op('human',2,[del(3)]));
  reject(op('human',2,[restore(4)]));
  reject(op('human',2,[del(2)]));
  reject(op('human',2,[restore(1)]));
  reject(op('human',2,[restore(2),restore(2)]));
  reject(op('human',2,[del(1),del(1)]));
  assert.equal(db.getSheet(id).stroke_count,4);
  const third = op('human',2,[restore(2),del(1),restore(6),del(1)]);
  const result = db.applyOperation(third);
  assert.deepEqual(db.applyOperation(third),result);
  db.applyOperation(op('xiaolong',3,[restore(4)]));
  reject(op('human',4,[del(1)]));
  reject(op('human',4,[restore(2)]));
  reject(op('human',4,[restore(6)]));
  db.applyOperation({...op('human',4,[restore(8)]),action:'commitAndFinish'});
  const { strokes } = db.getReplay(id);
  assert.deepEqual(strokes.map(s => s.target ?? s.kind),
    ['freehand','freehand','vector',3,2,1,6,1,4,8]);
  assert.deepEqual(db.getFrame(id,2).strokes,strokes.slice(0,2));
});

test('升级后可取回 v1 的 65 笔回执，新请求也能保留全部笔迹', t => {
  const { db, connect } = fixture(t);
  const { id } = db.createSheet();
  const request = { ...human(id), strokes: Array(65).fill(dot) };
  const { action, author, expected_revision, strokes } = request;
  const payload = { action, author, expected_revision, strokes };
  const hash = createHash('sha256').update(JSON.stringify(payload)).digest('hex');
  const sql = connect();
  sql.prepare('INSERT INTO operations VALUES(?,?,?,?,?,?)').run(id,request.op_id,action,hash,
    JSON.stringify({id,revision:1,stroke_count:65}),new Date().toISOString());
  assert.equal(db.applyOperation(request).stroke_count,65);
  assert.throws(()=>db.applyOperation({...request,strokes:Array(65).fill({...dot,width:3})}),error('OP_CONFLICT'));
  assert.equal(db.applyOperation({...request,op_id:randomUUID()}).stroke_count,65);
  assert.equal(db.getSheet(id).revision,1);
});

test('便签独立版本、署名和时间，双连接重试不重复，旧版编辑不能覆盖新文字', t => {
  const {db,connect} = fixture(t);
  const other = connect(openStore);
  const {id} = db.createSheet(), second = db.createSheet();
  const before = db.getFrame(id);
  const first = {sheet_id:id,note_id:randomUUID(),author:'xiaolong',text:'今晚的湖面',version:0,now:1000};
  db.saveNote(first);
  other.saveNote({...first,now:2000});
  const [original] = db.notes(id);
  assert.equal(original.created_at,new Date(1000).toISOString());
  assert.equal(original.updated_at,original.created_at);
  assert.equal(original.author,first.author);
  assert.equal(original.version,1);
  const edit = {...first,version:1,now:3000,text:'月光落在湖面'};
  assert.throws(()=>other.saveNote({...edit,author:'human'}),error('NOT_AUTHOR',403));
  assert.throws(()=>other.saveNote({...edit,sheet_id:second.id}),error('STALE_NOTE'));
  other.saveNote(edit);
  db.saveNote({...edit,now:4000});
  assert.throws(()=>db.saveNote({...edit,text:'旧页面的修改'}),error('STALE_NOTE'));
  assert.throws(()=>db.saveNote(first),error('STALE_NOTE'));
  db.saveNote({...first,note_id:randomUUID(),author:'human',text:'收到。',now:5000});
  const [reply,revised,...extra] = other.notes(id);
  assert.equal(extra.length,0);
  assert.equal(reply.author,'human');
  assert.deepEqual({...revised},{...original,version:2,updated_at:new Date(3000).toISOString(),text:edit.text});
  assert.deepEqual(db.notes(second.id),[]);
  assert.deepEqual(other.getFrame(id),before);
  assert.equal(other.applyOperation(human(id)).current_turn,'xiaolong');
});

test('封面设置可重试、只作用于一张纸，结画后编辑便签与封面不改变回放', t => {
  const {db,connect} = fixture(t);
  const {id} = db.createSheet(), other = db.createSheet();
  db.applyOperation({...human(id),action:'commitAndFinish'});
  const before = db.getReplay(id), list = db.listSheets();
  const note = {sheet_id:id,note_id:randomUUID(),author:'human',text:'画好了',version:0};
  for (const text of ['','  \n','abc\0d','龙'.repeat(4001),'\ud800'])
    assert.throws(()=>db.saveNote({...note,text}),error('INVALID_INPUT',400));
  db.saveNote(note);
  const hide = {sheet_id:id,hidden:true,version:0};
  db.setCover(hide);
  const reopened = connect(openStore);
  reopened.setCover(hide);
  const item = key => reopened.album().find(row=>row.id===key);
  assert.equal(item(id).hidden,true);
  assert.equal(item(id).cover_version,1);
  assert.equal(item(other.id).hidden,false);
  assert.equal(item(other.id).cover_version,0);
  assert.throws(()=>db.setCover({...hide,hidden:false}),error('STALE_COVER'));
  reopened.setCover({...hide,hidden:false,version:1});
  assert.throws(()=>db.setCover(hide),error('STALE_COVER'));
  assert.equal(item(id).hidden,false);
  assert.equal(item(id).cover_version,2);
  reopened.saveNote({...note,text:'画好了，明天再来',version:1});
  assert.equal(db.notes(id)[0].version,2);
  assert.deepEqual(db.getReplay(id),before);
  assert.deepEqual(db.listSheets(),list);
  assert.throws(()=>db.applyOperation({...human(id),expected_revision:1}),error('FINISHED'));
});

test('先看落笔仅影响开启之后的交棒，设置、成品待看、重复回执和回退旧窗口互不干扰', t=>{
  const { db, connect } = fixture(t);
  const old = db.createSheet(), a = db.createSheet(), b = db.createSheet();
  db.applyOperation(human(old.id));
  const watch = {author:'xiaolong',version:0,enabled:true};
  db.setWatch(watch);
  db.setWatch(watch);
  assert.equal(db.lastTurn(old.id).pending,false);
  assert.equal(db.lastTurn(b.id),undefined);
  assert.throws(()=>db.setWatch({...watch,enabled:false}),error('STALE_WATCH'));
  const turn = human(a.id);
  const receipt = db.applyOperation(turn);
  db.applyOperation({...human(b.id),action:'commitAndFinish'});
  const other = connect(openStore);
  assert.equal(other.watchSettings().find(w=>w.author==='human').enabled,false);
  assert.deepEqual(other.watchSettings().find(w=>w.author==='xiaolong'), {...watch,version:1});
  assert.equal(other.lastTurn(a.id).recipient,'xiaolong');
  assert.equal(other.lastTurn(b.id).pending,true);
  assert.equal(other.album().filter(s=>s.pending).length,2);
  const first = {sheet_id:a.id,revision:1,turn_no:1};
  assert.throws(()=>other.reveal({...first,turn_no:2}),error('STALE_REVISION'));
  assert.equal(other.lastTurn(a.id).pending,true);
  assert.deepEqual(other.reveal(first),receipt);
  assert.deepEqual(db.reveal(first),receipt);
  assert.deepEqual(db.applyOperation(turn),receipt);
  assert.equal(db.lastTurn(a.id).pending,false);
  assert.deepEqual(db.getSheet(a.id),receipt);
  db.setWatch({...watch,author:'human'});
  const second = other.applyOperation({sheet_id:a.id,action:'commitTurn',author:'xiaolong',expected_revision:1,
    op_id:randomUUID(),strokes:parseTurnDsl('M 0,0\nL 50,50').strokes});
  assert.throws(()=>db.reveal(first),error('STALE_REVISION'));
  other.setWatch({...watch,enabled:false,version:1});
  assert.equal(db.lastTurn(b.id).pending,false);
  assert.equal(db.lastTurn(a.id).recipient,'human');
  assert.equal(db.lastTurn(a.id).first_seq,3);
  assert.deepEqual(db.getSheet(a.id),second);
  assert.equal(db.getReplay(b.id).turns.length,1);
});

test('新编辑和复制按规范入库，客户端附带的擦痕数据不影响笔迹、回执或归属',t=>{
  const {db,connect}=fixture(t);
  const {id}=db.createSheet();
  const extra={author:'xiaolong',cutOnly:true,cuts:[{seq:2}],cutAfter:20,followCuts:false};
  const ink={...dot,width:5,points:[[100,200,0],[500,200,200]]};
  const cut={kind:'freehand',erase:true,width:18,start_ms:210,points:[[190,200,0]]};
  const edit={kind:'edit',targets:[1],patch:{dy:60}};
  const copy={kind:'copy',targets:[1],patch:{dy:60}};
  const strokes=[ink,cut,edit,copy];
  const op={...human(id),strokes};
  const saved=db.applyOperation({...op,strokes:strokes.map(s=>({...s,...extra}))});
  assert.deepEqual(db.applyOperation(op),saved);
  const rows=connect().prepare('SELECT ink FROM strokes WHERE sheet_id=? ORDER BY seq').all(id)
    .map(row=>JSON.parse(row.ink));
  assert.deepEqual(rows,[ink,cut,{...edit,followCuts:true},{...copy,followCuts:true}]);
  const history=db.getFrame(id).strokes;
  assert.ok(history.every(s=>s.author==='human'));
  const bad={...op,op_id:randomUUID(),author:'xiaolong',expected_revision:1,strokes:[{...edit,...extra}]};
  assert.throws(()=>db.applyOperation(bad),error('INVALID_TARGET',422));
  assert.deepEqual(db.getFrame(id).strokes,history);
});
