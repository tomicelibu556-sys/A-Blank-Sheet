// Release on lost input as well as on an ordinary pointer/key up. A comparison
// must not get stuck when the pointer leaves the button or the tab loses focus.
export function bindHold(button, onChange) {
  const doc = button.ownerDocument;
  const win = doc.defaultView;
  let active = null;
  button.setAttribute('aria-pressed', 'false');

  function press(token) {
    if (active !== null || button.disabled) return;
    active = token;
    button.setAttribute('aria-pressed', 'true');
    onChange(true);
  }

  function release() {
    if (active === null) return;
    active = null;
    button.setAttribute('aria-pressed', 'false');
    onChange(false);
  }

  button.addEventListener('pointerdown', event => {
    if (event.button !== 0 || event.isPrimary === false || active !== null || button.disabled) return;
    button.setPointerCapture?.(event.pointerId);
    press(event.pointerId);
  });
  const pointerUp = event => {
    if (event.pointerId === active) release();
  };
  win.addEventListener('pointerup', pointerUp, true);
  win.addEventListener('pointercancel', pointerUp, true);
  button.addEventListener('lostpointercapture', pointerUp);
  button.addEventListener('contextmenu', event => event.preventDefault());
  button.addEventListener('keydown', event => {
    if (event.key === 'Escape' && active !== null) {
      event.stopPropagation();
      release();
      return;
    }
    if (event.key !== ' ' && event.key !== 'Enter') return;
    event.preventDefault();
    event.stopPropagation();
    if (!event.repeat) press(event.key);
  });
  win.addEventListener('keyup', event => {
    if (event.key === active) release();
  }, true);
  button.addEventListener('blur', release);
  win.addEventListener('blur', release);
  win.addEventListener('pagehide', release);
  doc.addEventListener('visibilitychange', () => { if (doc.hidden) release(); });
  return release;
}
