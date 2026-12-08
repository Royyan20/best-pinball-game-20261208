'use strict';
// Keyboard, mouse and touch -> Game commands. Mouse left/right buttons mirror the flippers;
// on touch, the left/right halves are flippers and the plunger lane strip charges the plunger.
const Input = (() => {
  const LEFT = new Set(['KeyZ', 'ArrowLeft', 'ShiftLeft']);
  const RIGHT = new Set(['KeyX', 'ArrowRight', 'ShiftRight', 'Slash']);
  let canvas = null;

  function startOrRestart() {
    const st = Game.state;
    if (st.mode === 'attract' || (st.mode === 'over' && st.overT > 1)) { Game.start(); return true; }
    return false;
  }

  function onKey(e, down) {
    const code = e.code;
    if (down) Sfx.unlock();
    if (LEFT.has(code)) { Game.setFlipper('left', down); e.preventDefault(); return; }
    if (RIGHT.has(code)) { Game.setFlipper('right', down); e.preventDefault(); return; }
    if (code === 'Space' || code === 'ArrowDown') {
      e.preventDefault();
      if (e.repeat) return;
      if (down && startOrRestart()) return;
      Game.setPlunger(down);
      return;
    }
    if (!down || e.repeat) return;
    if (code === 'Enter' || code === 'NumpadEnter') { startOrRestart(); e.preventDefault(); }
    else if (code === 'KeyN' || code === 'ArrowUp') { Game.nudge(); e.preventDefault(); }
    else if (code === 'KeyP' || code === 'Escape') Game.togglePause();
    else if (code === 'KeyM') Sfx.toggleMute();
  }

  // Map a client point to table units to decide which control a touch/click means.
  function zone(clientX, clientY) {
    const r = canvas.getBoundingClientRect();
    const x = ((clientX - r.left) / r.width) * CONFIG.W;
    const y = ((clientY - r.top) / r.height) * Render.VIEW_H - CONFIG.HUD_H;
    if (x > 425 && y > 300) return 'plunger';
    return x < CONFIG.W / 2 ? 'left' : 'right';
  }

  const touches = new Map();

  function pointerDown(e) {
    Sfx.unlock();
    if (startOrRestart()) { e.preventDefault(); return; }
    let z;
    if (e.pointerType === 'mouse') z = e.button === 2 ? 'right' : e.button === 0 ? (zone(e.clientX, e.clientY) === 'plunger' && Game.laneBall() ? 'plunger' : 'left') : null;
    else z = zone(e.clientX, e.clientY);
    if (!z) return;
    touches.set(e.pointerId, z);
    if (z === 'plunger') Game.setPlunger(true); else Game.setFlipper(z, true);
    e.preventDefault();
  }

  function pointerUp(e) {
    const z = touches.get(e.pointerId);
    if (!z) return;
    touches.delete(e.pointerId);
    if (z === 'plunger') Game.setPlunger(false);
    else if (![...touches.values()].includes(z)) Game.setFlipper(z, false);
  }

  function attach(cv) {
    canvas = cv;
    window.addEventListener('keydown', (e) => onKey(e, true));
    window.addEventListener('keyup', (e) => onKey(e, false));
    cv.addEventListener('pointerdown', pointerDown);
    window.addEventListener('pointerup', pointerUp);
    window.addEventListener('pointercancel', pointerUp);
    cv.addEventListener('contextmenu', (e) => e.preventDefault());
    window.addEventListener('blur', () => { Game.setFlipper('left', false); Game.setFlipper('right', false); });
  }

  return { attach };
})();
