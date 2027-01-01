import { inRange, isFill } from '../protocol.mjs';
import { bounds, paintLayers } from './scene.js';

// Paper coordinates have y pointing down. Zero is horizontal and positive
// angles turn clockwise. Compute the reflection once for each gesture.
export function reflectAcross({x,y,angle}) {
  const radians = (angle % 180) * Math.PI / 90;
  const clean = n => Math.abs(n - Math.round(n)) < 1e-10 ? Math.round(n) || 0 : n;
  const c = Math.cos(radians), s = Math.sin(radians);
  const a = angle%45 ? c : clean(c), b = angle%45 ? s : clean(s);
  const dx = x - x*a - y*b, dy = y + y*a - x*b;
  return (u,v) => [clean(dx + u*a + v*b), clean(dy + u*b - v*a)];
}

export function mirrorFill(fill, reflect) {
  const [x,y,u,v] = fill.coords;
  const coords = fill.type === 'linear' ? [...reflect(x,y),...reflect(u,v)]
    : fill.type === 'radial' ? [...reflect(x,y),u] : [];
  return {...fill,colors:[...fill.colors],coords};
}

export function mirrorBrushFill({fill,points}, axis, reflect, size, automatic) {
  const inside = ([x,y]) => inRange(x,0,size.width) && inRange(y,0,size.height);
  const valid = f => isFill(f) && (!f.coords.length || inside(f.coords))
    && (f.type !== 'linear' || inside(f.coords.slice(2)));
  const twin = mirrorFill(fill,reflect);
  if (valid(twin)) return twin;
  if (!automatic) return;
  // A rotated bounding box can protrude even though every sample fits.
  // Fit to the extreme *samples* along the chosen direction in that case.
  // A tap has no extent yet, so use the axis as the second reference.
  const [x,y,u,v] = fill.coords;
  function fit(coords) {
    const source = {...fill,coords}, other = mirrorFill(source,reflect);
    if (!valid(source) || !valid(other)) return;
    fill.coords = coords;
    return other;
  }
  const [a,b] = points[0];
  if (fill.type === 'radial') return fit([a,b,u]);
  let left = points[0], right = left, min = Infinity, max = -Infinity;
  for (const p of points) {
    const projection = (u-x)*p[0]+(v-y)*p[1];
    if (projection < min) { min=projection; left=p; }
    if (projection > max) { max=projection; right=p; }
  }
  const r = axis.angle*Math.PI/180, dx = Math.cos(r), dy = Math.sin(r);
  return fit([left[0],left[1],right[0],right[1]]) || fit([a,b,axis.x,axis.y])
    || fit([a,b,a+dx,b+dy]) || fit([a,b,a-dx,b-dy]);
}

export function mirrorVector(stroke, axis) {
  const reflect = reflectAcross(axis);
  const copy = {...stroke, commands:stroke.commands.map(([op,x,y,u,v]) =>
    op === 'Q' ? [op,...reflect(x,y),...reflect(u,v)] : [op,...reflect(x,y)])};
  if (stroke.fill) copy.fill = mirrorFill(stroke.fill,reflect);
  if (stroke.soft) {
    const [x,y] = reflect(stroke.soft.x,stroke.soft.y);
    copy.soft = {...stroke.soft,x,y};
  }
  return copy;
}

// A new vector has no historical mask references. Never silently restore
// erased ink. Inspect the same active suffix and transformed cuts used by
// the renderer, allowing unrelated erasers elsewhere on the same layer.
export function mayHaveCuts(history, seq) {
  for (const {runs} of paintLayers(history)) for (const {strokes,mask} of runs) {
    const stroke = strokes.find(s=>s.seq===seq);
    if (!stroke) continue;
    if (!mask) return false;
    const box = bounds(stroke);
    for (let cut=mask; cut; cut=cut.next) {
      const {left,right,top,bottom} = bounds(cut.stroke);
      const [a,b,c,d,x,y] = cut.matrix ?? [1,0,0,1,0,0];
      const xs = [], ys = [];
      for (const u of [left,right]) for (const v of [top,bottom]) {
        xs.push(a*u+c*v+x);
        ys.push(b*u+d*v+y);
      }
      // Allow a pixel for partially covered edges.
      if (Math.min(...xs)<=box.right+1 && Math.max(...xs)>=box.left-1 &&
          Math.min(...ys)<=box.bottom+1 && Math.max(...ys)>=box.top-1) return true;
    }
    return false;
  }
  return true;
}

// Emit a complete new block in the editor. Its coordinates are independent
// of the source's future edits and of any earlier paper expansion.
export function mirrorBlock(stroke, axis) {
  const {x=0,y=0} = stroke.clip ?? {};
  const result = {kind:'vector', mirror:{...axis},opacity:stroke.opacity ?? 1};
  for (const key of ['layer','color','width','cap','blur','closed','noStroke'])
    if (stroke[key] !== undefined) result[key] = stroke[key];
  if (stroke.fill) result.fill = mirrorFill(stroke.fill,(a,b)=>[a+x,b+y]);
  if (stroke.soft) result.soft = {...stroke.soft,x:stroke.soft.x+x,y:stroke.soft.y+y};
  result.commands = stroke.commands.map(([op,a,b,c,d]) =>
    op === 'Q' ? [op,a+x,b+y,c+x,d+y] : [op,a+x,b+y]);
  return result;
}

const byId = id => document.getElementById('symmetry-'+id);
const clamp = (n,max) => Math.max(0,Math.min(n,max));
const round = n => Math.round(n*100)/100;

export function bindSymmetry({human,paper,size,view,current,canEdit,pathReady,busy,notify,submit,select,open,scene}) {
  const {width,height} = size;
  const center = {x:width/2,y:height/2};
  const axis = {...center,angle:90};
  let adjusting = false, drag;
  document.getElementById('layers-panel-button').insertAdjacentHTML('afterend',`
    <button type="button" id="symmetry-panel-button">对称轴</button>
    <button type="button" id="symmetry-done" hidden>调轴完成</button>`);
  document.getElementById('studio-tools').insertAdjacentHTML('beforeend',`
    <section class="sheet-panel" id="symmetry-panel" hidden>
      <div class="sheet-title"><label><input type="checkbox" id="symmetry-on" autocomplete="off">
        <strong>${human ? '对称落笔' : '显示对称轴'}</strong></label>
        <button type="button" id="close-symmetry">收起</button></div>
      <div class="sheet-row">
        <button type="button" id="symmetry-vertical">竖轴</button>
        <button type="button" id="symmetry-horizontal">横轴</button>
        <button type="button" id="symmetry-center">居中</button>
        <button type="button" id="symmetry-adjust">拖动调轴</button>
      </div>
      <div class="sheet-coords">
        <label>轴心 X<input type="number" id="symmetry-x" min="0" max="${width}" step="any"></label>
        <label>轴心 Y<input type="number" id="symmetry-y" min="0" max="${height}" step="any"></label>
        <label>角度 °<input type="number" id="symmetry-angle" min="-36000" max="36000" step="any"></label>
        <input id="symmetry-slider" aria-label="旋转对称轴" type="range" min="-180" max="180" step=".5">
      </div>
      <small>从水平顺时针量角。拖圆心移动，拖箭头旋转。</small>
      ${human ? '<p>启用后，画笔同时画两笔，撤销一次退回两笔。选择、橡皮和整笔删除只改一侧。</p>'
        : `<div class="sheet-row"><button type="button" id="symmetry-copy">追加所选笔的镜像</button></div>
        <small>先选自己未擦除的一笔。也可在新笔的 M 前加入下行，只镜像这一笔。</small>
        <code id="symmetry-command"></code>`}
    </section>`);
  const enabled = byId('on'), toggle = byId('panel-button'), done = byId('done');
  const guide = document.createElement('div');
  guide.id = 'symmetry-guide';
  guide.innerHTML = `<svg aria-hidden="true" viewBox="0 0 ${width} ${height}" preserveAspectRatio="none"><path/><path/></svg>
    <span id="symmetry-move" title="移动对称轴">+</span><span id="symmetry-turn" title="旋转对称轴">↻</span>`;
  paper.append(guide);
  const position = (handle,x,y) => {
    handle.style.left = x/width*100+'%';
    handle.style.top = y/height*100+'%';
  };
  function handles() {
    if (!adjusting) return;
    const {x,y,angle} = axis, radians = angle*Math.PI/180;
    // At a corner, rounding residue must not shorten a vertical axis to zero.
    const c = Math.abs(angle % 180) === 90 ? 0 : Math.cos(radians);
    const s = angle % 180 === 0 ? 0 : Math.sin(radians);
    const edge = (v,d,max) => d>0 ? (max-v)/d : d<0 ? -v/d : Infinity;
    const length = sign => Math.min(edge(x,c*sign,width),edge(y,s*sign,height));
    const a = length(1), b = length(-1);
    const scale = paper.getBoundingClientRect().width / width;
    const d = Math.min(Math.max(a,b)*.8,110/scale)*(a>b ? 1 : -1);
    position(byId('move'),x,y);
    position(byId('turn'),x+c*d,y+s*d);
    byId('turn').hidden = Math.abs(d*scale)<32;
  }
  function refresh(source) {
    const {x,y,angle} = axis;
    for (const key of ['x','y','angle']) if (source !== byId(key)) byId(key).value = axis[key];
    if (source !== byId('slider')) byId('slider').value = angle%180;
    if (!human) byId('command').textContent = `MIRROR ${x},${y} ${angle}`;
    guide.hidden = !enabled.checked;
    toggle.textContent = enabled.checked ? (human ? '对称落笔 · 开' : '对称轴 · 开') : '对称轴';
    toggle.classList.toggle('showing-axis',enabled.checked);
    if (guide.hidden) return;
    const r = Math.hypot(width,height), dx = r*Math.cos(angle*Math.PI/180), dy = r*Math.sin(angle*Math.PI/180);
    for (const path of guide.querySelectorAll('path')) path.setAttribute('d',`M${x-dx} ${y-dy}L${x+dx} ${y+dy}`);
    handles();
  }
  function invalidAxis() {
    for (const key of ['x','y','angle']) {
      const field = byId(key);
      if (!field.value || !field.validity.valid)
        return `对称轴的${field.parentElement.textContent}须在 ${field.min} 到 ${field.max} 之间。`;
    }
  }
  for (const key of ['x','y','angle','slider']) {
    const input = byId(key);
    input.oninput = () => {
      if (!input.value || !input.validity.valid) return;
      axis[key==='slider'?'angle':key] = input.valueAsNumber;
      refresh(input);
    };
    input.onchange = () => {
      const error = invalidAxis();
      if (error) notify(error);
    };
  }
  enabled.onchange = () => refresh();
  byId('vertical').onclick = () => { axis.angle = 90; refresh(); };
  byId('horizontal').onclick = () => { axis.angle = 0; refresh(); };
  byId('center').onclick = () => { Object.assign(axis,center); refresh(); };
  if (!human) byId('copy').onclick = () => {
    if (busy() || !pathReady()) return;
    const error = invalidAxis();
    if (error) return notify(error);
    const all = current(), stroke = all[0];
    if (all.length !== 1 || !canEdit(stroke) || !stroke.commands)
      return notify('请先选择自己未锁定的一笔。');
    if (mayHaveCuts(scene(),stroke.seq))
      return notify('这笔不可见或可能有擦痕。请先恢复擦痕，或选择另一笔。');
    if (submit(mirrorBlock(stroke,axis))) {
      document.getElementById('inspector-message').hidden = true;
      select(scene().at(-1).seq);
      open();
    }
  };

  // In ordinary drawing and selection mode the entire guide is transparent
  // to pointer events. Even a stroke starting exactly on the axis is ink.
  function finishDrag() {
    if (!drag) return;
    const {id} = drag;
    drag = null;
    if (paper.hasPointerCapture(id)) paper.releasePointerCapture(id);
  }
  function adjust(on) {
    finishDrag();
    adjusting = on;
    done.hidden = !on;
    guide.classList.toggle('adjusting-axis',on);
    if (on) {
      enabled.checked = true;
      view.pen();
      open();
    }
    refresh();
  }
  byId('adjust').onclick = () => { if (!busy()) adjust(true); };
  done.onclick = () => adjust(false);
  new ResizeObserver(handles).observe(paper);
  function move(e) {
    if (e.pointerId !== drag?.id) return;
    const box = paper.getBoundingClientRect();
    const x = (e.clientX-box.left)*width/box.width + drag.dx;
    const y = (e.clientY-box.top)*height/box.height + drag.dy;
    if (drag.rotate) {
      if (Math.hypot(x-axis.x,y-axis.y)<1) return;
      const angle = Math.atan2(y-axis.y,x-axis.x)*180/Math.PI;
      axis.angle = round(angle - Math.round((angle-drag.angle)/180)*180);
    } else {
      axis.x = clamp(round(x),width);
      axis.y = clamp(round(y),height);
    }
    refresh();
  }
  document.addEventListener('pointerdown',e=>{
    if (!adjusting || e.button!==0 || view.panning() || paper.closest('.comparing')) return;
    if (!paper.contains(e.target)) {
      if (e.target !== done) adjust(false);
      return;
    }
    e.preventDefault();
    e.stopImmediatePropagation();
    if (drag || busy()) return;
    drag = {id:e.pointerId,rotate:e.target===byId('turn'),angle:axis.angle%180,dx:0,dy:0};
    paper.setPointerCapture(e.pointerId);
    if (e.target===byId('move')) {
      const box = paper.getBoundingClientRect();
      drag.dx = axis.x - (e.clientX-box.left)*width/box.width;
      drag.dy = axis.y - (e.clientY-box.top)*height/box.height;
    } else if (!drag.rotate) move(e);
  },true);
  paper.addEventListener('pointermove',move);
  for (const name of ['pointerup','pointercancel','lostpointercapture'])
    paper.addEventListener(name,e=>{ if (e.pointerId === drag?.id) finishDrag(); });
  document.addEventListener('keydown',e=>{
    if (!adjusting || e.key!=='Escape') return;
    e.stopImmediatePropagation();
    adjust(false);
  },true);
  window.addEventListener('blur',finishDrag);
  refresh();
  return {axis() {
    if (!enabled.checked) return null;
    const error = invalidAxis();
    if (error) throw new Error(error);
    return {...axis};
  }};
}
