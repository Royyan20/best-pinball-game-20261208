'use strict';
// Boot and main loop: reads the query (?shot= / ?selftest= / ?seed=), wires Game.fx to audio,
// particles and shake, then runs physics on a fixed 1/120 s accumulator under requestAnimationFrame.
(() => {
  const q = new URLSearchParams(location.search);
  const seed = parseInt(q.get('seed') || '0', 10) || 0;
  const canvas = document.getElementById('table');
  Render.init(canvas);
  window.addEventListener('resize', () => Render.resize());

  if (q.get('selftest')) {
    Selftest.show(seed || 1);
    Particles.clear();
    Render.frame(Game.state, 0, 0);
    return;
  }

  const shot = q.get('shot');
  if (shot) {
    const staged = Shots.stage(shot, seed || 1);
    const draw = () => { Render.frame(Game.state, staged.t, 0); };
    draw();
    window.addEventListener('resize', draw);
    document.title = 'NEON DRIFT - ' + shot;
    return;
  }

  Game.fx.sound = (n) => Sfx.play(n);
  Game.fx.burst = (x, y, tone, n) => Particles.burst(x, y, tone, n);
  Game.fx.shake = (a) => Render.addShake(a);
  // hit-stop: 4 fixed steps (~33 ms) of held simulation after a bumper/target hit; counted in
  // steps, never wall time, so a given input sequence always produces the same game
  let freeze = 0;
  Game.fx.hitStop = (n) => { freeze = Math.max(freeze, n); };
  Game.fresh(seed || ((Math.random() * 1e9) | 0) + 1);
  Particles.seed(makeRng(seed || 7));
  Input.attach(canvas);

  const DT = CONFIG.physics.dt;
  let acc = 0, last = performance.now(), t = 0;
  function tick(now) {
    let frameDt = Math.min(0.1, (now - last) / 1000);
    last = now;
    const st = Game.state;
    if (!st.paused) {
      acc += frameDt;
      let n = 0;
      while (acc >= DT && n < 12) {
        if (freeze > 0) freeze--; else Game.update(DT);
        acc -= DT; n++;
      }
      if (n === 12) acc = 0;
      Particles.update(frameDt);
      t += frameDt;
    } else frameDt = 0;
    Render.frame(st, t, frameDt);
    requestAnimationFrame(tick);
  }
  requestAnimationFrame(tick);
})();
