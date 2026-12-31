import test from 'node:test';
import assert from 'node:assert/strict';
import { available, createDraft, listDrafts, unlockDraft } from '../src/assets/vault.js';

// In-memory IndexedDB subset. Each transaction runs its requests on a private
// copy. A late abort discards that copy even after request success callbacks.
// Crypto uses Node's real Web Crypto on synthetic data throughout.
function memoryDatabase(t) {
  const data = {rows:new Map()};
  let primary, index;
  const pick = (row,path) => path.map(key => row[key]);
  const db = {
    close() {},
    createObjectStore(name,{keyPath}) {
      primary = keyPath;
      return {createIndex(name,path) { index = path; }};
    },
    transaction(name,mode) {
      const queue = [];
      const tx = {objectStore:() => store};
      const change = (row,insert) => {
        const key = JSON.stringify(pick(row,primary));
        const value = structuredClone(row);
        queue.push(rows => {
          if (insert && rows.has(key)) throw new Error('duplicate');
          rows.set(key,value);
        });
      };
      const store = {
        add: row => change(row,true),
        put: row => change(row,false),
        delete: key => queue.push(rows => rows.delete(JSON.stringify(key))),
        get(key) {
          const request = {};
          queue.push(rows => {
            request.result = structuredClone(rows.get(JSON.stringify(key)));
            request.onsuccess();
          });
          return request;
        },
        index() {
          return {openKeyCursor({lower,upper},order) {
            const request = {};
            queue.push(rows => {
              assert.deepEqual(upper,[...lower,[]]);
              assert.equal(order,'prev');
              const keys = [...rows.values()].map(row => pick(row,index))
                .filter(key => lower.every((v,i) => v === key[i]))
                .sort((a,b) => b[3] - a[3] || b[4].localeCompare(a[4]));
              function step() {
                const key = keys.shift();
                request.result = key && {key,continue:() => queue.push(step)};
                request.onsuccess();
              }
              step();
            });
            return request;
          }};
        },
      };
      setImmediate(() => {
        const rows = new Map(data.rows);
        try {
          while (queue.length) queue.shift()(rows);
          if (mode === 'readwrite') {
            if (data.abort) throw new Error('quota');
            data.rows = rows;
          }
          tx.oncomplete();
        } catch (error) {
          tx.error = error;
          tx.onabort();
        }
      });
      return tx;
    },
  };
  globalThis.indexedDB = {open() {
    const request = {result:db};
    queueMicrotask(() => {
      if (data.blocked) return request.onblocked();
      if (!primary) request.onupgradeneeded();
      request.onsuccess();
    });
    return request;
  }};
  globalThis.IDBKeyRange = {bound:(lower,upper) => ({lower,upper})};
  globalThis.location = {origin:'https://sheet.example'};
  t.after(() => {
    delete globalThis.indexedDB;
    delete globalThis.IDBKeyRange;
    delete globalThis.location;
  });
  return data;
}

const scope = {studio:'studio-a',sheet:'sheet-a',role:'human',revision:4};
const pass = '  北风和纸 · 120  ';
const sample = {steps:[[{points:[[23,10,34]]}]],redo:[],text:'测试私密草稿 🖍'};
const read = async handle => (await unlockDraft(scope,handle.meta.id,pass)).snapshot;

test('存储被禁用、阻塞、口令为空或快照无法序列化时明确失败',async t => {
  const data = memoryDatabase(t);
  assert.equal(available(),true);
  await assert.rejects(createDraft(scope,'   ',sample),{code:'INVALID'});
  await assert.rejects(createDraft(scope,pass,{bad:1n}),{code:'INVALID'});
  data.blocked = true;
  await assert.rejects(listDrafts(scope),{code:'STORAGE'});
  Object.defineProperty(globalThis,'indexedDB',{configurable:true,get() { throw new Error('blocked'); }});
  assert.equal(available(),false);
  await assert.rejects(createDraft(scope,pass,sample),{code:'UNAVAILABLE'});
  assert.equal(data.rows.size,0);
});

test('持久层只存定位信息和密文，快照、作用域与元数据相互独立',async t => {
  const data = memoryDatabase(t);
  const input = {...scope}, snapshot = structuredClone(sample);
  const creating = createDraft(input,pass,snapshot);
  input.role = 'other';
  snapshot.steps.length = 0;
  const handle = await creating;
  const [row] = data.rows.values();
  assert.deepEqual(Object.keys(row).sort(),
    ['body','id','iv','revision','role','salt','sheet','studio','updated','version']);
  assert.equal(row.salt.byteLength,16);
  assert.equal(row.iv.byteLength,12);
  assert.equal(row.body.byteLength,Buffer.byteLength(JSON.stringify(sample)) + 16);
  assert.equal(Buffer.from(row.body).includes(sample.text),false);
  assert.equal(handle.meta.version,1);
  handle.meta.id = 'changed';
  assert.deepEqual(await listDrafts(scope),[handle.meta]);
  assert.deepEqual(await read(handle),sample);
  await assert.rejects(unlockDraft(scope,row.id,pass.trim()),{code:'UNLOCK'});
  for (const other of [{studio:'other'},{sheet:'other'},{role:'xiaolong'}]) {
    assert.deepEqual(await listDrafts({...scope,...other}),[]);
    await assert.rejects(unlockDraft({...scope,...other},row.id,pass),{code:'MISSING'});
  }
});

test('列表按时间倒序跨回合，旧稿只能解密或单独删除',async t => {
  memoryDatabase(t);
  let clock = 100;
  t.mock.method(Date,'now',() => ++clock);
  const old = await createDraft({...scope,revision:0},pass,sample);
  const current = await createDraft(scope,pass,{text:'新稿'});
  assert.deepEqual(await listDrafts(scope),[current.meta,old.meta]);
  const {handle,snapshot} = await unlockDraft(scope,old.meta.id,pass);
  assert.deepEqual(snapshot,sample);
  await assert.rejects(handle.save({}),{code:'READ_ONLY'});
  await handle.remove();
  await assert.rejects(handle.remove(),{code:'MISSING'});
  assert.deepEqual(await listDrafts(scope),[current.meta]);
  assert.deepEqual(await read(current),{text:'新稿'});
});

test('两个窗口同时保存会分叉，原槽和新槽独立，过期窗口不能删除新内容',async t => {
  const data = memoryDatabase(t);
  const original = await createDraft(scope,pass,sample);
  const [first] = data.rows.values();
  const open = async () => (await unlockDraft(scope,original.meta.id,pass)).handle;
  const [a,b] = await Promise.all([open(),open()]);
  const [left,right] = await Promise.all([a.save({a:1}),b.save({b:1})]);
  assert.notEqual(left.forked,right.forked);
  const [winner,fork] = left.forked ? [b,a] : [a,b];
  assert.equal(winner.meta.id,original.meta.id);
  assert.notEqual(fork.meta.id,original.meta.id);
  assert.equal(winner.meta.version,2);
  assert.equal(fork.meta.version,1);
  const rows = [...data.rows.values()];
  assert.equal(rows.length,2);
  assert.notDeepEqual(rows[0].salt,rows[1].salt);
  assert.notDeepEqual(rows[0].iv,first.iv);
  await assert.rejects(original.remove(),{code:'CONFLICT'});
  assert.deepEqual(await read(a),{a:1});
  assert.deepEqual(await read(b),{b:1});
  await winner.remove();
  assert.deepEqual(await listDrafts(scope),[fork.meta]);
  assert.deepEqual(await original.save({recovered:true}),{forked:true});
  assert.notEqual(original.meta.id,winner.meta.id);
  assert.deepEqual(await read(original),{recovered:true});
});

test('同一窗口按调用顺序保存，提交失败不会前移版本或丢掉原稿',async t => {
  const data = memoryDatabase(t);
  const handle = await createDraft(scope,pass,sample);
  const before = handle.meta;
  data.abort = true;
  await assert.rejects(handle.save({text:'失败'}),{code:'STORAGE'});
  await assert.rejects(handle.remove(),{code:'STORAGE'});
  assert.deepEqual(handle.meta,before);
  assert.deepEqual(await read(handle),sample);
  data.abort = false;
  const next = {n:2};
  const saved = Promise.all([handle.save({n:1}),handle.save(next)]);
  next.n = 3;
  assert.deepEqual(await saved,[{forked:false},{forked:false}]);
  assert.deepEqual(await read(handle),{n:2});
  assert.equal(handle.meta.version,3);
  assert.equal(data.rows.size,1);
  await handle.remove();
  await assert.rejects(handle.save(sample),{code:'MISSING'});
  assert.equal(data.rows.size,0);
});

test('加密不可用时拒绝写入并保留已保存的密文',async t => {
  const data = memoryDatabase(t);
  const handle = await createDraft(scope,pass,sample);
  const before = structuredClone(data.rows);
  t.mock.method(crypto.subtle,'encrypt',async () => { throw new Error('disabled'); });
  await assert.rejects(handle.save({text:'新内容'}),{code:'UNAVAILABLE'});
  await assert.rejects(createDraft(scope,pass,{text:'新稿'}),{code:'UNAVAILABLE'});
  assert.deepEqual(data.rows,before);
  assert.deepEqual(await read(handle),sample);
});

test('站点、回合、版本、时间与密文必须匹配，版本号相同也不能误删变动后的记录',async t => {
  const data = memoryDatabase(t);
  const handle = await createDraft(scope,pass,sample);
  const [row] = data.rows.values();
  const origin = location.origin;
  location.origin = 'https://elsewhere.example';
  await assert.rejects(read(handle),{code:'UNLOCK'});
  location.origin = origin;
  for (const field of ['revision','version','updated']) {
    row[field]++;
    await assert.rejects(read(handle),{code:'UNLOCK'});
    row[field]--;
  }
  row.body[0] ^= 1;
  await assert.rejects(read(handle),{code:'UNLOCK'});
  await assert.rejects(handle.remove(),{code:'CONFLICT'});
  assert.equal(data.rows.size,1);
});
