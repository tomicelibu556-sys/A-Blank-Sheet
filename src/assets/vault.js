// Only encrypted snapshots and the fields needed to find and open them go into
// IndexedDB. Keys live in an unlocked handle and are never extractable.
const DB = 'a-blank-sheet-private-drafts';
const STORE = 'drafts';
const FORMAT = 'a-blank-sheet/private-draft/v1';
const ROUNDS = 600_000;

function failure(code, cause) {
  return Object.assign(new Error('Private draft ' + code, {cause}), {code});
}

export function available() {
  try {
    return globalThis.isSecureContext !== false && !!globalThis.indexedDB?.open &&
      !!globalThis.IDBKeyRange?.bound && !!globalThis.crypto?.getRandomValues &&
      !!crypto.subtle?.deriveKey && !!crypto.subtle.importKey &&
      !!crypto.subtle.encrypt && !!crypto.subtle.decrypt &&
      !!globalThis.TextEncoder && !!globalThis.TextDecoder;
  } catch { return false; } // Storage access can throw even on a secure origin.
}

function scopeOf(input) {
  if (!available()) throw failure('UNAVAILABLE');
  const {studio,sheet,role,revision} = input ?? {};
  if (![studio,sheet,role].every(s => typeof s === 'string' && s.length) ||
      !Number.isSafeInteger(revision) || revision < 0) throw failure('INVALID');
  return {studio,sheet,role,revision};
}

const owner = row => [row.studio,row.sheet,row.role];
const slot = row => [...owner(row),row.id];
const metadata = ({id,revision,updated,version}) => ({id,revision,updated,version});

function openDatabase() {
  return new Promise((resolve,reject) => {
    const request = indexedDB.open(DB,1);
    request.onupgradeneeded = () => {
      const store = request.result.createObjectStore(STORE,{keyPath:['studio','sheet','role','id']});
      store.createIndex('recent',['studio','sheet','role','updated','id','revision','version']);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    request.onblocked = () => {
      request.onsuccess = () => request.result.close();
      reject(new Error('Database blocked'));
    };
  });
}

// Request success may still be followed by an abort (e.g. quota exceeded).
// Never advance a handle or report a successful save until commit.
async function transaction(mode, start) {
  let db;
  try {
    db = await openDatabase();
    return await new Promise((resolve,reject) => {
      const tx = db.transaction(STORE,mode,{durability:'strict'});
      let result;
      tx.oncomplete = () => resolve(result);
      tx.onabort = () => reject(tx.error);
      start(tx.objectStore(STORE), value => { result = value; });
    });
  } catch (cause) {
    throw failure('STORAGE',cause);
  } finally { db?.close(); }
}

export async function listDrafts(input) {
  const prefix = owner(scopeOf(input));
  return transaction('readonly',(store,done) => {
    // A numeric timestamp sorts below []. The index covers all revisions,
    // without reading any potentially large snapshots into the picker.
    const range = IDBKeyRange.bound(prefix,[...prefix,[]]);
    const request = store.index('recent').openKeyCursor(range,'prev');
    const items = [];
    request.onsuccess = () => {
      const cursor = request.result;
      if (!cursor) return done(items);
      const [,,,updated,id,revision,version] = cursor.key;
      items.push({id,revision,updated,version});
      cursor.continue();
    };
  });
}

function sameBytes(a,b) {
  if (!(b instanceof Uint8Array) || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

// Compare the exact authenticated record, even if another writer kept the
// version number. The read and the conditional write share one transaction.
function replace(previous,next) {
  return transaction('readwrite',(store,done) => {
    const key = slot(previous);
    const request = store.get(key);
    request.onsuccess = () => {
      const row = request.result;
      if (!row || row.version !== previous.version || row.revision !== previous.revision ||
          row.updated !== previous.updated || !sameBytes(previous.salt,row.salt) ||
          !sameBytes(previous.iv,row.iv) || !sameBytes(previous.body,row.body)) return done(false);
      if (next) store.put(next);
      else store.delete(key);
      done(true);
    };
  });
}

const encode = value => new TextEncoder().encode(value);

function random(size) {
  try { return crypto.getRandomValues(new Uint8Array(size)); }
  catch { throw failure('UNAVAILABLE'); }
}

function serialize(snapshot) {
  try {
    const text = JSON.stringify(snapshot);
    if (text === undefined) throw new TypeError();
    return encode(text);
  } catch { throw failure('INVALID'); }
}

async function passwordKey(password) {
  if (typeof password !== 'string' || !password.trim()) throw failure('INVALID');
  const bytes = encode(password);
  try { return await crypto.subtle.importKey('raw',bytes,'PBKDF2',false,['deriveKey']); }
  catch { throw failure('UNAVAILABLE'); }
  finally { bytes.fill(0); }
}

function derive(base,salt) {
  return crypto.subtle.deriveKey(
    {name:'PBKDF2',hash:'SHA-256',salt,iterations:ROUNDS},
    base,{name:'AES-GCM',length:256},false,['encrypt','decrypt']);
}

function parameters(row) {
  const context = [FORMAT,globalThis.location?.origin,...slot(row),row.revision,row.version,row.updated];
  return {name:'AES-GCM',iv:row.iv,additionalData:encode(JSON.stringify(context)),tagLength:128};
}

async function seal(header,key,bytes) {
  try {
    const row = {...header,iv:random(12)};
    row.body = new Uint8Array(await crypto.subtle.encrypt(parameters(row),key,bytes));
    return row;
  } catch { throw failure('UNAVAILABLE'); }
}

async function insert(scope,base,bytes) {
  const id = Array.from(random(16),n => n.toString(16).padStart(2,'0')).join('');
  const salt = random(16);
  const key = await derive(base,salt).catch(() => { throw failure('UNAVAILABLE'); });
  const row = await seal({...scope,id,salt,version:1,updated:Date.now()},key,bytes);
  await transaction('readwrite',store => store.add(row));
  return {row,key};
}

function handleFor(scope,base,state) {
  // Serialize calls on this handle only. Independent windows can still race.
  let pending = Promise.resolve();
  function enqueue(action) {
    const result = pending.then(() => {
      if (!base) throw failure('MISSING');
      return action();
    });
    pending = result.catch(() => {});
    return result;
  }
  return Object.freeze({
    get meta() { return metadata(state.row); },
    async save(snapshot) {
      if (state.row.revision !== scope.revision) throw failure('READ_ONLY');
      const bytes = serialize(snapshot);
      return enqueue(async () => {
        const {row,key} = state;
        const updated = Math.max(Date.now(),row.updated + 1);
        const next = await seal({...scope,id:row.id,salt:row.salt,version:row.version + 1,updated},key,bytes);
        const forked = !await replace(row,next);
        // A changed or deleted slot belongs to the other window. Allocate a
        // new slot with its own salt and key before switching this handle.
        state = forked ? await insert(scope,base,bytes) : {row:next,key};
        return {forked};
      });
    },
    remove() {
      return enqueue(async () => {
        if (!await replace(state.row,null)) throw failure('CONFLICT');
        base = null;
        state = {row:metadata(state.row)};
      });
    },
  });
}

export async function createDraft(input,password,snapshot) {
  const scope = scopeOf(input);
  const bytes = serialize(snapshot);
  const base = await passwordKey(password);
  return handleFor(scope,base,await insert(scope,base,bytes));
}

export async function unlockDraft(input,id,password) {
  const scope = scopeOf(input);
  if (typeof id !== 'string' || !id) throw failure('INVALID');
  const row = await transaction('readonly',(store,done) => {
    const request = store.get([...owner(scope),id]);
    request.onsuccess = () => done(request.result);
  });
  if (!row) throw failure('MISSING');
  const base = await passwordKey(password);
  try {
    const key = await derive(base,row.salt);
    const bytes = await crypto.subtle.decrypt(parameters(row),key,row.body);
    const snapshot = JSON.parse(new TextDecoder().decode(bytes));
    return {handle:handleFor(scope,base,{row,key}),snapshot};
  } catch { throw failure('UNLOCK'); }
}
