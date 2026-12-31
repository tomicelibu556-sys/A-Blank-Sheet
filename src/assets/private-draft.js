import { available, listDrafts, createDraft, unlockDraft } from './vault.js';
import { draftFile, saveDraftFile, saveText } from './window-guard.js';

// Only one serialized snapshot in flight. If the artist kept drawing, write
// the newest state next. Report success only when IndexedDB has committed it.
export function autosave(handle, snapshot, show, delay = 350) {
  let dirty = false, writing, timer, deadline, forked = false;
  function unschedule() {
    clearTimeout(timer);
    clearTimeout(deadline);
    deadline = undefined;
  }
  async function drain() {
    try {
      while (dirty) {
        unschedule();
        dirty = false;
        const result = await handle.save(snapshot());
        forked ||= result.forked;
      }
      show('saved',forked);
      return true;
    } catch {
      dirty = true;
      show('error');
      return false;
    } finally { writing = undefined; }
  }
  function flush() {
    unschedule();
    if (writing) return writing;
    if (!dirty) return Promise.resolve(true);
    return writing = Promise.resolve().then(drain);
  }
  function change() {
    dirty = true;
    show('saving');
    clearTimeout(timer);
    timer = setTimeout(flush,delay);
    // Continuous typing should not defer the first save indefinitely.
    deadline ??= setTimeout(flush,2500);
  }
  return { change, flush, pending:()=>dirty || !!writing };
}

const byId = id => document.getElementById(id);
const unavailable = '这个浏览器无法加密保存。请先另存，在普通窗口允许本机网站数据后再试。';
const failure = '加密保存未完成。请留在本页重试，或先另存。';
const messages = {
  UNAVAILABLE:unavailable, UNLOCK:'口令不匹配，或这份草稿无法验证。原稿保留。',
  MISSING:'这份草稿已被移除。请重新打开列表。', STORAGE:'无法读写本机草稿。请检查可用空间和网站数据权限。',
  CONFLICT:'这份草稿在别处更新了。没有移除，请重新打开列表。',
  INVALID:'无法使用这份草稿。', READ_ONLY:'画纸版本不同，只能另存。'
};
const date = value => new Date(value).toLocaleString('zh-CN',{hour12:false});

// The dialog is outside every form. Passwords never enter a POST, storage,
// a URL, a history entry, or a shared window channel.
function panel(role) {
  const dialog = document.createElement('dialog');
  dialog.id = 'private-box';
  dialog.setAttribute('aria-labelledby','draft-title');
  dialog.innerHTML = `<div class="row"><h2 id="draft-title">${role === 'human'?'先生':'小龙'}的私密草稿</h2>
    <button type="button" id="draft-close">关闭</button></div>
    <p>只在这台设备的同一浏览器和画室地址保存。清除网站数据或忘记口令将无法找回。请用自己的长口令，避免无痕窗口。</p>
    <fieldset hidden id="draft-fields">
    <label id="draft-choice">这张画纸<select id="draft-list"></select></label>
    <label>私人口令<input id="draft-key" type="password" autocomplete="new-password" maxlength="256" placeholder="至少 8 个字符"></label>
    <label id="draft-repeat-label">再输入一次<input id="draft-repeat" type="password" maxlength="256" autocomplete="new-password"></label>
    <div class="row"><button type="button" id="draft-accept" class="primary"></button>
    <button type="button" id="draft-delete" class="warn">移除</button></div></fieldset>
    <div id="draft-saving" hidden><div class="row">
    <button type="button" id="draft-save">立即保存</button><button type="button" class="primary" id="draft-leave">保存并回画册</button></div></div>
    <p id="draft-info"></p><output id="draft-message" aria-live="polite"></output>`;
  document.querySelector('main').append(dialog);
  return dialog;
}

export function bindPrivateDraft({sheet, role, revision, snapshot, resume, hasWork, locked, session, retire}) {
  const button = byId('private-draft');
  const scope = {studio:button.dataset.studio, sheet, role, revision:Number(revision)};
  const archive = !snapshot;
  // Only pages parked in this tab share a ticket. It has no drawing data
  // and cannot open a draft. Sealing the tab invalidates all older pages
  // for this same paper, artist and version, even after a second navigation.
  const ticketKey = ['abs:parked',scope.studio,sheet,role,revision].join(':');
  let ticket, parked = false, parkedAt;
  const dialog = panel(role), list = byId('draft-list'), key = byId('draft-key'), again = byId('draft-repeat');
  const fields = byId('draft-fields'), accept = byId('draft-accept'), remove = byId('draft-delete');
  const message = byId('draft-message'), info = byId('draft-info');
  let saver, handle, busy = false, records = [], run = 0;
  function say(text, alert = false) {
    message.classList.toggle('warn',alert);
    message.textContent = text;
  }
  function show(state,forked) {
    button.dataset.state = state;
    button.textContent = state === 'error' ? '草稿未保存' : state === 'saving' ? '加密保存中…'
      : forked ? '已另存一份' : '已加密保存';
    if (state === 'error') return say(failure,true);
    if (state === 'saving') return say('正在保存…');
    say((forked ? '另一窗口改动了原稿。本页自动另存了一份。' : '') + '已保存 · ' + date(handle.meta.updated));
    button.title = message.textContent;
  }
  const change = () => saver?.change();
  const flush = () => saver?.flush() ?? Promise.resolve(true);
  // Running out of browser space must not prevent an explicit handoff.
  // Suppress the exit warning only for that particular navigation.
  let leaving = false;
  async function canSubmit() {
    return await flush() || confirm('本机加密稿只保存到上一次成功时。仍要执行这次交棒或结画吗？');
  }
  function submitting() {
    leaving = true;
    setTimeout(()=>{ leaving = false; },1000);
  }
  async function activate(next) {
    handle = next;
    saver = autosave(next,snapshot,show);
    // The old tab copy is retired only after a successful create or restore.
    session.clear();
    try { sessionStorage.removeItem(ticketKey); } catch { /* storage disabled */ }
    if (role === 'xiaolong') {
      byId('draft-state').textContent = '本机加密草稿';
      history.replaceState(null,'','/s/'+sheet+'/turn');
    }
    show('saved');
    if (retire) {
      try { await retire(); }
      catch { alert('已在本机加密保存，但未能关闭此前的试画链接。请暂勿共用此浏览器，原试画最长保留 30 分钟。'); }
    }
    dialog.close();
    if (session.load()) alert('浏览器未能移除原有页签暂存。请关闭此页签后再共用设备。');
  }
  function clearPasswords() { key.value = again.value = ''; }
  const selected = () => records.find(row => row.id === list.value);
  function choice() {
    clearPasswords();
    const row = selected();
    byId('draft-repeat-label').hidden = !!row;
    remove.hidden = !row;
    accept.textContent = !row ? '开启加密自动保存' :
      archive || row.revision !== scope.revision ? '解锁并另存' : '解锁续画';
    info.textContent = row && row.revision !== scope.revision
      ? '纸面已更新。为保护笔号与位置，旧稿只能另存为明文文件或移除。'
      : archive ? '另存的文件是明文，请妥善保管。' :
      '开启后本页自动保存。回画册再交给对方使用。交棒后仍保留加密稿，可在便签里管理。';
    say('');
  }
  function clear() { run++; clearPasswords(); }
  dialog.onclose = clear;
  dialog.oncancel = e => { if (busy) e.preventDefault(); };
  byId('draft-close').onclick = () => dialog.close();
  list.onchange = choice;
  async function withLock(fn) {
    if (busy) return;
    busy = fields.disabled = byId('draft-close').disabled = byId('draft-save').disabled = byId('draft-leave').disabled = true;
    try { await fn(); }
    catch (e) { say(messages[e.code] ?? '操作未完成。请保留当前页面，重试或另存。',true); }
    finally {
      busy = fields.disabled = byId('draft-close').disabled = byId('draft-save').disabled = byId('draft-leave').disabled = false;
    }
  }
  async function load() {
    const n = ++run;
    fields.hidden = true;
    info.textContent = '';
    if (!available()) return say(unavailable,true);
    say('正在查看本机草稿…');
    try {
      const all = await listDrafts(scope);
      if (run !== n || !dialog.open) return;
      records = all;
      list.replaceChildren();
      for (const row of all) list.add(new Option((row.revision === scope.revision ? '本版' : '旧版 '+row.revision)
        +' · '+date(row.updated)+' · '+row.id.slice(0,4), row.id));
      if (!archive) list.add(new Option('为当前画面新存一份',''));
      if (!list.length) return say('这台浏览器还没有保存这张纸的草稿。');
      list.value = all.find(row=>row.revision===scope.revision)?.id ?? (archive ? all[0].id : '');
      byId('draft-choice').hidden = !all.length;
      fields.hidden = false;
      choice();
      if (!busy) key.focus();
    } catch (error) { say(messages[error.code] ?? unavailable,true); }
  }
  button.hidden = false;
  button.onclick = () => {
    if (busy || locked?.()) return;
    dialog.showModal();
    if (!saver) return load();
    fields.hidden = true;
    byId('draft-saving').hidden = false;
    info.textContent = '当前页已解锁。保存并回画册后，重新进入需要口令。交棒后保留加密稿，可从便签管理。';
    flush();
  };
  function act(deleting) {
    if (busy || locked?.()) return;
    const row = selected(), password = key.value;
    if (!row && (password.trim().length < 8 || password !== again.value))
      return say('请输入至少 8 个字符，两次口令要相同。',true);
    if (!password) return say('请输入这份草稿的口令。',true);
    clearPasswords();
    withLock(async () => {
      say(row ? '正在解锁…' : '正在加密保存…');
      if (!row) return activate(await createDraft(scope,password,snapshot()));
      const unlocked = await unlockDraft(scope,row.id,password);
      if (deleting) {
        const current = unlocked.handle.meta;
        if (current.version !== row.version || current.updated !== row.updated || current.revision !== row.revision)
          return say(messages.CONFLICT,true);
        if (confirm('移除这份本机加密稿？不会改变画纸。此操作无法撤销。')) {
          await unlocked.handle.remove();
          return load();
        }
      } else if (archive || unlocked.handle.meta.revision !== scope.revision) {
        if (confirm('下载到本机的是明文文件，请妥善保管。继续吗？')) {
          const data = unlocked.snapshot;
          if (role === 'xiaolong') saveText(data.text,data.batch);
          else saveDraftFile(draftFile(sheet,role,unlocked.handle.meta.revision,data));
          return say('已请求另存。原稿仍已加密。');
        }
      } else if (!hasWork() || confirm('续画会替换本页签未保存的内容。若想保留，请取消并先新存一份。确定替换？')) {
        if (!resume(unlocked.snapshot)) return say('无法还原，已保留加密稿。可以从便签另存。',true);
        return activate(unlocked.handle);
      }
      say('已取消。');
    });
  }
  accept.onclick = () => act(false);
  remove.onclick = () => act(true);
  fields.onkeydown = e => {
    if (e.key==='Enter' && !e.isComposing && e.target.matches('input')) {
      e.preventDefault();
      if (e.target===key && !selected()) again.focus();
      else act(false);
    }
  };
  // An explicit save also checks that a sibling hasn't changed or removed
  // the last saved copy while this page was idle.
  byId('draft-save').onclick = () => withLock(async () => { change(); await flush(); });
  byId('draft-leave').onclick = () => withLock(async () => {
    change();
    if (await flush()) location.replace('/');
  });
  window.addEventListener('pagehide',clear);
  window.addEventListener('pageshow',e=>{
    if (!e.persisted) return;
    clearPasswords();
    if (archive && dialog.open) load();
  });
  if (archive) { button.click(); return; }
  if (available()) listDrafts(scope).then(all=>{
    if (!saver && all.some(r=>r.revision===scope.revision)) button.textContent = '私密草稿 · 可续画';
  }).catch(()=>{});
  for (const name of ['input','change','click']) document.addEventListener(name,e=>{
    if (saver && e.target.closest('#layer-list,#brush-panel,.palette,[name=width],[name=opacity],#grid,#eraser,[data-mode]')) change();
  },true);
  window.addEventListener('beforeunload', e=>{
    if (!leaving && (saver?.pending() || busy && !saver)) {
      flush();
      e.preventDefault();
      e.returnValue = true;
    }
  });
  document.addEventListener('visibilitychange',()=>{ if (document.hidden) flush(); });
  window.addEventListener('pagehide',e=>{
    if (saver) flush();
    if (parked || !(saver || e.persisted)) return;
    document.documentElement.hidden = true;
    parked = true;
    parkedAt = Date.now();
    if (!saver) {
      try {
        const id = sessionStorage.getItem(ticketKey) ?? crypto.randomUUID();
        sessionStorage.setItem(ticketKey,id);
        ticket = id;
      } catch { ticket = undefined; }
    }
  });
  window.addEventListener('pageshow',async e=>{
    if (!parked || !e.persisted) return;
    let reopen = !!saver;
    if (!reopen) {
      try {
        reopen = ticket ? sessionStorage.getItem(ticketKey) !== ticket :
          (await listDrafts(scope)).some(d=>d.revision===scope.revision && d.updated>=parkedAt);
      } catch { reopen = !!ticket; }
    }
    // Do not allow an old page to persist its plaintext while navigating away.
    if (reopen) return location.replace('/s/'+sheet+(role==='human'?'/draw':'/turn'));
    parked = false;
    document.documentElement.hidden = false;
  });
  return {active:()=>!!saver, parked:()=>parked, change, flush, canSubmit, submitting, pending:()=>!!saver?.pending()};
}

const archive = typeof document !== 'undefined' && document.getElementById?.('draft-archive');
if (archive) {
  const {paper:sheet,role,version:revision} = archive.dataset;
  bindPrivateDraft({sheet,role,revision});
}
