'use strict';
// Rules and state machine: attract -> play -> (end-of-ball bonus) -> over. Owns score,
// multiplier, combos, lane/target progress, multiball, ball save, tilt and the plunger.
// Sound, particles and shake go out through Game.fx so this file stays render-free.
const Game = (() => {
  const C = CONFIG, S = C.scoring, PL = C.plunger, RP = C.ramp;
  const fx = { sound() {}, burst() {}, shake() {} };
  const stats = { served: 0, drains: 0, saves: 0, unstuck: 0, oob: 0, bumper: 0, sling: 0, drop: 0, standup: 0, orbit: 0, ramp: 0, saucer: 0, rollover: 0, skill: 0, multiball: 0, jackpot: 0, maxBallTime: 0 };
  let st = null;
  let rng = Math.random;

  function fresh(seed) {
    rng = makeRng(seed || 1);
    st = {
      mode: 'attract', paused: false, time: 0, world: Table.build(), balls: [],
      score: 0, high: Storage.load(), newHigh: false,
      ball: 1, ballsTotal: C.balls, extraAwarded: false,
      mult: 1, bonusX: 1, bumperHits: 0, targetHits: 0,
      combo: 0, lastHitT: -10, lastHitKind: '',
      orbitCool: 0, saucerCool: 0,
      skillLane: 0, skillActive: false, skillT: 0, laneCycleT: 0,
      rampLit: false, multiball: false, jackpotLit: false,
      ballSaveT: 0, tilt: 0, tilted: false,
      plunger: { charge: 0, charging: false },
      input: { left: false, right: false },
      autoLaunch: [], dropResetT: 0,
      banner: null, floaters: [], endBonus: null, overT: 0, ballTime: 0,
    };
    return st;
  }

  function banner(text, sub, dur) { st.banner = { text, sub: sub || '', t: dur || 2.2, max: dur || 2.2 }; }
  function floater(x, y, text, amber) { st.floaters.push({ x, y, text, t: 1.1, amber: !!amber }); if (st.floaters.length > 14) st.floaters.shift(); }

  // Shots that chain combos. Bumpers and slings score but never feed the chain, and repeating
  // the same shot restarts it, so a combo means moving the ball between different targets.
  const COMBO_KINDS = new Set(['drop', 'standup', 'ramp', 'orbit', 'saucer', 'lane']);

  function award(base, x, y, label, kind) {
    if (st.tilted || st.mode !== 'play') return 0;
    let comboF = 1, chained = false;
    if (COMBO_KINDS.has(kind)) {
      const inWindow = st.time - st.lastHitT <= S.comboWindow;
      st.combo = inWindow && kind !== st.lastHitKind ? st.combo + 1 : 1;
      st.lastHitT = st.time; st.lastHitKind = kind;
      comboF = 1 + 0.1 * (st.combo - 1);
      chained = st.combo > 1;
    }
    const pts = Math.round((base * st.mult * comboF) / 10) * 10;
    st.score += pts;
    if (label || base >= 150) floater(x, y, (label ? label + ' ' : '') + '+' + pts.toLocaleString('en-US') + (chained ? '  COMBO ' + st.combo : ''), base >= 500 || chained);
    if (!st.extraAwarded && st.score >= S.extraBallAt) {
      st.extraAwarded = true; st.ballsTotal++;
      banner('EXTRA BALL', 'one more run', 2.5); fx.sound('extra');
    }
    return pts;
  }

  function laneBall() { return st.balls.find((b) => !b.held && b.x > 427 && b.y > 700); }

  function serveBall() {
    const b = Physics.makeBall(PL.x, PL.y, 0, 0);
    st.balls.push(b);
    resetPlunger();
    st.skillActive = true; st.skillT = 0; st.ballTime = 0;
    stats.served++;
    return b;
  }

  function resetPlunger() { st.plunger.charging = false; st.plunger.charge = 0; }

  function start() {
    const keepHigh = st ? st.high : Storage.load();
    fresh(Math.floor(rng() * 1e9) + 1);
    st.high = keepHigh;
    st.mode = 'play';
    serveBall();
    fx.sound('start');
  }

  function launch(charge) {
    const b = laneBall();
    if (!b) return false;
    b.vy = -(PL.minV + (PL.maxV - PL.minV) * charge);
    b.vx = 0;
    st.ballSaveT = Math.max(st.ballSaveT, C.ballSave.launch);
    fx.sound('launch');
    return true;
  }

  function setFlipper(side, down) {
    if (st.mode !== 'play' || st.paused) { st.input[side] = false; return; }
    if (down && !st.input[side]) {
      fx.sound('flipper');
      rotateLanes(side === 'left' ? -1 : 1);
    }
    st.input[side] = down;
  }

  function setPlunger(down) {
    if (st.mode !== 'play' || st.paused) return;
    if (down) {
      if (!laneBall()) { nudge(); return; }
      st.plunger.charging = true;
    } else if (st.plunger.charging) {
      st.plunger.charging = false;
      launch(st.plunger.charge);
      st.plunger.charge = 0;
    }
  }

  function nudge() {
    if (st.mode !== 'play' || st.paused || st.tilted) return;
    st.tilt += 1;
    for (const b of st.balls) if (!b.held && b.layer === 0 && b.x < 425) { b.vy -= 120; b.vx += (rng() - 0.5) * 80; }
    fx.shake(5); fx.sound('nudge');
    if (st.tilt >= C.tilt.limit) tiltOut(); else if (st.tilt >= C.tilt.limit - 1) banner('DANGER', 'one more nudge tilts', 1.2);
  }

  // TILT loses the ball: flippers stay dead until the next ball, no ball save, no bonus,
  // multiball is cancelled and anything waiting in the lane or a saucer is let go to drain.
  function tiltOut() {
    st.tilted = true; st.ballSaveT = 0; st.autoLaunch.length = 0;
    st.multiball = false; st.jackpotLit = false;
    st.input.left = st.input.right = false;
    resetPlunger();
    for (const b of st.balls) {
      if (b.held) { b.y = C.H + 20; b.held = null; b.layer = 0; b.vx = 0; b.vy = 0; }
      else if (b.x < 427) b.vy = Math.max(b.vy, 200);
    }
    banner('TILT', 'ball lost', 2.4); fx.sound('tilt'); fx.shake(8);
  }

  function rotateLanes(dir) {
    const L = st.world.lanes, lit = L.map((l) => l.lit);
    for (let i = 0; i < L.length; i++) L[i].lit = lit[(i - dir + L.length) % L.length];
  }

  // ---- scoring reactions to physics hits ----
  function onHit(ev) {
    const r = ev.ref;
    switch (ev.kind) {
      case 'bumper':
        r.flash = 1; stats.bumper++; st.bumperHits++;
        if (st.multiball && st.jackpotLit && r.idx === 1) {
          st.jackpotLit = false; stats.jackpot++;
          award(S.jackpot, r.x, r.y - 30, 'JACKPOT');
          banner('JACKPOT', 'hit the ramp to relight', 2); fx.sound('jackpot'); fx.burst(r.x, r.y, 'amber', 40); fx.shake(6);
        } else {
          award(S.bumper, r.x, r.y);
          fx.sound('bumper'); fx.burst(r.x, r.y, 'teal', 10); fx.shake(2);
        }
        break;
      case 'sling':
        r.flash = 1; stats.sling++;
        award(S.sling, ev.ball.x, ev.ball.y);
        fx.sound('sling'); fx.burst(ev.ball.x, ev.ball.y, 'teal', 6);
        break;
      case 'drop': {
        if (r.down) break;
        r.down = true; r.flash = 1; stats.drop++; st.targetHits++;
        award(S.drop, r.x + 18, r.y, '', 'drop');
        fx.sound('target'); fx.burst(r.x, r.y, 'amber', 10);
        const drops = st.world.drops;
        if (drops.every((d) => d.down)) {
          st.mult = Math.min(S.multCap, st.mult + 1);
          banner('MULTIPLIER x' + st.mult, 'Clipping Points cleared', 2);
          fx.sound('mult'); st.dropResetT = 1.2;
        }
        break;
      }
      case 'standup': {
        r.flash = 1; stats.standup++; st.targetHits++;
        award(S.standup, r.x - 20, r.y, '', 'standup');
        fx.sound('target'); fx.burst(r.x, r.y, 'amber', 8);
        if (!r.lit) {
          r.lit = true;
          if (st.world.standups.every((s) => s.lit) && !st.multiball) {
            st.rampLit = true; st.world.saucer.lit = true;
            banner('DRIFT GATE LIT', 'ramp lit  /  lock for multiball', 2.4); fx.sound('lit');
          }
        }
        break;
      }
      case 'flip': break;
    }
  }

  function rollover(lane) {
    stats.rollover++;
    lane.flash = 1;
    if (st.skillActive) {
      st.skillActive = false;
      if (lane.idx === st.skillLane) {
        stats.skill++;
        award(S.skill, lane.x, lane.y + 26, 'SKILL SHOT', 'lane');
        banner('SKILL SHOT', '+' + (S.skill * st.mult).toLocaleString('en-US'), 1.8); fx.sound('skill');
      }
    }
    if (!lane.lit) {
      lane.lit = true;
      award(S.rollover, lane.x, lane.y + 22, '', 'lane');
      fx.sound('rollover');
      const L = st.world.lanes;
      if (L.every((l) => l.lit)) {
        st.bonusX = Math.min(5, st.bonusX + 1);
        award(S.lanesComplete, 210, 190, 'RACING LINE');
        banner('BONUS x' + st.bonusX, 'Racing Line complete', 2); fx.sound('mult');
        for (const l of L) { l.lit = false; l.flash = 1; }
      }
    } else award(S.rollover / 4, lane.x, lane.y + 22);
  }

  function rampMade(b) {
    stats.ramp++;
    let label = 'POWER SLIDE';
    let pts = S.ramp;
    if (st.rampLit) { pts += S.rampLit; label = 'POWER SLIDE LIT'; }
    award(pts, 330, 190, label, 'ramp');
    fx.sound('ramp'); fx.burst(b.x, b.y, 'teal', 16);
    if (st.multiball && !st.jackpotLit) { st.jackpotLit = true; banner('JACKPOT LIT', 'hit the centre bumper', 1.8); }
  }

  function startMultiball() {
    st.multiball = true; st.jackpotLit = true; stats.multiball++;
    st.ballSaveT = C.ballSave.multiball;
    st.world.saucer.lit = false; st.rampLit = false;
    for (const s of st.world.standups) s.lit = false;
    // Both extra balls exist from this moment (held in the lane), so the ball count can never
    // read as "one ball left" before they are kicked out.
    for (const delay of [0.5, 1.2]) {
      const nb = Physics.makeBall(PL.x, PL.y, 0, 0);
      nb.held = { kind: 'lane', t: delay };
      st.balls.push(nb);
    }
    banner('MULTIBALL', 'jackpot is lit', 2.6); fx.sound('multiball'); fx.shake(6);
    fx.burst(st.world.saucer.x, st.world.saucer.y, 'amber', 50);
  }

  // Point-in-polygon for the ramp's lower band (between the two rails near the mouth).
  function inBand(x, y) {
    let inside = false;
    const poly = st.world.mouthBand;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const [xi, yi] = poly[i], [xj, yj] = poly[j];
      if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  }

  // Distance from (cx,cy) to the segment the ball swept this step: catches fast balls that
  // jump over a small target in one step.
  function sweptDist(px, py, x, y, cx, cy) {
    const [qx, qy] = Physics.closestOnSeg(cx, cy, px, py, x, y);
    return Math.hypot(cx - qx, cy - qy);
  }

  // Per-ball sensors that are positions, not contacts: ramp layer changes, orbit, lanes, saucer.
  function sensors(b, px, py, dt) {
    if (b.layer === 0) {
      if (py >= RP.mouthY && b.y < RP.mouthY && b.vy < 0) {
        const xc = px + ((b.x - px) * (RP.mouthY - py)) / (b.y - py || 1);
        if (xc > RP.mouthX[0] && xc < RP.mouthX[1]) { b.layer = 1; b.fromMouth = true; b.bandT = 0; }
      }
      // Fallback: a rising ball that slipped into the band past the mouth line still rides the ramp.
      if (b.layer === 0) {
        if (b.vy < 0 && inBand(b.x, b.y)) {
          b.bandT = (b.bandT || 0) + dt;
          if (b.bandT > 0.1) { b.layer = 1; b.fromMouth = true; b.bandT = 0; }
        } else b.bandT = 0;
      }
      const o = C.orbitSensor;
      if (py > o.y && b.y <= o.y && b.x > o.x0 && b.x < o.x1 && b.vy < 0 && st.orbitCool <= 0) {
        stats.orbit++; st.orbitCool = 0.5;
        award(S.orbit, 120, o.y, 'DRIFT ORBIT', 'orbit'); fx.sound('orbit');
      }
      if ((py - C.laneY) * (b.y - C.laneY) <= 0 && py !== b.y) {
        const xc = px + ((b.x - px) * (C.laneY - py)) / (b.y - py);
        for (const l of st.world.lanes) if (Math.abs(xc - l.x) < 15) rollover(l);
      }
      const s = st.world.saucer;
      if (st.saucerCool <= 0 && sweptDist(px, py, b.x, b.y, s.x, s.y) < s.r - 3) {
        b.held = { kind: 'saucer', t: C.saucer.hold };
        b.x = s.x; b.y = s.y; b.vx = 0; b.vy = 0; b.trail.length = 0;
        stats.saucer++; s.flash = 1; st.saucerCool = C.saucer.hold + 0.8;
        award(S.saucer, s.x - 40, s.y + 34, 'DRIFT GATE', 'saucer');
        fx.sound('saucer');
        if (s.lit && !st.multiball) startMultiball();
      }
    } else {
      const top = RP.path[0];
      if (b.x < top[0] + 6 && b.y < 210) {
        b.layer = 0;
        if (b.fromMouth) rampMade(b);
        b.fromMouth = false;
      } else if (b.y > RP.path[RP.path.length - 1][1] - 8) { b.layer = 0; b.fromMouth = false; }
    }
  }

  function updateHeld(b, dt) {
    const h = b.held;
    h.t -= dt;
    if (h.kind === 'saucer' && h.t <= 0) {
      b.held = { kind: 'chute', t: 0.3, x0: b.x, y0: b.y };
      fx.sound('eject');
    } else if (h.kind === 'chute') {
      const k = 1 - Math.max(0, h.t) / 0.3;
      const [ex, ey] = C.chuteExit;
      b.x = h.x0 + (ex - h.x0) * k;
      b.y = h.y0 + (ey - h.y0) * k - Math.sin(k * Math.PI) * 18;
      // The chute drops the ball back onto the playfield at its exit, heading down-right.
      if (h.t <= 0) { b.held = null; b.layer = 0; b.fromMouth = false; b.x = ex; b.y = ey; b.vx = 90; b.vy = 140; }
    } else if (h.kind === 'lane' && h.t <= 0) {
      b.held = null;
      b.vy = -(PL.minV + (PL.maxV - PL.minV) * (0.78 + rng() * 0.2));
      fx.sound('launch');
    }
  }

  function drain(b) {
    stats.drains++;
    st.balls.splice(st.balls.indexOf(b), 1);
    if (st.ballSaveT > 0 && !st.tilted) {
      stats.saves++;
      banner('BALL SAVED', '', 1.4); fx.sound('save');
      if (!st.balls.length) resetPlunger();
      st.autoLaunch.push(0.6);
      return;
    }
    const live = st.balls.length + st.autoLaunch.length;
    if (live === 0) resetPlunger();
    if (st.multiball && live <= 1) { st.multiball = false; st.jackpotLit = false; banner('MULTIBALL OVER', '', 1.4); }
    if (live === 0) endOfBall();
  }

  function endOfBall() {
    fx.sound('drain');
    stats.maxBallTime = Math.max(stats.maxBallTime, st.ballTime);
    const bonus = st.tilted ? 0 : (st.bumperHits * 50 + st.targetHits * 100) * st.bonusX;
    st.endBonus = { bonus, shown: 0, t: 2.6, bonusX: st.bonusX };
  }

  function nextBall() {
    st.score += st.endBonus.bonus;
    st.endBonus = null;
    st.mult = 1; st.bonusX = 1; st.bumperHits = 0; st.targetHits = 0;
    st.tilt = 0; st.tilted = false; st.combo = 0; st.lastHitKind = '';
    st.input.left = st.input.right = false;
    if (st.ball >= st.ballsTotal) return gameOver();
    st.ball++;
    serveBall();
  }

  function gameOver() {
    st.mode = 'over'; st.overT = 0;
    st.newHigh = Storage.save(st.score);
    st.high = Math.max(st.high, st.score);
    fx.sound(st.newHigh ? 'highscore' : 'gameover');
  }

  function update(dt) {
    if (!st || st.paused) return;
    st.time += dt;
    if (st.banner && (st.banner.t -= dt) <= 0) st.banner = null;
    for (const f of st.floaters) { f.t -= dt; f.y -= 22 * dt; }
    st.floaters = st.floaters.filter((f) => f.t > 0);
    for (const o of [...st.world.bumpers, ...st.world.slings, ...st.world.drops, ...st.world.standups, ...st.world.lanes, st.world.saucer]) if (o.flash > 0) o.flash = Math.max(0, o.flash - dt * 3);

    if (st.mode === 'over') { st.overT += dt; return; }
    if (st.mode !== 'play') return;

    if (st.endBonus) {
      const e = st.endBonus;
      e.t -= dt; e.shown = Math.min(e.bonus, e.shown + Math.max(1, e.bonus) * dt * 1.2);
      if (e.t <= 0) nextBall();
      return;
    }

    st.ballTime += dt;
    if (st.plunger.charging) st.plunger.charge = Math.min(1, st.plunger.charge + dt / PL.chargeTime);
    if (st.ballSaveT > 0) st.ballSaveT -= dt;
    st.tilt = Math.max(0, st.tilt - C.tilt.decay * dt);
    if (st.orbitCool > 0) st.orbitCool -= dt;
    if (st.tilted) {
      // a tilted ball that rolls back into the plunger lane is lost there, not relaunched
      const lb = laneBall();
      if (lb && Math.hypot(lb.vx, lb.vy) < 30) lb.y = C.H + 20;
    }
    if (st.saucerCool > 0) st.saucerCool -= dt;
    if (st.dropResetT > 0 && (st.dropResetT -= dt) <= 0) for (const d of st.world.drops) { d.down = false; d.flash = 1; }
    if (st.skillActive) {
      st.skillT += dt;
      if (laneBall()) {
        st.laneCycleT += dt;
        if (st.laneCycleT > 0.55) { st.laneCycleT = 0; st.skillLane = (st.skillLane + 1) % 4; }
      } else if (st.skillT > 6) st.skillActive = false;
    }
    for (let i = st.autoLaunch.length - 1; i >= 0; i--) {
      st.autoLaunch[i] -= dt;
      if (st.autoLaunch[i] <= 0) {
        st.autoLaunch.splice(i, 1);
        const b = Physics.makeBall(PL.x, PL.y - 4, 0, -(PL.minV + (PL.maxV - PL.minV) * (0.78 + rng() * 0.2)));
        st.balls.push(b); fx.sound('launch');
      }
    }

    for (const f of st.world.flippers) f.pressed = !st.tilted && st.input[f.side];
    const prev = st.balls.map((b) => [b.x, b.y]);
    const events = [];
    Physics.step(st.world, st.balls, dt, events);
    for (const ev of events) onHit(ev);

    for (let i = st.balls.length - 1; i >= 0; i--) {
      const b = st.balls[i];
      if (b.held) { updateHeld(b, dt); continue; }
      sensors(b, prev[i][0], prev[i][1], dt);
      b.trail.push(b.x, b.y);
      if (b.trail.length > 16) b.trail.splice(0, 2);
      const sp = Math.hypot(b.vx, b.vy);
      const inLane = b.x > 427;
      if (sp < C.physics.stuckSpeed && !inLane && !(b.flipT > 0 && b.cradled)) {
        b.stillT += dt;
        if (b.stillT > C.physics.stuckTime) {
          b.stillT = 0; stats.unstuck++;
          b.vx += (rng() - 0.5) * 160; b.vy -= 220;
        }
      } else b.stillT = 0;
      if (b.y > C.H + 12) { drain(b); continue; }
      if (b.x < 40 || b.x > 490 || b.y < 12 || !isFinite(b.x + b.y)) {
        stats.oob++;
        b.x = PL.x; b.y = PL.y; b.vx = 0; b.vy = 0; b.layer = 0; b.held = null; b.trail.length = 0;
      }
    }
  }

  function snapshotStats() { return Object.assign({}, stats); }

  return {
    fx, stats, snapshotStats, fresh, start, update, launch, setFlipper, setPlunger, nudge, award, banner, floater,
    startMultiball, laneBall, serveBall,
    get state() { return st; },
    togglePause() { if (st && st.mode === 'play') st.paused = !st.paused; },
  };
})();
