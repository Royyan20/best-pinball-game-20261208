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

  // Offset a centreline by +/- d using averaged vertex normals, for the two ramp rails.
  function offsetPath(path, d, flare) {
    const out = [];
    for (let i = 0; i < path.length; i++) {
      const p = path[Math.max(0, i - 1)], n = path[Math.min(path.length - 1, i + 1)];
      let dx = n[0] - p[0], dy = n[1] - p[1];
      const l = Math.hypot(dx, dy) || 1;
      dx /= l; dy /= l;
      const w = flare && flare[i] ? flare[i] * Math.sign(d) : d;
      out.push([path[i][0] - dy * w, path[i][1] + dx * w]);
    }
    return out;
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
    for (const w of C.walls) segs.push(...polyline(w));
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

    for (const x of C.lanePosts) segs.push(seg(x, C.lanePostTop, x, C.lanePostBot, { r: 3, kind: 'post' }));

    // Ramp mouth posts on the playfield, the rails on layer 1.
    const m = C.ramp;
    circles.push({ x: m.mouthX[0] - 4, y: m.mouthY + 4, r: 4, e: 0.4, layer: 0, kind: 'post', ref: null });
    circles.push({ x: m.mouthX[1] + 4, y: m.mouthY + 4, r: 4, e: 0.4, layer: 0, kind: 'post', ref: null });
    const railA = offsetPath(m.path, m.half, m.flare), railB = offsetPath(m.path, -m.half, m.flare);
    const k = m.mouthIndex;
    const mouthBand = [railA[k - 1], railA[k], railB[k], railB[k - 1]];
    segs.push(...polyline(railA, { layer: 1, e: 0.3, r: 2 }));
    segs.push(...polyline(railB, { layer: 1, e: 0.3, r: 2 }));

    const flippers = ['left', 'right'].map((side) => {
      const f = C.flipper[side];
      return { side, x: f.x, y: f.y, rest: f.rest, up: f.up, angle: f.rest, omega: 0, pressed: false, len: C.flipper.len };
    });

    return {
      segs, circles, flippers, bumpers, slings, drops, standups, arch, railA, railB, mouthBand,
      lanes: C.lanes.map((x, i) => ({ idx: i, x, y: C.laneY, lit: false, flash: 0 })),
      saucer: { x: C.saucer.x, y: C.saucer.y, r: C.saucer.r, lit: false, flash: 0 },
    };
  }

  function flipperTip(f) {
    return [f.x + Math.cos(f.angle) * f.len, f.y + Math.sin(f.angle) * f.len];
  }

  return { build, flipperTip };
})();
