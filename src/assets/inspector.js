import { resolveScene, paintLayers, visibleLayers, inverseCut } from './scene.js';
import { layerCovers } from './paint.js';
import { BLENDS, isName } from '../protocol.mjs';
import { bindCurveHandles } from './handles.js';
import { bindSymmetry } from './symmetry.js';
import { bindReference } from './reference.js';

// All coordinates shown in the inspector are relative to the current paper.
// The original samples and control points stay local to an earlier clip.
const owner = a => a === 'human' ? '先生' : '小龙';
const layerOf = s => s.layer ?? 'base';
const layerLabel = name => name === 'base' ? '纸面' : name;
const fillLabels = { none: '无填色', solid: '纯色', linear: '线性渐变', radial: '径向渐变' };
const capLabels = { round: '圆头', butt: '平头', square: '方头' };
const round = n => Math.round(n * 100) / 100;
const percent = n => round((n ?? 1) * 100) + '%';
const layerNameOK = n => isName(n) && n !== 'base';

export function strokeBounds(strokes) {
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  function include(x, y) {
    left = Math.min(left, x);
    top = Math.min(top, y);
    right = Math.max(right, x);
    bottom = Math.max(bottom, y);
  }
  for (const s of strokes) {
    const { x = 0, y = 0 } = s.clip ?? {};
    if (s.points) {
      for (const p of s.points) include(x + p[0], y + p[1]);
    } else {
      for (const c of s.commands) for (let i = 1; i < c.length; i += 2)
        include(x + c[i], y + c[i + 1]);
    }
  }
  return { left, top, right, bottom };
}

export function fillAxis(type, box, direction = 'vertical') {
  const { left, top, right, bottom } = box;
  const cx = (left + right) / 2, cy = (top + bottom) / 2;
  if (type === 'radial') return [cx, cy, Math.max(1, right - left, bottom - top) / 2];
  if (type !== 'linear') return [];
  if (direction === 'diagonal') return [left, top, right, bottom];
  if (direction === 'horizontal') return [left, cy, right, cy];
  return [cx, top, cx, bottom];
}

function fillInWorld(s) {
  if (!s.fill) return null;
  const { x = 0, y = 0 } = s.clip ?? {};
  const coords = s.fill.coords.map((n, i) =>
    s.fill.type === 'radial' && i === 2 ? n : n + (i % 2 ? y : x));
  return { ...s.fill, coords };
}

export function pathText(s) {
  const { x = 0, y = 0 } = s.clip ?? {};
  if (s.points) return s.points.map(([a,b]) => `${x+a},${y+b}`).join('\n');
  return s.commands.map(c => {
    const first = `${c[0]} ${x+c[1]},${y+c[2]}`;
    return c[0] === 'Q' ? first + ` ${x+c[3]},${y+c[4]}` : first;
  }).join('\n');
}

export function readPath(raw, freehand, size) {
  const lines = raw.trim().split(/\r?\n/);
  const points = lines.map((line, i) => {
    const tokens = line.trim().split(/\s*,\s*|\s+/);
    const op = freehand ? '' : tokens.shift();
    const values = tokens.map(Number);
    if ((!freehand && (i ? !['L','Q'].includes(op) : op !== 'M')) ||
        values.length !== (op === 'Q' ? 4 : 2) ||
        tokens.some(t => !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(t)) ||
        values.some((n,j) => !Number.isFinite(n) || n < 0 || n > (j % 2 ? size.height : size.width)))
      throw new Error(`请检查路径第 ${i+1} 行的格式和纸内坐标。`);
    return freehand ? values : [op, ...values];
  });
  if (!freehand && points.length < 2) throw new Error('起点之后请至少保留一段 L 或 Q。');
  return freehand ? { points } : { commands: points };
}

function makePath(s) {
  const p = new Path2D();
  if (s.points) {
    p.moveTo(s.points[0][0], s.points[0][1]);
    for (let i = 1; i < s.points.length; i++) p.lineTo(s.points[i][0], s.points[i][1]);
  } else {
    for (const [op,x,y,u,v] of s.commands) {
      if (op === 'M') p.moveTo(x, y);
      else if (op === 'Q') p.quadraticCurveTo(x, y, u, v);
      else p.lineTo(x, y);
    }
  }
  if (s.closed || s.fill) p.closePath();
  return p;
}

// Cache bounds and native geometry for the lifetime of one resolved frame.
// Hover needs neither a second full-size canvas nor a scan of every point.
export function makeHitTest(layers, ctx, size = ctx.canvas) {
  const sources = new Map(layers.filter(l=>l.clipTo===undefined).map(l=>[l.seq,l]));
  const runs = layers.slice().reverse().flatMap(l=>l.runs.slice().reverse().map(run=>({run,clipTo:l.clipTo})));
  const geometric = new Map();
  const cache = new WeakMap();
  function contains(s, x, y, tolerance) {
    const clip = s.clip;
    if (clip && (x < clip.x || y < clip.y || x > clip.x + clip.width || y > clip.y + clip.height)) return false;
    let b = cache.get(s);
    if (!b) { b = strokeBounds([s]); cache.set(s, b); }
    const margin = s.width + tolerance;
    if (x < b.left - margin || y < b.top - margin || x > b.right + margin || y > b.bottom + margin) return false;
    x -= clip?.x ?? 0;
    y -= clip?.y ?? 0;
    if (s.points?.length === 1 || s.commands?.length === 1) {
      if (!s.erase && (s.noStroke ? !s.fill?.opacity : s.opacity===0)) return false;
      const [cx,cy] = s.points?.[0] ?? s.commands[0].slice(1);
      const d = s.cap === 'square' ? Math.max(Math.abs(cx-x),Math.abs(cy-y)) : Math.hypot(cx-x,cy-y);
      return d <= s.width/2 + tolerance;
    }
    b.path ??= makePath(s);
    if (s.fill?.opacity > 0 && ctx.isPointInPath(b.path, x, y)) return true;
    if (!s.erase && (s.noStroke || s.opacity === 0)) return false;
    ctx.lineCap = s.cap ?? 'round';
    ctx.lineJoin = 'round';
    ctx.lineWidth = s.width + tolerance * 2;
    return ctx.isPointInStroke(b.path, x, y);
  }
  return (point, author, layer, tolerance = 0) => {
    const [x,y] = point;
    // Several light layers may share a source. Only sample it once, and only
    // if the cursor hits a candidate. Selection tolerance must not widen it.
    const sampled = new Map();
    function covered(id) {
      if (!sampled.has(id)) {
        const source = sources.get(id);
        if (!source) return false;
        if (typeof document === 'undefined') {
          if (!geometric.has(id)) geometric.set(id,makeHitTest([source],ctx));
          sampled.set(id,!!geometric.get(id)(point));
        } else sampled.set(id,layerCovers(source,x,y,size));
      }
      return sampled.get(id);
    }
    // Prefer actual ink over a nearby, thin foreground contour.
    for (const slack of tolerance ? [0,tolerance] : [0]) {
      for (const {run,clipTo} of runs) {
        let masked;
        for (let i = run.strokes.length - 1; i >= 0; i--) {
          const s = run.strokes[i];
          if ((author && author !== s.author) || (layer && layer !== layerOf(s)) || !contains(s,x,y,slack)) continue;
          if (masked === undefined) {
            masked = false;
            for (let e = run.mask; e; e = e.next) {
              // Test the original eraser and its paper clip in their own
              // coordinates. Selection tolerance must not fill in a cut.
              const [u,v] = inverseCut(e,point);
              if (contains(e.stroke,u,v,0)) { masked = true; break; }
            }
          }
          if (masked || (clipTo !== undefined && !covered(clipTo))) break;
          return s;
        }
      }
    }
  };
}

function highlight(svg, strokes) {
  const ns = 'http://www.w3.org/2000/svg';
  svg.replaceChildren();
  for (const s of strokes) {
    let d;
    if (s.points?.length === 1) {
      const [x,y] = s.points[0], r = Math.max(2, s.width / 2);
      d = s.cap==='square' ? `M${x-r} ${y-r}h${2*r}v${2*r}h${-2*r}Z` :
        `M${x-r} ${y}a${r} ${r} 0 1 0 ${2*r} 0a${r} ${r} 0 1 0 ${-2*r} 0`;
    } else d = s.points
      ? s.points.map(([x,y],i) => `${i ? 'L' : 'M'}${x} ${y}`).join(' ')
      : s.commands.map(c => c.join(' ')).join(' ');
    const path = document.createElementNS(ns,'path');
    path.setAttribute('d', d + (s.closed || s.fill ? ' Z' : ''));
    if (s.clip) path.setAttribute('transform',`translate(${s.clip.x} ${s.clip.y})`);
    path.setAttribute('vector-effect','non-scaling-stroke');
    svg.append(path,path.cloneNode());
  }
}

const byId = id => document.getElementById(id);
const button = (id,label) => `<button type="button" id="${id}">${label}</button>`;
const options = labels => Object.entries(labels).map(([k,v]) => `<option value="${k}">${v}</option>`).join('');
const number = (id,label,min,max,value) => `<label>${label}
  <input type="number" id="${id}" min="${min}" max="${max}" step="any" value="${value}"></label>`;
function readNumber(el) {
  if (!el.value || !el.validity.valid) throw new Error(`${el.closest('label').textContent.trim()} 需要在 ${el.min}–${el.max} 之间。`);
  return el.valueAsNumber;
}

function appearanceMarkup(id) {
  return `<div class="sheet-row">
    <label>笔端<select id="${id}-cap">${options(capLabels)}</select></label>
    ${number(id+'-blur','柔边',0,48,0)}
  </div>
  <div class="sheet-row">
    <label>填色<select id="${id}-fill">${options(fillLabels)}</select></label>
    <label><input type="checkbox" id="${id}-no-stroke">无轮廓</label>
    <label><input type="checkbox" id="${id}-closed">闭合</label>
  </div>
  <div id="${id}-paint" hidden>
    <div id="${id}-gradient" class="sheet-gradient"></div>
    <div class="sheet-row">
      <label>颜色数<select id="${id}-stops">${[2,3,4,5,6,7,8].map(n=>`<option>${n}</option>`).join('')}</select></label>
      <label>填充不透明度<input id="${id}-alpha" type="range" min="0" max="1" value="1" step="0.01"><output id="${id}-pct">100%</output></label>
    </div>
    <div id="${id}-colors" class="sheet-stops"></div>
    <div id="${id}-axis-row">
      <label>渐变范围<select id="${id}-direction"></select></label>
      <div class="sheet-coords" id="${id}-coords"></div>
    </div>
  </div>`;
}

function appearance(id, size, fit, changed) {
  const get = name => byId(id+'-'+name);
  const stops = get('stops'), type = get('fill'), direction = get('direction');
  const colors = get('colors'), coords = get('coords'), opacity = get('alpha');
  const paper = { left:0, top:0, right:size.width, bottom:size.height };
  const defaults = ['#7660ba','#f2a181','#ffcf87','#42929e','#8bc3c3','#f6d387','#ca85ae','#8765a5'];
  const chosen = () => [...colors.children].filter(e=>!e.hidden).map(e=>e.value);
  const gradient = () => ['linear','radial'].includes(type.value);
  function swatches() {
    const values = chosen();
    const paint = gradient() ? (type.value === 'linear' ? 'linear' : 'radial') + '-gradient(' + values.join(',') + ')' : values[0];
    get('gradient').style.background = paint || 'transparent';
    get('gradient').style.opacity = opacity.value;
    get('pct').textContent = percent(+opacity.value);
    changed?.(type.value === 'none' ? '' : paint);
  }
  defaults.forEach((value,i)=>{
    const field = document.createElement('input');
    field.type = 'color';
    field.value = value;
    field.id = id+'-color-'+i;
    field.ariaLabel = '填色 '+(i+1);
    field.oninput = swatches;
    colors.append(field);
  });
  function axis(values) {
    const radial = type.value === 'radial';
    coords.hidden = direction.value !== 'custom';
    const defaults = fillAxis(type.value, paper, direction.value);
    const labels = radial ? ['圆心 X','圆心 Y','半径'] : ['起点 X','起点 Y','终点 X','终点 Y'];
    coords.innerHTML = labels.map((lbl,i)=>number(id+'-coordinate-'+i,lbl,0,
      radial && i===2 ? 8192 : i % 2 ? size.height : size.width, defaults[i] ?? 0)).join('');
    if (values) values.forEach((n,i)=>{ get('coordinate-'+i).value = n; });
  }
  function updateColors() {
    for (const [i,c] of Array.from(colors.children).entries()) c.hidden = i >= (gradient() ? +stops.value : 1);
    swatches();
  }
  function changeType() {
    const filled = type.value !== 'none';
    get('paint').hidden = !filled;
    get('axis-row').hidden = stops.parentElement.hidden = !gradient();
    if (!filled && get('closed').disabled) get('closed').checked = false;
    get('closed').disabled = filled;
    if (filled) get('closed').checked = true;
    get('no-stroke').disabled = !filled;
    if (!filled) get('no-stroke').checked = false;
    const scope = fit ? '随图形' : '整张纸';
    const choices = type.value === 'radial'
      ? { center:scope + ' · 中心' }
      : { vertical:scope + ' · 纵向', horizontal:scope + ' · 横向', diagonal:scope + ' · 斜向' };
    direction.replaceChildren(...Object.entries({...choices,custom:'指定坐标'}).map(([v,k])=>new Option(k,v)));
    axis();
    updateColors();
  }
  type.onchange = changeType;
  direction.onchange = () => axis();
  opacity.oninput = swatches;
  stops.onchange = updateColors;
  changeType();
  function read() {
    const style = { cap:get('cap').value, blur:readNumber(get('blur')), closed:get('closed').checked,
      noStroke:get('no-stroke').checked, fill:null };
    if (type.value !== 'none') {
      const list = gradient() ? [...coords.querySelectorAll('input')].map(readNumber) : [];
      if (type.value === 'linear' && list[0] === list[2] && list[1] === list[3])
        throw new Error('渐变的起点和终点不能重合。');
      if (type.value === 'radial' && !list[2]) throw new Error('径向渐变的半径应大于 0。');
      style.fill = { type:type.value, colors:chosen(), coords:list, opacity:+opacity.value };
    }
    return style;
  }
  function load(s, presetDirection) {
    get('cap').value = s.cap ?? 'round';
    get('blur').value = s.blur ?? 0;
    type.value = s.fill?.type ?? 'none';
    if (s.fill) {
      const {colors:palette} = s.fill;
      palette.forEach((color,i)=>{colors.children[i].value = color;});
      stops.value = Math.max(2,palette.length);
      opacity.value = s.fill.opacity;
    }
    changeType();
    get('closed').checked = !!s.fill || !!s.closed;
    get('no-stroke').checked = !!s.noStroke;
    if (gradient()) {
      direction.value = presetDirection ?? 'custom';
      axis(direction.value === 'custom' ? fillInWorld(s).coords : null);
    }
  }
  return { read, load, direction: () => direction.value };
}

function loadPen(brush, p) {
  brush.load(p,p.direction);
  const color = byId('custom-radio');
  color.checked = true;
  color.value = p.color;
  color.dispatchEvent(new Event('change',{bubbles:true}));
  for (const key of ['width','opacity']) {
    const field = document.querySelector(`[name=${key}]`);
    field.value = p[key];
    field.dispatchEvent(new Event('input',{bubbles:true}));
  }
}

// Persist only explicit, named brush settings. No paths, layer names, text or
// sheet identifiers are included, and each player gets a separate list.
function bindPresets(author, size, brush, style, notify) {
  const key = 'blank-sheet.brushes.' + author;
  const presets = byId('brush-presets'), title = byId('brush-name');
  let list = [];
  try {
    const saved = JSON.parse(localStorage.getItem(key) || '[]');
    if (Array.isArray(saved)) list = saved.filter(s => s?.name && s?.color).slice(0,12);
  } catch { /* Storage may be disabled by browser settings. */ }
  function update() {
    presets.replaceChildren(new Option('选择画笔…',''),...list.map((s,i)=>new Option(s.name,i)));
  }
  function save(next) {
    try { localStorage.setItem(key,JSON.stringify(next)); }
    catch { return notify('浏览器未允许保存画笔。'); }
    list = next;
    update();
    title.value = '';
  }
  byId('save-brush').onclick = () => {
    try {
      const name = title.value.trim();
      if (!name) throw new Error('先给常用画笔取个名字。');
      const options = style();
      const item = {name, ...options, direction:brush.direction(), widthAtSave:size.width, heightAtSave:size.height};
      save([item,...list.filter(p=>p.name!==name)].slice(0,12));
      if (list[0] === item) notify('已保存“'+name+'”。');
    } catch(e) { notify(e.message); }
  };
  presets.onchange = () => {
    if (!presets.value) return;
    try {
      const p = structuredClone(list[+presets.value]);
      if (p.fill) p.fill.coords = p.fill.coords.map((n,i)=>p.fill.type === 'radial' && i === 2 ?
        Math.min(8192,n * Math.min(size.width/p.widthAtSave,size.height/p.heightAtSave)) :
        n * (i % 2 ? size.height / p.heightAtSave : size.width / p.widthAtSave));
      loadPen(brush,p);
      title.value = p.name;
    } catch { notify('画笔已失效，请另存新画笔。'); }
  };
  byId('forget-brush').onclick = () => {
    if (presets.value) save(list.filter((_,i)=>i!==+presets.value));
  };
  update();
}

export function bindInspector({ author, surface, view, scene, apply, locate, status, active, insertStyle,
  canReshape = () => true }) {
  const root = byId('studio-tools'), viewport = surface.closest('.viewport'), paper = viewport.querySelector('.paper');
  const size = { width:+viewport.dataset.w, height:+viewport.dataset.h };
  const human = author === 'human';
  root.innerHTML = `<div class="sheet-strip">
    ${button('select-stroke','选择')}
    ${button('multi-stroke','多选')}
    ${human ? '<span id="find-ink" hidden><input type="number" min="1" placeholder="笔号" id="ink-number" aria-label="全图笔号">' + button('find-stroke','定位') + '</span>' : ''}
    ${button('brush-panel-button','<i id="brush-dot"></i>画笔与填色')}
    ${button('layers-panel-button','图层 · 纸面')}
    ${button('selection-panel-button','所选笔迹')}
    ${button('curve-mode','调曲线')}
    <small id="sheet-hint"></small>
  </div>
  <section class="sheet-panel" id="brush-panel" hidden>
    <div class="sheet-title"><strong>画笔与填色</strong>${button('close-brush','收起')}</div>
    ${appearanceMarkup('brush')}
    <details><summary>常用画笔</summary>
      <div class="sheet-row"><select id="brush-presets" aria-label="选择画笔预设"></select>${button('forget-brush','删除预设')}</div>
      <div class="sheet-row"><input id="brush-name" placeholder="给画笔取名" maxlength="24" aria-label="画笔名称">${button('save-brush','保存画笔')}</div>
      <small>仅本浏览器保存，最多 12 种。同名会更新设置。</small>
    </details>
    ${human ? '<small>在纸上拖动画笔。填色会自动闭合路径。</small>' : button('insert-brush','插入当前画笔指令')}
  </section>
  <section class="sheet-panel" id="layers-panel" hidden>
    <div class="sheet-title"><strong>图层</strong>${button('close-layers','收起')}</div>
    <div class="sheet-row"><input id="new-layer-name" placeholder="输入图层名" maxlength="32" aria-label="新图层名称">${button('new-layer','新建图层')}</div>
    <div id="layer-list"></div>
    <div id="layer-properties"></div>
    <small>只能整理自己的图层。画笔与橡皮仅作用于当前层。</small>
  </section>
  <section class="sheet-panel" id="selection-panel" hidden>
    <div class="sheet-title"><strong id="selection-title"></strong>${button('close-selection','收起')}</div>
    <div id="selection-properties"></div>
  </section>
  <span role="status" id="inspector-message" hidden></span>`;
  // Keep the zoom and coordinate readouts on a stable row as their text
  // changes. The handoff controls belong with the other paper operations.
  const reference = bindReference({root,paper,size,view,open});
  const turnTools = byId('turn-tools');
  if (turnTools) byId('sheet-hint').before(turnTools);
  root.addEventListener('keydown', e => {
    if (e.key !== 'Enter' || e.isComposing || !e.target.matches('input')) return;
    e.preventDefault();
    const accept = { 'ink-number':'find-stroke', 'new-layer-name':'new-layer', 'layer-name':'rename-layer',
      'group-name':'set-group', 'brush-name':'save-brush' }[e.target.id];
    if (accept) byId(accept).click();
  });
  const ctx = document.createElement('canvas').getContext('2d');
  const overlay = document.createElementNS('http://www.w3.org/2000/svg','svg');
  overlay.id = 'selected-paths';
  overlay.setAttribute('aria-hidden','true');
  overlay.setAttribute('viewBox',`0 0 ${size.width} ${size.height}`);
  paper.append(overlay);
  const panel = byId('selection-panel'), props = byId('selection-properties');
  const selected = new Set();
  let layer = 'base', picking = false, multi = false, strokes = [], layers = [], history = [], testHit;
  const ownLayer = name => layers.find(l=>l.name===name && l.author===author);
  let shownLayers = new Set();
  const current = () => strokes.filter(s=>selected.has(s.seq));
  const canEdit = s => s.author === author && !ownLayer(layerOf(s))?.locked;
  const busy = () => active && !active();
  let noticeTimer, revision = 0;
  function notify(message, keepStatus = false) {
    if (!keepStatus) status?.(message);
    const note = byId('inspector-message');
    note.textContent = message;
    note.hidden = false;
    clearTimeout(noticeTimer);
    noticeTimer = setTimeout(()=>note.hidden = true, 3500);
  }
  function submit(action) {
    if (busy()) return false;
    try {
      const before = revision;
      if (!apply(action)) return false;
      if (revision === before) refresh();
      return true;
    } catch (e) { notify(e.message); return false; }
  }
  const symmetry = bindSymmetry({human,paper,size,view,current,canEdit,pathReady,busy,notify,submit,select,open,scene});
  const panels = ['brush','selection','layers','reference','symmetry'];
  let placeSpot;
  function spotGuide() {
    overlay.querySelector('circle')?.remove();
    const details = byId('edit-soft');
    if (!details?.open || panel.hidden) return;
    const [x,y,r] = ['soft-x','soft-y','soft-radius'].map(id=>byId(id).valueAsNumber);
    if (![x,y,r].every(Number.isFinite) || r<1 || r>1024) return;
    const ring = document.createElementNS(overlay.namespaceURI,'circle');
    for (const [key,val] of Object.entries({cx:x,cy:y,r,fill:'#6d4aff0d',stroke:'#6d4aff',
      'stroke-dasharray':'5 4','vector-effect':'non-scaling-stroke'})) ring.setAttribute(key,val);
    overlay.append(ring);
  }
  function open(name) {
    placeSpot = undefined;
    for (const id of panels) {
      const shown = id === name;
      byId(id+'-panel').hidden = !shown;
      byId(id+'-panel-button').ariaExpanded = String(shown);
    }
    spotGuide();
  }
  for (const name of panels) {
    const toggle = byId(name+'-panel-button');
    toggle.setAttribute('aria-controls',name+'-panel');
    toggle.onclick = () => {
      if (!byId(name+'-panel').hidden) return open();
      if (name === 'brush') {
        if (human) document.querySelector('[data-mode=pen]')?.click();
        else selectMode(false);
      }
      if (name === 'layers') layerList();
      // Selection changes and scene revisions refresh the controls. Simply
      // reopening the same panel must keep unapplied path or brush fields.
      open(name);
    };
    byId('close-'+name).onclick = () => open();
  }
  open();
  const brush = appearance('brush',size,human,paint=>{
    byId('brush-dot').style.background = paint;
    byId('brush-dot').hidden = !paint;
  });
  function fullPen() {
    const width = document.querySelector('[name=width]');
    const w = width.tagName === 'SELECT' ? +width.value : readNumber(width);
    return { color:document.querySelector('[name=color]:checked').value, width:w,
      opacity:+document.querySelector('[name=opacity]').value, ...brush.read() };
  }
  function style(erase = false) {
    const l = ownLayer(layer);
    if (l && (l.locked || !l.visible || l.opacity === 0)) throw new Error('当前图层已锁定或不可见，请先调整图层。');
    if (l && !shownLayers.has(l)) throw new Error('剪贴来源暂时不可见，请先显示来源图层或在上面画一笔。');
    const style = layer === 'base' ? {} : { layer };
    if (!erase) {
      const { cap, blur, fill, noStroke, closed } = brush.read();
      if (cap !== 'round') style.cap = cap;
      if (blur) style.blur = blur;
      if (closed) style.closed = true;
      if (noStroke) style.noStroke = true;
      if (fill) style.fill = fill;
    }
    return style;
  }
  function fitFill(s) {
    if (!s.fill || s.fill.type === 'solid' || brush.direction() === 'custom') return;
    const box = strokeBounds([s]);
    const coords = fillAxis(s.fill.type,box,brush.direction());
    if (s.fill.type !== 'linear' || coords[0] !== coords[2] || coords[1] !== coords[3]) s.fill.coords = coords;
    return true;
  }
  bindPresets(author,size,brush,fullPen,notify);
  if (!human) byId('insert-brush').onclick = () => {
    try {
      const {color,width,opacity} = fullPen();
      insertStyle({color,width,opacity,...style()});
      open();
    } catch (e) { notify(e.message); }
  };

  function chooseLayer(name) {
    layer = name;
    byId('layers-panel-button').textContent = '图层 · ' + layerLabel(layer);
    layerList();
  }
  function layerOperation(op,value) {
    const applied = submit({ kind:'layer', layer, op, value });
    if (applied && op === 'rename') chooseLayer(value);
    if (!applied && (op === 'blend' || op === 'clip')) layerList();
  }
  function layerList() {
    const list = byId('layer-list'), properties = byId('layer-properties');
    list.replaceChildren();
    properties.replaceChildren();
    const base = { name:'base', order:0, visible:true, opacity:1 };
    const ordered = [base,...layers].reverse().sort((a,b)=>b.order-a.order);
    for (const entry of ordered) {
      const mine = entry.name === 'base' || entry.author === author;
      const row = document.createElement('button');
      row.type = 'button';
      row.disabled = !mine;
      row.ariaPressed = String(mine && layer === entry.name);
      const label = document.createElement('span'), info = document.createElement('small');
      label.textContent = (mine ? '' : owner(entry.author) + ' · ') + layerLabel(entry.name);
      info.textContent = [entry.visible ? percent(entry.opacity) : '隐藏', entry.locked ? '锁定' : '',
        entry.clipTo !== undefined ? '剪贴' : '', entry.blend && entry.blend !== 'normal' ? BLENDS[entry.blend] : '',
        entry.name === 'base' ? '共享' : entry.order > 0 ? '+' + entry.order : entry.order].filter(Boolean).join(' · ');
      row.append(label,info);
      row.onclick = () => chooseLayer(entry.name);
      list.append(row);
    }
    const l = ownLayer(layer);
    if (!l) return;
    properties.innerHTML = `<div class="sheet-row">${button('layer-visible',l.visible?'隐藏':'显示')}${button('layer-lock',l.locked?'解锁':'锁定')}
      ${button('layer-up','上移')}${button('layer-down','下移')}</div>
    <div class="sheet-row"><input id="layer-name" aria-label="图层名称" maxlength="32">${button('rename-layer','重命名')}</div>
    <div class="sheet-row"><label>层不透明度<input type="range" id="layer-opacity" min="0" max="1" step="0.01"><output id="layer-pct"></output></label>${button('layer-alpha','应用')}</div>
    <div class="sheet-row"><label for="layer-blend">混合模式</label><select id="layer-blend" aria-label="混合模式"></select></div>
    <div class="sheet-row"><label for="layer-clip">剪贴到</label><select id="layer-clip" aria-label="剪贴到"></select></div>
    <small id="clip-tip"></small>
    <div class="sheet-row">${number('layer-index','顺序',-100,100,0)}${button('layer-order','调整')}<small>负值在纸面下</small></div>`;
    const blend = byId('layer-blend'), clip = byId('layer-clip');
    for (const [mode,label] of Object.entries(BLENDS)) blend.add(new Option(label,mode));
    blend.value = l.blend ?? 'normal';
    blend.onchange = () => layerOperation('blend',blend.value);
    clip.add(new Option('不剪贴',''));
    const source = layers.find(other=>other.seq===l.clipTo);
    const used = layers.some(other=>other.clipTo===l.seq);
    if (!used) for (const other of ordered.slice(ordered.indexOf(l)+1)) {
      if (other.author === author && other.clipTo === undefined) clip.add(new Option(other.name,other.name));
    }
    clip.value = source?.name ?? '';
    clip.disabled = clip.length < 2;
    clip.onchange = () => layerOperation('clip',clip.value || null);
    byId('clip-tip').textContent = used ? '已有图层剪贴到这里。解除后才能剪贴到其他层。'
      : source && l.visible && l.opacity && !shownLayers.has(l) ? '来源层为空或不可见，剪贴内容也会暂时隐藏。'
      : clip.disabled ? '在自己的底图上方新建一层，就可以往底图里画光影。'
      : '只在下方所选图层的笔迹里显色。整理层序时请让来源留在下方。';
    byId('layer-name').value = l.name;
    byId('layer-index').value = l.order;
    const opacity = byId('layer-opacity');
    opacity.value = l.opacity;
    opacity.oninput = () => byId('layer-pct').textContent = percent(+opacity.value);
    opacity.oninput();
    if (l.locked) for (const el of properties.querySelectorAll('button,input,select')) el.disabled = el.id !== 'layer-lock';
    byId('layer-visible').onclick = () => layerOperation('visible',!l.visible);
    byId('layer-lock').onclick = () => layerOperation('locked',!l.locked);
    byId('layer-alpha').onclick = () => layerOperation('opacity',+opacity.value);
    byId('rename-layer').onclick = () => {
      const name = byId('layer-name').value.trim();
      if (!layerNameOK(name)) return notify('请给图层取 1–32 字的名称，不能包含空格或使用 base。');
      if (name !== layer) layerOperation('rename',name);
    };
    byId('layer-order').onclick = () => {
      const order = byId('layer-index').valueAsNumber;
      if (!Number.isInteger(order) || Math.abs(order) > 100) return notify('顺序应为 −100 到 100 的整数。');
      if (order !== l.order) layerOperation('order',order);
    };
    for (const [id,d] of [['layer-up',1],['layer-down',-1]]) {
      const adjacent = ordered[ordered.indexOf(l)-d];
      const next = adjacent && adjacent.order+d;
      const control = byId(id);
      const crosses = source && (next < source.order || next === source.order && l.seq < source.seq)
        || used && layers.some(c=>c.clipTo===l.seq && (next > c.order || next === c.order && l.seq > c.seq));
      control.disabled = l.locked || !adjacent || Math.abs(next)>100 || !!crosses;
      control.onclick = () => layerOperation('order',next);
    }
  }
  byId('new-layer').onclick = () => {
    const input = byId('new-layer-name'), name = input.value.trim();
    if (!layerNameOK(name)) return notify('图层名可用 1–32 个汉字、字母、数字、短横线或下划线。base 为保留名。');
    if (submit({kind:'layer',op:'new',layer:name})) {
      chooseLayer(name);
      input.value = '';
    }
  };

  function operation(patch) {
    const all = current();
    if (!all.length || !all.every(canEdit)) return notify('请选择自己未锁定的笔迹。');
    return submit({kind:'edit', targets:all.map(s=>s.seq),patch});
  }
  function pathReady(applyingPath = false) {
    if (!canReshape()) {
      // Keep the parser's detailed line number and error visible.
      notify('先等指令预览更新，或修正未完成的指令。',true);
      return false;
    }
    const path = byId('selection-path');
    if (!applyingPath && path?.dataset.changed && path.value !== pathText(current()[0])) {
      notify('请先应用「修改路径」里的改动。',true);
      return false;
    }
    return true;
  }
  const value = id => readNumber(byId(id));
  function transform(copy) {
    try {
      const all = current();
      const dx = value('move-x'), dy = value('move-y');
      const scale = value('scale-selection')/100, rotate = value('rotate-selection');
      if (!copy) return operation({dx,dy,scale,rotate});
      const box = strokeBounds(all);
      const patch = {dx,dy,scale,rotate,pivot:[(box.left+box.right)/2,(box.top+box.bottom)/2]};
      if (!dx && !dy && scale===1 && !rotate) {
        patch.dx = Math.min(10,size.width - box.right);
        patch.dy = Math.min(10,size.height - box.bottom);
      }
      if (all.length > 1) {
        // Group copied members together without linking them to the originals.
        const existing = new Set(strokes.map(s=>s.group));
        let i = history.length + 1;
        while (existing.has('副本'+i)) i++;
        patch.group = '副本'+i;
      }
      const actions = all.map(s=>({kind:'copy',targets:[s.seq],patch}));
      const before = history.length;
      if (submit(actions.length === 1 ? actions[0] : actions)) {
        selected.clear();
        for (const s of history.slice(before)) if (s.kind === 'copy') selected.add(s.seq);
        showSelection();
      }
    } catch (e) { notify(e.message); }
  }

  let displayed, displayedAt;
  function showSelection() {
    const all = current(), first = all[0], summary = byId('selection-panel-button');
    if (displayedAt === revision && all.length === 1 && first === displayed) return;
    displayed = all.length === 1 ? first : undefined;
    displayedAt = revision;
    placeSpot = undefined;
    curves.sync(all.length === 1 && canEdit(first) ? first : null);
    props.replaceChildren();
    highlight(overlay,all);
    summary.hidden = !first;
    if (!first) {
      panel.hidden = true;
      summary.ariaExpanded = 'false';
      return;
    }
    const single = all.length === 1;
    const title = single ? `#${first.seq} · ${owner(first.author)} · 第 ${first.turn_no} 轮` : `已选 ${all.length} 笔`;
    byId('selection-title').textContent = summary.textContent = title;
    const info = document.createElement('div');
    info.className = 'sheet-meta';
    for (const s of all) {
      const item = document.createElement('div');
      const line = s.noStroke ? '无轮廓' :
        `${s.color} · ${round(s.width)} px · ${percent(s.opacity)} · ${capLabels[s.cap ?? 'round']}`;
      const paint = s.fill ? `${fillLabels[s.fill.type]} ${percent(s.fill.opacity)} ${s.fill.colors.join(' ')}` : '';
      const label = single ? '' : `#${s.seq} ${owner(s.author)} 第 ${s.turn_no} 轮`;
      item.textContent = [label,layerLabel(layerOf(s)),s.group && '组 '+s.group,line,
        s.blur && '柔边 '+s.blur,s.soft && '局部柔化 '+round(s.soft.blur),paint].filter(Boolean).join(' · ');
      info.append(item);
    }
    props.append(info);
    if (!all.every(canEdit)) {
      const notice = document.createElement('p');
      notice.textContent = all.some(s=>s.author!==author) ? '对方的笔迹只读。' : '请先解锁所选笔迹所在的图层。';
      props.append(notice);
      return;
    }
    const box = strokeBounds(all), soft = first.soft;
    const sx = soft ? soft.x + (first.clip?.x ?? 0) : (box.left+box.right)/2;
    const sy = soft ? soft.y + (first.clip?.y ?? 0) : (box.top+box.bottom)/2;
    props.insertAdjacentHTML('beforeend',`
      <div class="sheet-row"><select id="destination-layer" aria-label="目标图层"></select>${button('move-layer','移入图层')}</div>
      <details open><summary>移动与变换</summary>
        <div class="sheet-coords">
          ${number('move-x','横移 X',-8192,8192,0)}${number('move-y','纵移 Y',-8192,8192,0)}
          ${number('scale-selection','缩放 %',.1,100000,100)}${number('rotate-selection','旋转 °',-36000,36000,0)}
        </div>
        <div class="sheet-row">${button('apply-transform','应用变换')}${button('copy-selection','复制所选')}</div>
      </details>
      <details id="edit-appearance"><summary>线条与填色</summary>
        <div class="sheet-row"><label>轮廓<input type="color" id="selected-color"></label>${number('selected-width','线宽',1,200,1)}</div>
        <label>轮廓不透明度<input type="range" min="0" max="1" step=".01" id="selected-opacity"><output id="selected-stroke-pct"></output></label>
        ${appearanceMarkup('selected')}
        ${!single ? '<small>只会统一你改动的项目。</small>' : ''}
        <div class="sheet-row">${button('apply-appearance','应用样式')}</div>
      </details>
      <details id="edit-soft"><summary>局部柔化</summary>
        <small>每一笔可调一处，只柔化所选笔迹。越靠近圆边，效果越轻。</small>
        <div class="sheet-coords">
          ${number('soft-x','中心 X',0,size.width,round(sx))}${number('soft-y','中心 Y',0,size.height,round(sy))}
          ${number('soft-radius','半径',1,1024,soft?.radius ?? 100)}${number('soft-blur','强度',.25,48,soft?.blur ?? 8)}
        </div>
        <div class="sheet-row">${button('spot-center','在纸上定中心')}${button('apply-soft','柔化')}${button('clear-soft','移除')}</div>
      </details>
      <details><summary>组合</summary>
        <div class="sheet-row"><input id="group-name" maxlength="32" aria-label="组合名称" placeholder="组合名称">
        ${button('set-group','编组')}${button('unset-group','解组')}</div>
        <small>Alt 单选组内一笔，Shift 加选或取消一笔。</small>
      </details>
      ${single ? `<details id="edit-path"><summary>修改路径</summary>
        <small>${first.points ? '每行一个手绘点 x,y。' : 'M 起点，L 直线，Q 控制点与终点。'}使用当前纸面坐标。</small>
        <textarea id="selection-path" rows="5" aria-label="所选路径" spellcheck="false"></textarea>
        ${button('apply-path','应用路径')}</details>` : ''}`);
    const list = byId('destination-layer');
    list.add(new Option('纸面','base'));
    for (const l of layers) if (l.author===author && !l.locked) list.add(new Option(l.name,l.name));
    list.value = layerOf(first);
    byId('move-layer').onclick = () => operation({layer:list.value});
    byId('apply-transform').onclick = () => transform(false);
    byId('copy-selection').onclick = () => transform(true);
    const spot = byId('edit-soft');
    spot.ontoggle = spot.oninput = spotGuide;
    byId('spot-center').onclick = () => {
      if (!pathReady()) return;
      if (!picking) selectMode(true);
      open();
      notify('在画纸上轻点柔化中心，Esc 退出。');
      placeSpot = (x,y)=>{
        if (x<0 || y<0 || x>size.width || y>size.height) return notify('请点在画纸以内。');
        byId('soft-x').value = round(x);
        byId('soft-y').value = round(y);
        byId('inspector-message').hidden = true;
        open('selection');
      };
    };
    byId('apply-soft').onclick = () => {
      if (!pathReady()) return;
      try {
        const soft = { x:value('soft-x'),y:value('soft-y'),radius:value('soft-radius'),blur:value('soft-blur') };
        if (operation({soft}) && byId('edit-soft')) byId('edit-soft').open = true;
      } catch(e) { notify(e.message); }
    };
    byId('clear-soft').disabled = !all.some(s=>s.soft);
    byId('clear-soft').onclick = () => pathReady() && operation({soft:null});
    byId('selected-color').value = first.color;
    byId('selected-width').value = first.width;
    const opacity = byId('selected-opacity');
    opacity.value = first.opacity ?? 1;
    opacity.oninput = () => { byId('selected-stroke-pct').textContent = percent(+opacity.value); };
    opacity.oninput();
    const fields = appearance('selected',size,false);
    fields.load(first);
    const pen = () => ({color:byId('selected-color').value,width:value('selected-width'),
      opacity:+opacity.value,...fields.read()});
    const initial = pen();
    byId('apply-appearance').onclick = () => {
      try {
        const patch = pen();
        for (const key of Object.keys(patch))
          if (JSON.stringify(patch[key])===JSON.stringify(initial[key])) delete patch[key];
        if (patch.fill) patch.closed = true;
        if (patch.fill===null) patch.noStroke = false;
        if (!Object.keys(patch).length) return notify('请先修改一项画笔设置。');
        if (operation(patch) && byId('edit-appearance')) byId('edit-appearance').open = true;
      } catch(e) { notify(e.message); }
    };
    const group = byId('group-name');
    group.value = first.group ?? ('组合'+first.seq);
    byId('set-group').onclick = () => {
      const name = group.value.trim();
      if (!isName(name) || name==='NONE') return notify('请用 1–32 个汉字、字母、数字、短横线或下划线给组合命名。NONE 为保留名。');
      operation({group:name});
    };
    byId('unset-group').onclick = () => operation({group:null});
    byId('unset-group').disabled = !all.some(s=>s.group);
    if (single) {
      const path = byId('selection-path');
      byId('edit-path').ontoggle = e => {
        if (e.target.open && !path.dataset.changed && !path.value) path.value = pathText(first);
      };
      path.oninput = () => { path.dataset.changed = 'yes'; };
      byId('apply-path').onclick = () => {
        if (!pathReady(true)) return;
        try { operation(readPath(path.value,!!first.points,size)); }
        catch (e) { notify(e.message); }
      };
    }
  }

  function refresh() {
    revision++;
    history = scene();
    const state = resolveScene(history);
    layers = state.layers;
    shownLayers = new Set(visibleLayers(state));
    const hidden = new Set(layers.filter(l=>!shownLayers.has(l)).map(l=>l.author+':'+l.name));
    strokes = state.strokes.filter(s=>!s.erase && !hidden.has(s.author+':'+layerOf(s)));
    testHit = null;
    if (!ownLayer(layer)) layer = 'base';
    byId('layers-panel-button').textContent = '图层 · ' + layerLabel(layer);
    if (!byId('layers-panel').hidden) layerList();
    const ids = new Set(strokes.map(s=>s.seq));
    for (const id of selected) if (!ids.has(id)) selected.delete(id);
    showSelection();
  }
  function hit(point,author,layer) {
    testHit ??= makeHitTest(paintLayers(history),ctx,size);
    return testHit(point,author,layer,3*size.width/paper.getBoundingClientRect().width);
  }
  const selectButton = byId('select-stroke'), multiButton = byId('multi-stroke');
  function selectionHint() {
    byId('sheet-hint').textContent = !picking ? '' : curves.active()
      ? '□ 移锚点 · ● 调弧度 · ◆ 拉弯直线 · Esc 退出'
      : '拖动移动 · Shift 多选 · Ctrl 只选自己 · Esc 退出';
    multiButton.hidden = !picking || curves.active();
  }
  const curves = bindCurveHandles({
    paper, size, toggle:byId('curve-mode'),
    commit(patch) {
      byId('inspector-message').hidden = true;
      return operation(patch);
    },
    allowed() {
      return !busy() && pathReady();
    },
    changed(on) {
      if (on) {
        byId('inspector-message').hidden = true;
        if (!picking) selectMode(true);
        multi = false;
        multiButton.ariaPressed = 'false';
        view.pen();
        open();
      }
      selectionHint();
    },
  });
  let formerMode;
  function selectMode(on) {
    picking = on;
    viewport.classList.toggle('sheet-selecting', picking);
    selectButton.ariaPressed = String(picking);
    selectionHint();
    if (human) byId('find-ink').hidden = !on;
    open();
    if (on) {
      formerMode = document.querySelector('[data-mode][aria-pressed=true]');
      if (formerMode) formerMode.ariaPressed = 'false';
      view.pen();
    }
    else {
      if (formerMode) formerMode.ariaPressed = 'true';
      formerMode = null;
      multi = false;
      multiButton.ariaPressed = 'false';
      selected.clear();
      showSelection();
    }
  }
  function select(seq) {
    selected.clear();
    const action = history[seq - 1];
    const targets = action?.kind === 'edit' ? action.targets : [seq];
    const ids = new Set(strokes.map(s=>s.seq));
    for (const id of targets) if (ids.has(id)) selected.add(id);
    showSelection();
  }
  if (human) byId('find-stroke').onclick = () => {
    select(byId('ink-number').valueAsNumber);
    if (!selected.size) return notify('找不到这笔。请输入尚未删除、图层可见的笔号。');
    open('selection');
  };
  selectButton.onclick = () => selectMode(!picking);
  multiButton.onclick = () => {
    multi = !multi;
    multiButton.ariaPressed = String(multi);
  };
  for (const e of document.querySelectorAll('[data-mode]'))
    e.addEventListener('click',()=>selectMode(false));
  document.addEventListener('keydown', e => {
    if (e.key==='Escape') selectMode(false);
  });
  document.addEventListener('pointerdown', e => {
    if (!root.contains(e.target) && (!picking || !viewport.contains(e.target))) open();
  },true);

  let drag;
  viewport.addEventListener('pointerdown',e=>{
    if (!picking || view.panning() || e.button!==0 || drag) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (busy()) return;
    const paperRect = paper.getBoundingClientRect();
    const sx = size.width/paperRect.width, sy = size.height/paperRect.height;
    const x = (e.clientX-paperRect.left)*sx, y = (e.clientY-paperRect.top)*sy;
    if (placeSpot) return placeSpot(x,y);
    if (curves.begin(e)) return;
    const s = hit([x,y], e.ctrlKey || e.metaKey ? author : undefined);
    if (curves.active() && s && selected.has(s.seq) && !e.shiftKey) return;
    if (!s) {
      selected.clear();
      showSelection();
      open();
      return;
    }
    const add = e.shiftKey || multi;
    const members = !e.altKey && s.group ? strokes.filter(a=>a.group===s.group && a.author===s.author) : [s];
    const remove = add && selected.has(s.seq);
    if (!add && (e.altKey || !selected.has(s.seq))) selected.clear();
    for (const a of members) remove ? selected.delete(a.seq) : selected.add(a.seq);
    showSelection();
    if (!selected.size) return open();
    const rect = viewport.getBoundingClientRect();
    panel.classList.toggle('sheet-dock-left',e.clientX > rect.left + rect.width / 2);
    open('selection');
    if (current().every(canEdit) && !remove && !add) {
      drag = { pointer:e.pointerId, sx, sy, startX:e.clientX, startY:e.clientY };
      viewport.setPointerCapture(e.pointerId);
    }
    if (!remove && s.author === author) locate?.(s.seq);
  },true);
  viewport.addEventListener('pointermove',e=>{
    if (drag?.pointer !== e.pointerId) return;
    if (Math.hypot(e.clientX-drag.startX,e.clientY-drag.startY) < 4 && !drag.moved) return;
    drag.moved = true;
    drag.dx = round((e.clientX-drag.startX)*drag.sx);
    drag.dy = round((e.clientY-drag.startY)*drag.sy);
    overlay.style.transform = `translate(${e.clientX-drag.startX}px,${e.clientY-drag.startY}px)`;
  });
  function release(e) {
    if (!drag || (e.pointerId !== undefined && drag.pointer !== e.pointerId)) return;
    const { moved,dx,dy,pointer } = drag;
    drag = null;
    overlay.style.transform = '';
    if (viewport.hasPointerCapture(pointer)) viewport.releasePointerCapture(pointer);
    if (e.type === 'pointerup' && moved && picking && (dx || dy)) operation({dx,dy});
  }
  for (const event of ['pointerup','pointercancel','lostpointercapture']) viewport.addEventListener(event,release);
  window.addEventListener('blur',release);
  // This snapshot belongs to the private draft only. An unfinished setting
  // must never prevent saving the actual drawing.
  function snapshot() {
    try { return {layer, pen:{...fullPen(),direction:brush.direction()}}; }
    catch { return {layer}; }
  }
  function resume(state) {
    if (state && (picking || selected.size)) selectMode(false);
    if (state?.layer === 'base' || (state?.layer && ownLayer(state.layer))) chooseLayer(state.layer);
    if (!state?.pen) return;
    try {
      if (human) loadPen(brush,state.pen);
      else brush.load(state.pen,state.pen.direction);
    }
    catch { notify('草稿已恢复，请重新选画笔。'); }
  }
  selectMode(false);
  refresh();
  return { style, fitFill, refresh, select, selecting:()=>picking, hit, snapshot, resume,
    symmetry:symmetry.axis, hasReference:reference.hasImage };
}
