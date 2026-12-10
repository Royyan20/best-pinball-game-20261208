'use strict';
// ?shot=hero|attract|play|multiball|reactor|overdrive|boss|over|breach&seed=N (start = hero) : stages a fixed, seeded game state so screenshots are
// reproducible renders of this code. The frame is then drawn without advancing the simulation.
// HD capture: the shipped screenshots are rendered at device scale 2 (1440x2560, render.js dpr
// cap 2) and Lanczos-downscaled to 720x1280; live play keeps the normal dpr.
const Shots = (() => {
  const C_MISSIONS = () => CONFIG.missions.length;
  function ball(x, y, vx, vy, layer) {
    const b = Physics.makeBall(x, y, vx, vy);
    b.layer = layer || 0;
    for (let i = 7; i >= 1; i--) b.trail.push(x - vx * 0.012 * i, y - vy * 0.012 * i);
    return b;
  }

  function stage(name, seed) {
    Game.fresh(seed);
    Particles.seed(makeRng(seed + 11));
    const st = Game.state;
    st.high = 150000;
    st.board = Storage.DEFAULTS.map(([n, s]) => ({ n, s }));   // never the local profile's board
    const W = st.world;
    if (name === 'start') name = 'hero';
    if (name === 'attract') {
      st.mode = 'attract';
      st.balls.push(ball(CONFIG.plunger.x, CONFIG.plunger.y, 0, 0));
      W.lanes[1].lit = true; W.standups[0].lit = true;
      st.drift = 0.35;
      return { t: 0.52 };
    }
    if (name === 'breach') {
      // victory: the Core was breached, the full Drift Circuit cleared, top of the board
      st.mode = 'over'; st.overT = 3;
      st.score = 1186420; st.newHigh = true; st.high = 1186420; st.ball = 4; st.ballsTotal = 4; st.extraAwarded = true;
      st.mult = 1; st.bonusX = 1;
      st.mission = C_MISSIONS(); st.missionsDone = 5; st.jackpots = 4; st.bestCombo = 9; st.jackpotValue = 25000;
      st.boss = { active: false, hp: 0, phase: 2, flash: 0, down: true }; st.breaches = 1;
      st.board = [{ n: 'ACE', s: 1186420 }].concat(st.board.slice(0, 4)); st.rank = 0;
      for (const l of W.lanes) l.lit = true;
      for (const u of W.standups) u.lit = true;
      W.ring.charged = 0.6;
      W.flippers[1].angle = W.flippers[1].rest;
      Particles.burst(W.saucer.x, W.saucer.y - 10, 'amber', 40);
      Particles.burst(W.saucer.x, W.saucer.y, 'magenta', 16);
      Particles.update(0.18);
      return { t: 0.32 };
    }
    if (name === 'over') {
      // final table state behind the game-over panel: a new high score was just set
      st.mode = 'over'; st.overT = 3;
      st.score = 214380; st.newHigh = true; st.high = 214380; st.ball = 4; st.ballsTotal = 4; st.extraAwarded = true;
      st.mult = 1; st.bonusX = 1;
      st.mission = 3; st.missionsDone = 3; st.jackpots = 2; st.bestCombo = 6; st.jackpotValue = 25000;
      st.board = [{ n: 'ACE', s: 214380 }].concat(st.board.slice(0, 4)); st.rank = 0;
      W.drops[0].down = true; W.drops[1].down = true; W.drops[3].down = true;
      W.standups[2].lit = true; W.lanes[1].lit = true; W.lanes[2].lit = true; W.lanes[3].lit = true;
      W.flippers[1].angle = W.flippers[1].rest;
      return { t: 0.32 };
    }
    st.mode = 'play';
    if (name === 'boss') {
      // BOSS FIGHT: Overdrive running, the Core down to its last HP in phase 2, weak points lit
      st.score = 638150; st.high = 638150; st.ball = 3; st.mult = 5; st.bonusX = 4; st.combo = 4; st.lastHitT = st.time = 10;
      st.mission = C_MISSIONS(); st.missionsDone = 5; st.overdriveT = 11.4;
      st.boss = { active: true, hp: 1, phase: 2, flash: 0.2, down: false };
      st.multiball = true; st.jackpotLit = true; st.rampLit = true; st.jackpotValue = 72500; st.ballSaveT = 4;
      for (const l of W.lanes) l.lit = true;
      st.balls.push(ball(401, 330, -20, -1050, 1));
      st.balls.push(ball(196, 300, 380, -1150, 0));
      st.balls.push(ball(286, 640, -380, -1100, 0));
      W.flippers[1].pressed = true; W.flippers[1].angle = W.flippers[1].up;
      W.standups[1].flash = 0.8; W.bumpers[1].flash = 0.7;
      for (const i of [0, 1, 2, 4, 5, 6, 7]) W.ring.dots[i].lit = true;
      W.bank[1].lit = true;
      Game.floater(W.saucer.x, W.saucer.y - 40, 'CORE HIT +30,000', true);
      Game.floater(170, 262, '+3,000  x5', false);
      st.floaters.forEach((f) => { f.t = 0.9; });
      Particles.burst(W.saucer.x, W.saucer.y, 'magenta', 22);
      Particles.burst(W.standups[1].x, W.standups[1].y, 'teal', 12);
      Particles.update(0.1);
      return { t: 2.3 };
    }
    if (name === 'overdrive') {
      // the capstone: all five missions done, NEON OVERDRIVE running with three balls
      st.score = 412860; st.high = 412860; st.ball = 3; st.mult = 5; st.bonusX = 4; st.combo = 3; st.lastHitT = st.time = 10;
      st.mission = C_MISSIONS(); st.missionsDone = 5; st.overdriveT = 14.2;
      st.multiball = true; st.jackpotLit = true; st.rampLit = true; st.jackpotValue = 72500; st.ballSaveT = 4;
      for (const l of W.lanes) l.lit = true;
      for (const u of W.standups) u.lit = true;
      st.balls.push(ball(401, 330, -20, -1050, 1));
      st.balls.push(ball(168, 372, 520, -1080, 0));
      st.balls.push(ball(286, 640, -380, -1100, 0));
      W.flippers[1].pressed = true; W.flippers[1].angle = W.flippers[1].up;
      W.bumpers[0].flash = 0.9; W.bumpers[2].flash = 0.5;
      Game.banner('NEON OVERDRIVE', '20s · 2x scoring · all shots lit', 3, 'multiball'); st.banner.t = 1.6;
      Game.floater(170, 262, '+2,000  x2', true);
      Game.floater(330, 200, 'POWER SLIDE +40,000', true);
      st.floaters.forEach((f) => { f.t = 0.9; });
      Particles.burst(165, 305, 'teal', 14);
      Particles.burst(286, 600, 'amber', 10);
      Particles.update(0.1);
      return { t: 2.3 };
    }
    if (name === 'multiball' || name === 'reactor') {
      // zone 2 REACTOR: STREET cleared, multiball running with the jackpot lit
      st.score = 186240; st.ball = 2; st.mult = 4; st.bonusX = 3; st.combo = 5; st.lastHitT = st.time = 10;
      st.multiball = true; st.jackpotLit = true; st.ballSaveT = 5;
      st.mission = 3; st.missionsDone = 3; st.missionProg = 2; st.jackpotValue = 61500; st.driftT = 12; st.drift = 0.8;
      W.drops[1].down = true; W.lanes[0].lit = true; W.lanes[3].lit = true;
      for (const i of [2, 3, 4]) W.ring.dots[i].lit = true;
      W.bank[0].lit = true; W.bank[2].lit = true;
      st.balls.push(ball(403, 300, -10, -900, 1));
      st.balls.push(ball(214, 262, -320, 260, 0));
      st.balls.push(ball(205, 668, 240, -700, 0));
      W.flippers[0].pressed = true; W.flippers[0].angle = W.flippers[0].up;
      W.bumpers[0].flash = 0.8;
      Game.banner('MULTIBALL', 'jackpot ready at the Drift Gate', 2.6, 'multiball'); st.banner.t = 1.3;
      Game.floater(170, 262, '+400  x5', false);
      Game.floater(330, 200, 'POWER SLIDE +3,000', true);
      st.floaters.forEach((f) => { f.t = 0.9; });
      Particles.burst(W.saucer.x, W.saucer.y, 'amber', 26);
      Particles.burst(165, 305, 'teal', 10);
      Particles.update(0.12);
      return { t: 0.8 };
    }
    // play
    st.score = 48730; st.ball = 2; st.mult = 3; st.bonusX = 2; st.combo = 4; st.lastHitT = st.time = 10;
    W.drops[0].down = true; W.drops[2].down = true;
    W.standups[0].lit = true; W.standups[1].lit = true;
    st.mission = 1; st.missionProg = 2; st.missionsDone = 1;
    st.lockLit = true; st.locks = 0; st.drift = 0.62; st.jackpotValue = 47500;
    W.lanes[0].lit = true; W.lanes[2].lit = true;
    for (const i of [0, 1, 5, 6, 7]) W.ring.dots[i].lit = true; W.ring.dots[1].flash = 0.6; W.ring.core.flash = 0.4;
    W.bank[0].lit = true; W.bank[1].flash = 0.7;
    W.bumpers[2].flash = 0.9;
    st.balls.push(ball(286, 352, 470, -1180, 0));   // a fast shot, so the lightning trail shows
    W.flippers[0].pressed = true; W.flippers[0].angle = W.flippers[0].up + 0.18;
    Game.floater(318, 258, '+300  x4', false);
    Game.floater(126, 400, '+750', true);
    st.floaters.forEach((f) => { f.t = 0.9; });
    Particles.burst(315, 290, 'teal', 12);
    Particles.update(0.1);
    return { t: 1.1 };
  }

  return { stage };
})();
