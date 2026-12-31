import { isSheetId, isOperationId } from '../protocol.mjs';
import { acknowledgeDraft, earlierVersions, tabDraft } from './drafts.js';

// Only advertise a version already served by the studio. No artist, session,
// draft or operation identifiers, tool settings, or artwork cross this channel.
function channel() {
  try { return new window.BroadcastChannel('a-blank-sheet:revision:v1'); }
  catch { return null; } // Server revision checks also work across profiles.
}
function send(bus, sheetId, revision) {
  try { bus?.postMessage({ sheetId, revision }); }
  catch { /* Optional notifications must never interrupt a successful handoff. */ }
}
const version = n => Number.isSafeInteger(n) && n >= 0;

export function announceRevision(sheetId, revision) {
  revision = Number(revision);
  if (!isSheetId(sheetId) || !version(revision)) return;
  const bus = channel();
  send(bus,sheetId,revision);
  bus?.close();
}

export function watchRevision(sheetId, revision, onStale) {
  revision = Number(revision);
  if (!isSheetId(sheetId) || !version(revision)) return;
  let bus;
  function connect() {
    if (bus || !(bus = channel())) return;
    bus.onmessage = ({data}) => {
      if (data?.sheetId !== sheetId || !version(data.revision)) return;
      if (data.revision > revision) onStale();
      // A restored or slow-loading peer may have missed our initial message.
      if (data.revision < revision) send(bus,sheetId,revision);
    };
    send(bus,sheetId,revision);
  }
  connect();
  window.addEventListener('pagehide', () => { bus?.close(); bus = null; });
  window.addEventListener('pageshow', e => { if (e.persisted) connect(); });
}

export function draftFile(sheetId, author, revision, data) {
  const meta = { sheetId, author, revision:Number(revision) };
  if (author === 'human') {
    const { steps, redo, brushState } = data;
    return { ...meta, strokes:steps.flat(), stepSizes:steps.map(group => group.length), redo, brushState };
  }
  const { text, batch, style, brush, previous } = data;
  return { ...meta, text, batch, style, brush, previous };
}

function download(blob, name) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = 'A-Blank-Sheet-' + name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 30000);
}

export function saveDraftFile(file) {
  download(new Blob([JSON.stringify(file)], {type:'application/json'}), file.author + '-v' + file.revision + '.json');
}

export function saveText(text, batch = '') {
  const raw = text + (text && batch ? '\n\n' : '') + batch;
  download(new Blob([raw],{type:'text/plain;charset=utf-8'}), 'draft.txt');
}

function button(parent, label, action) {
  const el = document.createElement('button');
  el.type = 'button';
  el.textContent = label;
  el.onclick = action;
  parent.append(el);
}

function offerOldDrafts(sheetId, author, revision) {
  const versions = earlierVersions(sheetId, author, revision);
  if (!versions.length) return;
  const details = document.createElement('details');
  details.className = 'old-drafts';
  const summary = document.createElement('summary');
  summary.textContent = '本页签里有旧版草稿 · 未合入当前画纸';
  details.append(summary);
  for (const n of versions) {
    const draft = tabDraft(sheetId,author,n);
    const row = document.createElement('div');
    row.className = 'tools';
    row.textContent = '版本 ' + n;
    if (author === 'xiaolong') button(row, '另存指令及追加', () => {
      const data = draft.load();
      if (data) saveText(data.text,data.batch);
    });
    button(row, '另存本轮 JSON', () => {
      const data = draft.load();
      if (data) saveDraftFile(draftFile(sheetId,author,n,data));
    });
    button(row, '移除这份旧稿', () => {
      if (!confirm('移除本页签中版本 ' + n + ' 的私密草稿？此操作无法撤销。')) return;
      draft.clear();
      row.remove();
      if (!details.querySelector('.tools')) details.remove();
    });
    details.append(row);
  }
  document.querySelector('main .bar').after(details);
}

export function guardWindow({ sheetId, revision, author, snapshot, onStale }) {
  const human = author === 'human';
  let stale = false;
  function conflict() {
    if (stale) return;
    stale = true;
    const banner = document.createElement('aside');
    banner.id = 'window-guard';
    banner.className = 'tools';
    banner.setAttribute('role','alert');
    banner.textContent = '这张纸已在别处更新。本页保留旧稿，可继续试画，但不能交棒。';
    function link(route, label) {
      const el = document.createElement('a');
      el.textContent = label;
      el.href = '/s/' + sheetId + '/' + route;
      el.target = '_blank';
      el.rel = 'noopener noreferrer';
      banner.append(el);
    }
    link('last', '回看最近交棒 ↗');
    link(human ? 'draw' : 'turn', '查看当前画纸 ↗');
    button(banner, human ? '另存旧稿 PNG' : '另存指令及追加', () =>
      document.getElementById(human ? 'draw-export' : 'save-text').click());
    button(banner, '另存本轮 JSON', () => saveDraftFile(draftFile(sheetId, author, revision, snapshot())));
    const player = document.getElementById('play-last');
    if (player) player.disabled = true; // Its embedded URL is pinned to the old revision.
    document.getElementById('last-dialog')?.close();
    document.querySelector('main .bar').after(banner);
    for (const a of document.querySelectorAll('#expand, #turn-finish, #draw-finish')) {
      a.removeAttribute('href');
      a.setAttribute('aria-disabled','true');
    }
    onStale();
  }
  offerOldDrafts(sheetId,author,revision);
  watchRevision(sheetId, revision, conflict);
  return {stale:()=>stale, conflict};
}

if (typeof document !== 'undefined') {
  const paper = document.querySelector?.('[data-sheet-id][data-studio-revision]');
  if (paper) {
    const {sheetId, studioRevision} = paper.dataset;
    const receipt = location.hash.match(/^#committed=(.+)$/)?.[1];
    if (isOperationId(receipt) || location.search === '?receipt=1') {
      if (isOperationId(receipt)) acknowledgeDraft(sheetId, +studioRevision, receipt);
      const here = new URL(location.href);
      here.hash = '';
      here.searchParams.delete('receipt');
      history.replaceState(history.state, '', here);
    }
    if (!document.querySelector('#draw-canvas,#turn-editor')) announceRevision(sheetId, studioRevision);
  }
  const conflict = document.getElementById('turn-conflict');
  if (conflict) {
    const {sheetId, expectedRevision} = conflict.dataset;
    const original = tabDraft(sheetId, 'xiaolong', expectedRevision).load();
    const actions = document.getElementById('conflict-export');
    const text = document.getElementById('conflict-dsl').value;
    button(actions, '另存本次指令', () => saveText(text));
    if (original) button(actions, original.text === text ? '另存本轮 JSON' : '另存最近暂存的 JSON', () =>
      saveDraftFile(draftFile(sheetId,'xiaolong',expectedRevision,original)));
  }
}
