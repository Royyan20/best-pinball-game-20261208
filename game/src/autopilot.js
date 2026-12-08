'use strict';
// Scripted player for the self-test. It plays through the same Game commands a human does:
// reflex flips when a ball is over a flipper, and on the left flipper it sometimes cradles the
// ball, lets it roll down the flipper and re-flips when it reaches the sweet spot, which is how the Power Slide Ramp is aimed.
const Autopilot = (() => {
  const F = CONFIG.flipper;
  const AIM_X = 221;   // ball x on the left flipper where a re-flip sends it up the ramp
  let rng = Math.random, hold, cool, plungeAt, aim;

  function reset(fn) {
    rng = fn;
    hold = { left: 0, right: 0 }; cool = { left: 0, right: 0 }; plungeAt = -1;
    aim = { phase: 'idle', t: 0, x: AIM_X };
  }
  reset(Math.random);

  function ballOver(st, side, reach) {
    const f = CONFIG.flipper[side];
    for (const b of st.balls) {
      if (b.held || b.layer !== 0 || b.vy < -80) continue;
      const dx = side === 'left' ? b.x - f.x : f.x - b.x;
      if (dx > -6 && dx < F.len + 8 && b.y > f.y - reach && b.y < f.y + 14) return b;
    }
    return null;
  }

  function wants(st, side) {
    // when the ramp is lit, meet balls on the left flipper earlier and higher
    const early = st.rampLit && side === 'left';
    const b = ballOver(st, side, early ? 70 : 52);
    if (!b) return false;
    if (early && b.x < 200) return true;
    // flip a little late on some balls so shots spread around the table
    return rng() < 0.5 || b.y > CONFIG.flipper[side].y - 30;
  }

  // Cradle-and-aim state machine for the left flipper.
  function aimTick(st, dt) {
    const f = CONFIG.flipper.left;
    const b = st.balls.find((x) => !x.held && x.layer === 0 && Math.abs(x.x - f.x - 4) < 26 && x.y > f.y - 40 && x.y < f.y);
    aim.t += dt;
    if (aim.phase === 'cradle') {
      Game.setFlipper('left', true);
      const settled = b && Math.hypot(b.vx, b.vy) < 12;
      if (settled && aim.t > 0.5) { Game.setFlipper('left', false); aim.phase = 'roll'; aim.t = 0; aim.x = AIM_X + (rng() - 0.5) * 6; }
      else if (aim.t > 1.8 || st.balls.length > 1) { Game.setFlipper('left', false); aim.phase = 'idle'; }
      return true;
    }
    if (aim.phase === 'roll') {
      const r = st.balls.find((x) => !x.held && x.layer === 0 && x.y > f.y - 50);
      if ((r && r.x >= aim.x) || !r || aim.t > 1.2) { Game.setFlipper('left', true); hold.left = 0.3; aim.phase = 'idle'; }
      return true;
    }
    return false;
  }

  function tick(st, dt) {
    if (st.mode !== 'play' || st.endBonus) { aim.phase = 'idle'; return; }
    const aiming = aimTick(st, dt);
    for (const side of ['left', 'right']) {
      if (side === 'left' && aiming) continue;
      if (hold[side] > 0) {
        hold[side] -= dt;
        if (hold[side] <= 0) { Game.setFlipper(side, false); cool[side] = 0.12; }
      } else if (cool[side] > 0) cool[side] -= dt;
      else if (wants(st, side)) {
        if (side === 'left' && st.balls.length === 1 && rng() < 0.45) { aim.phase = 'cradle'; aim.t = 0; Game.setFlipper('left', true); continue; }
        Game.setFlipper(side, true); hold[side] = 0.14 + rng() * 0.12;
      }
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
