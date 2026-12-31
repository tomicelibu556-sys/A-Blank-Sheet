import { parseTurnDsl, formatAction, formatStyle } from '../dsl.mjs';
import { appendTurn, resolveScene } from './scene.js';
import { paintScene, newPaper } from './paint.js';
import { bindInspector } from './inspector.js';
import { tabDraft } from './drafts.js';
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
  let lastGood, scene = previous, inspector, timer, batchTimer, valid, fault, dirty = false;
  const verified = () => area.value === original.text &&
    JSON.stringify(style()) === JSON.stringify(original.style);
  const input = () => ({text:area.value,style:style()});
  const restored = old && typeof old.text === 'string' &&
    (!original.text || old.text!==original.text || JSON.stringify(old.style)!==JSON.stringify(original.style));
  if (restored) {
    area.value = old.text;
    form.elements.width.value = old.style.width;
    form.elements.opacity.value = old.style.opacity;
    $('alpha').textContent = Math.round(old.style.opacity*100)+'%';
    const radio = [...form.elements.color].find(r=>r.value===old.style.color) ?? $('custom-radio');
    radio.value = old.style.color;
    radio.checked = true;
    $('custom-color').value = $('picker').value = old.style.color;
    form.querySelector('.palette i').style.background = old.style.color;
    if (old.viewport) form.elements.viewport.value = old.viewport;
  }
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
    if (acknowledged) return;
    dirty = false;
    if (!area.value && !batch.value && !original.text) {
      draft.clear();
      saved.textContent = '';
      return;
    }
    const ok = draft.save(snapshot());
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
  const view = bindView(image,{selecting:()=>inspector?.selecting(),hit:p=>inspector?.hit(p)});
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
    live.hidden = verified() && data.text===original.text &&
      (!original.text.trim() || !!$('draft-notice')) && !(image.complete && !image.naturalWidth);
    if (!live.hidden) paintScene(ctx,scene,size);
    inspector?.refresh();
  }
  function refresh() {
    const used = code.read().blocks.length;
    counter(used);
    $('remove-last').disabled = !used;
    $('redo-last').disabled = !removed.length;
    const changed = !verified() || !!batch.value.trim();
    for (const b of form.querySelectorAll('button[name=action]')) b.disabled = guard.stale() || changed || !valid;
    form.querySelector('button[formaction$="/preview"]').disabled = guard.stale();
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
    receipt = undefined;
    dirty = true;
    clearTimeout(timer);
    status('正在编辑…');
    refresh();
    timer = setTimeout(()=>preview(),area.value.length>150000 ? 420 : 210);
  }
  function replace(raw, checked) {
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
  let recheck = false;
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
    } else if (recheck && batch.value && !savedLocally) {
      e.preventDefault();
      status('追加框还没能暂存。请先合入本轮，或另存指令并清空追加框，再私密试画。',true);
    } else if (confirm && (!verified() || batch.value.trim())) {
      e.preventDefault();
      status('请合入未完成的指令，再次私密试画后确认。',true);
    } else if (confirm) {
      receipt = crypto.randomUUID();
      persist();
    }
  });
  // A fresh manual preview does not rely on the previous cache entry still
  // being available after a long drawing session. Handoff always does.
  form.addEventListener('formdata', e=>{
    if (recheck) {
      e.formData.set('draft_id','');
      // Only a preview redirect continues a chain of revisions. Opening a
      // copied /d/ URL directly creates an independent editor for rechecks.
      if (!e.formData.has('clientPreview') || !performance.getEntriesByType('navigation')[0]?.redirectCount)
        e.formData.set('clientPreview',crypto.randomUUID());
    }
    else if (receipt) e.formData.set('clientReceipt',receipt);
  });
  window.addEventListener('pagehide',()=>{ if (dirty || area.value || batch.value) persist(); });
  window.addEventListener('pageshow',e=>{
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
}
