// Check the container and its declared pixel cost before decoding a local
// raster. A filename or MIME type alone would also admit unrelated files.
const unsupported = '请选择完整的 PNG、JPEG 或 WebP 图片。';
const tooLarge = '请先缩小图片，单边最多 8192 像素，共不超过 2400 万像素。';
function checkSize(width,height) {
  if (!width || !height) throw new Error(unsupported);
  if (width>8192 || height>8192 || width*height>24_000_000) throw new Error(tooLarge);
}

export function referenceHeader(buffer) {
  const header = new DataView(buffer);
  const byte = i=>header.getUint8(i);
  const word = i=>header.getUint16(i);
  const code = i=>header.getUint32(i);
  function source(type,width,height) {
    checkSize(width,height);
    return {type,width,height};
  }
  const n = buffer.byteLength;
  if (n>=24 && code(0)===0x89504e47 && code(4)===0x0d0a1a0a &&
      code(8)===13 && code(12)===0x49484452)
    return source('image/png',code(16),code(20));
  if (n>=30 && code(0)===0x52494646 && code(8)===0x57454250) {
    const chunk = code(12);
    if (chunk===0x56503858) // VP8X
      return source('image/webp',1+(header.getUint32(23,true)>>>8),1+(header.getUint32(26,true)>>>8));
    if (chunk===0x5650384c && byte(20)===0x2f) { // VP8L
      const bits = header.getUint32(21,true);
      return source('image/webp',1+(bits&0x3fff),1+((bits>>>14)&0x3fff));
    }
    if (chunk===0x56503820 && word(23)===0x9d01 && byte(25)===0x2a) // VP8
      return source('image/webp',header.getUint16(26,true)&0x3fff,header.getUint16(28,true)&0x3fff);
  }
  if (n>=4 && word(0)===0xffd8) {
    // Skip length-delimited JPEG metadata, including EXIF thumbnails.
    let i = 2;
    while (i<n && byte(i)===0xff) {
      while (i<n && byte(i)===0xff) i++;
      if (i+3>n) break;
      const marker = byte(i++), length = word(i);
      if (length<2 || marker===0xda || marker===0xd9) break;
      if ([0xc0,0xc1,0xc2,0xc3,0xc5,0xc6,0xc7,0xc9,0xca,0xcb,0xcd,0xce,0xcf].includes(marker)) {
        if (length<8 || i+8>n) break;
        return source('image/jpeg',word(i+5),word(i+3));
      }
      i += length;
    }
  }
  throw new Error(unsupported);
}

export function referenceSize({width,height}) {
  checkSize(width,height);
  const scale = Math.min(1,4096/Math.max(width,height),Math.sqrt(8_000_000/(width*height)));
  return {width:Math.max(1,Math.floor(width*scale)),height:Math.max(1,Math.floor(height*scale))};
}

// Coordinates are on the paper. Even a large enlargement may be dragged
// past the edges, leaving a small piece in reach until a reset.
export function referenceBox(size,image,scale,{x=size.width/2,y=size.height/2}={}) {
  const fit = Math.min(size.width/image.width,size.height/image.height)*scale;
  const width = image.width*fit, height = image.height*fit;
  function limit(center,length,room) {
    const overhang = Math.max(0,length/2-16);
    return Math.max(-overhang,Math.min(room+overhang,center));
  }
  return {x:limit(x,width,size.width),y:limit(y,height,size.height),width,height};
}

export function bindReference({root,paper,size,view,open}) {
  root.querySelector('#sheet-hint').insertAdjacentHTML('beforebegin', `<span id="reference-tools">
    <button type="button" id="reference-panel-button">参考图</button>
    <button type="button" id="reference-move" hidden aria-label="移动参考图" aria-pressed="false">移动</button>
    <button type="button" id="reference-toggle" hidden>隐藏</button>
  </span>`);
  root.insertAdjacentHTML('beforeend', `<section class="sheet-panel" id="reference-panel" hidden>
    <div class="sheet-title"><strong>私人参考图</strong><button type="button" id="close-reference">收起</button></div>
    <small>仅本页可见，不上传，也不存入草稿、画作或回放。刷新、离开或交棒后清除。</small>
    <div class="sheet-row">
      <button type="button" class="primary" id="reference-import">导入图片</button>
      <button type="button" id="reference-fit" hidden>居中适配</button>
      <button type="button" id="reference-remove" hidden>移除</button>
    </div>
    <div id="reference-options" hidden>
      <label>缩放<input id="reference-scale" aria-label="参考图缩放" type="range" min="5" max="400" value="100" autocomplete="off">
        <output for="reference-scale"></output></label>
      <label>不透明度<input id="reference-opacity" aria-label="参考图不透明度" type="range" min="0" max="100" value="40" autocomplete="off">
        <output for="reference-opacity"></output></label>
      <small>点工具栏的「移动」后在纸上拖动，用方向键微调。按 Esc 或点「完成」继续画。</small>
    </div>
    <small id="reference-formats">PNG、JPEG 或 WebP，文件最大 16 MB。</small>
    <small id="reference-message" role="status"></small>
  </section>`);
  const get = id=>root.querySelector('#reference-'+id);
  const move = get('move'), toggle = get('toggle'), choose = get('import'), note = get('message');
  const scale = get('scale'), opacity = get('opacity'), fit = get('fit'), remove = get('remove');
  const viewport = paper.closest('.viewport');
  const layer = document.createElement('div');
  layer.id = 'reference-layer';
  layer.setAttribute('aria-hidden','true');
  paper.querySelector('#guide').before(layer);
  // Outside the editor form. The browser's file control is cleared before
  // the first await, and even a temporary blob URL is unnecessary.
  const picker = document.createElement('input');
  Object.assign(picker,{type:'file',id:'reference-file',accept:'image/png,image/jpeg,image/webp',
    autocomplete:'off',hidden:true});
  document.querySelector('main').append(picker);
  let version = 0, loading = false, moving = false, drag, canvas, box;
  function place(center=box) {
    if (!canvas) return;
    box = referenceBox(size,canvas,+scale.value/100,center);
    const pct = (n,total)=>100*n/total+'%';
    Object.assign(canvas.style,{left:pct(box.x,size.width),top:pct(box.y,size.height),
      width:pct(box.width,size.width),height:pct(box.height,size.height),opacity:+opacity.value/100});
    for (const field of [scale,opacity]) field.nextElementSibling.textContent = field.value+'%';
  }
  function show(visible) {
    layer.hidden = !visible;
    get('formats').hidden = !!canvas;
    get('options').hidden = fit.hidden = move.hidden = toggle.hidden = !canvas;
    remove.hidden = !canvas && !loading;
    move.disabled = !visible;
    toggle.textContent = visible ? '隐藏' : '显示';
    toggle.ariaLabel = toggle.title = toggle.textContent+'参考图';
    choose.textContent = canvas ? '更换图片' : '导入图片';
  }
  function endDrag() {
    if (!drag) return;
    const {id} = drag;
    drag = null;
    if (viewport.hasPointerCapture(id)) viewport.releasePointerCapture(id);
  }
  function setMoving(on) {
    endDrag();
    moving = on;
    move.textContent = on ? '完成' : '移动';
    move.ariaPressed = String(on);
    move.ariaLabel = on ? '完成移动参考图' : '移动参考图';
    move.title = on ? '拖动参考图，方向键微调，Esc 完成' : '移动参考图';
    viewport.classList.toggle('reference-moving',on);
    if (on) { open(); view.pen(); }
  }
  function discard() {
    if (canvas) canvas.width = canvas.height = 0;
    layer.replaceChildren();
    canvas = box = undefined;
  }
  function clear() {
    version++;
    setMoving(false);
    discard();
    loading = choose.disabled = false;
    picker.value = note.textContent = '';
    scale.value = 100;
    opacity.value = 40;
    show(false);
  }
  choose.onclick = ()=>picker.click();
  picker.onchange = async ()=>{
    const file = picker.files[0];
    picker.value = '';
    if (!file || loading) return;
    const ticket = ++version;
    loading = choose.disabled = true;
    remove.hidden = false;
    note.classList.remove('warn');
    note.textContent = '正在本页读取图片…';
    let bitmap;
    try {
      if (file.size>16*1024*1024) throw new Error('请选择不超过 16 MB 的图片。');
      const {type} = referenceHeader(await file.slice(0,1024*1024).arrayBuffer());
      if (ticket!==version) return;
      bitmap = await createImageBitmap(file.slice(0,file.size,type));
      if (ticket!==version) return;
      const next = document.createElement('canvas');
      Object.assign(next,referenceSize(bitmap));
      next.getContext('2d').drawImage(bitmap,0,0,next.width,next.height);
      // A replacement must respect Hide, even if clicked during decoding.
      const reveal = !canvas || !layer.hidden;
      discard();
      canvas = next;
      layer.append(canvas);
      scale.value = 100;
      opacity.value = 40;
      place();
      show(reveal);
      note.textContent = '';
    } catch (error) {
      if (ticket!==version) return;
      note.classList.add('warn');
      note.textContent = error.name==='Error' ? error.message : unsupported;
    } finally {
      bitmap?.close();
      if (ticket===version) {
        loading = choose.disabled = false;
        remove.hidden = !canvas;
      }
    }
  };
  remove.onclick = clear;
  fit.onclick = ()=>{ scale.value = 100; box = undefined; place(); };
  toggle.onclick = ()=>{ setMoving(false); show(layer.hidden); };
  scale.oninput = opacity.oninput = ()=>place();
  move.onclick = ()=>setMoving(!moving);
  move.onkeydown = e=>{
    if (!moving || drag || e.altKey || e.ctrlKey || e.metaKey) return;
    const delta = {ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]}[e.key];
    if (!delta) return;
    e.preventDefault();
    const step = e.shiftKey ? 10 : 1;
    place({x:box.x+delta[0]*step,y:box.y+delta[1]*step});
  };
  // Explicit move mode takes precedence over both the pen and the selection
  // tool. The overlay itself never accepts input or changes sample sources.
  function point(e) {
    const rect = paper.getBoundingClientRect();
    return {x:(e.clientX-rect.left)*size.width/rect.width,y:(e.clientY-rect.top)*size.height/rect.height};
  }
  document.addEventListener('pointerdown',e=>{
    if (!moving || e.target===move) return;
    if (!viewport.contains(e.target)) return setMoving(false);
    if (e.button!==0 || view.panning() || viewport.classList.contains('comparing')) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (drag) return;
    const {x,y} = point(e);
    drag = {id:e.pointerId,dx:box.x-x,dy:box.y-y};
    viewport.setPointerCapture(e.pointerId);
  },true);
  function translate(e) {
    if (drag?.id!==e.pointerId) return;
    const {x,y} = point(e);
    place({x:x+drag.dx,y:y+drag.dy});
  }
  viewport.addEventListener('pointermove',translate);
  for (const event of ['pointerup','pointercancel','lostpointercapture'])
    viewport.addEventListener(event,e=>{
      if (drag?.id!==e.pointerId) return;
      if (event==='pointerup') translate(e);
      endDrag();
    });
  move.onblur = ()=>setMoving(false);
  document.addEventListener('keydown',e=>{
    if (!moving || e.key!=='Escape') return;
    e.stopImmediatePropagation();
    setMoving(false);
  },true);
  window.addEventListener('blur',()=>setMoving(false));
  window.addEventListener('pagehide',()=>{
    clear();
    if (!get('panel').hidden) open();
  });
  clear();
  return {hasImage:()=>!!canvas || loading};
}
