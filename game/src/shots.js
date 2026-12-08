'use strict';
// ?shot=start|play|multiball|over&seed=N : stages a fixed, seeded game state so screenshots are
// reproducible renders of this code. The frame is then drawn without advancing the simulation.
const Shots = (() => {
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
    st.high = 128450;
    const W = st.world;
    if (name === 'start') {
      st.mode = 'attract';
      st.balls.push(ball(CONFIG.plunger.x, CONFIG.plunger.y, 0, 0));
      W.lanes[1].lit = true; W.standups[0].lit = true;
      return { t: 0.52 };
    }
    if (name === 'over') {
      // final table state behind the game-over panel: a new high score was just set
      st.mode = 'over'; st.overT = 3;
      st.score = 214380; st.newHigh = true; st.high = 214380; st.ball = 4; st.ballsTotal = 4; st.extraAwarded = true;
      st.mult = 1; st.bonusX = 1;
      W.drops[0].down = true; W.drops[1].down = true; W.drops[3].down = true;
      W.standups[2].lit = true; W.lanes[1].lit = true; W.lanes[2].lit = true; W.lanes[3].lit = true;
      W.flippers[1].angle = W.flippers[1].rest;
      return { t: 0.32 };
    }
    st.mode = 'play';
    if (name === 'multiball') {
      st.score = 186240; st.ball = 2; st.mult = 4; st.bonusX = 3; st.combo = 5; st.lastHitT = st.time = 10;
      st.multiball = true; st.jackpotLit = true; st.ballSaveT = 5;
      W.drops[1].down = true; W.lanes[0].lit = true; W.lanes[3].lit = true;
      st.balls.push(ball(403, 300, -10, -900, 1));
      st.balls.push(ball(214, 262, -320, 260, 0));
      st.balls.push(ball(205, 668, 240, -700, 0));
      W.flippers[0].pressed = true; W.flippers[0].angle = W.flippers[0].up;
      W.bumpers[0].flash = 0.8;
      Game.banner('MULTIBALL', 'jackpot is lit', 2.6); st.banner.t = 1.3;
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
    W.lanes[0].lit = true; W.lanes[2].lit = true;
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
