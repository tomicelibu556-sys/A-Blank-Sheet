import './window-guard.js';

// Only completed events have stable paper sequence numbers. A pause in
// mid-curve still refers to the preceding completed frame.
const preference = 'blank:hide-stroke-notes';
export function bindMoments(pause = ()=>{}) {
  const root = document.getElementById('moments');
  if (!root?.dataset?.url) return { show() {} };
  const find = id=>document.getElementById('moment-'+id);
  const toggle = find('toggle'), card = find('card'), offset = Number(root.dataset.offset);
  const links = [find('pin'),find('fork')].filter(Boolean);
  const records = new Map();
  for (const node of find('records').content.children) {
    const seq = Number(node.dataset.seq);
    if (!records.has(seq)) records.set(seq,[]);
    records.get(seq).push(node);
  }
  try { toggle.checked = sessionStorage.getItem(preference) !== '1'; } catch {}
  root.closest('main').classList.toggle('quiet-replay',!toggle.checked);
  const viewport = root.closest('main').querySelector('.viewport');
  viewport?.append(card);
  let position = -1, partial = false, timer;
  function show(completed, drawing=false, playing=false) {
    if (completed === position && partial === drawing) return;
    const previous = position;
    const changed = position !== completed;
    position = completed;
    partial = drawing;
    const seq = completed ? completed + offset : 0;
    find('at').textContent = seq ? '第 '+seq+' 笔'+(partial?' · 已画完':'') : '选定一笔后可留便签';
    for (const a of links) {
      a.hidden = !seq;
      if (seq) a.href = root.dataset.url+seq+a.dataset.hash;
      else a.removeAttribute('href');
    }
    if (!changed) return;
    // Multiple short marks can complete between two browser frames. Collect
    // every note passed during playback, but only the target on a manual seek.
    const items = document.createDocumentFragment();
    if (seq && toggle.checked && records.size) {
      const start = playing && previous >= 0 && previous < completed ? previous+1+offset : seq;
      for (let n=start;n<=seq;n++) {
        const notes = records.get(n);
        if (notes) for (const node of notes) items.append(node.cloneNode(true));
      }
    }
    if (items.childElementCount || !playing || !seq || !toggle.checked) {
      clearTimeout(timer);
      timer = null;
      card.hidden = !items.childElementCount;
      if (items.childElementCount) {
        card.replaceChildren(items);
        card.scrollTop = 0;
      }
    }
    if (!card.hidden && !records.has(seq))
      timer ??= setTimeout(()=>{card.hidden=true;timer=null;},1800);
  }
  for (const link of links) {
    link.addEventListener('pointerdown',pause);
    link.addEventListener('click',pause);
  }
  card.addEventListener('pointerdown',event=>{event.stopPropagation(); pause();});
  card.addEventListener('wheel',event=>event.stopPropagation());
  toggle.onchange = () => {
    try {
      if (toggle.checked) sessionStorage.removeItem(preference);
      else sessionStorage.setItem(preference,'1');
    } catch {}
    root.closest('main').classList.toggle('quiet-replay',!toggle.checked);
    const current = position;
    position = -1;
    show(Math.max(0,current),partial);
  };
  return {show};
}

if (typeof document !== 'undefined') {
  const at = document.getElementById('moments')?.dataset?.static;
  if (at !== undefined) bindMoments().show(Number(at));
}
