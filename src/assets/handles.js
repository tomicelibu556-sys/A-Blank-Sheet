// The inspector edits the resolved shape on today's paper. Do not attach
// selection state to the historical path, or round its untouched samples.
export function curvePath(stroke) {
  const { x = 0, y = 0 } = stroke.clip ?? {};
  const commands = stroke.points
    ? stroke.points.map(([a,b],i) => [i ? 'L' : 'M',x+a,y+b])
    : stroke.commands.map(([op,a,b,c,d]) => op === 'Q' ? [op,x+a,y+b,x+c,y+d] : [op,x+a,y+b]);
  return { commands, freehand:!!stroke.points, closed:!!(stroke.closed || stroke.fill) };
}

const end = c => c.slice(-2);
const same = (a,b) => a.at(-2) === b.at(-2) && a.at(-1) === b.at(-1);
const pageSize = 16;

// Hide densely spaced line samples between handles, never a Q or its start.
// The complete path stays available for editing and replay. A pointerup
// often repeats the last sample, so treat coincident neighbours as one knot.
export function curveKnots({commands,closed,freehand}, spacing) {
  const knots = [0];
  let length = 0;
  for (let i=1; i<commands.length; i++) {
    const c = commands[i], prev = commands[i-1], next = commands[i+1];
    length += Math.hypot(c.at(-2)-prev.at(-2),c.at(-1)-prev.at(-1));
    if (c[0] === 'L') {
      if (same(c,commands[knots.at(-1)]) && !length) continue;
      if (next?.[0] === 'L' && length < spacing && (freehand || commands.length > pageSize+1)) {
        // Keep corners and reversals. A vector's intermediate L can only
        // disappear from the display if it is exactly on the same line.
        const a = commands[knots.at(-1)];
        const x = c[1]-a.at(-2), y = c[2]-a.at(-1), u = next[1]-c[1], v = next[2]-c[2];
        const dot = x*u+y*v;
        if (dot > 0 && Math.abs(x*v-y*u) <= dot*(freehand ? .35 : 0)) continue;
      }
    }
    knots.push(i);
    length = 0;
  }
  // A closed shape may have an implicit straight edge supplied by Z.
  if (closed && !same(commands[0],commands.at(-1))) knots.push(commands.length);
  return knots;
}

function segment(path, from, to) {
  const { commands } = path;
  const a = end(commands[from]), c = commands[to] ?? ['L',...end(commands[0])];
  const b = end(c);
  return c[0] === 'Q'
    ? { type:'control', from, to, a, b, point:c.slice(1,3) }
    : { type:'bend', from, to, a, b, point:[(a[0]+b[0])/2,(a[1]+b[1])/2] };
}

function anchor({commands}, index) {
  const point = end(commands[index]);
  let last = index;
  while (commands[last+1]?.[0] === 'L' && same(commands[last+1],point)) last++;
  return { type:'anchor', index, last, point };
}

export function curvePage(path, knots, page = 0) {
  const start = page * pageSize, stop = Math.min(knots.length-1,start+pageSize);
  const handles = [anchor(path,knots[start])];
  for (let i=start+1; i<=stop; i++) {
    handles.push(segment(path,knots[i-1],knots[i]));
    if (knots[i] < path.commands.length) handles.push(anchor(path,knots[i]));
  }
  // An explicit return to M on a closed outline is a shared anchor.
  // Keep its incoming and outgoing edges together, even across pages.
  const tail = knots.at(-1);
  if (tail && path.closed && path.commands[tail] && same(path.commands[0],path.commands[tail])) {
    if (!start) handles[0].tail = tail;
    if (stop === knots.length-1) {
      handles.pop();
      if (start) handles.push({...anchor(path,0),tail});
    }
  }
  return handles;
}

// Generate one ordinary EDIT patch only on release. Moving samples keeps a
// freehand path. Pulling a diamond replaces just that span by an exact Q.
export function curvePatch(path, handle, point) {
  if (same(handle.point,point)) return;
  const commands = path.commands.slice();
  if (handle.type === 'anchor') {
    const replace = i => { commands[i] = [...commands[i].slice(0,-2),...point]; };
    for (let i=handle.index; i<=handle.last; i++) replace(i);
    if (handle.tail) for (let i=handle.tail; i<commands.length; i++) replace(i);
    if (path.freehand) return { points:commands.map(end) };
  } else if (handle.type === 'control') {
    commands[handle.to] = ['Q',...point,...handle.b];
  } else {
    commands.splice(handle.from + 1,handle.to - handle.from,['Q',...point,...handle.b]);
  }
  return {commands};
}

// Only redraw the changed edges while pulling a handle. Even a very long
// line needs at most two segments for the live outline.
export function curvePreview({commands,closed}, handle, point) {
  if (handle.type !== 'anchor') return 'M'+handle.a+' Q'+point+' '+handle.b;
  const {index,last,tail} = handle;
  const incoming = commands[tail ?? index];
  if (tail === last+1) return 'M'+point+' Q'+incoming.slice(1,3)+' '+point;
  const before = commands[(tail ?? index)-1] ?? (closed && commands.at(-1));
  const after = commands[last+1] ?? (closed && ['L',...end(commands[0])]);
  let d = 'M'+point;
  if (before) d = 'M'+end(before)+(incoming[0]==='Q' ? ' Q'+incoming.slice(1,3)+' ' : ' L')+point;
  if (after) d += ' '+after.join(' ');
  return d;
}

const labels = {anchor:'移动锚点',control:'调整控制点',bend:'把这段拉成曲线'};
const arrows = {ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]};

export function bindCurveHandles({paper,size,toggle,allowed,commit,changed}) {
  const viewport = paper.closest('.viewport');
  const layer = document.createElement('div');
  layer.id = 'curve-handles';
  layer.innerHTML = '<svg aria-hidden="true" preserveAspectRatio="none">' +
    '<path class="curve-guides"/><path class="curve-halo"/><path class="curve-preview"/></svg><div></div>';
  const [svg,buttons] = layer.children;
  const [guides,halo,preview] = svg.children;
  svg.setAttribute('viewBox','0 0 '+size.width+' '+size.height);
  paper.append(layer);
  const pages = document.createElement('span');
  pages.id = 'curve-pages';
  pages.innerHTML = '<button type="button" aria-label="上一段路径">‹</button>' +
    '<input aria-label="路径页码" type="number" min="1" step="1"><small></small>' +
    '<button type="button" aria-label="下一段路径">›</button>';
  toggle.after(pages);
  const [prev,jump,label,next] = pages.children;
  let enabled = false, stroke, path, drag, handles, page = 0, knots;
  const position = (button,[x,y]) => {
    button.style.left = x/size.width*100+'%';
    button.style.top = y/size.height*100+'%';
  };
  function draw(moving, point) {
    let lines = '';
    for (const h of handles) {
      if (h.type === 'anchor') continue;
      const i = moving?.index;
      const a = i === h.from ? point : h.a;
      const b = i === h.to || moving?.tail === h.to || (i === 0 && h.to === path.commands.length) ? point : h.b;
      if (h.type === 'control' || h === moving)
        lines += 'M'+a+' L'+(h === moving ? point : h.point)+' '+b;
      else if (moving?.type === 'anchor' || !moving)
        position(h.button,[(a[0]+b[0])/2,(a[1]+b[1])/2]);
    }
    guides.setAttribute('d',lines);
    const d = moving ? curvePreview(path,moving,point) : '';
    halo.setAttribute('d',d);
    preview.setAttribute('d',d);
    if (moving) position(moving.button,point);
  }
  function render() {
    const count = Math.max(1,Math.ceil((knots.length-1)/pageSize));
    page = Math.min(count-1,Math.max(0,page));
    pages.hidden = count === 1;
    jump.value = page+1;
    jump.max = count;
    label.textContent = '/ '+count;
    prev.disabled = !page;
    next.disabled = page === count-1;
    handles = curvePage(path,knots,page);
    buttons.replaceChildren(...handles.map(h=>{
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.handle = h.type;
      button.dataset.index = h.index ?? h.to;
      button.title = labels[h.type]+' · '+(+button.dataset.index+1);
      button.ariaLabel = button.title;
      position(button,h.point);
      h.button = button;
      return button;
    }));
    draw();
  }
  function resize() {
    if (!enabled || drag) return;
    const scale = paper.getBoundingClientRect().width/size.width;
    knots = curveKnots(path,36/scale);
    render();
  }
  new ResizeObserver(resize).observe(paper);
  prev.onclick = () => { if (!drag) { page--; render(); } };
  next.onclick = () => { if (!drag) { page++; render(); } };
  jump.onchange = () => {
    if (!enabled || drag || !jump.validity.valid || !jump.value) jump.value = page+1;
    else if (jump.valueAsNumber !== page+1) { page = jump.valueAsNumber-1; render(); }
  };
  jump.onkeydown = e => { if (e.key === 'Enter' && !e.isComposing) jump.onchange(); };

  function sync(selected, on = enabled && stroke?.seq === selected?.seq) {
    cancel();
    const was = enabled;
    enabled = !!(selected && on);
    stroke = selected;
    toggle.hidden = !selected;
    toggle.ariaPressed = String(enabled);
    layer.hidden = !enabled;
    viewport.classList.toggle('curve-editing',enabled);
    if (was !== enabled) changed(enabled);
    if (enabled) {
      path = curvePath(stroke);
      resize();
    } else {
      path = handles = knots = null;
      page = 0;
      pages.hidden = true;
      buttons.replaceChildren();
    }
  }
  toggle.onclick = () => {
    if (enabled || allowed()) sync(stroke,!enabled);
  };
  function begin(e) {
    if (!enabled) return false;
    if (drag) return true;
    const rect = paper.getBoundingClientRect();
    let handle, distance = e.pointerType === 'touch' ? 19 : 12;
    for (const h of handles) {
      const d = Math.hypot(e.clientX-rect.left-h.point[0]*rect.width/size.width,
        e.clientY-rect.top-h.point[1]*rect.height/size.height);
      // Buttons are painted in page order. A control can coincide exactly
      // with its anchor, so a tie belongs to the last (visible) button.
      if (d <= distance) { handle = h; distance = d; }
    }
    if (!handle) return false;
    if (!allowed()) return true;
    drag = {handle, pointer:e.pointerId, x:e.clientX, y:e.clientY, rect};
    viewport.setPointerCapture(e.pointerId);
    return true;
  }
  const shift = (n,delta,max) => delta ? Math.min(max,Math.max(0,Math.round((n+delta)*100)/100)) : n;
  function move(e) {
    if (drag?.pointer !== e.pointerId) return;
    const {handle,rect,x,y} = drag;
    if (Math.hypot(e.clientX-x,e.clientY-y)<2) {
      if (drag.point) {
        drag.point = null;
        handle.button.classList.remove('pulling');
        viewport.classList.remove('curve-pulling');
        position(handle.button,handle.point);
        draw();
      }
      return;
    }
    const r = paper.getBoundingClientRect();
    const dx = (e.clientX-r.left)/r.width - (x-rect.left)/rect.width;
    const dy = (e.clientY-r.top)/r.height - (y-rect.top)/rect.height;
    drag.point = [shift(handle.point[0],dx*size.width,size.width),
      shift(handle.point[1],dy*size.height,size.height)];
    handle.button.classList.add('pulling');
    viewport.classList.add('curve-pulling');
    draw(handle,drag.point);
  }
  function cancel() {
    if (!drag) return false;
    const {pointer} = drag;
    drag = null;
    viewport.classList.remove('curve-pulling');
    if (viewport.hasPointerCapture(pointer)) viewport.releasePointerCapture(pointer);
    return true;
  }
  function apply(handle,point) {
    if (!point || !allowed()) return false;
    const patch = curvePatch(path,handle,point);
    return patch && commit(patch);
  }
  function release(e) {
    if (!drag || (e.pointerId !== undefined && drag.pointer !== e.pointerId)) return;
    if (e.type === 'pointerup') move(e);
    const {handle,point} = drag;
    cancel();
    if (e.type !== 'pointerup' || !apply(handle,point)) resize();
  }
  viewport.addEventListener('pointermove',move);
  for (const event of ['pointerup','pointercancel','lostpointercapture']) viewport.addEventListener(event,release);
  window.addEventListener('blur',release);
  buttons.addEventListener('keydown',e=>{
    const delta = arrows[e.key];
    if (!delta || drag || e.ctrlKey || e.metaKey || e.altKey) return;
    const slot = handles.findIndex(h=>h.button === e.target);
    if (slot < 0) return;
    e.preventDefault();
    const h = handles[slot], step = e.shiftKey ? 10 : 1;
    if (apply(h,[shift(h.point[0],step*delta[0],size.width),shift(h.point[1],step*delta[1],size.height)]))
      handles?.[slot]?.button.focus({preventScroll:true});
  });
  return {sync,begin,active:()=>enabled};
}
