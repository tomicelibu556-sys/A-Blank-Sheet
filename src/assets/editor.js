import { parseTurnDsl, formatAction, formatStyle } from '../dsl.mjs';
import { isDraftId, isOperationId, LIMITS } from '../protocol.mjs';
import { appendTurn, resolveScene } from './scene.js';
import { paintScene, newPaper } from './paint.js';
import { bindInspector } from './inspector.js';
import { tabDraft } from './drafts.js';
import { bindPrivateDraft } from './private-draft.js';
import { guardWindow, saveText } from './window-guard.js';

const $ = id => document.getElementById(id);
const join = (raw, more) => raw.trim() ? raw.trimEnd() + '\n\n' + more : more;

// Keep offsets for the original, untrimmed editor text. No line is silently
// removed or renumbered when the last instruction is incomplete.
export function indexLines(raw) {
  const lines = raw.split('\n'), offsets = [], blocks = [];
  let offset = 0, block;
  for (const [i,line] of lines.entries()) {
    offsets.push(offset);
    if (line.trim()) {
      if (!block) {
        block = { first:i, start:offset };
        blocks.push(block);
      }
      block.last = i;
      block.end = offset + line.length;
    } else block = null;
    offset += line.length + 1;
  }
  return { lines, offsets, blocks };
}

function atIndex(items, position, get = n => n) {
  let lo = 0, hi = items.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (get(items[mid]) > position) hi = mid;
    else lo = mid + 1;
  }
  return lo - 1;
}

function syntax(line) {
  return line.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')
    .replace(/^(\s*[A-Za-z]+)\b|#[0-9a-f]{6}|-?(?:\d+\.?\d*|\.\d+)/gi, (text, command) => {
      const tag = command ? 'b' : text.startsWith('#') ? 'i' : 'em';
      return '<' + tag + '>' + text + '</' + tag + '>';
    });
}

// Only decorate the visible portion of long drafts. The transparent textarea
// remains the source of truth for native search, undo, IME and accessibility.
function codeView(area, onSelect) {
  const box = $('code-box'), gutter = $('gutter'), syntaxPane = $('syntax'), outline = $('outline');
  const numbers = document.createElement('div'), code = document.createElement('div');
  gutter.append(numbers);
  syntaxPane.append(code);
  let source, index, key, errorLine, page = 0;
  function read() {
    if (source !== area.value) {
      source = area.value;
      index = indexLines(source);
      key = undefined;
    }
    return index;
  }
  const lineHeight = parseFloat(getComputedStyle(area).lineHeight);
  function update(line) {
    errorLine = line;
    const {lines} = read();
    const first = Math.max(0, Math.floor(area.scrollTop / lineHeight)-2);
    const part = lines.slice(first,first + 6 + Math.ceil(area.clientHeight/lineHeight));
    const id = [first, part.length, errorLine].join('/');
    if (key !== id) {
      gutter.style.width = Math.max(4, String(lines.length).length+3) + 'ch';
      numbers.innerHTML = part.map((_,i) => first+i+1 === line ?
        '<span class="bad-line">'+line+'</span>' : first+i+1).join('\n');
      code.innerHTML = part.map(s=>s.length < 8192 ? syntax(s) :
        s.replaceAll('&','&amp;').replaceAll('<','&lt;')).join('\n');
      key = id;
    }
    const dy = first * lineHeight - area.scrollTop;
    numbers.style.transform = 'translateY('+dy+'px)';
    code.style.transform = 'translate(' + -area.scrollLeft + 'px,'+dy+'px)';
    box.classList.add('highlight');
  }
  function position(select = false) {
    const {blocks,offsets} = read();
    const start = area.selectionStart, i = atIndex(blocks,start,b=>b.start);
    const inBlock = i>=0 && start<=blocks[i].end;
    $('position').textContent = '行 ' + (atIndex(offsets,start)+1) + (inBlock?' · 本轮第 '+(i+1)+' 笔':'');
    if (select && inBlock) onSelect(i+1);
  }
  function focus(start, end, highlight) {
    if (box.hidden) toggle();
    area.focus({preventScroll:true});
    area.setSelectionRange(start, end);
    area.scrollTop = Math.max(0,atIndex(read().offsets,start)-2)*lineHeight;
    area.scrollLeft = 0;
    position(highlight);
    update(errorLine);
  }
  function go(no, highlight = true) {
    const block = read().blocks[no-1];
    if (!block) return false;
    focus(block.start,block.end,highlight);
    return true;
  }
  function goLine(line) {
    const {offsets,lines} = read();
    const start = offsets[line-1] ?? 0;
    focus(start, start + (lines[line-1]?.length ?? 0));
  }
  function button(label, click) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = label;
    b.onclick = click;
    return b;
  }
  function list() {
    const {blocks,lines} = read();
    const perPage = 80;
    page = Math.min(page,Math.max(0,Math.ceil(blocks.length/perPage)-1));
    const start = page*perPage;
    outline.replaceChildren();
    if (start) outline.append(button('前一页',()=>{page--; list();}));
    if (!blocks.length) outline.textContent = '还没有指令。点击「全文」继续画。';
    for (let i=start; i<Math.min(blocks.length,start+perPage); i++) {
      const {first,last} = blocks[i];
      const entry = document.createElement('details'), label = document.createElement('summary');
      label.textContent = '第 '+(i+1)+' 笔 · 行 '+(first+1)+'–'+(last+1)+'　'+lines[first].slice(0,55);
      entry.append(label);
      entry.ontoggle = () => {
        if (!entry.open || entry.children.length > 1) return;
        const pre = document.createElement('pre');
        pre.textContent = lines.slice(first,last+1).join('\n');
        entry.append(pre,button('定位并编辑',()=>go(i+1)));
        onSelect(i+1);
      };
      outline.append(entry);
    }
    if (start+perPage<blocks.length) outline.append(button('后一页',()=>{page++; list();}));
    outline.scrollTop = 0;
  }
  function toggle() {
    box.hidden = !box.hidden;
    outline.hidden = !box.hidden;
    $('fold-all').textContent = box.hidden?'全文':'分笔';
    if (box.hidden) list();
    else update(errorLine);
  }
  $('fold-all').onclick = toggle;
  area.addEventListener('scroll',()=>update(errorLine));
  new ResizeObserver(()=>update(errorLine)).observe(area);
  area.addEventListener('click',()=>position(true));
  area.addEventListener('keyup',e=>position(e.key.startsWith('Arrow')));
  area.addEventListener('input',()=>{update(); position();});
  update();
  return { read, update, go, goLine, focus, show:()=>{if(box.hidden) toggle();} };
}

// Edge can spend seconds inserting thousands of newlines one at a time.
// Use the textarea's range operation for a large plain-text paste. Keep one
// reversible bulk replacement in memory because setRangeText bypasses the
// browser's native undo stack. Normal typing and IME input stay native.
function fastPaste(field, budget, warn) {
  let replacement;
  const read = () => ({ text:field.value, start:field.selectionStart, end:field.selectionEnd });
  const changed = () => field.dispatchEvent(new Event('input',{bubbles:true}));
  function insert(e,text) {
    if (!e.cancelable || e.defaultPrevented || e.isComposing || !text || text.length<8192) return;
    e.preventDefault();
    const before = read();
    const raw = text.replace(/\r\n?/g,'\n');
    if (before.text.length - (before.end-before.start) + raw.length > budget)
      return warn('粘贴后会超过整轮文字容量，已保留原文。请分批整理后再试。');
    field.setRangeText(raw,before.start,before.end,'end');
    replacement = { before,after:read(),undone:false };
    changed();
  }
  field.addEventListener('paste',e=>insert(e,e.clipboardData?.getData('text/plain')));
  field.addEventListener('beforeinput',e=>{
    if (['insertText','insertFromPaste'].includes(e.inputType)) insert(e,e.data);
  });
  field.addEventListener('keydown',e=>{
    if (!replacement || !(e.ctrlKey || e.metaKey) || e.altKey || e.isComposing) return;
    const key = e.key.toLowerCase();
    if (!['z','y'].includes(key)) return;
    const redo = key==='y' || e.shiftKey;
    const {before,after,undone} = replacement;
    if (undone!==redo || field.value!==(redo?before:after).text) return;
    e.preventDefault();
    const state = redo?after:before;
    field.value = state.text;
    field.setSelectionRange(state.start,state.end);
    replacement.undone = !redo;
    changed();
  });
}

// Keep the unlocked key in this document. A normal same-origin form POST
// performs the same server validation as the no-script preview. Its transient
// result contains only a receipt, never the password, pending batch or key.
function postInPlace(form, body) {
  return new Promise((resolve,reject)=>{
    const frame = document.createElement('iframe'), post = document.createElement('form');
    frame.name = crypto.randomUUID();
    frame.hidden = post.hidden = true;
    post.target = frame.name;
    // Buttons named "action" shadow HTMLFormElement.action after a check.
    const url = form.getAttribute('action');
    post.action = body.inlineCheck ? url : url.replace(/preview$/,'retire-preview');
    post.method = 'post';
    post.autocomplete = 'off';
    for (const field of ['csrf','expected_revision','op_id']) body[field] = form.elements[field].value;
    for (const [name,value] of Object.entries(body)) {
      const field = document.createElement('input');
      field.type = 'hidden';
      field.name = name;
      field.value = value;
      post.append(field);
    }
    const timer = setTimeout(()=>finish(),30000);
    function finish(key) {
      clearTimeout(timer);
      frame.remove();
      post.remove();
      if (body.inlineCheck ? key === 'stale' || /^[a-f0-9]{32}$/.test(key) : key === 'retired') resolve(key);
      else reject(new Error('试画核对失败。'));
    }
    document.body.append(frame,post);
    frame.onload = () => {
      try {
        const doc = frame.contentDocument;
        if (doc?.URL !== 'about:blank') finish(doc?.querySelector('meta[name=checked]')?.content);
      } catch { finish(); }
    };
    try { post.submit(); } catch { finish(); }
  });
}

export function bindEditor(form, {bindView, bindPalette, counter, readHistory}) {
  const image = $('sheet-image'), viewBox = image.closest('.viewport');
  const size = { width:+viewBox.dataset.w, height:+viewBox.dataset.h };
  const area = form.elements.dsl, batch = $('batch-text'), previous = readHistory();
  const id = form.getAttribute('action').split('/')[2];
  const revision = form.elements.expected_revision.value;
  const draft = tabDraft(id,'xiaolong',revision);
  const style = () => ({ color:form.elements.color.value, width:+form.elements.width.value,
    opacity:+form.elements.opacity.value });
  const original = { text:area.defaultValue, style:style() };
  const old = draft.load(), removed = [];
  // A browser Back can restore the page that *sent* the check, before it
  // learned the resulting URL. Remember our own outgoing slot in that page,
  // plus the checked pages encountered in this tab for this exact revision.
  const checks = new Set();
  function rememberChecks(data) {
    if (Array.isArray(data?.checks)) for (const key of data.checks) {
      if (isDraftId(key) || isOperationId(key)) checks.add(key);
    }
    const key = form.elements.draft_id.value;
    if (isDraftId(key)) checks.add(key);
    while (checks.size > LIMITS.MAX_DRAFTS*2) checks.delete(checks.values().next().value);
  }
  rememberChecks(old);
  if (history.state?.slots) rememberChecks({checks:history.state.slots});
  let lastGood, scene = previous, inspector, timer, batchTimer, valid, fault, dirty = false;
  let vault, restoring = false, checking = false, inlineSlot;
  const verified = () => area.value === original.text &&
    JSON.stringify(style()) === JSON.stringify(original.style);
  const input = () => ({text:area.value,style:style()});
  const restored = old && typeof old.text === 'string' &&
    (!original.text || old.text!==original.text || JSON.stringify(old.style)!==JSON.stringify(original.style));
  function setInput(data) {
    area.value = data.text;
    form.elements.width.value = data.style.width;
    form.elements.opacity.value = data.style.opacity;
    $('alpha').textContent = Math.round(data.style.opacity*100)+'%';
    const radio = [...form.elements.color].find(r=>r.value===data.style.color) ?? $('custom-radio');
    radio.value = data.style.color;
    radio.checked = true;
    $('custom-color').value = $('picker').value = data.style.color;
    form.querySelector('.palette i').style.background = data.style.color;
    if (data.viewport) form.elements.viewport.value = data.viewport;
  }
  if (restored) setInput(old);
  batch.value = old?.batch ?? '';
  $('batch').hidden = !batch.value;
  const saved = $('draft-state');
  let receipt, acknowledged = false, savedLocally = false;
  function snapshot() {
    // Pagehide can follow visibilitychange before debounce fires. Compare the
    // actual draft, so a second save cannot discard the last valid preview.
    const data = input();
    const keepPrevious = lastGood && (lastGood.text !== data.text ||
      JSON.stringify(lastGood.style) !== JSON.stringify(data.style));
    return {...data, batch:batch.value, viewport:form.elements.viewport.value,
      brush:inspector?.snapshot(), previous:keepPrevious ? lastGood : undefined,
      receipt:receipt && verified() && !batch.value.trim() ? receipt : undefined};
  }
  function persist() {
    if (acknowledged || vault?.parked()) return;
    dirty = false;
    if (restoring || vault?.active()) {
      saved.textContent = '本机加密草稿';
      return;
    }
    if (!area.value && !batch.value && !original.text) {
      draft.clear();
      saved.textContent = '';
      return;
    }
    const ok = draft.save({...snapshot(),checks:[...checks]});
    savedLocally = ok;
    saved.classList.toggle('warn',!ok);
    const ratio = (area.value.length+batch.value.length)/Number(area.dataset.budget);
    const capacity = ratio > .75 ? ' · 指令容量已用 ' + Math.ceil(100*ratio) + '%' : '';
    saved.textContent = (ok ? '本页签已暂存' : '未能暂存。请另存指令后再离开。') + capacity;
  }
  function status(message, alert = false) {
    const out = $('preview-status');
    out.classList.toggle('warn',alert);
    out.setAttribute('role',alert?'alert':'status');
    out.textContent = message;
  }
  const guard = guardWindow({sheetId:id, revision, author:'xiaolong', snapshot,
    onStale() { persist(); refresh(); }});
  const code = codeView(area, no => inspector?.select(previous.length+no));
  fastPaste(area, +area.dataset.budget, msg=>status(msg,true));
  fastPaste(batch, +area.dataset.budget, msg=>{ $('batch-note').textContent = msg; });
  const view = bindView(image,{selecting:()=>inspector?.selecting(),hit:p=>inspector?.hit(p),moved:()=>vault?.change()});
  bindPalette(image);
  const live = newPaper(size);
  live.hidden = true;
  live.id = 'live-preview';
  $('guide').before(live);
  const ctx = live.getContext('2d');
  function evaluate({text,style}) {
    if (text.length<=Number(area.dataset.budget) && !text.trim()) return { ok:true, strokes:[], all:previous };
    const parsed = parseTurnDsl(text,style,size);
    if (!parsed.ok) return parsed;
    const all = appendTurn(previous,parsed.strokes,'xiaolong');
    try { resolveScene(all,size); }
    catch(e) {
      const no = e.seq - previous.length;
      return {ok:false,error:{stroke_no:no,line:parsed.locations[no-1],message:e.message}};
    }
    return {...parsed,all};
  }
  function paint(data, result) {
    scene = result.all;
    lastGood = data;
    // A static /view round-trip can contain commands with no verified SVG.
    // Only use the server image when it actually represents this draft.
    live.hidden = !restoring && verified() && data.text===original.text &&
      (!original.text.trim() || !!form.elements.draft_id.value) &&
      (!original.text.trim() || !!$('draft-notice')) && !(image.complete && !image.naturalWidth);
    if (!live.hidden) paintScene(ctx,scene,size);
    inspector?.refresh();
  }
  function refresh() {
    const used = code.read().blocks.length;
    counter(used);
    $('remove-last').disabled = !used;
    $('redo-last').disabled = !removed.length;
    const changed = !verified() || !!batch.value.trim() || !form.elements.draft_id.value;
    for (const b of form.querySelectorAll('button[name=action]')) b.disabled = guard.stale() || changed || !valid || checking;
    form.querySelector('button[formaction$="/preview"]').disabled = guard.stale() || checking;
    if ($('draft-notice')) $('draft-notice').textContent = guard.stale() ? '旧稿仅在本页试画，请另存指令再离开。' : changed ?
      (batch.value.trim() ? '还有未加入的指令。合入后请重新试画。' : '内容有变化，请点「私密试画」重新核对。') : '已核对这份私密试画。确认交棒后，对方才会看到。';
  }
  function preview(result) {
    clearTimeout(timer);
    const data = input();
    result ??= evaluate(data);
    dirty = false;
    valid = result.ok;
    fault = result.error;
    if (valid) {
      paint(data,result);
      status(result.strokes.length ? '私密预览 · ' + result.strokes.length + ' 笔' : '在下方输入指令或追加一批。');
    } else {
      status('第 '+fault.stroke_no+' 笔，第 '+fault.line+' 行 · '+fault.message+' 画面保留上次有效预览。',true);
    }
    code.update(fault?.line);
    $('goto-error').hidden = !fault;
    refresh();
    persist();
    return valid;
  }
  function schedule() {
    vault?.change();
    receipt = undefined;
    dirty = true;
    clearTimeout(timer);
    status('正在编辑…');
    refresh();
    timer = setTimeout(()=>preview(),area.value.length>150000 ? 420 : 210);
  }
  function replace(raw, checked) {
    vault?.change();
    receipt = undefined;
    code.show();
    area.value = raw;
    return preview(checked);
  }
  function append(text, fromBatch) {
    const raw = join(area.value,text);
    const result = evaluate({text:raw,style:style()});
    if (!result.ok) {
      const {stroke_no,line,message} = result.error;
      const msg = '第 '+stroke_no+' 笔，第 '+line+' 行 · '+message;
      status(msg,true);
      if (fromBatch) {
        const part = Math.max(1,line-(area.value.trim()?area.value.trimEnd().split('\n').length+1:0));
        $('batch-note').textContent = '追加未合入 · 本批第 '+part+' 行 · '+message;
        const {offsets,lines} = indexLines(batch.value);
        const start = offsets[part-1] ?? 0;
        batch.focus({preventScroll:true});
        batch.setSelectionRange(start,start+(lines[part-1]?.length??0));
      }
      return false;
    }
    if (fromBatch) {
      batch.value = '';
      $('batch').hidden = true;
    }
    removed.length = 0;
    replace(raw,result);
    area.scrollTop = area.scrollHeight;
    return true;
  }
  inspector = bindInspector({
    author:'xiaolong', surface:image, view, scene:()=>scene, status, active:()=>true,
    // Never replace geometry from an older preview while a manual edit is
    // still waiting to parse. The separate append box is left untouched.
    canReshape:()=>!checking && valid && area.value === lastGood?.text,
    apply:actions=>append([actions].flat().map(formatAction).join('\n\n')),
    locate:seq=>{
      if (seq<=previous.length) status('第 '+seq+' 笔已交棒。修改会在本轮追加 EDIT '+seq+'。');
      else code.go(seq-previous.length,false);
    },
    insertStyle:s=>{
      code.show();
      const raw = join(area.value,formatStyle(s)+'\n');
      removed.length = 0;
      area.value = raw;
      code.focus(raw.length,raw.length);
      schedule();
    },
  });
  area.addEventListener('input',()=>{removed.length=0; schedule();});
  for (const ev of ['input','change']) form.addEventListener(ev,e=>{
    if (['width','color','opacity'].includes(e.target.name)) schedule();
  });
  $('goto-error').onclick = () => { if (fault) code.goLine(fault.line); };
  $('go-button').onclick = () => {
    if (!code.go(+$('go-stroke').value)) status('请填写本轮已有的笔号。',true);
  };
  $('find-next').onclick = () => {
    const key = $('find-text').value.toLowerCase(), text = area.value.toLowerCase();
    if (!key) return;
    const next = text.indexOf(key,area.selectionEnd);
    const start = next<0 ? text.indexOf(key) : next;
    if (start<0) return status('找不到这段文字。',true);
    code.focus(start,start+key.length,true);
  };
  for (const [key,button] of [['find-text','find-next'],['go-stroke','go-button']])
    $(key).onkeydown = e=>{ if (e.key==='Enter') { e.preventDefault(); $(button).click(); } };
  $('append-open').onclick = () => {
    $('batch').hidden = false;
    batch.focus();
  };
  batch.oninput = () => {
    vault?.change();
    receipt = undefined;
    $('batch-note').textContent = '';
    refresh();
    dirty = true;
    clearTimeout(batchTimer);
    batchTimer = setTimeout(persist,180);
  };
  $('append-close').onclick = () => {
    $('batch').hidden = true;
    $('append-open').textContent = batch.value.trim() ? '继续追加' : '追加一批';
    persist();
  };
  $('append-apply').onclick = () => {
    if (!batch.value.trim()) return;
    if (append(batch.value,true)) {
      $('append-open').textContent = '追加一批';
      $('batch-note').textContent = '';
    }
  };
  $('remove-last').onclick = () => {
    const raw = area.value, last = code.read().blocks.at(-1);
    if (!last) return;
    const keep = raw.slice(0,last.start).trimEnd();
    removed.push(raw.slice(keep.length));
    replace(keep);
  };
  $('redo-last').onclick = () => { if (removed.length) replace(area.value+removed.pop()); };
  $('save-text').onclick = () => saveText(area.value,batch.value);
  for (const link of [$('expand'), $('turn-finish')]) link.onclick = e => {
    if (guard.stale()) return e.preventDefault();
    // Keep the original draft tab available even if browser storage is full.
    link.target = area.value || batch.value ? '_blank' : '_self';
    link.rel = 'noopener noreferrer';
  };
  // Hidden no-script controls must never become the form's implicit action.
  for (const b of form.querySelectorAll('.static-only button')) b.disabled = true;
  form.addEventListener('keydown',e=>{
    if (e.key==='Enter' && !e.isComposing && e.target.matches('input')) e.preventDefault();
  });
  image.addEventListener('error',()=>{
    if (!live.hidden) return;
    live.hidden = false;
    paintScene(ctx,scene,size);
    status('已用本页内容还原画面。请重新私密试画。',true);
  });
  async function checkUnlocked() {
    if (checking) return;
    checking = true;
    refresh();
    try {
      await vault.flush(); // A failed local write doesn't navigate away or invalidate the check.
      if (guard.stale() || !preview()) return;
      const data = input();
      status('正在核对私密试画…');
      const result = await postInPlace(form,{ ...data.style, dsl:data.text,
        inlineCheck:'1', clientPreview:inlineSlot ??= crypto.randomUUID() });
      if (result === 'stale' || guard.stale()) return guard.conflict();
      form.elements.draft_id.value = result;
      rememberChecks({checks:[inlineSlot]});
      Object.assign(original,data);
      let notice = $('draft-notice');
      if (!notice) {
        notice = document.createElement('p');
        notice.id = 'draft-notice';
        notice.className = 'notice';
        form.querySelector('.desk').prepend(notice);
        const anchor = form.querySelector('button[formaction$="/preview"]');
        for (const [value,text] of [['commitTurn','确认交棒'],['commitAndFinish','提交并结画']]) {
          const button = document.createElement('button');
          button.name = 'action';
          button.value = value;
          button.formAction = '/s/'+id+'/turn';
          button.textContent = text;
          anchor.parentElement.insertBefore(button,anchor.parentElement.querySelector('small'));
        }
      }
      image.src = '/s/'+id+'/d/'+result+'.svg';
      preview();
    } catch {
      form.elements.draft_id.value = '';
      status('试画核对失败。草稿仍在本机，请重试。若画室已重启，请保存并重新进入。',true);
    } finally { checking = false; refresh(); }
  }
  let recheck = false, continuing = false;
  form.addEventListener('submit',e=>{
    if (guard.stale()) return e.preventDefault();
    const confirm = e.submitter?.name==='action';
    recheck = e.submitter?.getAttribute('formaction')?.endsWith('/preview');
    if (!confirm && !recheck) return e.preventDefault();
    if (!area.value.trim()) {
      e.preventDefault();
      status('请先落笔。',true);
    } else if (!preview()) {
      e.preventDefault();
      code.goLine(fault.line);
    } else if (recheck && (vault.active() || inspector.hasReference())) {
      e.preventDefault();
      checkUnlocked();
    } else if (recheck && batch.value && !savedLocally) {
      e.preventDefault();
      status('追加框还没能暂存。请先合入本轮，或另存指令并清空追加框，再私密试画。',true);
    } else if (confirm && (checking || !form.elements.draft_id.value || !verified() || batch.value.trim())) {
      e.preventDefault();
      status('请合入未完成的指令，再次私密试画后确认。',true);
    } else if (confirm && !continuing && vault.pending()) {
      e.preventDefault();
      vault.canSubmit().then(ok=>{
        if (!ok) return status('已留在本页。请重试加密保存或先另存。',true);
        if (e.submitter.disabled) return;
        continuing = true;
        try { form.requestSubmit(e.submitter); }
        finally { continuing = false; }
      });
    } else if (confirm) {
      vault.submitting();
      receipt = crypto.randomUUID();
      persist();
    }
  });
  // A fresh manual preview does not rely on the previous cache entry still
  // being available after a long drawing session. Handoff always does.
  form.addEventListener('formdata', e=>{
    if (recheck) {
      const parent = form.elements.draft_id.value;
      if (isDraftId(parent)) e.formData.set('clientParent',parent);
      e.formData.set('draft_id','');
      // Only a preview redirect continues a chain of revisions. Opening a
      // copied /d/ URL directly creates an independent editor for rechecks.
      if (!e.formData.has('clientPreview') || !performance.getEntriesByType('navigation')[0]?.redirectCount)
        e.formData.set('clientPreview',crypto.randomUUID());
      checks.add(e.formData.get('clientPreview'));
      // Slot IDs only identify outgoing checks and cannot open a preview.
      // Back without a live page or tab storage can still retire those URLs.
      try { history.replaceState({slots:[...checks].filter(isOperationId).slice(-LIMITS.MAX_DRAFTS)},''); }
      catch { /* tab storage and the server still know the ordinary chain */ }
    }
    else if (receipt) e.formData.set('clientReceipt',receipt);
  });
  window.addEventListener('pagehide',()=>{ if (dirty || area.value || batch.value) persist(); });
  window.addEventListener('pageshow',e=>{
    if (e.persisted) rememberChecks(draft.load());
    if (e.persisted && receipt && !draft.load()) {
      acknowledged = true;
      guard.conflict();
    }
  });
  document.addEventListener('visibilitychange',()=>{
    if (document.hidden && dirty) persist();
  });
  if (old?.previous) {
    const result = evaluate(old.previous);
    if (result.ok) paint(old.previous,result);
  }
  preview();
  if (old?.brush) inspector.resume(old.brush);
  if (restored && valid) status('已恢复本页签的私密草稿。可继续追加或修改。');
  vault = bindPrivateDraft({
    sheet:id, role:'xiaolong', revision, session:draft, locked:()=>checking,
    hasWork:()=>!!(area.value || batch.value || removed.length),
    retire() {
      if (checks.size) return postInPlace(form,{checks:[...checks].join(',')});
    },
    snapshot() {
      const {receipt:unused,...data} = snapshot();
      return {...data,removed,grid:$('grid').value,cursor:cursor()};
    },
    resume(data) {
      if (typeof data?.text !== 'string' || typeof data.batch !== 'string' || !data.style) return false;
      const current = evaluate(data);
      const prior = !current.ok && data.previous ? evaluate(data.previous) : null;
      restoring = true;
      try {
        clearTimeout(batchTimer);
        removed.length = 0;
        for (const entry of data.removed ?? []) removed.push(entry);
        code.show();
        receipt = undefined;
        form.elements.draft_id.value = '';
        setInput(data);
        batch.value = data.batch;
        $('batch').hidden = !data.batch;
        $('batch-note').textContent = '';
        $('grid').value = data.grid ?? 'off';
        $('grid').onchange();
        view.restore(data.viewport);
        if (!current.ok) {
          if (prior?.ok) paint(data.previous,prior);
          else paint({text:'',style:style()},{all:previous});
        }
        preview(current);
        inspector.resume(data.brush);
        if (data.cursor) {
          const [start,end,top,left] = data.cursor;
          area.setSelectionRange(start,end);
          area.scrollTop = top;
          area.scrollLeft = left;
          code.update(fault?.line);
        }
        savedCursor = cursor().join();
        if (valid) status('已恢复加密草稿。交棒前请重新私密试画。');
        return true;
      } finally { restoring = false; }
    },
  });
  function cursor() { return [area.selectionStart,area.selectionEnd,area.scrollTop,area.scrollLeft]; }
  let savedCursor = cursor().join();
  for (const type of ['scroll','selectionchange','select','keyup','click']) area.addEventListener(type,()=>{
    const current = cursor().join();
    if (savedCursor !== current) vault.change();
    savedCursor = current;
  });
}
