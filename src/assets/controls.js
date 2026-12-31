const byId = id => document.getElementById(id);
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

export function mapPoint(event, rect, { width = 1000, height = 700 } = {}) {
  return [(event.clientX - rect.left) / rect.width * width,
    (event.clientY - rect.top) / rect.height * height];
}

export function counter(used) {
  byId('count').textContent = '本轮 ' + used + ' 笔';
}

export function readHistory() {
  return JSON.parse(byId('committed').content.textContent).map(({ round, ...s }) =>
    ({ ...s, turn_no: round }));
}

function sampleSource(surface) {
  const live = byId('live-preview');
  return live && !live.hidden ? live : surface;
}

export function bindView(surface, { drawing = false, locked = () => false, selecting = () => false, hit, moved } = {}) {
  const view = surface.closest('.viewport'), paper = view.querySelector('.paper');
  const width = +view.dataset.w, height = +view.dataset.h;
  const pan = byId('pan'), guide = byId('guide'), grid = byId('grid');
  const viewport = document.querySelector('input[name=viewport]');
  document.body.classList.add('ready');
  view.classList.add('interactive');
  const tools = byId('turn-tools');
  if (tools?.childElementCount) import('./turn-tools.js').then(({bindTurnTools}) => bindTurnTools(tools));
  let scale, x, y, drag, space = false;
  function render() {
    const w = width * scale, h = height * scale;
    const constrain = (v, len, room) => len <= room ? (room - len) / 2 : clamp(v, room - len, 0);
    x = constrain(x, w, view.clientWidth);
    y = constrain(y, h, view.clientHeight);
    Object.assign(paper.style, { width: w + 'px', height: h + 'px', transform: `translate(${x}px,${y}px)` });
    byId('zoom-label').textContent = Math.round(100 * scale) + '%';
    if (viewport) viewport.value = position();
    moved?.();
  }
  const fitScale = () => Math.min((view.clientWidth - 16) / width, (view.clientHeight - 16) / height);
  function fit(factor = 1, cx = .5, cy = .5) {
    scale = clamp(fitScale() * factor, fitScale() / 2, Math.max(8, fitScale() * 4));
    x = view.clientWidth / 2 - width * scale * cx;
    y = view.clientHeight / 2 - height * scale * cy;
    render();
  }
  function zoom(factor, a = view.clientWidth / 2, b = view.clientHeight / 2) {
    if (locked() || drag) return;
    const next = clamp(scale * factor, fitScale() / 2, Math.max(8, fitScale() * 4));
    x = a - (a - x) * next / scale;
    y = b - (b - y) * next / scale;
    scale = next;
    render();
  }
  view.addEventListener('wheel', event => {
    event.preventDefault();
    const rect = view.getBoundingClientRect();
    zoom(Math.exp(clamp(-event.deltaY * (event.deltaMode ? 0.04 : 0.002), -.5, .5)),
      event.clientX - rect.left, event.clientY - rect.top);
    byId('tip').hidden = true;
  }, { passive: false });
  byId('fit').onclick = () => fit();
  byId('in').onclick = () => zoom(1.25);
  byId('out').onclick = () => zoom(0.8);
  byId('fullscreen').onclick = async () => {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await document.querySelector('main').requestFullscreen();
    } catch { byId('fullscreen').textContent = '请用 F11 全屏'; }
  };
  document.addEventListener('fullscreenchange', () => {
    byId('fullscreen').textContent = document.fullscreenElement ? '退出全屏' : '全屏';
  });
  grid.onchange = () => {
    guide.hidden = grid.value === 'off';
    if (!guide.hidden) guide.src = guide.dataset.url + grid.value;
    const field = document.querySelector('input[name=guide]');
    if (field) field.value = grid.value;
  };
  const panning = () => space || pan.ariaPressed === 'true';
  const cursor = () => { if (drawing) surface.style.cursor = panning() ? 'grab' : 'crosshair'; };
  pan.onclick = () => { pan.ariaPressed = String(pan.ariaPressed !== 'true'); cursor(); };
  window.addEventListener('keydown', e => {
    if (e.code !== 'Space' || e.target.closest('textarea,input') ||
        (!view.matches(':hover') && e.target.closest('input,button,select,summary,a'))) return;
    e.preventDefault();
    space = true;
    cursor();
  });
  window.addEventListener('keyup', e => { if (e.code === 'Space') { space = false; cursor(); } });
  view.addEventListener('pointerdown', e => {
    if (e.button === 0 && !panning() && selecting()) return;
    if (e.button !== 1 && !(e.button === 0 && (!drawing || panning() || e.target !== surface))) return;
    e.preventDefault();
    e.stopPropagation();
    if (locked() || drag) return;
    drag = { id: e.pointerId, dx: e.clientX - x, dy: e.clientY - y };
    view.setPointerCapture(e.pointerId);
    view.classList.add('moving');
    byId('tip').hidden = true;
  }, true);
  const lens = byId('lens'), jump = byId('jump');
  const glass = document.createElement('canvas'), hint = document.createElement('small');
  const marker = document.createElement('i');
  glass.width = glass.height = 288;
  glass.id = 'detail-lens';
  hint.id = 'hover-note';
  marker.id = 'coordinate-mark';
  hint.hidden = glass.hidden = marker.hidden = true;
  view.append(glass, hint);
  paper.append(marker);
  lens.onclick = () => {
    lens.ariaPressed = String(lens.ariaPressed !== 'true');
    glass.hidden = true;
  };
  let markTimer;
  byId('jump-go').onclick = () => {
    const a = byId('jump-x').valueAsNumber, b = byId('jump-y').valueAsNumber;
    if (!(a >= 0 && b >= 0 && a <= width && b <= height)) {
      byId('jump-message').textContent = '坐标需要在画纸内。';
      return;
    }
    byId('jump-message').textContent = '';
    jump.open = false;
    fit(Math.max(2.5, scale / fitScale()), a / width, b / height);
    Object.assign(marker.style, { left:a/width*100+'%', top:b/height*100+'%' });
    marker.hidden = false;
    clearTimeout(markTimer);
    markTimer = setTimeout(()=>{ marker.hidden=true; }, 2000);
  };
  jump.addEventListener('keydown', e => {
    if (e.key === 'Enter' && e.target.tagName === 'INPUT') {
      e.preventDefault();
      byId('jump-go').click();
    }
  });
  document.addEventListener('pointerdown',e => { if (!jump.contains(e.target)) jump.open = false; });
  let frame;
  function hideDetails() {
    if (frame) cancelAnimationFrame(frame);
    hint.hidden = glass.hidden = true;
  }
  view.addEventListener('pointermove', e => {
    if (drag?.id === e.pointerId) {
      x = e.clientX - drag.dx;
      y = e.clientY - drag.dy;
      render();
    }
    const [a,b] = mapPoint(e, paper.getBoundingClientRect(), { width, height });
    const inside = a >= 0 && b >= 0 && a <= width && b <= height;
    byId('coord').textContent = inside ? Math.round(a) + ', ' + Math.round(b) : '';
    if (!inside || drag || locked()) return hideDetails();
    if (frame) cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => {
      const ink = hit?.([a,b]);
      hint.hidden = !ink;
      if (ink) hint.textContent = '#' + ink.seq + ' · ' + (ink.author === 'human' ? '先生' : '小龙') +
        ' · 第 ' + ink.turn_no + ' 轮 · ' + (ink.noStroke ? '填色' : ink.color + ' / ' + ink.width + ' px');
      glass.hidden = lens.ariaPressed !== 'true';
      if (!glass.hidden) {
        glass.style.left = e.clientX - view.getBoundingClientRect().left < view.clientWidth / 2
          ? Math.max(4, view.clientWidth-160)+'px' : '14px';
        const ctx = glass.getContext('2d'), span = 48 / scale;
        ctx.fillStyle = '#eae9e4';
        ctx.fillRect(0,0,288,288);
        ctx.drawImage(sampleSource(surface), a-span/2, b-span/2, span, span, 0,0,288,288);
        ctx.strokeStyle = '#5932cc';
        ctx.strokeRect(140,140,8,8);
      }
    });
  });
  view.addEventListener('pointerleave', () => { byId('coord').textContent = ''; hideDetails(); });
  function release() {
    drag = null;
    view.classList.remove('moving');
  }
  for (const type of ['pointerup','pointercancel','lostpointercapture'])
    view.addEventListener(type, e => { if (drag?.id === e.pointerId) release(); });
  window.addEventListener('blur', () => { release(); space = false; cursor(); });
  function restore(position) {
    const saved = position?.split(',').map(Number);
    if (saved?.length === 3 && saved.every(Number.isFinite) && saved.slice(1).every(n => n >= 0 && n <= 1))
      fit(...saved);
    else fit(Number(view.dataset.zoom));
  }
  const position = () => [scale / fitScale(), (view.clientWidth/2-x)/(width*scale), (view.clientHeight/2-y)/(height*scale)].join(',');
  restore(viewport?.value);
  let previous = [view.clientWidth, view.clientHeight];
  new ResizeObserver(() => {
    if (view.clientWidth <= 16 || view.clientHeight <= 16) return;
    if (previous[0] !== view.clientWidth || previous[1] !== view.clientHeight) {
      const cx = (previous[0]/2-x)/(width*scale), cy = (previous[1]/2-y)/(height*scale);
      const factor = scale / Math.min((previous[0]-16)/width, (previous[1]-16)/height);
      previous = [view.clientWidth, view.clientHeight];
      fit(factor,cx,cy);
    }
  }).observe(view);
  return { panning, position, restore, pen() { pan.ariaPressed = 'false'; cursor(); } };
}

export function parseColor(input) {
  const value = input.trim();
  if (/^#[\da-f]{6}$/i.test(value)) return value.toLowerCase();
  const rgb = value.replace(/^rgb\((.*)\)$/i, '$1').split(/\s*,\s*/);
  if (rgb.length === 3 && rgb.every(n => /^\d{1,3}$/.test(n) && +n <= 255))
    return '#' + rgb.map(n => (+n).toString(16).padStart(2, '0')).join('');
}

export function bindPalette(surface) {
  const palette = document.querySelector('.palette'), picker = byId('picker');
  const custom = byId('custom-color'), radio = byId('custom-radio'), recent = byId('recent');
  const opacity = document.querySelector('[name=opacity]');
  const help = byId('color-help');
  const colors = recent.dataset.colors.split(',').filter(Boolean);
  function show(color) {
    palette.querySelector('i').style.background = picker.value = custom.value = color;
    help.textContent = '输入 #RRGGBB 或 RGB 数值，如 32,80,160';
    help.classList.remove('warn');
  }
  function choose(color) {
    radio.checked = true;
    radio.value = color;
    show(color);
    radio.dispatchEvent(new Event('change', { bubbles: true }));
  }
  function updateRecent() {
    recent.replaceChildren(...colors.map(c => {
      const button = document.createElement('button');
      button.style.background = c;
      button.title = c;
      button.type = 'button';
      button.ariaLabel = '最近 ' + c;
      button.onclick = () => choose(c);
      return button;
    }));
    recent.parentElement.hidden = !colors.length;
  }
  updateRecent();
  palette.addEventListener('change', e => {
    if (e.target.name === 'color') show(e.target.value);
  });
  // A canvas starts sampling on pointerdown, before the browser normally
  // dispatches change on a text field. Commit the typed color first.
  document.addEventListener('pointerdown', e => {
    if (document.activeElement === custom && e.target !== custom) custom.blur();
    if (!palette.contains(e.target)) palette.open = false;
  }, true);
  document.addEventListener('keydown', e => { if (e.key === 'Escape') palette.open = false; });
  picker.oninput = () => choose(picker.value);
  custom.onchange = () => {
    const color = parseColor(custom.value);
    if (color) choose(color);
    else {
      help.textContent = '颜色格式不正确，仍用原色。';
      help.classList.add('warn');
    }
  };
  custom.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); custom.blur(); } };
  opacity.oninput = () => { byId('alpha').textContent = Math.round(100 * opacity.value) + '%'; };
  byId('eyedrop').onclick = () => {
    palette.open = false;
    const view = surface.closest('.viewport');
    view.style.cursor = 'copy';
    surface.style.cursor = 'copy';
    const ac = new AbortController();
    function stop() {
      ac.abort();
      view.style.cursor = surface.style.cursor = '';
    }
    document.addEventListener('keydown', e => { if (e.key === 'Escape') stop(); }, { signal: ac.signal });
    document.addEventListener('pointerdown', e => {
      stop();
      if (!view.contains(e.target)) return;
      e.preventDefault();
      e.stopPropagation();
      const { w, h } = view.dataset;
      const [a,b] = mapPoint(e, surface.getBoundingClientRect(), { width: +w, height: +h });
      if (a < 0 || b < 0 || a >= +w || b >= +h) return;
      const sample = document.createElement('canvas');
      sample.width = sample.height = 1;
      const ctx = sample.getContext('2d');
      ctx.drawImage(sampleSource(surface), Math.floor(a), Math.floor(b), 1, 1, 0, 0, 1, 1);
      choose(parseColor([...ctx.getImageData(0,0,1,1).data].slice(0,3).join(',')));
    }, { capture: true, signal: ac.signal });
  };
  return color => {
    if (colors.includes(color)) colors.splice(colors.indexOf(color), 1);
    colors.unshift(color);
    colors.length = Math.min(colors.length, 6);
    updateRecent();
  };
}

if (typeof document !== 'undefined') {
  const form = byId('turn-editor');
  if (form) import('./editor.js').then(({bindEditor}) =>
    bindEditor(form, {bindView, bindPalette, counter, readHistory})).catch(error => {
    byId('preview-status').textContent = '实时预览未启动。请保留指令并使用私密试画。';
    console.error(error);
  });
}
