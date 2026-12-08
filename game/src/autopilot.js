'use strict';
// Scripted player for the self-test: flips when a ball is over a flipper and plunges with a
// seeded random strength. It plays through the same Game commands a human does.
const Autopilot = (() => {
  const F = CONFIG.flipper;
  let rng = Math.random, hold = { left: 0, right: 0 }, cool = { left: 0, right: 0 }, plungeAt = -1;

  function reset(fn) { rng = fn; hold = { left: 0, right: 0 }; cool = { left: 0, right: 0 }; plungeAt = -1; }

  function wants(st, side) {
    const f = CONFIG.flipper[side];
    for (const b of st.balls) {
      if (b.held || b.layer !== 0 || b.vy < -80) continue;
      const dx = side === 'left' ? b.x - f.x : f.x - b.x;
      if (dx > -6 && dx < F.len + 8 && b.y > f.y - 52 && b.y < f.y + 14) {
        // flip a little late on some balls so shots spread around the table
        return rng() < 0.5 || b.y > f.y - 30;
      }
    }
    return false;
  }

  function tick(st, dt) {
    if (st.mode !== 'play' || st.endBonus) return;
    for (const side of ['left', 'right']) {
      if (hold[side] > 0) {
        hold[side] -= dt;
        if (hold[side] <= 0) { Game.setFlipper(side, false); cool[side] = 0.12; }
      } else if (cool[side] > 0) cool[side] -= dt;
      else if (wants(st, side)) { Game.setFlipper(side, true); hold[side] = 0.14 + rng() * 0.12; }
    }
    if (Game.laneBall() && !st.plunger.charging) {
      if (plungeAt < 0) plungeAt = 0.4 + rng() * 0.6;
      Game.setPlunger(true);
    } else if (st.plunger.charging && st.plunger.charge >= plungeAt) {
      Game.setPlunger(false); plungeAt = -1;
    }
  }

  return { reset, tick };
})();
