import { bindHold } from './hold.js';

// Keep the editor and its private draft mounted. The player is a separate,
// read-only document that requests only the public rendering of this turn.
export function bindTurnTools(tools) {
  const {sheetId, studioRevision} = tools.dataset;
  const base = '/s/' + sheetId;
  const view = document.querySelector('.viewport');
  const compare = document.getElementById('compare-last');
  const image = new Image();
  image.id = 'compare-before';
  image.alt = '交棒前';
  image.hidden = true;
  image.referrerPolicy = 'no-referrer';
  image.onload = () => { compare.disabled = false; };
  image.onerror = () => { compare.title = '交棒前画面无法读取，请核对画纸版本'; };
  view.querySelector('.paper').append(image);
  image.src = base + '/before.svg?rev=' + studioRevision;
  const release = bindHold(compare, held => {
    image.hidden = !held;
    view.classList.toggle('comparing', held);
  });
  // Block secondary touches or pen input while looking through the overlay.
  const block = event => {
    if (image.hidden || !view.contains(event.target)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  for (const type of ['pointerdown','wheel'])
    view.parentElement.addEventListener(type, block, {capture:true, passive:false});

  const play = document.getElementById('play-last');
  play.onclick = () => {
    release();
    const dialog = document.createElement('dialog');
    dialog.id = 'last-dialog';
    dialog.setAttribute('aria-label', '回看上一轮');
    const close = document.createElement('button');
    close.type = 'button';
    close.textContent = '×';
    close.setAttribute('aria-label','关闭回放');
    close.onclick = () => dialog.close();
    const frame = document.createElement('iframe');
    frame.title = '回看上一轮';
    frame.referrerPolicy = 'no-referrer';
    frame.src = base + '/last?embedded=1&rev=' + studioRevision;
    function onMessage(event) {
      if (event.origin === location.origin && event.source === frame.contentWindow &&
          event.data?.type === 'close-turn') dialog.close();
    }
    window.addEventListener('message', onMessage);
    dialog.onclose = () => {
      window.removeEventListener('message', onMessage);
      dialog.remove();
      play.focus({preventScroll:true});
    };
    document.querySelector('main').append(dialog);
    dialog.append(close, frame);
    dialog.showModal();
  };
}
