'use strict';
// Rigid-ball physics on a fixed step: gravity, capsule/circle contacts, flippers as rotating
// tapered capsules, ball-ball contacts. Emits hit events; it never touches the score.
const Physics = (() => {
  const P = CONFIG.physics, F = CONFIG.flipper;
  const R = P.ballR;

  function makeBall(x, y, vx, vy) {
    return { x, y, vx: vx || 0, vy: vy || 0, layer: 0, held: null, stillT: 0, flipT: 0, trail: [], fromMouth: false };
  }

  function closestOnSeg(px, py, ax, ay, bx, by) {
    const dx = bx - ax, dy = by - ay;
    const l2 = dx * dx + dy * dy;
    let t = l2 > 0 ? ((px - ax) * dx + (py - ay) * dy) / l2 : 0;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    return [ax + dx * t, ay + dy * t, t];
  }

  // Shared contact response. (svx, svy) is the surface velocity of a moving collider.
  function respond(b, nx, ny, pen, e, svx, svy, keep) {
    const kt = keep === undefined ? P.tangentKeep : keep;
    b.x += nx * pen; b.y += ny * pen;
    const rvx = b.vx - svx, rvy = b.vy - svy;
    const vn = rvx * nx + rvy * ny;
    if (vn >= 0) return 0;
    const tx = rvx - vn * nx, ty = rvy - vn * ny;
    const nvn = -vn * e;
    b.vx = svx + nx * nvn + tx * kt;
    b.vy = svy + ny * nvn + ty * kt;
    return -vn;
  }

  function collideSeg(b, s, events) {
    if (s.ref && s.ref.down) return;
    const [cx, cy] = closestOnSeg(b.x, b.y, s.ax, s.ay, s.bx, s.by);
    let dx = b.x - cx, dy = b.y - cy;
    const minD = R + s.r;
    const d2 = dx * dx + dy * dy;
    if (d2 >= minD * minD) return;
    if (s.oneWay) {
      // Normal (-(by-ay), bx-ax) faces "up" for the lane gate; only that side is solid.
      const nx = -(s.by - s.ay), ny = s.bx - s.ax;
      if ((b.x - s.ax) * nx + (b.y - s.ay) * ny < 0) return;
    }
    const d = Math.sqrt(d2) || 1e-6;
    dx /= d; dy /= d;
    const impact = respond(b, dx, dy, minD - d, s.e, 0, 0);
    if (s.kind === 'sling' && impact > 60) {
      b.vx += dx * CONFIG.slingKick; b.vy += dy * CONFIG.slingKick;
      capSpeed(b);
    }
    if (s.kind !== 'wall' && s.kind !== 'post' && s.kind !== 'gate' && impact > 25) events.push({ kind: s.kind, ref: s.ref, ball: b, speed: impact });
  }

  function collideCircle(b, c, events) {
    let dx = b.x - c.x, dy = b.y - c.y;
    const minD = R + c.r, d2 = dx * dx + dy * dy;
    if (d2 >= minD * minD) return;
    const d = Math.sqrt(d2) || 1e-6;
    dx /= d; dy /= d;
    const impact = respond(b, dx, dy, minD - d, c.e, 0, 0);
    if (c.kind === 'bumper') {
      b.vx += dx * CONFIG.bumperKick; b.vy += dy * CONFIG.bumperKick;
      capSpeed(b);
      events.push({ kind: 'bumper', ref: c.ref, ball: b, speed: impact });
    }
  }

  function collideFlipper(b, f, events) {
    const tipX = f.x + Math.cos(f.angle) * f.len, tipY = f.y + Math.sin(f.angle) * f.len;
    const [cx, cy, t] = closestOnSeg(b.x, b.y, f.x, f.y, tipX, tipY);
    let dx = b.x - cx, dy = b.y - cy;
    const rad = F.rBase + (F.rTip - F.rBase) * t;
    const minD = R + rad, d2 = dx * dx + dy * dy;
    if (d2 >= minD * minD) return;
    const d = Math.sqrt(d2) || 1e-6;
    dx /= d; dy /= d;
    const svx = -f.omega * (cy - f.y), svy = f.omega * (cx - f.x);
    // Rubber grip: a swinging flipper drags the ball along with it, so shots leave close to
    // the surface normal instead of skidding off toward the tip.
    const grip = Math.abs(f.omega) > 1 ? F.grip : P.tangentKeep;
    const impact = respond(b, dx, dy, minD - d, F.e, svx, svy, grip);
    b.flipT = 0.25; b.cradled = f.pressed;
    if (impact > 400) events.push({ kind: 'flip', ref: f, ball: b, speed: impact });
  }

  function collideBalls(a, b) {
    if (a.layer !== b.layer) return;
    let dx = b.x - a.x, dy = b.y - a.y;
    const d2 = dx * dx + dy * dy;
    if (d2 >= 4 * R * R || d2 === 0) return;
    const d = Math.sqrt(d2);
    dx /= d; dy /= d;
    const pen = (2 * R - d) / 2;
    a.x -= dx * pen; a.y -= dy * pen; b.x += dx * pen; b.y += dy * pen;
    const rv = (b.vx - a.vx) * dx + (b.vy - a.vy) * dy;
    if (rv >= 0) return;
    const j = -rv * 0.95;
    a.vx -= dx * j; a.vy -= dy * j; b.vx += dx * j; b.vy += dy * j;
  }

  function moveFlippers(world, h) {
    for (const f of world.flippers) {
      const target = f.pressed ? f.up : f.rest;
      const speed = (f.pressed ? F.upSpeed : F.downSpeed) * h;
      const diff = target - f.angle;
      const step = Math.abs(diff) <= speed ? diff : Math.sign(diff) * speed;
      f.angle += step;
      f.omega = step / h;
    }
  }

  function capSpeed(b) {
    const s = Math.hypot(b.vx, b.vy);
    if (s > P.maxSpeed) { b.vx *= P.maxSpeed / s; b.vy *= P.maxSpeed / s; }
  }

  // One fixed step. Substeps keep per-substep travel under half a ball radius (anti-tunnel).
  // The substep count is sized from the speed cap itself, and every ball is re-capped inside
  // the substep loop, so kicks stacking up within one step can never outrun that budget.
  function step(world, balls, dt, events) {
    let maxV = F.upSpeed * F.len;
    for (const b of balls) if (!b.held) { capSpeed(b); maxV = Math.max(maxV, Math.hypot(b.vx, b.vy)); }
    maxV = Math.min(maxV, P.maxSpeed);
    const n = Math.min(24, Math.max(1, Math.ceil((maxV * dt) / (R / 2))));
    const h = dt / n;
    for (let k = 0; k < n; k++) {
      moveFlippers(world, h);
      for (const b of balls) {
        if (b.held) continue;
        b.vy += P.gravity * h;
        capSpeed(b);
        b.x += b.vx * h; b.y += b.vy * h;
        // Moving flippers first, static geometry last: whatever a flipper shoves the ball
        // into, the walls get the final say on position in the same substep.
        if (b.layer === 0) for (const f of world.flippers) collideFlipper(b, f, events);
        for (const c of world.circles) if (c.layer === b.layer) collideCircle(b, c, events);
        for (const s of world.segs) if (s.layer === b.layer) collideSeg(b, s, events);
        capSpeed(b);
      }
      for (let i = 0; i < balls.length; i++) {
        if (balls[i].held) continue;
        for (let j = i + 1; j < balls.length; j++) if (!balls[j].held) collideBalls(balls[i], balls[j]);
      }
    }
    for (const b of balls) {
      if (b.held) continue;
      b.vx *= P.drag; b.vy *= P.drag;
      capSpeed(b);
      if (b.flipT > 0) b.flipT -= dt;
    }
  }

  return { makeBall, step, closestOnSeg };
})();
