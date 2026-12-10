'use strict';
// Turns CONFIG coordinates into collision geometry: segments, circles, flippers and the
// raised ramp layer. Layer 0 is the playfield, layer 1 the Power Slide Ramp and its wire.
const Table = (() => {
  const C = CONFIG;

  function seg(ax, ay, bx, by, opt) {
    return Object.assign({ ax, ay, bx, by, r: 1.5, e: C.physics.wallE, layer: 0, kind: 'wall', ref: null, oneWay: false }, opt);
  }

  function polyline(pts, opt) {
    const out = [];
    for (let i = 0; i < pts.length - 1; i++) out.push(seg(pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1], opt));
    return out;
  }

  function archPoints() {
    const a = C.arch, pts = [];
    for (let i = 0; i <= a.steps; i++) {
      const t = Math.PI + (Math.PI * i) / a.steps;
      pts.push([a.cx + a.rx * Math.cos(t), a.cy + a.ry * Math.sin(t)]);
    }
    return pts;
  }

  // ---- smooth curves: every wall the ball can touch is built from these samples, and the
  // renderer draws the very same samples, so a smooth-looking rail is a smooth collider. ----

  // Round each interior corner with a quadratic fillet of radius r (capped at 45% of each
  // neighbouring segment so consecutive fillets never overlap). Endpoints stay exactly put.
  function fillet(pts, r) {
    if (pts.length < 3 || !r) return pts.map((p) => [p[0], p[1]]);
    const out = [[pts[0][0], pts[0][1]]];
    for (let i = 1; i < pts.length - 1; i++) {
      const a = pts[i - 1], p = pts[i], b = pts[i + 1];
      const la = Math.hypot(a[0] - p[0], a[1] - p[1]), lb = Math.hypot(b[0] - p[0], b[1] - p[1]);
      const rr = Math.min(r, la * 0.45, lb * 0.45);
      const p0 = [p[0] + ((a[0] - p[0]) / la) * rr, p[1] + ((a[1] - p[1]) / la) * rr];
      const p2 = [p[0] + ((b[0] - p[0]) / lb) * rr, p[1] + ((b[1] - p[1]) / lb) * rr];
      const n = Math.max(4, Math.ceil(rr / 2.5));
      for (let k = 0; k <= n; k++) {
        const t = k / n, u = 1 - t;
        out.push([u * u * p0[0] + 2 * u * t * p[0] + t * t * p2[0], u * u * p0[1] + 2 * u * t * p[1] + t * t * p2[1]]);
      }
    }
    const e = pts[pts.length - 1];
    out.push([e[0], e[1]]);
    return out;
  }

  // Centripetal Catmull-Rom through every control point (no overshoot, no cusps), sampled
  // about every `step` units. Each sample carries u = segment index + fraction, so per-vertex
  // settings (ramp flare) can be interpolated along the curve.
  function curve(P, step) {
    const out = [];
    const at = (i) => {
      if (i < 0) return [2 * P[0][0] - P[1][0], 2 * P[0][1] - P[1][1]];
      if (i >= P.length) { const a = P[P.length - 1], b = P[P.length - 2]; return [2 * a[0] - b[0], 2 * a[1] - b[1]]; }
      return P[i];
    };
    const lerp = (a, b, ta, tb, t) => (tb - ta < 1e-9 ? a : [a[0] + ((b[0] - a[0]) * (t - ta)) / (tb - ta), a[1] + ((b[1] - a[1]) * (t - ta)) / (tb - ta)]);
    for (let i = 0; i < P.length - 1; i++) {
      const p0 = at(i - 1), p1 = at(i), p2 = at(i + 1), p3 = at(i + 2);
      const d = (a, b) => Math.sqrt(Math.hypot(b[0] - a[0], b[1] - a[1])) || 1e-4;
      const t0 = 0, t1 = t0 + d(p0, p1), t2 = t1 + d(p1, p2), t3 = t2 + d(p2, p3);
      const n = Math.max(2, Math.ceil(Math.hypot(p2[0] - p1[0], p2[1] - p1[1]) / step));
      for (let k = 0; k < n; k++) {
        const t = t1 + ((t2 - t1) * k) / n;
        const A1 = lerp(p0, p1, t0, t1, t), A2 = lerp(p1, p2, t1, t2, t), A3 = lerp(p2, p3, t2, t3, t);
        const B1 = lerp(A1, A2, t0, t2, t), B2 = lerp(A2, A3, t1, t3, t);
        const q = lerp(B1, B2, t1, t2, t);
        out.push([q[0], q[1], i + k / n]);
      }
    }
    const e = P[P.length - 1];
    out.push([e[0], e[1], P.length - 1]);
    return out;
  }

  function smoothWall(pts, shape) {
    if (shape === 'curve') return curve(pts, 4).map((q) => [q[0], q[1]]);
    return fillet(pts, shape || 0);
  }

  // Offset a sampled centreline by +/- the local half-width (flare interpolated by u) along
  // averaged normals, for the two ramp rails.
  function offsetCurve(samples, sign, half, flare) {
    const wAt = (i) => (flare && flare[i]) || half;
    return samples.map((q, i) => {
      const p = samples[Math.max(0, i - 1)], n = samples[Math.min(samples.length - 1, i + 1)];
      let dx = n[0] - p[0], dy = n[1] - p[1];
      const l = Math.hypot(dx, dy) || 1;
      dx /= l; dy /= l;
      const i0 = Math.floor(q[2]), f = q[2] - i0;
      const w = (wAt(i0) * (1 - f) + wAt(i0 + 1) * f) * sign;
      return [q[0] - dy * w, q[1] + dx * w];
    });
  }

  function lineTarget(t, half, kind, idx) {
    const cx = Math.cos(t.ang) * half, cy = Math.sin(t.ang) * half;
    const ref = { kind, idx, x: t.x, y: t.y, ang: t.ang, down: false, lit: false, flash: 0 };
    return { ref, seg: seg(t.x - cx, t.y - cy, t.x + cx, t.y + cy, { r: 4, e: 0.35, kind, ref }) };
  }

  function build() {
    const segs = [], circles = [];
    const arch = archPoints();
    segs.push(...polyline(arch));
    const wallPaths = C.walls.map((w, i) => smoothWall(w, C.wallShape[i]));
    for (const w of wallPaths) segs.push(...polyline(w));
    const g = C.laneGate;
    segs.push(seg(g.a[0], g.a[1], g.b[0], g.b[1], { oneWay: true, kind: 'gate' }));

    const slings = C.slings.map((s, i) => {
      const ref = { kind: 'sling', idx: i, side: s.side, pts: s.pts, flash: 0 };
      const p = s.pts;
      for (let k = 0; k < 3; k++) {
        const a = p[k], b = p[(k + 1) % 3];
        const isKick = (k === 2 && s.kick[0] === 0 && s.kick[1] === 2);
        segs.push(seg(a[0], a[1], b[0], b[1], { r: 2, e: isKick ? 0.5 : 0.4, kind: isKick ? 'sling' : 'wall', ref: isKick ? ref : null }));
      }
      return ref;
    });

    const bumpers = C.bumpers.map((b, i) => {
      const ref = { kind: 'bumper', idx: i, x: b.x, y: b.y, r: b.r, flash: 0 };
      circles.push({ x: b.x, y: b.y, r: b.r, e: C.bumperE, layer: 0, kind: 'bumper', ref });
      return ref;
    });

    const drops = C.dropTargets.map((t, i) => { const o = lineTarget(t, C.dropHalf, 'drop', i); segs.push(o.seg); return o.ref; });
    const standups = C.standups.map((t, i) => { const o = lineTarget(t, C.standupHalf, 'standup', i); segs.push(o.seg); return o.ref; });
    const bank = C.rampBank.map((t, i) => { const o = lineTarget(t, C.bankHalf, 'bank', i); segs.push(o.seg); return o.ref; });
    // Wormhole Ring: the dots are sensors (no segment); only the core collides
    const rc = lineTarget(C.ring.core, C.ring.coreHalf, 'core', 0); segs.push(rc.seg);
    const ring = { x: C.ring.x, y: C.ring.y, r: C.ring.r, core: rc.ref, charged: 0,
      dots: C.ring.dots.map(([x, y], i) => ({ idx: i, x, y, lit: false, flash: 0 })) };

    for (const x of C.lanePosts) segs.push(seg(x, C.lanePostTop, x, C.lanePostBot, { r: 3, kind: 'post' }));

    // Ramp mouth posts on the playfield, the rails on layer 1.
    const m = C.ramp;
    circles.push({ x: m.mouthX[0] - 4, y: m.mouthY + 4, r: 4, e: 0.4, layer: 0, kind: 'post', ref: null });
    circles.push({ x: m.mouthX[1] + 4, y: m.mouthY + 4, r: 4, e: 0.4, layer: 0, kind: 'post', ref: null });
    const rampCenter = curve(m.path, 5);
    const railA = offsetCurve(rampCenter, 1, m.half, m.flare), railB = offsetCurve(rampCenter, -1, m.half, m.flare);
    // band between the rails over the last path segment above the mouth (fallback entry zone)
    const k = m.mouthIndex;
    const inBand = rampCenter.map((q, i) => (q[2] >= k - 1 && q[2] <= k ? i : -1)).filter((i) => i >= 0);
    const mouthBand = inBand.map((i) => railA[i]).concat(inBand.slice().reverse().map((i) => railB[i]));
    segs.push(...polyline(railA, { layer: 1, e: 0.3, r: 2 }));
    segs.push(...polyline(railB, { layer: 1, e: 0.3, r: 2 }));

    const flippers = ['left', 'right'].map((side) => {
      const f = C.flipper[side];
      return { side, x: f.x, y: f.y, rest: f.rest, up: f.up, angle: f.rest, omega: 0, pressed: false, len: C.flipper.len };
    });

    return {
      segs, circles, flippers, bumpers, slings, drops, standups, bank, ring, arch, wallPaths, rampCenter, railA, railB, mouthBand,
      lanes: C.lanes.map((x, i) => ({ idx: i, x, y: C.laneY, lit: false, flash: 0 })),
      saucer: { x: C.saucer.x, y: C.saucer.y, r: C.saucer.r, lit: false, flash: 0 },
    };
  }

  function flipperTip(f) {
    return [f.x + Math.cos(f.angle) * f.len, f.y + Math.sin(f.angle) * f.len];
  }

  return { build, flipperTip };
})();
