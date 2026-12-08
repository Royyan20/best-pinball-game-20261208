'use strict';
// ?selftest=1 : headless playability check. Serves ~20 balls under the autopilot at the fixed
// physics step (faster than real time), then writes a JSON summary and a per-ball log to the DOM.
const Selftest = (() => {
  function run(seed, targetBalls) {
    const dt = CONFIG.physics.dt;
    Game.fx.sound = () => {}; Game.fx.shake = () => {}; Game.fx.burst = () => {};
    Game.fresh(seed);
    Autopilot.reset(makeRng(seed * 7 + 3));
    for (const k in Game.stats) Game.stats[k] = 0;
    Game.start();
    const log = [];
    let simT = 0, games = 1, stuckFails = 0, flipperTouched = 0, longBalls = 0;
    let curServed = Game.stats.served, ballStart = 0, scoreAtStart = 0, touched = false;
    const anchor = new Map();
    const LIMIT = 4000, BALL_LIMIT = 180;

    while (simT < LIMIT) {
      const st = Game.state;
      if (st.mode === 'over') {
        if (Game.stats.served >= targetBalls) break;
        Game.start(); games++;
        curServed = Game.stats.served; ballStart = simT; scoreAtStart = 0; touched = false;
        continue;
      }
      Autopilot.tick(st, dt);
      Game.update(dt);
      simT += dt;
      for (const b of st.balls) {
        if (b.flipT > 0) touched = true;
        if (b.held || b.x > 427) { anchor.delete(b); continue; }
        const a = anchor.get(b);
        if (!a || Math.hypot(b.x - a.x, b.y - a.y) > 6) anchor.set(b, { x: b.x, y: b.y, t: simT });
        else if (simT - a.t > 8 && b.flipT <= 0) { stuckFails++; anchor.set(b, { x: b.x, y: b.y, t: simT }); }
      }
      if (st.mode === 'play' && simT - ballStart > BALL_LIMIT && !st.endBonus) {
        longBalls++;
        for (const b of st.balls.slice()) b.y = CONFIG.H + 20;
        st.ballSaveT = 0;
      }
      const ended = Game.stats.served !== curServed || st.mode === 'over';
      if (ended) {
        log.push({ ball: log.length + 1, seconds: +(simT - ballStart).toFixed(1), points: st.score - scoreAtStart, flipperTouched: touched });
        if (touched) flipperTouched++;
        curServed = Game.stats.served; ballStart = simT; scoreAtStart = st.mode === 'over' ? 0 : st.score; touched = false;
      }
    }
    const s = Game.snapshotStats();
    const summary = {
      result: stuckFails === 0 && s.served >= targetBalls && s.drains > 0 && s.oob === 0 ? 'PASS' : 'CHECK',
      seed, games, simSeconds: +simT.toFixed(1),
      ballsServed: s.served, drains: s.drains, ballSaves: s.saves,
      ballsThatReachedFlippers: flipperTouched, stuckFailures: stuckFails, antiStuckNudges: s.unstuck, outOfBounds: s.oob, longBallsCut: longBalls,
      shots: { bumper: s.bumper, sling: s.sling, dropTarget: s.drop, standup: s.standup, orbit: s.orbit, ramp: s.ramp, saucer: s.saucer, rollover: s.rollover, skillShot: s.skill, multiball: s.multiball, jackpot: s.jackpot },
      maxBallSeconds: +s.maxBallTime.toFixed(1),
      lastScore: Game.state.score,
    };
    return { summary, log };
  }

  function show(seed) {
    const res = run(seed, 20);
    const pre = document.createElement('pre');
    pre.id = 'selftest';
    pre.textContent = 'SELFTEST ' + JSON.stringify(res.summary, null, 1) + '\nBALLS ' + res.log.map((l) => JSON.stringify(l)).join('\n');
    pre.style.cssText = 'position:fixed;left:0;top:0;margin:0;padding:8px;color:#c9d6e2;background:rgba(11,17,25,0.92);font:11px monospace;max-height:100vh;overflow:auto;z-index:2';
    document.body.appendChild(pre);
    document.title = 'selftest ' + res.summary.result;
    return res;
  }

  return { run, show };
})();
