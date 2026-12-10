'use strict';
// Rules and state machine: attract -> play -> (end-of-ball bonus) -> over. Owns score,
// multiplier, combos, lane/target progress, the mission ladder and NEON OVERDRIVE, orbit
// locks -> multiball -> saucer jackpot, the Drift Meter, ball save, tilt and the plunger.
// Sound, particles and shake go out through Game.fx so this file stays render-free.
const Game = (() => {
  const C = CONFIG, S = C.scoring, PL = C.plunger, RP = C.ramp, M = C.missions, DR = C.drift, JS = C.jackpotSys;
  // hitStop(n): ask the live loop to hold the simulation for n fixed steps (render-side feel;
  // a no-op in tests and the selftest, so their results never depend on it).
  const fx = { sound() {}, burst() {}, shake() {}, hitStop() {} };
  const stats = { served: 0, drains: 0, saves: 0, unstuck: 0, oob: 0, bumper: 0, sling: 0, drop: 0, standup: 0, orbit: 0, ramp: 0, saucer: 0, rollover: 0, ringDot: 0, ringCore: 0, ringCharged: 0, bank: 0, bankComplete: 0, skill: 0, multiball: 0, jackpot: 0, maxBallTime: 0 };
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
      mission: 0, missionProg: 0, missionsDone: 0, level: 1, overdriveT: 0,
      lockLit: false, locks: 0, jackpotValue: JS.base, jackpots: 0, bestCombo: 0,
      drift: 0, driftT: 0, boss: null, breaches: 0, entry: null, rank: -1, board: Storage.board().map((e) => ({ n: e.n, s: e.s })),
    };
    return st;
  }

  // `tone` colour-codes callouts by system: mission (amber), lock (magenta), jackpot (cyan),
  // multiball (white).
  function banner(text, sub, dur, tone) { st.banner = { text, sub: sub || '', t: dur || 2.2, max: dur || 2.2, tone: tone || 'mission' }; }

  function boost() {
    const core = st.boss && st.boss.active && st.boss.phase === 2 ? C.boss.phase2Boost : 1;
    return (st.overdriveT > 0 ? C.overdrive.boost : 1) * (st.driftT > 0 ? DR.boost : 1) * core;
  }

  // Circuit zone (0 STREET, 1 REACTOR, 2 CORE) from missions completed in this ladder.
  function zone() {
    if (st.overdriveT > 0 || (st.boss && (st.boss.active || st.boss.down))) return 2;
    const done = Math.min(st.mission, C.missions.length), f = C.circuit.from;
    return done >= f[2] ? 2 : done >= f[1] ? 1 : 0;
  }

  // ---- Boss Core: a state layer over the Drift Gate during NEON OVERDRIVE ----
  function bossHit(ref) {
    const b = st.boss;
    if (!b || !b.active || b.down) return;
    b.hp--; b.flash = 1;
    const s = st.world.saucer;
    if (b.hp <= 0) {
      b.hp = 0; b.down = true; b.active = false; st.breaches++;
      award(C.boss.breach, s.x, s.y - 20, 'CORE BREACH');
      banner('CORE BREACH', 'the Core is down · Drift Circuit cleared', 3, 'multiball');
      fx.sound('jackpot'); fx.burst(s.x, s.y, 'amber', 60); fx.shake(9);
    } else {
      award(C.boss.hit, ref.x, ref.y - 24, 'CORE HIT');
      if (b.hp <= C.boss.phase2At && b.phase === 1) {
        b.phase = 2;
        banner('CORE PHASE 2', 'weak points exposed · ' + C.boss.phase2Boost + 'x scoring', 2.4, 'lock');
        fx.shake(5);
      } else banner('CORE HIT', b.hp + ' to breach', 1.6, 'lock');
      fx.sound('lit'); fx.burst(s.x, s.y, 'teal', 24);
    }
  }

  // ---- mission ladder ----
  function missionEvent(id, value) {
    if (st.mode !== 'play' || st.tilted || st.overdriveT > 0) return;
    const m = M[st.mission];
    if (!m || m.id !== id) return;
    st.missionProg = id === 'combo' ? Math.max(st.missionProg, value) : st.missionProg + (value || 1);
    if (st.missionProg < m.goal) return;
    st.missionProg = 0; st.missionsDone++; st.mission++;
    award(m.reward * st.level, 240, 300, m.name);
    fx.sound('mult');
    if (st.mission >= M.length) startOverdrive();
    else banner('MISSION COMPLETE', 'next: ' + M[st.mission].name + ' · ' + M[st.mission].hint, 2.6, 'mission');
  }

  function startOverdrive() {
    st.overdriveT = C.overdrive.time;
    st.boss = { active: true, hp: C.boss.hp, phase: 1, flash: 0, down: false };
    st.jackpotLit = true; st.rampLit = true;
    for (const l of st.world.lanes) l.lit = true;
    banner('NEON OVERDRIVE', C.overdrive.time + 's · 2x scoring · all shots lit', 3, 'multiball');
    fx.sound('highscore'); fx.shake(8);
    if (!st.multiball) startMultiball(true);
  }

  // ---- Drift Meter ----
  function addDrift(v) {
    if (st.mode !== 'play' || st.tilted || st.driftT > 0) return;
    st.drift = Math.min(1, st.drift + v);
    if (st.drift >= 1) {
      st.driftT = DR.time;
      if (st.multiball) st.jackpotLit = true;
      else if (!st.world.saucer.lit) st.lockLit = true;
      banner('DRIFT MAX', '2x scoring · ' + (st.multiball ? 'jackpot lit' : 'lock lit'), 2.2, 'jackpot');
      fx.sound('lit');
    }
  }

  function loseDrift() { st.drift = 0; st.driftT = 0; }

  function collectJackpot(x, y) {
    st.jackpotLit = false; stats.jackpot++; st.jackpots++;
    const pts = award(st.jackpotValue, x, y - 30, 'JACKPOT');
    banner('JACKPOT ' + Math.round(pts / 1000) + 'K', 'ramp relights it', 2.2, 'jackpot');
    st.jackpotValue = JS.base;
    fx.sound('jackpot'); fx.burst(x, y, 'teal', 40); fx.shake(7);
    missionEvent('jackpot');
  }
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
    const pts = Math.round((base * st.mult * comboF * boost()) / 10) * 10;
    st.score += pts;
    if (label || base >= 150) floater(x, y, (label ? label + ' ' : '') + '+' + pts.toLocaleString('en-US') + (chained ? '  COMBO ' + st.combo : ''), base >= 500 || chained);
    if (!st.extraAwarded && st.score >= S.extraBallAt) {
      st.extraAwarded = true; st.ballsTotal++;
      banner('EXTRA BALL', 'one more run', 2.5); fx.sound('extra');
    }
    if (chained) {
      st.bestCombo = Math.max(st.bestCombo, st.combo);
      st.jackpotValue += JS.perCombo * st.combo;
      fx.sound('rollover');   // combo tick
      addDrift(DR.perCombo * Math.min(st.combo, 5));
      missionEvent('combo', st.combo);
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
    banner('MISSION START', M[0].name + ' · ' + M[0].hint, 2.6, 'mission');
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
    fx.sound('nudge');
    if (st.tilt >= C.tilt.limit) tiltOut(); else if (st.tilt >= C.tilt.limit - 1) banner('TILT WARNING', 'one more nudge tilts', 1.2, 'lock');
  }

  // TILT loses the ball: flippers stay dead until the next ball, no ball save, no bonus,
  // multiball is cancelled and anything waiting in the lane or a saucer is let go to drain.
  function tiltOut() {
    st.tilted = true; st.ballSaveT = 0; st.autoLaunch.length = 0;
    st.multiball = false; st.jackpotLit = false; loseDrift();
    st.input.left = st.input.right = false;
    resetPlunger();
    for (const b of st.balls) {
      if (b.held) { b.y = C.H + 20; b.held = null; b.layer = 0; b.vx = 0; b.vy = 0; }
      else if (b.x < 427) b.vy = Math.max(b.vy, 200);
    }
    banner('TILT', 'ball lost', 2.4, 'lock'); fx.sound('tilt');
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
        award(S.bumper, r.x, r.y);
        fx.sound('bumper'); fx.burst(r.x, r.y, 'teal', 10); fx.hitStop(4);
        break;
      case 'sling':
        r.flash = 1; stats.sling++;
        award(S.sling, ev.ball.x, ev.ball.y);
        fx.sound('sling'); fx.burst(ev.ball.x, ev.ball.y, 'teal', 6);
        break;
      case 'drop': {
        if (r.down) break;
        r.down = true; r.flash = 1; stats.drop++; st.targetHits++;
        st.jackpotValue += JS.perDrop;
        award(S.drop, r.x + 18, r.y, '', 'drop');
        missionEvent('drop');
        fx.sound('target'); fx.burst(r.x, r.y, 'amber', 10); fx.hitStop(4);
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
        if (st.overdriveT > 0 && st.boss && st.boss.active) bossHit(r);
        award(S.standup, r.x - 20, r.y, '', 'standup');
        fx.sound('target'); fx.burst(r.x, r.y, 'amber', 8); fx.hitStop(4);
        if (!r.lit) {
          r.lit = true;
          // de-gated: the Apex bank lights the Drift Gate directly, no orbit required
          if (st.world.standups.every((s) => s.lit)) lightGate('MULTIBALL LIT', 'shoot the Drift Gate');
        }
        break;
      }
      case 'core': {
        // Wormhole core: lights the next unlit dots in ring order
        r.flash = 1; stats.ringCore++;
        award(S.ringCore, r.x, r.y - 22, 'WORMHOLE', 'core');
        fx.sound('target'); fx.burst(r.x, r.y, 'amber', 10); fx.hitStop(4);
        let n = C.ring.coreLights;
        for (const d of st.world.ring.dots) if (n > 0 && !d.lit) { d.lit = true; d.flash = 1; n--; }
        checkRing();
        break;
      }
      case 'bank': {
        r.flash = 1; stats.bank++;
        award(S.bank, r.x + 22, r.y, '', 'bank');
        fx.sound('target'); fx.burst(r.x, r.y, 'magenta', 8); fx.hitStop(4);
        if (!r.lit) {
          r.lit = true;
          const B = st.world.bank;
          if (B.every((t) => t.lit)) {
            stats.bankComplete++;
            award(S.bankComplete, 150, 320, 'RAMP BANK');
            banner('RAMP BANK', '+' + (S.bankComplete * st.mult).toLocaleString('en-US') + ' · Drift up', 2);
            addDrift(DR.bankComplete); fx.sound('lit');
            for (const t of B) { t.lit = false; t.flash = 1; }
          }
        }
        break;
      }
      case 'flip': break;
    }
  }

  // the Drift Gate lights for multiball (Apex bank, Wormhole charge); same rule for every route
  function lightGate(title, sub) {
    if (st.multiball || st.world.saucer.lit) return;
    st.rampLit = true; st.lockLit = false; st.locks = C.lock.needed; st.world.saucer.lit = true;
    banner(title, sub, 2.4, 'lock'); fx.sound('lit');
  }

  function ringDot(d) {
    if (d.lit) return;
    d.lit = true; d.flash = 1; stats.ringDot++;
    award(S.ringDot, d.x, d.y - 16, '', 'ring');
    fx.sound('rollover');
    addDrift(DR.perDot);
    checkRing();
  }

  function checkRing() {
    const R = st.world.ring;
    if (!R.dots.every((d) => d.lit)) return;
    stats.ringCharged++; R.charged = 1;
    award(S.ringCharged, R.x, R.y - 60, 'WORMHOLE CHARGED');
    if (!st.multiball && !st.world.saucer.lit) lightGate('WORMHOLE CHARGED', 'Drift Gate lit: MULTIBALL');
    else banner('WORMHOLE CHARGED', '+' + (S.ringCharged * st.mult).toLocaleString('en-US'), 2.2, 'jackpot');
    fx.burst(R.x, R.y, 'amber', 30);
    for (const d of R.dots) { d.lit = false; d.flash = 1; }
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
      addDrift(DR.perLane);
      missionEvent('lane');
      const L = st.world.lanes;
      if (L.every((l) => l.lit)) {
        st.bonusX = Math.min(5, st.bonusX + 1);
        award(S.lanesComplete, 210, 190, 'RACING LINE');
        banner('BONUS x' + st.bonusX, 'Racing Line complete', 2); fx.sound('mult');
        addDrift(DR.lanesComplete);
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
    if (st.multiball && !st.jackpotLit) { st.jackpotLit = true; banner('JACKPOT READY', 'shoot the Drift Gate', 1.8, 'jackpot'); }
  }

  function orbitMade() {
    // during multiball one completed orbit relights the jackpot
    if (st.multiball) {
      if (!st.jackpotLit) { st.jackpotLit = true; banner('JACKPOT READY', 'shoot the Drift Gate', 1.8, 'jackpot'); fx.sound('lit'); }
      return;
    }
    if (!st.lockLit) return;
    st.locks++;
    if (st.locks >= C.lock.needed) {
      st.lockLit = false; st.world.saucer.lit = true;
      banner('LOCK ' + st.locks + '/' + C.lock.needed, 'Drift Gate lit: MULTIBALL', 2.4, 'lock');
    } else banner('LOCK ' + st.locks + '/' + C.lock.needed, 'orbit again to lock', 2, 'lock');
    fx.sound('lit');
  }

  function startMultiball(overdrive) {
    st.multiball = true; st.jackpotLit = true; stats.multiball++;
    st.locks = 0; st.lockLit = false;
    st.ballSaveT = C.ballSave.multiball;
    st.world.saucer.lit = false; st.rampLit = !!overdrive;
    for (const s of st.world.standups) s.lit = false;
    // Both extra balls exist from this moment (held in the lane), so the ball count can never
    // read as "one ball left" before they are kicked out.
    for (const delay of [0.5, 1.2]) {
      const nb = Physics.makeBall(PL.x, PL.y, 0, 0);
      nb.held = { kind: 'lane', t: delay };
      st.balls.push(nb);
    }
    if (!overdrive) banner('MULTIBALL', 'jackpot ready at the Drift Gate', 2.6, 'multiball');
    fx.sound('multiball'); fx.shake(6);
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
      // Wormhole Ring dots: rollover sensors swept along the step
      for (const d of st.world.ring.dots) if (!d.lit && sweptDist(px, py, b.x, b.y, d.x, d.y) < C.ring.sense) ringDot(d);
      const o = C.orbitSensor;
      if (py > o.y && b.y <= o.y && b.x > o.x0 && b.x < o.x1 && b.vy < 0 && st.orbitCool <= 0) {
        stats.orbit++; st.orbitCool = 0.5;
        award(S.orbit, 120, o.y, 'DRIFT ORBIT', 'orbit'); fx.sound('orbit');
        addDrift(DR.perOrbit); orbitMade();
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
        missionEvent('saucer');
        if (s.lit && !st.multiball) startMultiball();
        else if (st.multiball && st.jackpotLit) collectJackpot(s.x, s.y);
      }
    } else {
      // A ball that has left the ramp corridor (squeezed past a rail end) is back on the
      // playfield; without this it would ride layer 1 over the playfield walls.
      let best = 1e9, u = 0;
      for (const q of st.world.rampCenter) { const d = (q[0] - b.x) ** 2 + (q[1] - b.y) ** 2; if (d < best) { best = d; u = q[2]; } }
      const half = (RP.flare && RP.flare[Math.round(u)]) || RP.half;
      if (Math.sqrt(best) > half + C.physics.ballR + 6) { b.layer = 0; b.fromMouth = false; return; }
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
    if (st.multiball && live <= 1) { st.multiball = false; st.jackpotLit = false; banner('MULTIBALL OVER', '', 1.4, 'multiball'); }
    if (live === 0) endOfBall();
  }

  function endOfBall() {
    fx.sound('drain');
    loseDrift();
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
    st.overdriveT = 0;
    st.board = Storage.board().map((e) => ({ n: e.n, s: e.s }));
    st.rank = -1;
    if (Storage.qualifies(st.score)) st.entry = { chars: [0, 0, 0], pos: 0 };
    fx.sound(st.newHigh ? 'highscore' : 'gameover');
  }

  function update(dt) {
    if (!st || st.paused) return;
    st.time += dt;
    if (st.banner && (st.banner.t -= dt) <= 0) st.banner = null;
    for (const f of st.floaters) { f.t -= dt; f.y -= 22 * dt; }
    if (st.boss && st.boss.flash > 0) st.boss.flash = Math.max(0, st.boss.flash - dt * 3);
    st.floaters = st.floaters.filter((f) => f.t > 0);
    const W = st.world;
    for (const o of [...W.bumpers, ...W.slings, ...W.drops, ...W.standups, ...W.lanes, W.saucer, ...W.bank, ...W.ring.dots, W.ring.core]) if (o.flash > 0) o.flash = Math.max(0, o.flash - dt * 3);
    if (W.ring.charged > 0) W.ring.charged = Math.max(0, W.ring.charged - dt * 0.6);

    if (st.mode === 'over') { st.overT += dt; return; }
    if (st.mode !== 'play') return;

    if (st.endBonus) {
      const e = st.endBonus;
      e.t -= dt; e.shown = Math.min(e.bonus, e.shown + Math.max(1, e.bonus) * dt * 1.2);
      if (e.t <= 0) nextBall();
      return;
    }

    st.ballTime += dt;
    if (st.driftT > 0) { st.driftT -= dt; st.drift = Math.max(0, st.driftT / DR.time); if (st.driftT <= 0) loseDrift(); }
    if (st.overdriveT > 0 && (st.overdriveT -= dt) <= 0) {
      st.overdriveT = 0; st.mission = 0; st.missionProg = 0; st.level++;
      st.boss = null;   // a new ladder: the Core re-arms with the next Overdrive
      banner('OVERDRIVE COMPLETE', 'missions restart · level ' + st.level, 2.6, 'mission');
    }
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

  // ---- initials entry on the game-over screen (flippers pick letters, launch confirms) ----
  const ABC = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  function entryStep(dir) { const e = st.entry; if (e) e.chars[e.pos] = (e.chars[e.pos] + dir + 26) % 26; }
  function entryType(ch) { const e = st.entry; if (e && /^[A-Z]$/.test(ch)) { e.chars[e.pos] = ABC.indexOf(ch); entryNext(); } }
  function entryNext() {
    const e = st.entry;
    if (!e) return;
    if (e.pos < 2) { e.pos++; return; }
    const name = e.chars.map((i) => ABC[i]).join('');
    st.rank = Storage.addEntry(name, st.score);
    st.board = Storage.board().map((x) => ({ n: x.n, s: x.s }));
    st.entry = null; st.overT = 0;
    fx.sound('skill');
  }
  function entryBack() { const e = st.entry; if (e && e.pos > 0) e.pos--; }

  function restart() { if (st && (st.mode === 'play' || st.mode === 'over')) { st.paused = false; start(); } }

  function snapshotStats() { return Object.assign({}, stats); }

  return {
    fx, stats, snapshotStats, fresh, start, update, launch, setFlipper, setPlunger, nudge, award, banner, floater,
    startMultiball, laneBall, serveBall, startOverdrive, bossHit, zone, hit: onHit, missionEvent, addDrift, restart,
    entryStep, entryType, entryNext, entryBack, ABC,
    get state() { return st; },
    togglePause() { if (st && st.mode === 'play') st.paused = !st.paused; },
  };
})();
