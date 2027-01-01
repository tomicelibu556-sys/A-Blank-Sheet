import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { once } from 'node:events';
import { readFileSync, existsSync, mkdirSync } from 'node:fs';
import { DatabaseSync, backup } from 'node:sqlite';
import { createServer as createHttpServer } from 'node:http';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CANVAS, DEFAULT_STYLES, GUIDES, ZOOMS, LIMITS, isStyle, isSize, isDraftId, isSheetId, isOperationId } from './protocol.mjs';
import { parseTurnDsl } from './dsl.mjs';
import { renderCanvasSvg, renderGuideSvg } from './svg.mjs';
import { appendTurn } from './assets/scene.js';
import { makeTurnFrames } from './assets/turn-frames.js';
import { DB_VERSION, openStore, StoreError } from './store.mjs';
import * as html from './html.mjs';

const assets = new Map(['draw', 'animate', 'scene', 'controls', 'paint', 'editor', 'inspector', 'handles', 'drafts',
  'turn-player', 'turn-frames', 'hold', 'turn-tools', 'window-guard', 'vault', 'private-draft',
  'movie', 'moments', 'symmetry', 'reference'].map(name => [
  `/assets/${name}.js`, readFileSync(new URL(`./assets/${name}.js`, import.meta.url)),
]));
for (const name of ['dsl', 'protocol']) {
  assets.set('/' + name + '.mjs', readFileSync(new URL('./' + name + '.mjs', import.meta.url)));
}
const manual = readFileSync(new URL('../docs/commands.md', import.meta.url), 'utf8');
const example = readFileSync(new URL('../docs/sunset.txt', import.meta.url), 'utf8');
const boat = readFileSync(new URL('../docs/look.txt', import.meta.url), 'utf8');
const light = readFileSync(new URL('../docs/moonlight.txt', import.meta.url), 'utf8');
// The form still works without JS. Only these exact local controls may run on
// private forms. Imported modules are local assets. No network API or inline code.
const integrity = 'sha256-' + createHash('sha256').update(assets.get('/assets/controls.js')).digest('base64');
const policy = "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; ";
const headers = {
  'Referrer-Policy': 'same-origin',
  'X-Content-Type-Options': 'nosniff',
  'Cache-Control': 'no-store',
  'Cross-Origin-Resource-Policy': 'same-origin',
};
function send(res, status, body, type = 'text/html', active = false) {
  // Keep the private form's entry point pinned. Allow its fixed module graph
  // only on this exact listener, with no fetch/XHR or inline scripts.
  const assetURL = path => 'http://127.0.0.1:'+res.socket.localPort+path;
  const imports = active === 'controls' ? [...assets.keys()]
    .filter(path=>!['controls','draw','animate','turn-player','turn-frames','movie','moments'].some(name=>path==='/assets/'+name+'.js'))
    .map(assetURL).join(' ') : '';
  const framing = ['embedded','check'].includes(active) ? "frame-ancestors 'self'; " : "frame-ancestors 'none'; ";
  const frames = active === 'controls' || active === 'draw' ? "frame-src 'self'; " : '';
  res.writeHead(status, {
    ...headers, 'Content-Type': type + '; charset=utf-8',
    'Content-Security-Policy': policy + framing + frames + (active === 'controls' ? `script-src '${integrity}' ${imports}; connect-src 'none'`
      : active === 'check' ? "script-src 'none'; connect-src 'none'"
      : active === 'archive' ? `script-src ${['/assets/private-draft.js','/assets/vault.js','/assets/window-guard.js','/assets/drafts.js','/protocol.mjs'].map(assetURL).join(' ')}; connect-src 'none'`
      : active === 'guard' ? `script-src ${['/assets/window-guard.js','/assets/drafts.js','/protocol.mjs','/assets/moments.js'].map(assetURL).join(' ')}; connect-src 'none'`
      : active ? "script-src 'self'; connect-src 'self'" : "script-src 'none'"),
    ...res.getHeaders(),
  });
  res.end(body);
}
const page = (res, body, active = false) => send(res, 200, body, 'text/html', active);
const svg = (res, body) => send(res, 200, body, 'image/svg+xml');
const json = (res, status, obj) => send(res, status, JSON.stringify(obj), 'application/json');
function redirect(res, target) {
  res.setHeader('Location', target);
  send(res, 303, '');
}
function fail(statusCode = 400, code = 'BAD_REQUEST', message = '请求参数无效。') {
  throw new StoreError(statusCode, code, message);
}
const forbidden = () => fail(403, 'FORBIDDEN', '请从本机画册进入。');
const missing = () => fail(404, 'NOT_FOUND', '页面或试画不存在。');
const stale = () => fail(409, 'STALE_REVISION', '画纸已更新，请重新打开。');
const staleDraft = () => fail(409, 'STALE_DRAFT', '试画已失效，请重新试画后确认。');
const expired = () => fail(403, 'CSRF_EXPIRED', '页面已过期，请刷新。');
const randomId = () => randomBytes(16).toString('hex');
const eq = (a, b) => typeof a === 'string' && /^[0-9a-f]{64}$/.test(a) && timingSafeEqual(Buffer.from(a), Buffer.from(b));

function header(req, key) {
  const values = req.headersDistinct[key];
  if (values?.length > 1) forbidden();
  return values?.[0];
}

export function allowGet(req) {
  const site = header(req, 'sec-fetch-site'), mode = header(req, 'sec-fetch-mode'), dest = header(req, 'sec-fetch-dest');
  if (req.url === '/health' && !site && !mode && !dest) return true;
  const doc = mode === 'navigate' && dest === 'document';
  if (site === 'same-origin') {
    if (mode === 'navigate' && dest === 'iframe')
      return /^\/s\/[\da-f-]{36}\/last\?embedded=1&rev=\d+$/.test(req.url);
    return doc || (['cors', 'same-origin', 'no-cors'].includes(mode) && ['image', 'script', 'empty'].includes(dest));
  }
  return doc && (site === 'none' || (req.url === '/' && ['same-site', 'cross-site'].includes(site)));
}

function parameters(source) {
  const out = Object.create(null);
  for (const pair of source.replaceAll('+', ' ').split('&')) {
    if (!pair) continue;
    const split = pair.indexOf('=');
    const key = decodeURIComponent(split < 0 ? pair : pair.slice(0, split));
    if (Object.hasOwn(out, key)) fail();
    out[key] = split < 0 ? '' : decodeURIComponent(pair.slice(split + 1));
  }
  return out;
}

async function readBody(req, origin, api) {
  if (header(req, 'origin') !== origin || header(req, 'sec-fetch-site') !== 'same-origin') forbidden();
  const type = header(req, 'content-type') ?? '';
  const [mime, ...params] = type.toLowerCase().split(/\s*;\s*/);
  if (mime !== (api ? 'application/json' : 'application/x-www-form-urlencoded')
      || params.length > 1 || (params.length && !/^charset\s*=\s*(utf-8|"utf-8")$/.test(params[0])))
    fail(415, 'CONTENT_TYPE', '请求类型无效。');
  const max = api ? LIMITS.HUMAN_BODY_BYTES :
    /\/(view|preview|turn)$/.test(req.url) ? LIMITS.FORM_BODY_BYTES : 131072;
  const limit = () => fail(413, 'TOO_LARGE', '提交内容过大。');
  if (Number(req.headers['content-length']) > max) limit();
  let size = 0;
  const chunks = [];
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > max) limit();
    chunks.push(chunk);
  }
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks));
    const body = api ? JSON.parse(text) : parameters(text);
    if (!body || typeof body !== 'object' || Array.isArray(body)) fail();
    return body;
  } catch {
    fail();
  }
}

function integer(raw) {
  if (typeof raw !== 'string' || !/^(0|[1-9]\d*)$/.test(raw) || !Number.isSafeInteger(Number(raw))) fail();
  return Number(raw);
}

function viewInput(body) {
  const guide = body.set_guide ?? body.guide ?? 'off';
  const zoom = integer(body.set_zoom ?? body.zoom ?? '1');
  const { color = DEFAULT_STYLES.xiaolong.color } = body;
  // The textarea counts each newline once, even when the form sends CRLF.
  const dsl = (body.dsl ?? '').replace(/\r\n?/g, '\n');
  const width = body.width === undefined ? 3 : Number(body.width);
  const opacity = body.opacity === undefined ? 1 : Number(body.opacity);
  if (!GUIDES.includes(guide) || !ZOOMS.includes(zoom) || !isStyle({ color, width, opacity })
      || body.opacity?.trim() === '' || dsl.length > LIMITS.DSL_LENGTH) fail();
  const viewport = body.set_zoom ? '' : body.viewport ?? '';
  if (viewport.length > 96 || (viewport && !/^[\d.e+-]+,[\d.e+-]+,[\d.e+-]+$/.test(viewport))) fail();
  return { guide, zoom, viewport, color, width, opacity, dsl };
}
const matches = (a, b) => a && a.color === b.color && a.width === b.width && a.opacity === b.opacity && a.dsl === b.dsl;

function paperSize(body) {
  if (body.size && body.size !== 'custom') {
    const chosen = html.PAPERS.find(p => p.key === body.size);
    if (!chosen) fail();
    return { width: chosen.width, height: chosen.height };
  }
  if (!body.size && body.width === undefined && body.height === undefined) return CANVAS;
  const size = { width: integer(body.width), height: integer(body.height) };
  if (!isSize(size)) fail(400, 'INVALID_SIZE', '请返回画册，宽高分别填 128–4096 的整数，总计最多 1200 万像素。');
  return size;
}

// The artists may still have worked since installation. Snapshot *at first
// start*, using SQLite's online backup API to include all committed WAL pages.
// A failed backup or integrity check must leave migration unstarted.
async function beforeMigration(path) {
  if (path === ':memory:' || !existsSync(path)) return;
  const source = new DatabaseSync(path, {readOnly:true});
  try {
    const version = source.prepare('PRAGMA user_version').get().user_version;
    if (version < 1 || version >= DB_VERSION) return;
    const dir = join(dirname(path),'backups');
    mkdirSync(dir,{recursive:true});
    const name = 'before-v'+DB_VERSION+'-'+new Date().toISOString().replaceAll(':','-')+'-'+randomId()+'.sqlite';
    const dest = join(dir,name);
    await backup(source,dest);
    const copy = new DatabaseSync(dest,{readOnly:true});
    try {
      if (copy.prepare('PRAGMA integrity_check').get().integrity_check!=='ok' ||
          copy.prepare('PRAGMA foreign_key_check').get() ||
          copy.prepare('PRAGMA user_version').get().user_version!==version)
        throw new Error('升级前备份检查失败，已停止升级。');
    } finally { copy.close(); }
  } finally { source.close(); }
}

export function createServer({
  host = '127.0.0.1', port = 4420, filePath, dbPath, dbFilePath,
  draftTtlMs = LIMITS.DRAFT_TTL_MS, now = Date.now,
} = {}) {
  if (host !== '127.0.0.1') throw new Error('仅允许监听 127.0.0.1。');
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new RangeError('端口无效。');
  const database = filePath ?? dbPath ?? dbFilePath ?? fileURLToPath(new URL('../data/studio-v1.sqlite', import.meta.url));
  const drafts = new Map();
  let store, secret, actualPort = port;
  const sign = (...parts) => createHmac('sha256', secret).update(JSON.stringify(parts)).digest('hex');
  const config = (sheet, action) => ({
    sheet, studioId: store.studioId, op_id: randomUUID(), csrf: sign(sheet.id, action, sheet.revision),
  });

  // Cookie possession only selects a draft namespace. Every POST also needs a signed token.
  function session(req, res) {
    const cookie = /(?:^|;\s*)studio=([0-9a-f]{32})(?:;|$)/.exec(req.headers.cookie ?? '');
    if (cookie) return cookie[1];
    const id = randomId();
    res.setHeader('Set-Cookie', `studio=${id}; Path=/; HttpOnly; SameSite=Strict`);
    return id;
  }
  function prune() {
    const time = new Date(now()).getTime();
    for (const [key, value] of drafts) if (value.expires <= time) drafts.delete(key);
    return time;
  }
  function lookup(id, key, owner, onMissing = missing) {
    prune();
    const d = drafts.get(key);
    if (!isDraftId(key) || d?.id !== id || d.owner !== owner) onMissing();
    return d;
  }
  function saveDraft(res, sheet, owner, input, strokes, slot, inline = false, parentKey) {
    const expires = prune() + draftTtlMs;
    // A refreshed ordinary preview can acquire a new slot. When tab storage
    // is unavailable, retain the live ancestors needed to close earlier URLs
    // on opt-in. No plaintext is duplicated and no other slot can read them.
    const parent = !inline && isDraftId(parentKey) && drafts.get(parentKey);
    const ancestors = parent && !parent.inline && parent.id === sheet.id &&
      parent.revision === sheet.revision && parent.owner === owner
      ? [...parent.ancestors,parentKey].filter(key=>drafts.has(key)) : [];
    // Rechecking one tab must not retire a sibling tab's valid preview.
    // The slot only narrows replacement. It never authorizes a read.
    for (const [key, draft] of drafts) {
      if (draft.id === sheet.id && draft.owner === owner && draft.slot === slot) drafts.delete(key);
    }
    // Bound the in-memory cache by estimated weight as well as namespace
    // count. A large manual preview must not multiply across 256 sessions.
    const weight = input.dsl.length * 2 + (strokes ? JSON.stringify(strokes).length * 3 : 0);
    let used = weight;
    for (const draft of drafts.values()) used += draft.weight;
    for (const [key, draft] of drafts) {
      if (drafts.size < LIMITS.MAX_DRAFTS && used <= 64 * 1024 * 1024) break;
      used -= draft.weight;
      drafts.delete(key);
    }
    const key = randomId();
    drafts.set(key, { id: sheet.id, revision: sheet.revision, owner, slot, input, strokes, expires, weight, inline, ancestors });
    // The editor that holds an unlocked browser key must survive a manual
    // check. Give that same-origin POST frame only a short-lived receipt.
    if (inline) return send(res,200,`<!doctype html><meta name="checked" content="${key}">`,'text/html','check');
    redirect(res, `/s/${sheet.id}/d/${key}`);
  }

  function currentFrame(sheet) {
    const frame = store.getFrame(sheet.id);
    if (frame.sheet.revision !== sheet.revision) stale();
    return frame;
  }
  function editor(res, sheet, fields = {}, status = 200) {
    const { strokes } = currentFrame(sheet);
    return send(res, status, html.renderTurn({ ...config(sheet, 'xiaolong'), strokes, integrity, ...fields }),
      'text/html', 'controls');
  }

  function get(req, res, id, route, query) {
    const sheet = store.getSheet(id);
    const finished = sheet.status === 'finished';
    const last = sheet.turn_count ? store.lastTurn(id) : null;
    if (last && last.turn_no !== sheet.turn_count) stale();
    // A link in an old editor must never mint a fresh form for the next
    // artist, including when the two windows cannot exchange broadcasts.
    if (['expand','finish'].includes(route) && query.rev !== undefined && integer(query.rev) !== sheet.revision)
      return send(res, 409, html.renderMoved(sheet), 'text/html', 'guard');
    if (route === 'last' || route === 'before.svg' || route === 'api/last') {
      if (!last && route === 'last') return page(res, html.renderNoTurn(sheet));
      if (!last) fail(404, 'NO_TURN', '还没有交棒的笔迹。');
      if (route !== 'last' || query.embedded || query.rev !== undefined) {
        if (integer(query.rev) !== sheet.revision) stale();
      }
      if (route === 'before.svg') {
        const frame = store.getFrame(id, last.first_seq - 1);
        if (frame.sheet.revision !== sheet.revision) stale();
        return svg(res, renderCanvasSvg(frame));
      }
      if (route === 'api/last')
        return json(res, 200, makeTurnFrames(currentFrame(sheet).strokes, last.first_seq, sheet));
    }
    // Never put the new strokes (even in a hidden template) on the landing
    // page. A refresh or a second tab is not an acknowledgement.
    if (route === 'last' || (last?.pending && ['draw','turn','expand','finish','replay','animate'].includes(route))) {
      const embedded = route === 'last' && query.embedded === '1';
      const token = sign(id, 'reveal', sheet.revision, last.turn_no);
      const notes = last.pending ? [] : store.strokeNotes(id,sheet.revision).filter(n=>n.seq>=last.first_seq);
      return page(res, html.renderTurnPlayer({sheet, last, embedded, token, notes}), embedded ? 'embedded' : true);
    }
    if (last?.pending && ['canvas.svg','frame.svg','api/replay'].includes(route))
      fail(409, 'NOT_REVEALED', '请先从画册接棒。');
    if (route === 'moment' || route === 'moment.svg') {
      const seq = integer(query.stroke), revision = integer(query.rev);
      const info = store.moment(id, seq, revision);
      if (route === 'moment.svg') {
        const frame = store.getFrame(id,seq);
        if (frame.sheet.revision !== revision) stale();
        return svg(res,renderCanvasSvg(frame));
      }
      const author = query.author ?? sheet.current_turn ?? (info.turn.author === 'human' ? 'xiaolong' : 'human');
      if (!['human','xiaolong'].includes(author)) fail();
      const op_id = randomUUID();
      const token = (key,version)=>sign(id,'pin',seq,revision,author,key,version);
      return page(res,html.renderMoment({...info,author,op_id,token,note_id:randomUUID(),
        forkToken:finished ? sign(id,'fork',seq,revision,op_id) : null,notes:store.strokeNotes(id,revision,seq)}));
    }
    if (route === 'drafts') {
      if (!['human','xiaolong'].includes(query.author)) fail();
      return page(res, html.renderDrafts({ sheet, author:query.author, studioId:store.studioId }), 'archive');
    }
    if (route === 'notes') {
      const author = query.author ?? sheet.current_turn ?? 'human';
      if (!['human','xiaolong'].includes(author)) fail();
      const note_id = randomUUID();
      const token = (key, rev) => sign(id, 'notes', author, key, rev);
      return page(res, html.renderNotes({ sheet, author, note_id, token, notes: store.notes(id) }));
    }
    if (route === 'canvas.svg') {
      const rev = integer(query.rev);
      if (rev !== sheet.revision) stale();
      const frame = store.getFrame(id);
      if (frame.sheet.revision !== rev) stale();
      return svg(res, renderCanvasSvg(frame));
    }
    if (route === 'guide.svg') {
      if (!['100', '50'].includes(query.step)) fail();
      return svg(res, renderGuideSvg({ step: Number(query.step), sheet }));
    }
    if (['replay', 'frame.svg', 'animate', 'api/replay'].includes(route)) {
      if (!finished) fail(409, 'NOT_FINISHED', '结画后才能回放。');
      if (route === 'api/replay') return json(res, 200, store.getReplay(id));
      const stroke = query.stroke === undefined && route !== 'frame.svg'
        ? (route === 'animate' ? 0 : sheet.stroke_count) : integer(query.stroke);
      if (stroke > sheet.stroke_count) fail();
      if (route === 'frame.svg') return svg(res, renderCanvasSvg(store.getFrame(id, stroke)));
      const notes = store.strokeNotes(id,sheet.revision);
      if (route === 'animate') return page(res, html.renderAnimate({ sheet, stroke, notes }), true);
      const receipt = query.receipt === '1';
      return page(res, html.renderReplay({ ...store.getReplay(id), stroke, receipt, notes }), 'guard');
    }
    if (route === 'draw' || route === 'turn') {
      const author = route === 'draw' ? 'human' : 'xiaolong';
      if (author !== sheet.current_turn) return page(res, html.renderWaiting({ sheet, author }));
      if (route === 'draw') return page(res, html.renderDraw({
        ...config(sheet, 'human'), finish: config(sheet, 'finish'), strokes: currentFrame(sheet).strokes,
      }), 'draw');
      session(req, res);
      return editor(res, sheet);
    }
    if (route === 'expand') {
      if (finished) fail(409, 'FINISHED', '这幅画已完成。');
      return page(res, html.renderExpand(config(sheet, 'expand')));
    }
    if (route === 'finish') {
      if (finished) fail(409, 'FINISHED', '这幅画已完成。');
      return page(res, html.renderFinishConfirm(config(sheet, 'finish')));
    }
    const draft = /^d\/([0-9a-f]{32})(\.svg)?$/.exec(route);
    if (!draft) missing();
    res.setHeader('Referrer-Policy', 'origin');
    const d = lookup(id, draft[1], session(req, res));
    if (d.retired || (d.inline && (!draft[2] || header(req,'sec-fetch-dest')!=='image'))) missing();
    if (d.revision !== sheet.revision) stale();
    if (draft[2]) {
      if (!d.strokes) missing();
      const previous = currentFrame(sheet).strokes;
      return svg(res, renderCanvasSvg({ sheet, strokes: appendTurn(previous, d.strokes, 'xiaolong') }));
    }
    return editor(res, sheet, { ...d.input, slot:d.slot, draft_id: draft[1], preview: !!d.strokes,
      pending: appendTurn([], d.strokes ?? [], 'xiaolong') });
  }

  function post(req, res, id, route, body) {
    if (route === 'fork') {
      const seq = integer(body.stroke), revision = integer(body.revision);
      const { op_id, title } = body;
      if (!eq(body.fork_token,sign(id,'fork',seq,revision,op_id))) expired();
      const created = store.forkSheet({sheet_id:id,seq,revision,title,op_id,now:now()});
      const next = store.getSheet(created.id);
      const dest = next.status === 'finished' ? 'replay' : next.current_turn === 'human' ? 'draw' : 'turn';
      return redirect(res,`/s/${next.id}/${dest}`);
    }
    if (route === 'pin') {
      const seq = integer(body.stroke), revision = integer(body.revision), version = integer(body.version);
      const { author, note_id } = body;
      if (!eq(body.pin_token,sign(id,'pin',seq,revision,author,note_id,version))) expired();
      store.saveNote({sheet_id:id,seq,revision,author,note_id,version,text:body.text?.replace(/\r\n?/g,'\n'),now:now()});
      return redirect(res,`/s/${id}/moment?stroke=${seq}&rev=${revision}&author=${author}#messages`);
    }
    if (route === 'reveal') {
      const revision = integer(body.reveal_revision), turn_no = integer(body.reveal_turn);
      if (!eq(body.reveal_token, sign(id, 'reveal', revision, turn_no))) expired();
      const sheet = store.reveal({sheet_id:id, revision, turn_no});
      return redirect(res, `/s/${id}/${sheet.status === 'finished' ? 'replay' : sheet.current_turn === 'human' ? 'draw' : 'turn'}`);
    }
    if (route === 'cover') {
      const version = integer(body.cover_version);
      if (!['0','1'].includes(body.hidden)) fail();
      if (!eq(body.cover_token, sign(id, 'cover', version, body.hidden))) expired();
      store.setCover({ sheet_id: id, version, hidden: body.hidden === '1' });
      return redirect(res, '/');
    }
    if (route === 'notes') {
      const version = integer(body.version);
      const { author, note_id } = body;
      if (!eq(body.note_token, sign(id, 'notes', author, note_id, version))) expired();
      store.saveNote({ sheet_id: id, author, note_id, version, text: body.text?.replace(/\r\n?/g, '\n'), now: now() });
      return redirect(res, `/s/${id}/notes?author=${author}`);
    }
    const human = route === 'api/human-turn';
    const separate = route === 'finish' || route === 'expand';
    const author = human ? 'human' : separate ? body.author : 'xiaolong';
    const revision = human ? body.expected_revision : integer(body.expected_revision);
    if (!Number.isSafeInteger(revision) || revision < 0 || !isOperationId(body.op_id)) fail();
    const token = sign(id, separate ? route : author, revision);
    if (!eq(body.csrf, token)) {
      // Refresh only on an authenticated-origin JSON request with a stale, well-formed token.
      if (human && typeof body.csrf === 'string' && /^[0-9a-f]{64}$/.test(body.csrf))
        return json(res, 403, { code: 'CSRF_EXPIRED', csrf: token });
      expired();
    }
    if (route === 'retire-preview') {
      // An ordinary check used a navigable URL. Once protected, revoke its
      // HTML and image without touching any sibling slot or invalidating an
      // already open editor's ability to submit its exact checked content.
      const checks = new Set(body.checks?.split(','));
      if (header(req,'sec-fetch-dest') !== 'iframe' || !checks.size || checks.size > LIMITS.MAX_DRAFTS*2+1 ||
          [...checks].some(key=>!isDraftId(key) && !isOperationId(key))) fail();
      const owner = session(req,res);
      for (const [key,d] of drafts) {
        if (d.id === id && d.revision === revision && d.owner === owner &&
            !d.inline && (checks.has(key) || checks.has(d.slot))) {
          d.retired = true;
          for (const prior of d.ancestors) if (drafts.has(prior)) drafts.get(prior).retired = true;
        }
      }
      return send(res,200,'<!doctype html><meta name="checked" content="retired">','text/html','check');
    }
    function commit(action, strokes) {
      if (route !== 'finish' && !['commitTurn', 'commitAndFinish'].includes(action)) fail();
      const result = store.applyOperation({ sheet_id: id, op_id: body.op_id, action, author,
        expected_revision: revision, strokes, now: now() });
      const target = result.status === 'finished' ? 'replay' : human ? 'turn' : 'draw';
      const location = `/s/${id}/${target}`;
      if (route === 'finish') return body.reply === 'json' && author === 'human'
        ? json(res, 200, {...result, location}) : redirect(res, location + '?receipt=1');
      if (route === 'turn' && isOperationId(body.clientReceipt))
        return redirect(res, location + (target === 'replay' ? '?receipt=1' : '') + '#committed=' + body.clientReceipt);
      return human ? json(res, 200, { ...result, location }) : redirect(res, location);
    }
    if (human) return commit(body.action, body.strokes);
    if (route === 'finish') return commit('finish', []);
    if (route === 'expand') {
      const size = Object.fromEntries(['left','right','top','bottom'].map(key => [key, integer(body[key] ?? '0')]));
      const expanded = store.expandSheet({ sheet_id: id, author, op_id: body.op_id, expected_revision: revision,
        now: now(), ...size });
      return redirect(res, `/s/${id}/${expanded.current_turn === 'human' ? 'draw' : 'turn'}`);
    }

    res.setHeader('Referrer-Policy', 'origin');
    const sheet = store.getSheet(id);
    const owner = session(req, res);
    if (sheet.revision !== revision && (route !== 'turn' || !body.draft_id)) stale();
    const old = body.draft_id ? lookup(id, body.draft_id, owner, route === 'turn' ? staleDraft : missing) : null;
    if (old && old.revision !== revision) stale();
    const input = viewInput(body);
    const slot = isOperationId(body.clientPreview) ? body.clientPreview : old?.slot;
    const unchanged = matches(old?.input, input);
    if (old && !unchanged) drafts.delete(body.draft_id);
    if (route === 'turn' && unchanged && old.strokes) return commit(body.action, old.strokes);
    if (sheet.revision !== revision || sheet.current_turn !== 'xiaolong') stale();
    if (route === 'view') return saveDraft(res, sheet, owner, input, unchanged ? old.strokes : null, slot);
    const parsed = parseTurnDsl(input.dsl, input, sheet);
    if (!parsed.ok || route === 'turn') {
      const e = parsed.error;
      const error = e ? `第 ${e.stroke_no} 笔，第 ${e.line} 行 · ${e.message}` : '内容已变更，请重新试画后确认。';
      return editor(res, sheet, { ...input, slot, error }, 422);
    }
    try {
      store.validateEdits(id, 'xiaolong', parsed.strokes);
    } catch (e) {
      if (e instanceof StoreError && e.statusCode === 422) {
        const line = parsed.locations?.[e.stroke_no - 1];
        const error = line ? e.message.replace(' 笔 ·', ` 笔，第 ${line} 行 ·`) : e.message;
        return editor(res, sheet, { ...input, slot, error }, 422);
      }
      throw e;
    }
    const inline = body.inlineCheck === '1' && header(req,'sec-fetch-dest') === 'iframe'
      && header(req,'sec-fetch-mode') === 'navigate' && isOperationId(slot);
    return saveDraft(res, sheet, owner, input, parsed.strokes, slot, inline, body.clientParent);
  }

  async function handle(req, res) {
    if (header(req, 'host') !== `${host}:${actualPort}`) forbidden();
    if (!store) fail(503,'STARTING','正在备份画册，请稍后再试。');
    const isGet = req.method === 'GET';
    if (!isGet && req.method !== 'POST') fail(405, 'METHOD', '不支持此请求方式。');
    if (isGet && !allowGet(req)) forbidden();
    const [path, search = '', extra] = req.url.split('?');
    if (extra !== undefined) fail();
    const api = path.startsWith('/api/');
    const body = isGet ? null : await readBody(req, app.url, api);
    if (isGet) {
      if (path === '/health') return json(res, 200, { status: 'ok', service: 'ABlankSheet', port: actualPort });
      if (path === '/commands') return page(res, html.renderManual(manual, example, boat, light));
      if (path === '/') return page(res, html.renderHome({
        watch: store.watchSettings().map(w => ({...w, token:sign('watch', w.author, w.version, w.enabled ? '0' : '1')})),
        sheets: store.album().map(s => ({ ...s,
          cover_token: sign(s.id, 'cover', s.cover_version, s.hidden ? '0' : '1') })),
        csrf: sign('createSheet'), op_id: randomUUID(),
      }));
      if (assets.has(path)) return send(res, 200, assets.get(path), 'text/javascript');
    } else if (path === '/watch') {
      const {watch_author:author, watch_value:value, watch_token:token} = body;
      const version = integer(body.watch_version);
      if (!['0','1'].includes(value) || !eq(token, sign('watch', author, version, value))) expired();
      store.setWatch({author, version, enabled:value === '1'});
      return redirect(res, '/');
    } else if (path === '/sheets') {
      if (!eq(body.csrf, sign('createSheet'))) expired();
      if (!isOperationId(body.op_id)) fail();
      const sheet = store.createSheet({ title: body.title, first_turn: body.first_turn, op_id: body.op_id,
        ...paperSize(body), now: now() });
      return redirect(res, `/s/${sheet.id}/${sheet.current_turn === 'human' ? 'draw' : 'turn'}`);
    }

    const match = (api ? /^\/api\/sheets\/([^/]+)\/([^/]+)$/ : /^\/s\/([^/]+)\/(.+)$/).exec(path);
    if (!match || !isSheetId(match[1]) || (!api && match[2].includes('/') && !match[2].startsWith('d/'))) missing();
    const [, id, suffix] = match, route = api ? 'api/' + suffix : suffix;
    if (isGet) return get(req, res, id, route, parameters(search));
    if (!['view', 'preview', 'retire-preview', 'turn', 'finish', 'expand', 'cover', 'notes', 'reveal', 'fork', 'pin', 'api/human-turn'].includes(route)) missing();
    try {
      return post(req, res, id, route, body);
    } catch (error) {
      if (route === 'pin' && error instanceof StoreError && error.statusCode === 409)
        return send(res,409,html.renderPinConflict(body.text));
      if (error instanceof StoreError && route === 'preview' && body.inlineCheck === '1'
          && header(req,'sec-fetch-dest') === 'iframe') {
        const reason = error.statusCode === 409 ? 'stale' : 'failed';
        return send(res,error.statusCode,`<!doctype html><meta name="checked" content="${reason}">`,'text/html','check');
      }
      // Native form submission can race the other window's handoff. Even
      // without a broadcast, return the submitted text to this tab only.
      if (error instanceof StoreError && error.statusCode === 409 && ['view','preview','turn'].includes(route)) {
        const sheet = store.getSheet(id), revision = integer(body.expected_revision);
        if ((revision !== sheet.revision || error.code === 'STALE_DRAFT') && eq(body.csrf, sign(id, 'xiaolong', revision)))
          return send(res, 409, html.renderConflict({sheet, revision, dsl:body.dsl}), 'text/html', 'guard');
      }
      if (error instanceof StoreError && error.statusCode === 409 && ['expand','finish'].includes(route))
        return send(res, 409, html.renderMoved(store.getSheet(id)), 'text/html', 'guard');
      throw error;
    }
  }

  const server = createHttpServer({ requireHostHeader: false }, (req, res) => {
    handle(req, res).catch(error => {
      req.resume();
      if (error instanceof URIError) error = new StoreError(400, 'BAD_REQUEST', '地址格式无效。');
      const { statusCode, code, message } = error instanceof StoreError ? error :
        new StoreError(500, 'INTERNAL', '服务暂时不可用。');
      if (statusCode === 500) console.error(error);
      if (req.url.startsWith('/api/')) json(res, statusCode, { code, message });
      else {
        const id = /^\/s\/([^/]+)\/(?:d\/[0-9a-f]{32}|preview|turn)$/.exec(req.url)?.[1];
        send(res, statusCode, html.renderError({ statusCode, title: code, message,
          recover: isSheetId(id) ? id : undefined }));
      }
    });
  });
  async function start() {
    if (server.listening) return app;
    secret = randomBytes(32);
    try {
      // Never migrate a live studio just because its shortcut was clicked twice.
      server.listen({ host, port });
      await once(server, 'listening');
      actualPort = server.address().port;
      await beforeMigration(database);
      store = openStore({ filePath: database });
    } catch (error) {
      await close();
      throw error;
    }
    return app;
  }
  async function close() {
    if (server.listening) await new Promise(resolve => server.close(resolve));
    store?.close();
    store = null;
    drafts.clear();
  }
  const app = { server, get url() { return `http://${host}:${actualPort}`; },
    get port() { return actualPort; }, start, close };
  return app;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const app = createServer();
  await app.start();
  console.log(`一张白纸已启动，请访问 ${app.url}/`);
  const shutdown = async () => {
    process.off('SIGINT', shutdown);
    process.off('SIGTERM', shutdown);
    await app.close();
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
}
