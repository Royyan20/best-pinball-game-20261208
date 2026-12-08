'use strict';
// Small fixed pool of sparks: hit feedback that stays subtle (short, thin, two colours).
const Particles = (() => {
  const MAX = 160;
  const pool = [];
  let rng = Math.random;

  function seed(fn) { rng = fn; }

  function burst(x, y, tone, n) {
    for (let i = 0; i < n; i++) {
      if (pool.length >= MAX) pool.shift();
      const a = rng() * Math.PI * 2, s = 60 + rng() * 180;
      pool.push({ x, y, vx: Math.cos(a) * s, vy: Math.sin(a) * s, life: 0.35 + rng() * 0.35, max: 0.7, tone });
    }
  }

  function update(dt) {
    for (const p of pool) {
      p.life -= dt;
      p.vx *= 0.94; p.vy = p.vy * 0.94 + 200 * dt;
      p.x += p.vx * dt; p.y += p.vy * dt;
    }
    for (let i = pool.length - 1; i >= 0; i--) if (pool[i].life <= 0) pool.splice(i, 1);
  }

  function draw(ctx, colors) {
    ctx.lineWidth = 1.5;
    for (const p of pool) {
      ctx.globalAlpha = Math.max(0, Math.min(1, p.life / p.max * 1.4));
      ctx.strokeStyle = p.tone === 'amber' ? colors.amber : colors.teal;
      ctx.beginPath();
      ctx.moveTo(p.x, p.y);
      ctx.lineTo(p.x - p.vx * 0.03, p.y - p.vy * 0.03);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
  }

  function clear() { pool.length = 0; }

  return { burst, update, draw, clear, seed };
})();
