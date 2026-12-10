'use strict';
// Canvas drawing only. The table is painted top-down (physics space) into an offscreen field
// canvas: a cached static floor with raised rails, then lit inserts, extruded targets, bumper
// cylinders, slings, the elevated glass ramp, flippers and balls. That canvas is then warped
// row by row onto the screen with a true perspective (homography) so the table recedes like a
// real cabinet. Heights are drawn as extrusions toward the back of the table, which is what a
// raised object shows when viewed from the player's end. HUD and overlays stay flat. Physics
// never sees any of this. Neon arcade look: deep indigo floor with circuit traces, glowing
// tubes, chrome metal; colours are organised by role so labels and the ball stay readable.
const Render = (() => {
  const C = CONFIG, K = C.colors;
  const VIEW_H = C.HUD_H + C.H + C.FOOT_H;
  const SANS = 'system-ui, -apple-system, "Segoe UI", Roboto, Helvetica, Arial, sans-serif';
  const TAU = Math.PI * 2;
  // Perspective: the far (top) edge is 1/(1+PA) as wide as the near edge; PF is the on-screen
  // height of the table as a fraction of its plan height. HK turns a height into a plan-space
  // offset toward the back of the table.
  const PA = 0.06, PF = 0.84, HK = 0.4, CX = C.W / 2;
  const T_TOP = C.HUD_H + (1 - PF) * C.H, T_BOT = C.HUD_H + C.H;
  // heights of raised parts, in table units
  const HT = { rail: 16, guide: 14, post: 14, bumper: 20, sling: 12, drop: 12, standup: 14, flipper: 10, gate: 6, ramp: 26, rampRail: 7 };
  let canvas, ctx, staticZone = 0, staticLayer = null, backLayer = null, field = null, fctx = null, noiseTile = null;
  let scale = 1, dpr = 1, shake = 0;
  // Render-side position history per ball (longer than the game's trail) for trails/lightning.
  const history = new WeakMap();

  function init(cv) {
    canvas = cv;
    ctx = cv.getContext('2d');
    resize();
  }

  function resize() {
    dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = window.innerWidth, h = window.innerHeight;
    scale = Math.min(w / C.W, h / VIEW_H);
    canvas.style.width = Math.round(C.W * scale) + 'px';
    canvas.style.height = Math.round(VIEW_H * scale) + 'px';
    canvas.width = Math.round(C.W * scale * dpr);
    canvas.height = Math.round(VIEW_H * scale * dpr);
    field = document.createElement('canvas');
    field.width = Math.round(C.W * scale * dpr); field.height = Math.round(C.H * scale * dpr);
    fctx = field.getContext('2d');
    staticLayer = null; backLayer = null;
    rampCache.clear(); chromeCache.clear();
  }

  // ---- perspective ----
  const wOf = (v) => 1 + PA * (1 - v);
  // plan point -> screen (logical px) plus the local horizontal scale
  function project(x, y) {
    const v = y / C.H, w = wOf(v);
    return [CX + (x - CX) / w, (v * (T_BOT - T_TOP * (1 + PA)) + T_TOP * (1 + PA)) / w, 1 / w];
  }
  function vAt(Y) { return ((Y - T_TOP) * (1 + PA)) / (T_BOT - T_TOP * (1 + PA) + PA * Y); }
  // screen (logical px) -> plan point
  function toTable(X, Y) { const v = vAt(Y); return [CX + (X - CX) * wOf(v), v * C.H]; }
  // on-screen vertical/horizontal scale ratio at plan row y (used to keep balls round)
  function ratio(y) { return ((1 + PA) * PF) / wOf(y / C.H); }

  // Warp the plan-space field canvas onto the screen one device row at a time.
  function warp(dst, src, ox, oy) {
    const S = scale * dpr, sh = src.height, sw = src.width;
    const j0 = Math.floor((T_TOP + oy) * S), j1 = Math.ceil((T_BOT + oy) * S);
    const step = 2;   // two device rows per strip: the edge steps are under 0.25 px
    for (let j = j0; j < j1; j += step) {
      const a = Math.max(0, vAt(j / S - oy)), b = Math.min(1, vAt((j + step) / S - oy));
      if (b <= a) continue;
      const half = CX / wOf((a + b) / 2);
      dst.drawImage(src, 0, a * sh, sw, Math.max(0.01, (b - a) * sh), (CX - half + ox) * S, j, 2 * half * S, step);
    }
  }

  // Ramp height along the ramp: zero at the mouth and at the exit, highest around the far turn.
  function rampH(u) {
    const m = C.ramp.mouthIndex;
    return u >= m ? 0 : HT.ramp * Math.sin((Math.PI * Math.max(0, u)) / m);
  }
  function rampU(x, y) {
    const S = Game.state.world.rampCenter;
    let best = 1e9, u = 0;
    for (const q of S) { const d = (q[0] - x) ** 2 + (q[1] - y) ** 2; if (d < best) { best = d; u = q[2]; } }
    return u;
  }
  // plan-space lift of a ball centre (its radius above the floor, plus the ramp when riding it)
  function ballLift(x, y, layer) { return (C.physics.ballR + (layer === 1 ? rampH(rampU(x, y)) : 0)) * HK; }

  function addShake(a) { shake = Math.min(8, shake + a); }

  // ---- small helpers ----
  function font(px, weight) { return (weight || 700) + ' ' + px + 'px ' + SANS; }

  // Deterministic hash noise in [0,1): lightning jitter that replays identically for a given time.
  function noise(i, seed) {
    const v = Math.sin(i * 12.9898 + seed * 78.233) * 43758.5453;
    return v - Math.floor(v);
  }

  function label(c, text, x, y, opt) {
    const o = opt || {};
    c.save();
    c.translate(x, y);
    if (o.rot) c.rotate(o.rot);
    c.font = font(o.size || 9, o.weight || 700);
    c.textAlign = o.align || 'center';
    c.textBaseline = 'middle';
    if (c.letterSpacing !== undefined) c.letterSpacing = (o.spacing == null ? 1.6 : o.spacing) + 'px';
    if (o.halo !== false) {
      // dark halo keeps small text crisp against any background
      c.lineJoin = 'round'; c.lineWidth = o.haloW || 3; c.strokeStyle = 'rgba(6,10,16,0.85)';
      c.strokeText(text, 0, 0);
    }
    if (o.glow) { c.shadowColor = o.glow; c.shadowBlur = 8 * dpr; }
    c.fillStyle = o.color || K.textDim;
    c.fillText(text, 0, 0);
    c.restore();
  }

  function pathPoly(c, pts, close) {
    c.beginPath();
    c.moveTo(pts[0][0], pts[0][1]);
    for (let i = 1; i < pts.length; i++) c.lineTo(pts[i][0], pts[i][1]);
    if (close) c.closePath();
  }

  function roundRect(c, x, y, w, h, r) {
    c.beginPath();
    c.moveTo(x + r, y); c.arcTo(x + w, y, x + w, y + h, r); c.arcTo(x + w, y + h, x, y + h, r);
    c.arcTo(x, y + h, x, y, r); c.arcTo(x, y, x + w, y, r); c.closePath();
  }

  function alpha(hex, a) {
    const n = parseInt(hex.slice(1), 16);
    return 'rgba(' + (n >> 16) + ',' + ((n >> 8) & 255) + ',' + (n & 255) + ',' + a + ')';
  }

  function mix(a, b, t) {
    const p = parseInt(a.slice(1), 16), q = parseInt(b.slice(1), 16);
    const ch = (sh) => Math.round(((p >> sh) & 255) * (1 - t) + ((q >> sh) & 255) * t);
    return 'rgb(' + ch(16) + ',' + ch(8) + ',' + ch(0) + ')';
  }

  // Canvas shadow offsets are in device pixels and ignore the transform.
  function castShadow(c, blur, dx, dy, a) {
    const S = scale * dpr;
    c.shadowColor = 'rgba(0,0,0,' + (a == null ? 0.6 : a) + ')'; c.shadowBlur = blur * S;
    c.shadowOffsetX = dx * S; c.shadowOffsetY = dy * S;
  }

  // A raised rail of height hz: a cast shadow on the floor, a shaded front wall (extruded toward
  // the back of the table) and a glossy rounded top with a specular line. Light: top-left.
  function tube(c, pts, w, tone, hz) {
    const d = (hz == null ? HT.rail : hz) * HK;
    w *= 1.3;
    c.save();
    c.lineCap = 'round'; c.lineJoin = 'round';
    castShadow(c, 3 + d * 0.5, 1 + d * 0.35, 1.5 + d * 0.5, 0.6);
    c.strokeStyle = tone.dark; c.lineWidth = w + 2.5;
    pathPoly(c, pts); c.stroke();
    c.shadowColor = 'transparent';
    const n = Math.max(1, Math.ceil(d / 0.7));
    for (let k = 1; k <= n; k++) {
      c.save(); c.translate(0, (-d * k) / n);
      c.strokeStyle = mix(tone.dark, tone.mid, 0.12 + 0.38 * (k / n)); c.lineWidth = w + 2;
      pathPoly(c, pts); c.stroke();
      c.restore();
    }
    c.translate(0, -d);
    // keyline: a crisp dark border so each rail reads as a drawn edge
    c.strokeStyle = '#05020c'; c.lineWidth = w + 4; pathPoly(c, pts); c.stroke();
    c.strokeStyle = tone.dark; c.lineWidth = w + 1.6; pathPoly(c, pts); c.stroke();
    if (tone.glow) {
      // neon: the tube itself is the light; a halo around it and a white-hot core
      // two-stage halo: a wide faint bloom, then a tight one, so the falloff has no hard edge
      c.save();
      c.shadowColor = alpha(tone.glow, 0.55); c.shadowBlur = 22 * scale * dpr;
      c.strokeStyle = tone.mid; c.lineWidth = w; pathPoly(c, pts); c.stroke();
      c.shadowColor = tone.glow; c.shadowBlur = 7 * scale * dpr;
      c.stroke();
      c.restore();
      c.strokeStyle = tone.mid; c.lineWidth = w; pathPoly(c, pts); c.stroke();
      c.strokeStyle = tone.hi; c.globalAlpha = 0.9; c.lineWidth = Math.max(1, w * 0.32);
      pathPoly(c, pts); c.stroke();
      c.restore();
      return;
    }
    c.strokeStyle = tone.mid; c.lineWidth = w; pathPoly(c, pts); c.stroke();
    c.translate(-w * 0.16, -w * 0.2);
    c.strokeStyle = tone.hi; c.globalAlpha = 0.85; c.lineWidth = Math.max(1.1, w * 0.3);
    pathPoly(c, pts); c.stroke();
    c.restore();
  }

  // light a neon tube throws onto the floor beneath it (drawn before the tube)
  function floorSpill(c, pts, color, w, a) {
    c.save();
    c.lineCap = 'round'; c.lineJoin = 'round';
    c.filter = 'blur(' + (6 * scale * dpr).toFixed(1) + 'px)';
    c.strokeStyle = alpha(color, a); c.lineWidth = w;
    pathPoly(c, pts); c.stroke();
    c.restore();
  }

  // Printed circuit traces on the floor: deterministic 45-degree routed lines with pads, kept
  // faint so they read as texture, never as structure.
  function circuit(c) {
    const cols = [K.purple, K.teal, K.magenta];
    const dirs = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]];
    c.save();
    c.lineCap = 'round'; c.lineJoin = 'round';
    for (let i = 0; i < 64; i++) {
      let x = 70 + Math.floor(noise(i, 1.1) * 19) * 20, y = 60 + Math.floor(noise(i, 2.3) * 35) * 20;
      let dir = Math.floor(noise(i, 3.7) * 4) * 2;
      const col = cols[i % 3], pts = [[x, y]];
      const segs = 2 + Math.floor(noise(i, 4.9) * 4);
      for (let k = 0; k < segs; k++) {
        const len = 14 + Math.floor(noise(i * 9 + k, 5.3) * 4) * 10;
        const [dx, dy] = dirs[dir];
        const l = dx && dy ? len * 0.7071 : len;
        x += dx * l; y += dy * l; pts.push([x, y]);
        dir = (dir + (noise(i * 13 + k, 6.1) > 0.5 ? 1 : 7)) % 8;
      }
      c.strokeStyle = alpha(col, 0.045); c.lineWidth = 1.2;
      pathPoly(c, pts); c.stroke();
      for (const p of [pts[0], pts[pts.length - 1]]) {
        c.fillStyle = alpha(col, 0.12); c.beginPath(); c.arc(p[0], p[1], 2.6, 0, TAU); c.fill();
        c.fillStyle = 'rgba(6,3,14,0.9)'; c.beginPath(); c.arc(p[0], p[1], 1.1, 0, TAU); c.fill();
      }
    }
    c.restore();
  }

  // The NEON DRIFT neon sign: heavy italic letters, outlined, filled with a bright gradient and
  // haloed in their own colour.
  function neonWord(c, text, x, y, size, color, bright, align) {
    c.save();
    c.font = 'italic 900 ' + size + 'px ' + SANS;
    c.textAlign = align || 'center'; c.textBaseline = 'middle';
    if (c.letterSpacing !== undefined) c.letterSpacing = size * 0.06 + 'px';
    c.lineJoin = 'round';
    c.shadowColor = alpha(color, 0.6); c.shadowBlur = 30 * scale * dpr;
    c.strokeStyle = alpha(color, 0.9); c.lineWidth = size * 0.16; c.strokeText(text, x, y);
    c.shadowColor = color; c.shadowBlur = 10 * scale * dpr; c.strokeText(text, x, y);
    c.shadowBlur = 8 * scale * dpr;
    c.strokeStyle = '#120626'; c.lineWidth = size * 0.07; c.strokeText(text, x, y);
    const g = c.createLinearGradient(0, y - size / 2, 0, y + size / 2);
    g.addColorStop(0, '#ffffff'); g.addColorStop(0.45, bright); g.addColorStop(1, color);
    c.shadowBlur = 0; c.fillStyle = g; c.fillText(text, x, y);
    c.restore();
  }

  // Metal post of height hz: shadow, shaded cylinder wall, radial-lit domed top.
  function stud(c, x, y, r, tone, hz) {
    const d = (hz || 0) * HK;
    c.save();
    castShadow(c, 3 + d * 0.4, 1.2 + d * 0.35, 2 + d * 0.5, 0.6);
    c.beginPath(); c.arc(x, y, r, 0, Math.PI); c.lineTo(x - r, y - d); c.arc(x, y - d, r, Math.PI, TAU); c.closePath();
    const sg = c.createLinearGradient(x - r, 0, x + r, 0);
    sg.addColorStop(0, tone.mid); sg.addColorStop(0.35, mix(tone.mid, tone.hi, 0.3)); sg.addColorStop(1, tone.dark);
    c.fillStyle = sg; c.fill();
    c.shadowColor = 'transparent';
    const g = c.createRadialGradient(x - r * 0.4, y - d - r * 0.5, r * 0.1, x, y - d, r);
    g.addColorStop(0, tone.hi); g.addColorStop(0.55, tone.mid); g.addColorStop(1, tone.dark);
    c.fillStyle = g; c.beginPath(); c.arc(x, y - d, r, 0, TAU); c.fill();
    c.restore();
  }

  // Wormhole Ring base: a recessed dark disc with an amber dot track, a purple outer rim and a
  // teal inner ring round the core. The dots and the core are drawn live (they light up).
  function ringBase(c) {
    const G = C.ring;
    c.save();
    c.translate(G.x, G.y);
    const RO = G.r + 20;   // the wheel is drawn wider than the dot track (render only)
    // solid dark wheel with a bright rim, so it reads as one big object
    c.fillStyle = '#0b0620'; c.beginPath(); c.arc(0, 0, RO, 0, TAU); c.fill();
    // sunburst: alternating amber / magenta wedges outside the dot track
    for (let k = 0; k < 24; k++) {
      const a0 = (k * TAU) / 24, a1 = a0 + TAU / 24;
      c.fillStyle = k % 2 ? alpha(K.magenta, 0.26) : alpha(K.amber, 0.3);
      c.beginPath(); c.arc(0, 0, RO - 2, a0, a1); c.arc(0, 0, G.r + 9, a1, a0, true); c.closePath(); c.fill();
    }
    const disc = c.createRadialGradient(0, 0, 4, 0, 0, G.r + 9);
    disc.addColorStop(0, 'rgba(34,224,255,0.4)'); disc.addColorStop(0.5, 'rgba(20,40,90,0.5)'); disc.addColorStop(1, 'rgba(10,6,30,0.95)');
    c.fillStyle = disc; c.beginPath(); c.arc(0, 0, G.r + 9, 0, TAU); c.fill();
    c.strokeStyle = '#05020c'; c.lineWidth = 6; c.beginPath(); c.arc(0, 0, RO + 1, 0, TAU); c.stroke();
    for (const [r, col, a, lw, bl] of [[RO, K.amberBright, 0.95, 3, 12], [G.r + 9, K.magentaBright, 0.8, 2, 6], [G.r, K.amber, 0.45, 1.4, 0], [G.r - 18, K.tealBright, 0.7, 1.8, 8]]) {
      c.save(); if (bl) { c.shadowColor = col; c.shadowBlur = bl * scale * dpr; }
      c.strokeStyle = alpha(col, a); c.lineWidth = lw; c.beginPath(); c.arc(0, 0, r, 0, TAU); c.stroke();
      c.restore();
    }
    // spiral spokes between the dots: reads as a vortex, not a dartboard
    c.strokeStyle = alpha(K.tealBright, 0.3); c.lineWidth = 1.2; c.lineCap = 'round';
    for (let k = 0; k < 8; k++) {
      const a0 = (k + 0.5) * TAU / 8;
      c.beginPath(); c.moveTo(Math.cos(a0) * (G.r - 12), Math.sin(a0) * (G.r - 12));
      c.quadraticCurveTo(Math.cos(a0 + 0.35) * (G.r + 2), Math.sin(a0 + 0.35) * (G.r + 2), Math.cos(a0 + 0.55) * (G.r + 10), Math.sin(a0 + 0.55) * (G.r + 10));
      c.stroke();
    }
    c.restore();
  }

  // Drift Ramp: the left orbit lane drawn as a wide purple channel with flow chevrons up the lane
  // and a fading return leg down toward the left inlane. Floor art only; the walls are unchanged.
  function driftRamp(c) {
    const lane = () => { c.beginPath(); c.moveTo(80, 560); c.lineTo(80, 240); c.bezierCurveTo(80, 172, 98, 130, 136, 98); };
    c.save(); c.lineCap = 'round'; c.lineJoin = 'round';
    c.filter = 'blur(' + (8 * scale * dpr).toFixed(1) + 'px)';
    c.strokeStyle = alpha(K.purple, 0.5); c.lineWidth = 44; lane(); c.stroke();
    c.filter = 'none';
    c.strokeStyle = '#05020c'; c.lineWidth = 40; lane(); c.stroke();
    c.strokeStyle = K.purpleBright; c.lineWidth = 37; lane(); c.stroke();
    const g = c.createLinearGradient(64, 0, 96, 0);
    g.addColorStop(0, 'rgba(40,14,86,0.97)'); g.addColorStop(0.5, 'rgba(84,36,160,0.95)'); g.addColorStop(1, 'rgba(40,14,86,0.97)');
    c.strokeStyle = g; c.lineWidth = 31; lane(); c.stroke();
    c.strokeStyle = alpha(K.purpleBright, 0.22); c.lineWidth = 1; lane(); c.stroke();
    c.restore();
    // fade the return leg out below the inner wall
    c.save();
    const f = c.createLinearGradient(0, 470, 0, 575);
    f.addColorStop(0, 'rgba(10,6,24,0)'); f.addColorStop(1, 'rgba(10,6,24,0.75)');
    c.fillStyle = f; c.fillRect(60, 470, 40, 105);
    c.save();
    c.shadowColor = K.purple; c.shadowBlur = 8 * scale * dpr;
    for (let i = 0; i < 4; i++) chevron(c, 80, 376 - i * 36, -Math.PI / 2, 9, '#f1e4ff', 0.75 + i * 0.08, 3.4);
    chevron(c, 104, 150, -Math.PI * 0.68, 8, '#f1e4ff', 0.95, 3.2);
    c.restore();
    bigArrow(c, 82, 528, -Math.PI / 2, K.purpleBright, '#f1e4ff');
    c.restore();
  }

  // Big flat arrow with a dark keyline: the "shoot here" cue at a route's entrance
  function bigArrow(c, x, y, ang, col, hi) {
    c.save(); c.translate(x, y); c.rotate(ang);
    const shape = () => { c.beginPath(); c.moveTo(16, 0); c.lineTo(0, -13); c.lineTo(0, -6); c.lineTo(-16, -6); c.lineTo(-16, 6); c.lineTo(0, 6); c.lineTo(0, 13); c.closePath(); };
    c.lineJoin = 'round';
    c.shadowColor = col; c.shadowBlur = 10 * scale * dpr;
    shape(); c.fillStyle = col; c.fill();
    c.shadowColor = 'transparent';
    c.strokeStyle = '#05020c'; c.lineWidth = 2.4; c.stroke();
    c.strokeStyle = alpha(hi, 0.9); c.lineWidth = 1; shape(); c.stroke();
    c.restore();
  }

  // Deterministic dither tile: breaks up 8-bit gradient banding on the floor without a pattern.
  function makeNoise() {
    const n = 128, cv = document.createElement('canvas');
    cv.width = n; cv.height = n;
    const x = cv.getContext('2d'), img = x.createImageData(n, n);
    for (let i = 0; i < n * n; i++) {
      const r = noise(i, 3.17), lightPx = r > 0.5;
      img.data[i * 4] = img.data[i * 4 + 1] = img.data[i * 4 + 2] = lightPx ? 255 : 0;
      img.data[i * 4 + 3] = Math.round(Math.abs(r - 0.5) * 2 * 6);
    }
    x.putImageData(img, 0, 0);
    return cv;
  }

  function chevron(c, x, y, ang, size, color, a, w) {
    c.save();
    c.translate(x, y); c.rotate(ang);
    c.globalAlpha = a;
    c.strokeStyle = color; c.lineWidth = w || 2.4; c.lineCap = 'round'; c.lineJoin = 'round';
    c.beginPath(); c.moveTo(-size * 0.6, -size); c.lineTo(size * 0.6, 0); c.lineTo(-size * 0.6, size); c.stroke();
    c.restore();
  }

  // ---- static playfield (plan space), rendered once per resize ----
  // per-zone accent: STREET cyan, REACTOR magenta, CORE gold/red
  const ZONE_TUBE = [K.guide, K.neonM, K.gold];
  const ZONE_COL = [K.teal, K.magenta, K.amber];
  function buildStatic(world, zone) {
    zone = zone || 0;
    const zc = ZONE_COL[zone];
    const cv = document.createElement('canvas');
    cv.width = field.width; cv.height = field.height;
    const c = cv.getContext('2d');
    c.fillStyle = K.page; c.fillRect(0, 0, cv.width, cv.height);
    c.setTransform(scale * dpr, 0, 0, scale * dpr, 0, 0);

    // cabinet bezel: beveled frame
    roundRect(c, 3, 3, C.W - 6, C.H - 1, 20);
    const bz = c.createLinearGradient(0, 0, C.W, C.H);
    bz.addColorStop(0, '#24174a'); bz.addColorStop(0.5, K.bezel); bz.addColorStop(1, '#07040f');
    c.fillStyle = bz; c.fill();
    c.strokeStyle = alpha(K.purple, 0.45); c.lineWidth = 1.5; c.stroke();

    // playfield: deep indigo gradient, cyan and magenta light pools, printed circuit traces,
    // a centre diamond emblem, a dither film so nothing bands, inner shadow at the edges.
    const floor = world.arch.map((p) => [p[0], p[1]]).concat([[470, 800], [60, 800]]);
    const g = c.createLinearGradient(0, 30, 0, 800);
    g.addColorStop(0, K.fieldTop); g.addColorStop(0.55, '#120a2c'); g.addColorStop(1, K.fieldBot);
    pathPoly(c, floor, true); c.fillStyle = g; c.fill();
    c.save();
    pathPoly(c, floor, true); c.clip();
    const pool = c.createRadialGradient(240, 300, 10, 240, 300, 300);
    pool.addColorStop(0, alpha(zc, 0.045)); pool.addColorStop(0.5, alpha(zc, 0.02)); pool.addColorStop(1, alpha(zc, 0));
    c.fillStyle = pool; c.fillRect(40, 0, 440, 800);
    const warm = c.createRadialGradient(240, 640, 10, 240, 640, 260);
    warm.addColorStop(0, 'rgba(255,47,210,0.03)'); warm.addColorStop(1, 'rgba(255,47,210,0)');
    c.fillStyle = warm; c.fillRect(40, 300, 440, 500);
    circuit(c);
    ringBase(c);
    c.shadowColor = 'rgba(0,0,0,0.9)'; c.shadowBlur = 26 * scale * dpr;
    c.strokeStyle = 'rgba(0,0,0,0.55)'; c.lineWidth = 22;
    pathPoly(c, floor, true); c.stroke();
    c.shadowColor = 'transparent';
    if (!noiseTile) noiseTile = makeNoise();
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.fillStyle = c.createPattern(noiseTile, 'repeat'); c.fillRect(0, 0, cv.width, cv.height);
    c.restore();

    // out-of-play pockets (behind the run-off walls) and the plunger lane sit lower
    const W0 = world.wallPaths[0], W1 = world.wallPaths[1];
    c.fillStyle = 'rgba(4,7,12,0.55)';
    pathPoly(c, W0.filter((p) => p[1] >= 560).concat([[60, 800]]), true); c.fill();
    pathPoly(c, W1.filter((p) => p[1] >= 560).concat([[425, 800]]), true); c.fill();
    const lane = c.createLinearGradient(425, 0, 470, 0);
    lane.addColorStop(0, 'rgba(0,0,0,0.55)'); lane.addColorStop(0.5, 'rgba(40,20,70,0.25)'); lane.addColorStop(1, 'rgba(0,0,0,0.55)');
    c.fillStyle = lane; c.fillRect(425, 205, 45, 575);

    // inlane/apron floor glow strips (where the ball returns to the flippers)
    for (const [x0, x1, col] of [[119, 146, K.teal], [334, 361, K.magenta]]) {
      const s = c.createLinearGradient(0, 600, 0, 690);
      s.addColorStop(0, alpha(col, 0)); s.addColorStop(1, alpha(col, 0.16));
      c.fillStyle = s; c.fillRect(x0 + 2, 600, x1 - x0 - 4, 75);
    }

    // the "racing line": a glowing cyan streak through the table, the ideal ball path
    c.save();
    c.lineCap = 'round';
    const rl = () => { c.beginPath(); c.moveTo(120, 560); c.bezierCurveTo(150, 380, 330, 420, 360, 200); };
    c.strokeStyle = alpha(K.teal, 0.035); c.lineWidth = 22; rl(); c.stroke();
    c.strokeStyle = alpha(K.tealBright, 0.16); c.lineWidth = 1.4; rl(); c.stroke();
    c.restore();

    // sling bodies: dark glass blocks with a neon outline and an inner chevron (left amber,
    // right magenta)
    const sd = HT.sling * HK;
    world.slings.forEach((s, si) => {
      const col = si === 0 ? K.amber : K.magenta, colB = si === 0 ? K.amberBright : K.magentaBright;
      const side = si === 0 ? '#4a2c08' : '#4a0a40';
      c.save();
      castShadow(c, 6, 3, 5, 0.6);
      pathPoly(c, s.pts, true); c.fillStyle = '#07040f'; c.fill();
      c.restore();
      for (let k = 1, n = Math.ceil(sd / 0.7); k <= n; k++) {
        c.save(); c.translate(0, (-sd * k) / n);
        pathPoly(c, s.pts, true); c.fillStyle = mix('#0b0618', side, k / n); c.fill();
        c.restore();
      }
      c.save(); c.translate(0, -sd);
      pathPoly(c, s.pts, true);
      const sg = c.createLinearGradient(s.pts[0][0], s.pts[0][1], s.pts[2][0], s.pts[2][1]);
      sg.addColorStop(0, alpha(col, 0.3)); sg.addColorStop(1, 'rgba(10,6,24,0.9)');
      c.fillStyle = '#0d0820'; c.fill(); c.fillStyle = sg; c.fill();
      c.save(); c.shadowColor = col; c.shadowBlur = 10 * scale * dpr;
      c.strokeStyle = col; c.lineWidth = 2; c.lineJoin = 'round'; pathPoly(c, s.pts, true); c.stroke();
      c.restore();
      c.strokeStyle = colB; c.lineWidth = 0.8; pathPoly(c, s.pts, true); c.stroke();
      const cx = (s.pts[0][0] + s.pts[1][0] + s.pts[2][0]) / 3, cy = (s.pts[0][1] + s.pts[1][1] + s.pts[2][1]) / 3;
      chevron(c, cx, cy + 3, si === 0 ? 0.35 : Math.PI - 0.35, 4.5, colB, 0.9, 1.8);
      c.restore();
    });

    // rails: neon tubes on the exact smoothed polylines the physics collides with.
    // magenta = outer walls and right guide, cyan = left guide and orbit, purple = plunger lane.
    // the outer arch and walls carry the circuit zone's accent
    const zt = ZONE_TUBE[zone];
    const toneOf = [zt, zt, K.guide, K.neonM, K.neonP, K.neonP, K.neonP];
    driftRamp(c);
    floorSpill(c, world.arch, zt.glow, 16, 0.22);
    world.wallPaths.forEach((w, i) => floorSpill(c, w, toneOf[i].glow, 14, 0.18));
    tube(c, world.arch, 4.5, zt, HT.rail);
    world.wallPaths.forEach((w, i) => {
      const guide = i >= 2 && i <= 4;
      tube(c, w, guide ? 4.5 : 4, toneOf[i], guide ? HT.guide : HT.rail);
    });
    for (const s of world.segs) {
      if (s.layer !== 0) continue;
      if (s.kind === 'post') tube(c, [[s.ax, s.ay], [s.bx, s.by]], 5.5, K.steel, HT.post);
      if (s.kind === 'gate') tube(c, [[s.ax, s.ay], [s.bx, s.by]], 2.5, K.guide, HT.gate);
    }
    for (const ci of world.circles) if (ci.kind === 'post') stud(c, ci.x, ci.y, ci.r + 1, K.steel, HT.post);

    // saucer chute: a dashed guide groove
    c.save();
    c.strokeStyle = alpha(K.magentaBright, 0.55); c.lineWidth = 1.8; c.setLineDash([4, 4]); c.lineCap = 'round';
    c.beginPath(); c.moveTo(world.saucer.x + 14, world.saucer.y + 9); c.quadraticCurveTo(340, 128, C.chuteExit[0], C.chuteExit[1]); c.stroke();
    c.restore();

    // flow arrows: orbit (up the left channel), lanes (down into the chicane), plunger lane (up)
    c.save(); c.shadowColor = K.magenta; c.shadowBlur = 8 * scale * dpr;
    c.shadowColor = K.teal;
    for (const x of C.lanes) chevron(c, x, 178, Math.PI / 2, 4.2, K.tealBright, 0.8, 2.2);
    c.shadowColor = K.amber;
    for (let i = 0; i < 4; i++) chevron(c, 447.5, 620 - i * 34, -Math.PI / 2, 6, K.amberBright, 0.35 + i * 0.17, 2.6);
    chevron(c, 448, 228, -Math.PI * 0.82, 5, K.amberBright, 0.9, 2.4);
    c.restore();

    // labels: bright, heavy, haloed
    label(c, 'RACING LINE', 210, 122, { size: 9, color: K.textDim, spacing: 2 });
    label(c, 'DRIFT RAMP', 80, 452, { rot: -Math.PI / 2, size: 8.5, color: K.purpleBright, spacing: 2.4 });
    label(c, 'RAMP BANK', 130, 256, { size: 6.5, color: K.purpleBright, spacing: 1.2 });
    label(c, 'WORMHOLE', C.ring.x, C.ring.y + 17, { size: 8.5, weight: 800, color: '#ffffff', spacing: 2, glow: K.teal });
    label(c, 'CLIPPING POINTS', 128, 484, { size: 8.5, rot: 0.08 });
    label(c, 'APEX TARGETS', 326, 466, { size: 9, rot: -0.75 });
    label(c, 'CHICANE', 240, 342, { size: 9, color: K.purpleBright });
    label(c, 'INSIDE LINE', 134, 612, { size: 7, rot: -Math.PI / 2, spacing: 1, color: K.tealBright });
    label(c, 'INSIDE LINE', 346, 600, { size: 7, rot: Math.PI / 2, spacing: 1, color: K.magentaBright });
    label(c, 'LAUNCH', 447.5, 700, { size: 8, rot: -Math.PI / 2, spacing: 2.5, color: K.amber });
    label(c, 'DRAIN', 240, 792, { size: 7.5, color: alpha(K.textDim, 0.6), spacing: 3 });
    return cv;
  }

  // Screen-space cabinet around the tilted table: back wall above the far edge, inner side
  // walls along the receding edges, chrome lockdown rails. Cached with the static layer.
  function buildBack() {
    const cv = document.createElement('canvas');
    cv.width = canvas.width; cv.height = canvas.height;
    const c = cv.getContext('2d');
    c.setTransform(scale * dpr, 0, 0, scale * dpr, 0, 0);
    c.fillStyle = K.page; c.fillRect(0, 0, C.W, VIEW_H);
    const tl = project(0, 0), bl = project(0, C.H), tr = project(C.W, 0);
    // back wall (backbox): dark glass with a neon frame and the NEON DRIFT sign
    const bw = c.createLinearGradient(0, C.HUD_H, 0, T_TOP);
    bw.addColorStop(0, '#0a0518'); bw.addColorStop(1, '#1a0f38');
    c.fillStyle = bw; c.fillRect(0, C.HUD_H, C.W, T_TOP - C.HUD_H + 1);
    const top = C.HUD_H + 6, bot = T_TOP - 8;
    c.save();
    c.shadowColor = K.purple; c.shadowBlur = 10 * scale * dpr;
    roundRect(c, 14, top, C.W - 28, bot - top, 14); c.strokeStyle = alpha(K.purple, 0.7); c.lineWidth = 2; c.stroke();
    c.restore();
    c.save(); roundRect(c, 14, top, C.W - 28, bot - top, 14); c.clip();
    c.globalAlpha = 0.35; c.translate(0, top - 60); circuit(c);
    c.restore();
    // compact sign row; the status strip (missions, locks, jackpot, drift meter) is drawn live
    neonWord(c, 'NEON', CX - 52, top + 13, 22, K.teal, K.tealBright);
    neonWord(c, 'DRIFT', CX + 52, top + 13, 22, K.magenta, K.magentaBright);
    c.save();
    c.shadowColor = K.amber; c.shadowBlur = 10 * scale * dpr;
    c.strokeStyle = K.amberBright; c.lineWidth = 2; c.lineJoin = 'round'; c.lineCap = 'round';
    c.beginPath(); c.moveTo(CX - 6, top + 5); c.lineTo(CX + 3, top + 12); c.lineTo(CX - 3, top + 14); c.lineTo(CX + 6, top + 22); c.stroke();
    c.beginPath(); c.moveTo(40, top + 14); c.lineTo(100, top + 11); c.lineTo(94, top + 15); c.lineTo(136, top + 12); c.stroke();
    c.beginPath(); c.moveTo(440, top + 12); c.lineTo(380, top + 15); c.lineTo(386, top + 11); c.lineTo(344, top + 14); c.stroke();
    c.restore();
    // inner side walls: faces of the cabinet sides seen past the receding table edges
    const lw = c.createLinearGradient(0, 0, tl[0], 0);
    lw.addColorStop(0, '#07040f'); lw.addColorStop(1, '#1a1036');
    pathPoly(c, [[0, T_TOP], tl, bl, [0, T_BOT]], true); c.fillStyle = lw; c.fill();
    const rw = c.createLinearGradient(C.W, 0, tr[0], 0);
    rw.addColorStop(0, '#0a0616'); rw.addColorStop(1, '#2a1a50');
    pathPoly(c, [[C.W, T_TOP], tr, project(C.W, C.H), [C.W, T_BOT]], true); c.fillStyle = rw; c.fill();
    // the far edge of the table meets the back wall in a shadow line
    const sh = c.createLinearGradient(0, T_TOP - 10, 0, T_TOP);
    sh.addColorStop(0, 'rgba(0,0,0,0)'); sh.addColorStop(1, 'rgba(0,0,0,0.55)');
    c.fillStyle = sh; c.fillRect(0, T_TOP - 10, C.W, 10);
    // neon strips along the cabinet sides: cyan left, magenta right
    for (const [x, col] of [[3, K.teal], [C.W - 3, K.magenta]]) {
      c.save(); c.shadowColor = col; c.shadowBlur = 10 * scale * dpr;
      c.strokeStyle = col; c.lineWidth = 2.2; c.beginPath(); c.moveTo(x, C.HUD_H + 4); c.lineTo(x, T_BOT); c.stroke();
      c.restore();
    }
    return cv;
  }

  // HUD and status-strip frames (blurred neon plates) are cached per lighting state; only the
  // text, pips, lamps and meter fill are drawn each frame.
  const chromeCache = new Map();
  function drawChrome(c, st) {
    const od = st.overdriveT > 0, mb = st.multiball, m = st.mult > 1;
    const zone = Game.zone();
    const key = (od ? 'o' : '-') + (mb ? 'm' : '-') + (m ? 'x' : '-') + zone + canvas.width;
    let cv = chromeCache.get(key);
    if (!cv) {
      cv = document.createElement('canvas');
      cv.width = canvas.width; cv.height = Math.ceil(T_TOP * scale * dpr);
      const x = cv.getContext('2d');
      x.setTransform(scale * dpr, 0, 0, scale * dpr, 0, 0);
      const g = x.createLinearGradient(0, 0, 0, C.HUD_H);
      g.addColorStop(0, '#120a28'); g.addColorStop(1, K.page);
      x.fillStyle = g; x.fillRect(0, 0, C.W, C.HUD_H);
      plate(x, 12, 8, 166, 62, 10, alpha(K.teal, 0.85));
      plate(x, 314, 8, 154, 62, 10, alpha(K.magenta, 0.85));
      x.save();
      x.shadowColor = ZONE_COL[zone]; x.shadowBlur = 12 * scale * dpr;
      roundRect(x, 14, C.HUD_H + 6, C.W - 28, T_TOP - 14 - C.HUD_H, 14);
      x.strokeStyle = alpha(ZONE_COL[zone], 0.85); x.lineWidth = 2; x.stroke();
      x.restore();
      x.save();
      roundRect(x, 200, 22, 80, 30, 15); x.fillStyle = 'rgba(10,6,24,0.9)'; x.fill();
      x.shadowColor = K.amber; x.shadowBlur = (m ? 12 : 4) * scale * dpr;
      x.strokeStyle = m ? K.amber : alpha(K.amber, 0.45); x.lineWidth = 1.6; x.stroke();
      x.restore();
      const y0 = SY0, h = SH, my = T_TOP - 14;
      plate(x, 20, y0, 214, h, 9, alpha(od ? '#ffffff' : K.amber, 0.85));
      plate(x, 242, y0, 104, h, 9, alpha(K.magenta, 0.85));
      plate(x, 354, y0, 106, h, 9, alpha(mb ? '#ffffff' : K.teal, 0.85));
      roundRect(x, 86, my - 2, 366, 10, 5); x.fillStyle = 'rgba(8,4,20,0.9)'; x.fill();
      x.strokeStyle = alpha(K.purple, 0.8); x.lineWidth = 1; x.stroke();
      chromeCache.set(key, cv);
    }
    c.save(); c.setTransform(1, 0, 0, 1, 0, 0);
    // the HUD band is opaque; the backbox part is drawn over the static back layer
    c.drawImage(cv, 0, 0);
    c.restore();
  }

  // Backbox status strip. Systems are colour-coded: missions amber, locks magenta, jackpot
  // cyan, multiball white; the Drift Meter runs cyan to magenta.
  const SY0 = C.HUD_H + 46, SH = 58;   // status strip: just under the sign, above the meter
  const OBJECTIVE = { lane: 'NEXT: light the 4 Racing Line lanes', drop: 'NEXT: knock down the Clipping Points',
    saucer: 'NEXT: shoot the Drift Gate twice', combo: 'NEXT: chain 5 different shots', jackpot: 'NEXT: collect a multiball jackpot' };
  // Circuit Strip: STREET -> REACTOR -> CORE, then the boss badge. A thin row between the
  // sign and the status plates; completed zones are ticked, the current one pulses.
  const RED = '#ff3b4e', REDB = '#ffb3bb';
  function drawCircuit(c, st, t) {
    const y = C.HUD_H + 37, z = Game.zone(), b = st.boss, cleared = !!(b && b.down);
    const xs = [40, 150, 262], ends = [98, 218, 304], nx = [142, 254, 358];
    C.circuit.zones.forEach((name, i) => {
      const done = i < z || cleared, cur = i === z && !cleared, col = ZONE_COL[i];
      const p = 0.5 + 0.5 * Math.sin(t * 5);
      c.save();
      if (done || cur) glow(c, col, cur ? 0.6 + 0.8 * p : 0.7);
      c.beginPath(); c.arc(xs[i], y, cur ? 5.5 + p : 5.5, 0, TAU);
      c.fillStyle = done ? col : cur ? alpha(col, 0.35 + 0.3 * p) : 'rgba(255,255,255,0.06)'; c.fill();
      c.restore();
      c.strokeStyle = alpha(col, done || cur ? 0.95 : 0.4); c.lineWidth = 1.2;
      c.beginPath(); c.arc(xs[i], y, 5.5, 0, TAU); c.stroke();
      if (done) {
        c.strokeStyle = '#0a0618'; c.lineWidth = 1.8; c.lineCap = 'round';
        c.beginPath(); c.moveTo(xs[i] - 2.6, y + 0.2); c.lineTo(xs[i] - 0.6, y + 2.2); c.lineTo(xs[i] + 2.8, y - 2.2); c.stroke();
      }
      label(c, name, xs[i] + 10, y + 0.5, { align: 'left', size: 8, weight: 800, color: done || cur ? col : alpha(col, 0.45), spacing: 1.5 });
      c.strokeStyle = alpha(col, done ? 0.8 : 0.22); c.lineWidth = 1.2;
      c.setLineDash(done ? [] : [3, 3]); c.beginPath(); c.moveTo(ends[i], y); c.lineTo(nx[i], y); c.stroke(); c.setLineDash([]);
    });
    // boss badge
    const active = b && b.active, bx = 404;
    c.save();
    roundRect(c, bx - 44, y - 8, 88, 16, 8); c.fillStyle = 'rgba(10,6,24,0.92)'; c.fill();
    const bc = cleared ? K.amber : active ? (b.phase === 2 ? RED : K.amber) : K.purple;
    if (active || cleared) glow(c, bc, active && b.phase === 2 ? 0.8 + 0.6 * Math.sin(t * 9) : 0.9);
    c.strokeStyle = alpha(bc, active || cleared ? 0.95 : 0.5); c.lineWidth = 1.2; c.stroke();
    c.restore();
    if (active) {
      label(c, 'BOSS', bx - 22, y + 0.5, { size: 8, weight: 800, color: b.phase === 2 ? REDB : K.amberBright, spacing: 1.5 });
      for (let i = 0; i < C.boss.hp; i++) {
        c.fillStyle = i < b.hp ? (b.phase === 2 ? RED : K.amber) : 'rgba(255,255,255,0.1)';
        roundRect(c, bx + 2 + i * 12, y - 3.5, 10, 7, 2); c.fill();
      }
    } else label(c, cleared ? 'BREACHED' : 'CORE LOCKED', bx, y + 0.5, { size: 7.5, weight: 800, color: cleared ? K.amberBright : alpha(K.purpleBright, 0.75), spacing: 1.2 });
  }

  // Boss HP bar across the far end of the table while the Core is up (or just breached)
  function drawBossBar(c, st, t) {
    const b = st.boss;
    if (!b || !(b.active || b.down) || st.mode === 'over' || st.mode === 'attract') return;
    const y = T_TOP + 6, x0 = 128, w = 224, p2 = b.phase === 2 && b.active;
    c.save();
    roundRect(c, x0, y, w, 22, 11); c.fillStyle = 'rgba(8,3,16,0.88)'; c.fill();
    glow(c, b.down ? K.amber : p2 ? RED : K.amber, p2 ? 0.9 + 0.6 * Math.sin(t * 9) + (b.flash || 0) : 0.8 + (b.flash || 0));
    c.strokeStyle = b.down ? K.amberBright : p2 ? RED : K.amber; c.lineWidth = 1.6; c.stroke();
    c.restore();
    label(c, 'BOSS CORE', x0 + 14, y + 11.5, { align: 'left', size: 8.5, weight: 800, color: p2 ? REDB : K.amberBright, spacing: 1.5 });
    if (b.down) {
      label(c, 'BREACHED', x0 + w - 14, y + 11.5, { align: 'right', size: 9, weight: 800, color: '#ffffff', spacing: 2, glow: K.amber });
      return;
    }
    for (let i = 0; i < C.boss.hp; i++) {
      const on = i < b.hp, x = x0 + 84 + i * 26;
      c.save(); if (on) glow(c, p2 ? RED : K.amber, 0.9);
      roundRect(c, x, y + 6, 22, 10, 3);
      c.fillStyle = on ? (b.flash > 0.3 ? '#ffffff' : p2 ? RED : K.amber) : 'rgba(255,255,255,0.08)'; c.fill();
      c.restore();
    }
    label(c, p2 ? 'PHASE 2' : 'PHASE 1', x0 + w - 12, y + 11.5, { align: 'right', size: 8, weight: 800, color: p2 ? '#ffffff' : K.amberBright, spacing: 1 });
  }

  function drawStatus(c, st, t) {
    drawCircuit(c, st, t);
    const y0 = SY0;
    // missions (amber)
    const M = C.missions, od = st.overdriveT > 0;
    if (od) {
      label(c, 'NEON OVERDRIVE', 127, y0 + 18, { size: 15, weight: 800, color: '#ffffff', spacing: 2, glow: K.magenta });
      const p2 = st.boss && st.boss.active && st.boss.phase === 2;
      label(c, Math.ceil(st.overdriveT) + 's  ·  ' + (p2 ? '3x' : '2x') + ' SCORING', 127, y0 + 37, { size: 10, weight: 800, color: K.amberBright, spacing: 1 });
      label(c, 'ALL SHOTS LIT  ·  3-BALL', 127, y0 + 52, { size: 8, color: K.text, spacing: 1.5 });
    } else {
      const m = M[Math.min(st.mission, M.length - 1)];
      label(c, 'MISSION ' + Math.min(st.mission + 1, M.length) + '/' + M.length, 30, y0 + 10, { align: 'left', size: 8, weight: 800, color: K.amber, spacing: 1.5 });
      label(c, '+' + Math.round(m.reward * st.level / 1000) + 'K', 224, y0 + 10, { align: 'right', size: 9, weight: 800, color: K.amberBright, spacing: 0.5 });
      label(c, m.name, 30, y0 + 26, { align: 'left', size: 16, weight: 800, color: K.amberBright, spacing: 1.2 });
      label(c, OBJECTIVE[m.id] || m.hint, 30, y0 + 41, { align: 'left', size: 7.5, weight: 700, color: K.text, spacing: 0.3 });
      // progress pips for the current mission, ladder ticks for the five missions
      for (let i = 0; i < m.goal; i++) {
        const on = i < st.missionProg, x = 30 + i * 20;
        c.save(); if (on) glow(c, K.amber, 0.9);
        roundRect(c, x, y0 + 48, 16, 9, 4.5); c.fillStyle = on ? K.amber : 'rgba(255,177,59,0.18)'; c.fill();
        c.restore();
        c.strokeStyle = alpha(K.amber, 0.6); c.lineWidth = 0.8; roundRect(c, x, y0 + 48, 16, 9, 4.5); c.stroke();
      }
      for (let i = 0; i < M.length; i++) {
        const x = 168 + i * 13, done = i < st.mission;
        c.beginPath(); c.arc(x, y0 + 52.5, 5, 0, TAU);
        c.fillStyle = done ? K.amberBright : i === st.mission ? alpha(K.amber, 0.55) : 'rgba(255,255,255,0.08)'; c.fill();
        c.strokeStyle = alpha(K.amber, 0.75); c.lineWidth = 1; c.stroke();
      }
    }
    // locks (magenta)
    const lockReady = st.world.saucer.lit && !st.multiball;
    label(c, st.multiball ? 'LOCKED ' + C.lock.needed + '/' + C.lock.needed : lockReady ? 'MB READY' : 'LOCK ' + st.locks + '/' + C.lock.needed, 294, y0 + 13, { size: 11, weight: 800, color: K.magentaBright, spacing: 1 });
    for (let i = 0; i < C.lock.needed; i++) {
      const held = i < st.locks || lockReady || st.multiball, lit = !held && st.lockLit && Math.sin(t * 8) > -0.2;
      const x = 294 + (i - (C.lock.needed - 1) / 2) * 40, y = y0 + 40, r = 11;
      c.save(); if (held || lit) glow(c, K.magenta, 1.1);
      c.beginPath(); c.arc(x, y, r, 0, TAU);
      c.fillStyle = held ? K.magenta : lit ? alpha(K.magenta, 0.45) : 'rgba(255,47,210,0.08)'; c.fill();
      c.restore();
      c.strokeStyle = alpha(K.magentaBright, 0.9); c.lineWidth = 1.5; c.beginPath(); c.arc(x, y, r, 0, TAU); c.stroke();
      if (held) { c.fillStyle = '#ffffff'; c.beginPath(); c.arc(x - 3, y - 3, 3.4, 0, TAU); c.fill(); }   // held-ball glint
    }
    // jackpot (cyan) + multiball (white)
    label(c, 'JACKPOT', 407, y0 + 11, { size: 8, weight: 800, color: K.tealBright, spacing: 2 });
    const jv = Math.round(st.jackpotValue * Math.max(1, st.mult) / 1000);
    const hot = st.jackpotLit && st.multiball;
    label(c, jv + 'K', 407, y0 + 31, { size: 18, weight: 800, color: hot ? '#ffffff' : K.tealBright, spacing: 0.5, glow: hot ? K.teal : null });
    const mbText = st.multiball ? (st.jackpotLit ? 'JACKPOT READY' : 'MULTIBALL') : 'MULTIBALL';
    c.globalAlpha = st.multiball ? (st.jackpotLit ? 0.7 + 0.3 * Math.sin(t * 8) : 1) : 0.4;
    label(c, mbText, 407, y0 + 51, { size: 8.5, weight: 800, color: '#ffffff', spacing: 1.2 });
    c.globalAlpha = 1;
    // drift meter
    const my = T_TOP - 14, mx0 = 86, mx1 = 452, full = st.driftT > 0;
    label(c, 'DRIFT', 30, my + 3, { align: 'left', size: 8.5, weight: 800, color: full ? '#ffffff' : K.tealBright, spacing: 2 });
    const fw = (mx1 - mx0 - 4) * Math.max(0, Math.min(1, st.drift));
    if (fw > 1) {
      const g = c.createLinearGradient(mx0, 0, mx1, 0);
      g.addColorStop(0, K.teal); g.addColorStop(1, K.magenta);
      c.save(); glow(c, full ? K.magenta : K.teal, full ? 1.2 : 0.6);
      roundRect(c, mx0 + 2, my, fw, 6, 3); c.fillStyle = g; c.fill();
      c.restore();
    }
    for (let i = 1; i < 10; i++) { const x = mx0 + ((mx1 - mx0) * i) / 10; c.fillStyle = 'rgba(6,3,14,0.6)'; c.fillRect(x, my - 1, 1, 8); }
    if (full) label(c, 'DRIFT MAX  2x', (mx0 + mx1) / 2, my + 3, { size: 8, weight: 800, color: '#ffffff', spacing: 2 });
  }

  // chrome lockdown rails along the receding table edges, drawn over the warped table
  function drawSideRails(c) {
    const tl = project(1, 0), bl = project(1, C.H), tr = project(C.W - 1, 0), br = project(C.W - 1, C.H);
    c.save(); c.lineCap = 'round';
    for (const [a, b] of [[tl, bl], [tr, br]]) {
      c.strokeStyle = '#0b1018'; c.lineWidth = 6; c.beginPath(); c.moveTo(a[0], a[1]); c.lineTo(b[0], b[1]); c.stroke();
      c.strokeStyle = '#5c728a'; c.lineWidth = 3.4; c.stroke();
      c.strokeStyle = 'rgba(225,238,250,0.75)'; c.lineWidth = 1; c.beginPath(); c.moveTo(a[0] - 0.6, a[1]); c.lineTo(b[0] - 0.6, b[1]); c.stroke();
    }
    c.strokeStyle = '#0b1018'; c.lineWidth = 5; c.beginPath(); c.moveTo(tl[0], tl[1]); c.lineTo(tr[0], tr[1]); c.stroke();
    c.strokeStyle = '#4b5f75'; c.lineWidth = 2.6; c.stroke();
    c.restore();
  }

  // Region sprite cache for parts whose look only changes with their state (targets, bumpers,
  // flippers): redrawn when the state key changes, otherwise a single blit.
  const regionCache = new Map();
  function cachedRegion(c, name, key, x0, y0, x1, y1, paint) {
    const S = scale * dpr;
    let r = regionCache.get(name);
    if (!r || r.S !== S) {
      const cv = document.createElement('canvas');
      cv.width = Math.ceil((x1 - x0) * S); cv.height = Math.ceil((y1 - y0) * S);
      r = { cv, ctx: cv.getContext('2d'), key: null, S };
      regionCache.set(name, r);
    }
    if (r.key !== key) {
      r.ctx.setTransform(1, 0, 0, 1, 0, 0); r.ctx.clearRect(0, 0, r.cv.width, r.cv.height);
      r.ctx.setTransform(S, 0, 0, S, -x0 * S, -y0 * S);
      paint(r.ctx);
      r.key = key;
    }
    c.save(); c.setTransform(1, 0, 0, 1, 0, 0); c.drawImage(r.cv, Math.round(x0 * S), Math.round(y0 * S)); c.restore();
  }
  const q = (v) => Math.round(v * 10);

  // ---- dynamic pieces ----
  function glow(c, color, strength) { c.shadowColor = color; c.shadowBlur = 12 * strength * dpr; c.shadowOffsetX = 0; c.shadowOffsetY = 0; }

  // neon triangle emblem used on the bumper caps
  function triSymbol(c, x, y, r, col, bright) {
    c.save();
    c.lineJoin = 'round';
    c.shadowColor = col; c.shadowBlur = 8 * scale * dpr;
    c.strokeStyle = bright; c.lineWidth = 1.8;
    const tri = (k) => { c.beginPath(); c.moveTo(x - r * k, y - r * 0.6 * k); c.lineTo(x + r * k, y - r * 0.6 * k); c.lineTo(x, y + r * 0.95 * k); c.closePath(); };
    tri(1); c.stroke();
    c.lineWidth = 1.2; tri(0.5); c.stroke();
    c.beginPath(); c.moveTo(x, y - r * 0.6); c.lineTo(x, y + r * 0.95 * 0.5); c.stroke();
    c.restore();
  }

  function drawBumpers(c, st, t) {
    for (const b of st.world.bumpers) {
      const jack = false;   // the jackpot lives at the Drift Gate saucer now
      const f = b.flash;
      const acc = jack ? K.amber : f > 0 ? K.magenta : K.teal, accB = jack ? K.amberBright : f > 0 ? K.magentaBright : K.tealBright;
      const pulse = jack ? 0.6 + 0.4 * Math.sin(t * 6) : f;
      const d = HT.bumper * HK, ty = b.y - d;
      // neon light pool on the floor
      const ug = c.createRadialGradient(b.x, b.y + 4, b.r * 0.6, b.x, b.y + 4, b.r * 2.2);
      ug.addColorStop(0, alpha(acc, 0.3 + 0.3 * pulse)); ug.addColorStop(1, alpha(acc, 0));
      c.fillStyle = ug; c.beginPath(); c.arc(b.x, b.y + 4, b.r * 2.2, 0, TAU); c.fill();
      // cylinder body: dark glass, chrome-edged, with a cast shadow
      c.save();
      castShadow(c, 9, 4, 8, 0.7);
      c.beginPath(); c.arc(b.x, b.y, b.r, 0, Math.PI); c.lineTo(b.x - b.r, ty); c.arc(b.x, ty, b.r, Math.PI, TAU); c.closePath();
      const body = c.createLinearGradient(b.x - b.r, 0, b.x + b.r, 0);
      body.addColorStop(0, '#2a2350'); body.addColorStop(0.3, '#4a4380'); body.addColorStop(0.75, '#1a1438'); body.addColorStop(1, '#0a0618');
      c.fillStyle = body; c.fill();
      c.restore();
      // neon band wrapping the front of the cylinder
      c.save();
      glow(c, acc, 0.8 + pulse);
      c.strokeStyle = accB; c.lineWidth = 2.4;
      c.beginPath(); c.arc(b.x, b.y - d * 0.4, b.r - 0.6, 0.05, Math.PI - 0.05); c.stroke();
      c.restore();
      // top disc: chrome rim and a glowing neon ring
      const sk = c.createLinearGradient(b.x, ty - b.r, b.x, ty + b.r);
      sk.addColorStop(0, '#c9c6e8'); sk.addColorStop(0.5, '#5a5488'); sk.addColorStop(1, '#221c44');
      c.fillStyle = sk; c.beginPath(); c.arc(b.x, ty, b.r, 0, TAU); c.fill();
      c.fillStyle = '#0c0820'; c.beginPath(); c.arc(b.x, ty, b.r - 2.5, 0, TAU); c.fill();
      c.save();
      glow(c, acc, 1 + pulse);
      c.strokeStyle = acc; c.lineWidth = 3.2;
      c.beginPath(); c.arc(b.x, ty, b.r - 5, 0, TAU); c.stroke();
      c.restore();
      c.strokeStyle = alpha('#ffffff', 0.75); c.lineWidth = 1;
      c.beginPath(); c.arc(b.x, ty, b.r - 5, 0, TAU); c.stroke();
      // cap: dark glass dome with the emblem
      const cr = b.r - 9 + f * 1.5;
      const cap = c.createRadialGradient(b.x - cr * 0.35, ty - cr * 0.45, cr * 0.1, b.x, ty, cr);
      cap.addColorStop(0, alpha(acc, 0.55)); cap.addColorStop(0.7, '#1a1238'); cap.addColorStop(1, '#0a0618');
      c.fillStyle = cap; c.beginPath(); c.arc(b.x, ty, cr, 0, TAU); c.fill();
      if (jack) label(c, 'JACKPOT', b.x, ty + 1, { size: 7.5, color: K.amberBright, spacing: 1 });
      else triSymbol(c, b.x, ty + 0.5, cr * 0.62, acc, accB);
      c.fillStyle = 'rgba(255,255,255,0.2)';
      c.beginPath(); c.ellipse(b.x - cr * 0.3, ty - cr * 0.55, cr * 0.42, cr * 0.16, -0.5, 0, TAU); c.fill();
    }
  }

  function drawSlings(c, st) {
    for (const s of st.world.slings) {
      const p = s.pts, f = s.flash;
      c.save();
      if (f > 0) glow(c, K.amberBright, f);
      tube(c, [p[0], p[2]], 4.5, f > 0 ? K.steel : s === st.world.slings[0] ? K.gold : K.neonM, HT.sling);
      c.restore();
    }
  }

  // 3D block target of height hz: cast shadow, extruded side wall, gradient top, specular top
  // edge, coloured strike face.
  function drawBlock(c, ref, half, h, body, face, edgeHi, hz, glowCol) {
    const d = hz * HK, n = Math.ceil(d / 0.7);
    const at = (o) => { c.translate(ref.x, ref.y - o); c.rotate(ref.ang); };
    c.save(); at(0);
    castShadow(c, 5, 2.5, 5, 0.7);
    roundRect(c, -half, -h / 2, half * 2, h, 3); c.fillStyle = '#0d141d'; c.fill();
    c.restore();
    for (let k = 1; k <= n; k++) {
      c.save(); at((d * k) / n);
      roundRect(c, -half, -h / 2, half * 2, h, 3); c.fillStyle = mix('#0f1722', body[1], 0.35 + 0.4 * (k / n)); c.fill();
      c.restore();
    }
    c.save(); at(d);
    roundRect(c, -half, -h / 2, half * 2, h, 3);
    const g = c.createLinearGradient(0, -h / 2, 0, h / 2);
    g.addColorStop(0, body[0]); g.addColorStop(1, body[1]);
    c.fillStyle = g; c.fill();
    c.strokeStyle = 'rgba(0,0,0,0.55)'; c.lineWidth = 1; c.stroke();
    if (glowCol) {
      c.save(); c.shadowColor = glowCol; c.shadowBlur = 9 * scale * dpr;
      c.strokeStyle = glowCol; c.lineWidth = 1.6; roundRect(c, -half + 0.8, -h / 2 + 0.8, half * 2 - 1.6, h - 1.6, 2.5); c.stroke();
      c.restore();
      // emblem: a small chevron on the face
      c.strokeStyle = edgeHi; c.lineWidth = 1.4; c.lineJoin = 'round';
      c.beginPath(); c.moveTo(-3.5, -1.8); c.lineTo(0, 1.8); c.lineTo(3.5, -1.8); c.stroke();
    }
    c.strokeStyle = edgeHi; c.lineWidth = 1.4;
    c.beginPath(); c.moveTo(-half + 3, -h / 2 + 1.2); c.lineTo(half - 3, -h / 2 + 1.2); c.stroke();
    if (face) {
      c.strokeStyle = face; c.lineWidth = 3; c.lineCap = 'round';
      c.beginPath(); c.moveTo(-half + 3, h / 2 - 1.6); c.lineTo(half - 3, h / 2 - 1.6); c.stroke();
    }
    c.restore();
  }

  // The active mission's targets pulse amber on the table ("shoot here").
  function missionId(st) {
    if (st.mode !== 'play' || st.overdriveT > 0) return '';
    const m = C.missions[st.mission];
    return m ? m.id : '';
  }
  function missionPulse(t) { return 0.5 + 0.5 * Math.sin(t * 6); }
  function shootRing(c, x, y, r, t) {
    const p = missionPulse(t);
    c.save();
    c.shadowColor = K.amber; c.shadowBlur = (8 + 10 * p) * scale * dpr;
    c.strokeStyle = alpha(K.amberBright, 0.45 + 0.5 * p); c.lineWidth = 2;
    c.beginPath(); c.arc(x, y, r + 2 * p, 0, TAU); c.stroke();
    c.restore();
  }

  // drop targets carry their own neon colours (blue, pink, green, amber); standups are purple
  const DROP_COL = [['blue', 'blueBright'], ['pink', 'magentaBright'], ['green', 'greenBright'], ['amber', 'amberBright']];
  const LANE_COL = [['green', 'greenBright'], ['teal', 'tealBright'], ['magenta', 'magentaBright'], ['amber', 'amberBright']];
  function drawTargets(c, st, t) {
    st.world.drops.forEach((d) => {
      const col = K[DROP_COL[d.idx % 4][0]], colB = K[DROP_COL[d.idx % 4][1]];
      if (d.down) {
        // dropped: a dark slot in the floor, outlined in its colour
        c.save(); c.translate(d.x, d.y); c.rotate(d.ang);
        roundRect(c, -C.dropHalf, -3, C.dropHalf * 2, 6, 3);
        c.fillStyle = 'rgba(0,0,0,0.6)'; c.fill();
        c.strokeStyle = alpha(col, 0.55); c.lineWidth = 1; c.stroke();
        c.restore();
      } else {
        c.save();
        if (d.flash > 0) glow(c, '#ffffff', d.flash);
        drawBlock(c, d, C.dropHalf, 12, d.flash > 0 ? ['#ffffff', colB] : [mix(col, '#0a0618', 0.35), mix(col, '#0a0618', 0.75)], colB, 'rgba(255,255,255,0.85)', HT.drop, col);
        c.restore();
        if (missionId(st) === 'drop') {
          const p = missionPulse(t);
          c.save(); c.translate(d.x, d.y - HT.drop * HK); c.rotate(d.ang);
          c.shadowColor = K.amber; c.shadowBlur = (8 + 10 * p) * scale * dpr;
          c.strokeStyle = alpha(K.amberBright, 0.45 + 0.5 * p); c.lineWidth = 2;
          roundRect(c, -C.dropHalf - 4, -10, C.dropHalf * 2 + 8, 20, 6); c.stroke();
          c.restore();
        }
      }
      label(c, String(d.idx + 1), d.x + Math.sin(d.ang) * 16, d.y - Math.cos(d.ang) * 16 - (d.down ? 0 : HT.drop * HK), { size: 8, color: d.down ? colB : K.textDim, spacing: 0 });
    });
    st.world.standups.forEach((s) => {
      c.save();
      const on = s.lit || s.flash > 0;
      if (on) glow(c, K.amberBright, s.lit ? 0.7 : s.flash);
      drawBlock(c, s, C.standupHalf, 11, on ? ['#ffe2a8', '#c77d1e'] : [mix(K.purple, '#0a0618', 0.35), mix(K.purple, '#0a0618', 0.75)], on ? '#fff1d6' : K.purpleBright, 'rgba(255,255,255,0.8)', HT.standup, on ? K.amber : K.purple);
      c.restore();
      if (st.boss && st.boss.active) {
        // weak points: the Apex standups are the Core's damage path
        const p = missionPulse(t);
        c.save(); c.translate(s.x, s.y - HT.standup * HK); c.rotate(s.ang || 0);
        c.shadowColor = RED; c.shadowBlur = (8 + 12 * p) * scale * dpr;
        roundRect(c, -C.standupHalf - 5, -10, C.standupHalf * 2 + 10, 20, 6);
        c.fillStyle = alpha(RED, 0.12 + 0.12 * p); c.fill();
        c.strokeStyle = alpha(RED, 0.65 + 0.35 * p); c.lineWidth = 2.6; c.stroke();
        c.restore();
      }
    });
    // Ramp Bank: small purple standups, magenta-hot when lit
    st.world.bank.forEach((b) => {
      const on = b.lit || b.flash > 0;
      c.save();
      if (on) glow(c, K.magentaBright, b.lit ? 0.8 : b.flash);
      drawBlock(c, b, C.bankHalf, 9, on ? ['#ffd8f6', K.magenta] : [mix(K.purple, '#0a0618', 0.3), mix(K.purple, '#0a0618', 0.72)], on ? '#fff0fb' : K.purpleBright, 'rgba(255,255,255,0.85)', HT.drop, on ? K.magenta : K.purple);
      c.restore();
    });
    for (const l of st.world.lanes) {
      const skill = st.skillActive && st.skillLane === l.idx && st.mode === 'play';
      // recessed rollover insert: dark well + lens
      c.save();
      c.fillStyle = 'rgba(0,0,0,0.55)'; c.beginPath(); c.arc(l.x, l.y, 8, 0, TAU); c.fill();
      const lc = K[LANE_COL[l.idx % 4][0]], lcB = K[LANE_COL[l.idx % 4][1]];
      if (l.lit || l.flash > 0) glow(c, lc, 1.1);
      const lg = c.createRadialGradient(l.x - 2, l.y - 2, 0.5, l.x, l.y, 6.5);
      if (l.lit) { lg.addColorStop(0, '#ffffff'); lg.addColorStop(0.45, lcB); lg.addColorStop(1, lc); }
      else { lg.addColorStop(0, mix(lc, '#0a0618', 0.45)); lg.addColorStop(1, '#0d0820'); }
      c.fillStyle = lg; c.beginPath(); c.arc(l.x, l.y, 6.5, 0, TAU); c.fill();
      c.restore();
      c.strokeStyle = l.lit ? lcB : alpha(lc, 0.75); c.lineWidth = 1.5;
      c.beginPath(); c.arc(l.x, l.y, 7.5, 0, TAU); c.stroke();
      if (!l.lit && missionId(st) === 'lane') shootRing(c, l.x, l.y, 10.5, t);
      if (skill) {
        c.save(); glow(c, K.amberBright, 1);
        c.strokeStyle = K.amberBright; c.globalAlpha = 0.6 + 0.4 * Math.sin(t * 10); c.lineWidth = 2.2;
        c.beginPath(); c.arc(l.x, l.y, 11.5, 0, TAU); c.stroke(); c.restore();
      }
    }
    if (st.skillActive && st.mode === 'play') label(c, 'SKILL SHOT', st.world.lanes[st.skillLane].x, 192, { size: 8, color: K.amberBright });
  }

  // The Boss Core is a hex shell round the saucer: a dim locked silhouette until Overdrive,
  // armoured with HP arcs while active (red pulse in phase 2), cracked and dark once breached.
  // A pure function of (state, t). Returns the saucer label override, if any.
  function hexPath(c, x, y, r, rot) {
    c.beginPath();
    for (let k = 0; k < 6; k++) { const a = rot + (k * TAU) / 6; c[k ? 'lineTo' : 'moveTo'](x + Math.cos(a) * r, y + Math.sin(a) * r); }
    c.closePath();
  }
  function drawCore(c, st, s, t) {
    const b = st.boss, R0 = s.r + 12;
    c.save(); c.lineJoin = 'round';
    if (!b) {
      c.setLineDash([5, 4]); c.strokeStyle = alpha(K.amber, 0.6); c.lineWidth = 1.8;
      hexPath(c, s.x, s.y, R0, Math.PI / 6); c.stroke(); c.setLineDash([]);
      c.restore(); return '';
    }
    if (b.down) {
      c.strokeStyle = alpha(K.amber, 0.35); c.lineWidth = 1.6;
      // shell broken into offset shards
      for (let k = 0; k < 6; k++) {
        const a0 = Math.PI / 6 + (k * TAU) / 6, a1 = a0 + TAU / 6, d = 3 + (k % 3) * 2, am = (a0 + a1) / 2;
        const ox = Math.cos(am) * d, oy = Math.sin(am) * d;
        c.beginPath(); c.moveTo(s.x + ox + Math.cos(a0) * R0, s.y + oy + Math.sin(a0) * R0);
        c.lineTo(s.x + ox + Math.cos(a1) * R0 * 0.94, s.y + oy + Math.sin(a1) * R0 * 0.94); c.stroke();
      }
      c.strokeStyle = alpha(K.amberBright, 0.45); c.lineWidth = 1;
      for (const [a, l] of [[0.4, 0.9], [2.2, 0.7], [3.9, 0.85], [5.3, 0.6]]) {
        c.beginPath(); c.moveTo(s.x + Math.cos(a) * 4, s.y + Math.sin(a) * 4);
        c.lineTo(s.x + Math.cos(a + 0.2) * R0 * l * 0.6, s.y + Math.sin(a + 0.2) * R0 * l * 0.6);
        c.lineTo(s.x + Math.cos(a - 0.1) * R0 * l, s.y + Math.sin(a - 0.1) * R0 * l); c.stroke();
      }
      c.restore(); return 'BREACHED';
    }
    const p2 = b.phase === 2, p = 0.5 + 0.5 * Math.sin(t * (p2 ? 9 : 5));
    const col = b.flash > 0.3 ? '#ffffff' : p2 ? RED : K.amber;
    c.shadowColor = col; c.shadowBlur = (10 + 14 * p + 16 * (b.flash || 0)) * scale * dpr;
    c.fillStyle = alpha(p2 ? RED : K.amber, 0.1 + 0.12 * p); hexPath(c, s.x, s.y, R0, Math.PI / 6); c.fill();
    c.strokeStyle = col; c.lineWidth = 2.6; c.stroke();
    c.lineWidth = 1; c.strokeStyle = alpha(p2 ? REDB : K.amberBright, 0.6); hexPath(c, s.x, s.y, R0 - 4, Math.PI / 6); c.stroke();
    // HP arcs: one per remaining hit
    c.lineCap = 'round'; c.lineWidth = 3.4;
    for (let i = 0; i < C.boss.hp; i++) {
      const a0 = -Math.PI / 2 + (i * TAU) / C.boss.hp + 0.22, a1 = a0 + TAU / C.boss.hp - 0.44;
      c.strokeStyle = i < b.hp ? col : 'rgba(255,255,255,0.12)';
      c.beginPath(); c.arc(s.x, s.y, R0 + 7, a0, a1); c.stroke();
    }
    c.restore();
    return p2 ? 'CORE · PHASE 2' : 'BOSS CORE';
  }

  function drawSaucer(c, st, t) {
    const s = st.world.saucer, lit = s.lit;
    const on = lit || s.flash > 0;
    // bevelled rim
    c.save();
    c.shadowColor = 'rgba(0,0,0,0.6)'; c.shadowBlur = 6 * dpr; c.shadowOffsetX = 2 * dpr; c.shadowOffsetY = 3 * dpr;
    const rim = c.createLinearGradient(s.x - s.r, s.y - s.r, s.x + s.r, s.y + s.r);
    rim.addColorStop(0, '#d6d2f2'); rim.addColorStop(0.5, '#4a4478'); rim.addColorStop(1, '#120c26');
    c.fillStyle = rim; c.beginPath(); c.arc(s.x, s.y, s.r + 3, 0, TAU); c.fill();
    c.restore();
    // deep hole: dark centre, inner shadow on the top-left
    const hole = c.createRadialGradient(s.x + 3, s.y + 4, 1, s.x, s.y, s.r);
    hole.addColorStop(0, '#030208'); hole.addColorStop(0.8, '#0c0820'); hole.addColorStop(1, '#251a48');
    c.fillStyle = hole; c.beginPath(); c.arc(s.x, s.y, s.r, 0, TAU); c.fill();
    const jack = st.multiball && st.jackpotLit;
    const col = jack ? K.teal : lit ? '#ffffff' : on ? K.amber : K.magenta;
    const pulse = 0.9 + 0.3 * Math.sin(t * 6);
    c.save();
    glow(c, col, jack || lit ? pulse * 1.3 : on ? 0.6 + s.flash : 0.7);
    c.strokeStyle = col; c.lineWidth = jack || lit ? 3.4 : 2.6;
    c.beginPath(); c.arc(s.x, s.y, s.r - 1, 0, TAU); c.stroke();
    if (jack || lit) { c.globalAlpha = 0.5 + 0.4 * Math.sin(t * 6); c.lineWidth = 1.6; c.beginPath(); c.arc(s.x, s.y, s.r + 7, 0, TAU); c.stroke(); }
    c.restore();
    if (missionId(st) === 'saucer' && !jack && !lit) { shootRing(c, s.x, s.y, s.r + 8, t); shootRing(c, s.x, s.y, s.r + 15, t + 0.5); }
    const boss = drawCore(c, st, s, t);
    label(c, boss || (jack ? 'JACKPOT' : lit ? 'MULTIBALL' : 'DRIFT GATE'), s.x + 4, s.y - 31, { size: jack || lit ? 10 : 9, weight: 800, color: jack ? K.tealBright : lit ? '#ffffff' : K.magentaBright });
  }

  // Elevated glass ramp: it rises from the mouth, peaks round the far turn and comes back down
  // to the exit. Drawn lifted by its height with a cast shadow on the floor, support posts,
  // raised glossy rails and running chevrons; glows while a ball rides it.
  // The ramp body only changes with lit/riding, so each variant is painted once and cached.
  const rampCache = new Map();
  function drawRamp(c, st, t) {
    const W = st.world, M = W.rampCenter;
    const up = (p, i) => [p[0], p[1] - rampH(M[i][2]) * HK];
    const mid = M.map(up);
    const riding = st.balls.some((b) => b.layer === 1);
    const key = (st.rampLit ? 'L' : 'd') + (riding ? 'R' : 'i') + field.width;
    let body = rampCache.get(key);
    if (!body) {
      // cache only the ramp's bounding box (plus glow/shadow margin) to keep the blit small
      const xs = W.railA.concat(W.railB).map((p) => p[0]), ys = W.railA.concat(W.railB).map((p) => p[1]);
      const S = scale * dpr, x0 = Math.min(...xs) - 30, y0 = Math.min(...ys) - 40;
      body = document.createElement('canvas');
      body.width = Math.ceil((Math.max(...xs) + 30 - x0) * S); body.height = Math.ceil((Math.max(...ys) + 30 - y0) * S);
      body.ox = Math.floor(x0 * S); body.oy = Math.floor(y0 * S);
      const bc = body.getContext('2d');
      bc.setTransform(S, 0, 0, S, -body.ox, -body.oy);
      paintRamp(bc, W, mid, st.rampLit, riding);
      rampCache.set(key, body);
    }
    c.save(); c.setTransform(1, 0, 0, 1, 0, 0); c.drawImage(body, body.ox, body.oy); c.restore();
    // chevrons along the deck pointing up the ramp (toward the exit), lit in sequence
    const top = C.ramp.mouthIndex;
    let k = 0;
    for (let i = M.length - 1; i > 0; i--) {
      if (M[i][2] > top || M[i][2] < 1.5 || i % 7) continue;
      const a = mid[i], b = mid[i - 1];
      const ang = Math.atan2(b[1] - a[1], b[0] - a[0]);
      const run = ((k - t * 8) % 7 + 7) % 7;
      chevron(c, a[0], a[1], ang, 8, st.rampLit || riding ? '#fff1d6' : '#ffe0fa', run < 1.2 ? 1 : 0.6, 3.2);
      k++;
    }
  }

  function paintRamp(c, W, mid, lit, riding) {
    const M = W.rampCenter;
    const up = (p, i) => [p[0], p[1] - rampH(M[i][2]) * HK];
    const A = W.railA.map(up), B = W.railB.map(up);
    const tone = lit ? K.amber : K.purple;
    // floor shadow: the band dropped to the floor, pushed down-right by height
    const drop = (p, i) => { const h = rampH(M[i][2]); return [p[0] + h * 0.3, p[1] + h * 0.45]; };
    c.save();
    c.filter = 'blur(' + (3 * scale * dpr).toFixed(1) + 'px)';
    pathPoly(c, W.railA.map(drop).concat(W.railB.map(drop).reverse()), true);
    c.fillStyle = 'rgba(0,0,0,0.38)'; c.fill();
    c.restore();
    // support posts where the ramp is high
    for (let i = 4; i < M.length; i += 9) {
      const h = rampH(M[i][2]) * HK;
      if (h < 5) continue;
      for (const R of [W.railA, W.railB]) {
        const p = R[i];
        c.strokeStyle = '#0c0820'; c.lineWidth = 3.4; c.beginPath(); c.moveTo(p[0], p[1]); c.lineTo(p[0], p[1] - h); c.stroke();
        c.strokeStyle = '#b4b0d8'; c.lineWidth = 1.4; c.beginPath(); c.moveTo(p[0] - 0.5, p[1]); c.lineTo(p[0] - 0.5, p[1] - h); c.stroke();
      }
    }
    // the glass deck
    c.save();
    pathPoly(c, A.concat(B.slice().reverse()), true);
    c.fillStyle = 'rgba(16,4,24,0.75)'; c.fill();
    c.fillStyle = alpha(lit ? K.amber : K.magenta, riding ? 0.42 : 0.32); c.fill();
    // glass sheen across the deck
    c.strokeStyle = 'rgba(255,255,255,0.12)'; c.lineWidth = 3; c.lineCap = 'round'; pathPoly(c, A.map((p, i) => [(p[0] * 2 + B[i][0]) / 3, (p[1] * 2 + B[i][1]) / 3])); c.stroke();
    c.restore();
    if (riding) {
      c.save(); c.lineCap = 'round'; c.lineJoin = 'round';
      glow(c, lit ? K.amberBright : K.tealBright, 1.2);
      c.strokeStyle = alpha(lit ? K.amberBright : K.tealBright, 0.35); c.lineWidth = 10;
      pathPoly(c, mid); c.stroke();
      c.restore();
    }
    tube(c, A, 4.5, lit ? K.gold : K.neonM, HT.rampRail);
    tube(c, B, 4.5, lit ? K.gold : K.neonM, HT.rampRail);
    label(c, 'POWER SLIDE RAMP', 404, 370 - rampH(rampU(404, 370)) * HK, { rot: -Math.PI / 2 + 0.03, size: 8.5, color: lit ? K.amberBright : K.magentaBright, spacing: 1.8 });
  }

  // Orbit channel lights up while a ball is travelling it.
  // lock lamps in the orbit lane (magenta): blink when lit, solid once a ball is locked
  function drawLockLamps(c, st, t) {
    const ready = (st.world.saucer.lit && !st.multiball) || st.multiball;
    for (let i = 0; i < C.lock.needed; i++) {
      const y = 316 - i * 30 - (2 - C.lock.needed) * 15, held = i < st.locks || ready, lit = !held && st.lockLit && Math.sin(t * 8) > -0.2;
      c.save();
      c.fillStyle = 'rgba(0,0,0,0.6)'; c.beginPath(); c.arc(80, y, 9.5, 0, TAU); c.fill();
      if (held || lit) glow(c, K.magenta, 1.1);
      const g = c.createRadialGradient(78, y - 2, 0.5, 80, y, 8);
      if (held || lit) { g.addColorStop(0, '#ffffff'); g.addColorStop(0.45, K.magentaBright); g.addColorStop(1, K.magenta); }
      else { g.addColorStop(0, '#4a1846'); g.addColorStop(1, '#14081c'); }
      c.fillStyle = g; c.beginPath(); c.arc(80, y, 8, 0, TAU); c.fill();
      c.restore();
      c.strokeStyle = alpha(K.magentaBright, 0.8); c.lineWidth = 1.2; c.beginPath(); c.arc(80, y, 8, 0, TAU); c.stroke();
    }
    label(c, 'LOCK', 80, 270, { size: 7.5, weight: 800, color: K.magentaBright, spacing: 1.5 });
  }

  function drawOrbitLight(c, st) {
    const inOrbit = st.balls.some((b) => !b.held && b.layer === 0 && b.x < 100 && b.y < 400 && b.y > 120);
    if (!inOrbit) return;
    c.save(); c.lineCap = 'round';
    glow(c, K.purple, 1.2);
    c.strokeStyle = alpha(K.purpleBright, 0.35); c.lineWidth = 14;
    c.beginPath(); c.moveTo(80, 395); c.lineTo(80, 240); c.bezierCurveTo(80, 170, 100, 128, 140, 95); c.stroke();
    c.restore();
  }

  function insertLamp(c, x, y, r, on, text, size) {
    c.save();
    c.fillStyle = 'rgba(0,0,0,0.55)'; c.beginPath(); c.arc(x, y, r + 2, 0, TAU); c.fill();
    if (on) glow(c, K.amberBright, 0.9);
    const g = c.createRadialGradient(x - r * 0.35, y - r * 0.4, 1, x, y, r);
    if (on) { g.addColorStop(0, '#fff1d6'); g.addColorStop(0.55, K.amber); g.addColorStop(1, '#8a5d24'); }
    else { g.addColorStop(0, '#3a2c6a'); g.addColorStop(1, '#0d0820'); }
    c.fillStyle = g; c.beginPath(); c.arc(x, y, r, 0, TAU); c.fill();
    c.restore();
    c.strokeStyle = on ? K.amberBright : alpha(K.purple, 0.85); c.lineWidth = 1.3;
    c.beginPath(); c.arc(x, y, r, 0, TAU); c.stroke();
    label(c, text, x, y + 0.5, { size: size || 8, color: on ? '#2a1c08' : K.textDim, spacing: 0, halo: !on });
  }

  function drawInserts(c, st, t) {
    // multiplier inserts sit on the apron below the Wormhole Ring
    for (let i = 2; i <= 5; i++) insertLamp(c, 240 + (i - 3.5) * 26, 626, 9, st.mult >= i, 'x' + i, 7.5);
    label(c, 'MULTIPLIER', 240, 610, { size: 6.5, color: K.textDim, spacing: 2 });
    label(c, 'BONUS x' + st.bonusX, 240, 644, { size: 7.5, color: st.bonusX > 1 ? K.amberBright : K.textDim });
    const save = st.ballSaveT > 0 && st.mode === 'play';
    insertLamp(c, 240, 742, 12, save && Math.sin(t * 8) > -0.3, 'SAVE', 6.5);
    if (st.multiball) label(c, 'MULTIBALL', 240, 659, { size: 9, color: K.amberBright, spacing: 3, glow: K.amber });
    else if (missionId(st) === 'combo') {
      // COMBO RUN: the live chain as five links
      const live = st.time - st.lastHitT < C.scoring.comboWindow ? st.combo : 0;
      label(c, 'COMBO CHAIN', 240, 654, { size: 7.5, weight: 800, color: K.amberBright, spacing: 2 });
      for (let i = 0; i < 5; i++) {
        const x = 204 + i * 18, on = i < live;
        c.save(); if (on) glow(c, K.amber, 0.9);
        roundRect(c, x - 7, 660, 14, 6, 3); c.fillStyle = on ? K.amber : 'rgba(255,177,59,0.18)'; c.fill();
        c.restore();
      }
    }
  }

  // Wormhole Ring live layer: amber dots, the glowing core standup, and the charge shockwave
  function drawRing(c, st, t) {
    const G = st.world.ring, lit = G.dots.filter((d) => d.lit).length, near = lit >= 6;
    const p = 0.5 + 0.5 * Math.sin(t * 7);
    if (G.charged > 0) {
      const k = 1 - G.charged;
      c.save(); glow(c, K.amber, 1.4 * G.charged);
      c.strokeStyle = alpha(K.amberBright, 0.9 * G.charged); c.lineWidth = 3;
      c.beginPath(); c.arc(G.x, G.y, G.r + 6 + k * 46, 0, TAU); c.stroke();
      c.restore();
    }
    for (const d of G.dots) {
      const r = C.ring.dotR + 2.5, on = d.lit || d.flash > 0;
      c.save();
      c.fillStyle = 'rgba(0,0,0,0.65)'; c.beginPath(); c.arc(d.x, d.y, r + 2, 0, TAU); c.fill();
      if (on) glow(c, d.flash > 0.5 ? '#ffffff' : K.amber, 1 + (near ? 0.4 * p : 0));
      const g = c.createRadialGradient(d.x - r * 0.35, d.y - r * 0.4, 0.5, d.x, d.y, r);
      if (on) { g.addColorStop(0, '#fff6e0'); g.addColorStop(0.5, K.amberBright); g.addColorStop(1, K.amber); }
      else { g.addColorStop(0, '#3a2a14'); g.addColorStop(1, '#120a06'); }
      c.fillStyle = g; c.beginPath(); c.arc(d.x, d.y, r, 0, TAU); c.fill();
      c.restore();
      c.strokeStyle = alpha(K.amberBright, on ? 0.95 : 0.55); c.lineWidth = 1.2;
      c.beginPath(); c.arc(d.x, d.y, r, 0, TAU); c.stroke();
    }
    // core: a teal-white standup sitting in a pool of its own light
    const cr = G.core, hot = cr.flash > 0 || G.charged > 0;
    const pool = c.createRadialGradient(cr.x, cr.y, 2, cr.x, cr.y, 30);
    pool.addColorStop(0, alpha(K.tealBright, 0.7 + 0.25 * p)); pool.addColorStop(1, alpha(K.teal, 0));
    c.fillStyle = pool; c.beginPath(); c.arc(cr.x, cr.y, 30, 0, TAU); c.fill();
    c.save(); glow(c, hot ? '#ffffff' : K.teal, hot ? 1.3 : 0.8);
    drawBlock(c, cr, C.ring.coreHalf, 10, hot ? ['#ffffff', K.tealBright] : ['#c8fbff', mix(K.teal, '#0a0618', 0.35)], '#effdff', 'rgba(255,255,255,0.9)', HT.standup, K.teal);
    c.restore();
  }

  function drawFlipper(c, f, side) {
    const tip = Table.flipperTip(f);
    const a = Math.atan2(tip[1] - f.y, tip[0] - f.x);
    const rb = C.flipper.rBase, rt = C.flipper.rTip, L = f.len;
    const tone = side === 'left' ? ['#e6fdff', K.teal, '#05556e'] : ['#ffe6fb', K.magenta, '#6e0a5e'];
    const shape = () => {
      c.beginPath();
      c.arc(0, 0, rb, Math.PI / 2, Math.PI * 1.5);
      c.lineTo(L, -rt);
      c.arc(L, 0, rt, -Math.PI / 2, Math.PI / 2);
      c.closePath();
    };
    const d = HT.flipper * HK, n = Math.ceil(d / 0.7);
    const at = (o) => { c.translate(f.x, f.y - o); c.rotate(a); };
    c.save(); at(0);
    castShadow(c, 7, 3, 6, 0.75);
    shape(); c.fillStyle = '#0b1118'; c.fill();
    c.restore();
    for (let k = 1; k <= n; k++) {
      c.save(); at((d * k) / n);
      shape(); c.fillStyle = mix('#0d141c', tone[2], 0.4 + 0.5 * (k / n)); c.fill();
      c.restore();
    }
    c.save(); at(d);
    shape();
    // flipper snap: the glow flares while the flipper is swinging
    const snap = Math.min(1, Math.abs(f.omega || 0) / 18);
    c.save(); c.shadowColor = snap > 0.2 ? '#ffffff' : tone[1]; c.shadowBlur = (16 + 14 * snap) * scale * dpr;
    const g = c.createLinearGradient(0, -rb, 0, rb);
    g.addColorStop(0, tone[0]); g.addColorStop(0.45, tone[1]); g.addColorStop(1, tone[2]);
    c.fillStyle = g; c.fill();
    c.restore();
    c.strokeStyle = 'rgba(10,4,24,0.7)'; c.lineWidth = 1.4; shape(); c.stroke();
    // specular streak along the top edge
    c.strokeStyle = 'rgba(255,255,255,0.75)'; c.lineWidth = 1.6; c.lineCap = 'round';
    c.beginPath(); c.moveTo(2, -rb + 2.6); c.lineTo(L - 4, -rt + 2); c.stroke();
    c.restore();
    stud(c, f.x, f.y - HT.flipper * HK, 3.6, K.steel, 2);
  }

  // Remember recent positions per ball (render-side only) for the trail and lightning.
  function recordHistory(b) {
    let h = history.get(b);
    if (!h) {
      h = [];
      for (let i = 0; i + 1 < b.trail.length; i += 2) h.push([b.trail[i], b.trail[i + 1]]);
      history.set(b, h);
    }
    const last = h[h.length - 1];
    if (!last || last[0] !== b.x || last[1] !== b.y) h.push([b.x, b.y]);
    if (h.length > 12) h.shift();
    return h;
  }

  // Neon comet behind a moving ball: a wide magenta-to-cyan glow tapering to the head with a
  // hot white core, added with 'lighter' so it shines over the floor.
  function drawTrail(c, pts, speed) {
    const n = pts.length;
    if (n < 2) return;
    const a = Math.min(0.85, 0.2 + speed / 1400);
    let P = pts;
    for (let it = 0; it < 2; it++) {
      const Q = [P[0]];
      for (let i = 0; i < P.length - 1; i++) {
        const [x0, y0] = P[i], [x1, y1] = P[i + 1];
        Q.push([x0 * 0.75 + x1 * 0.25, y0 * 0.75 + y1 * 0.25], [x0 * 0.25 + x1 * 0.75, y0 * 0.25 + y1 * 0.75]);
      }
      Q.push(P[P.length - 1]); P = Q;
    }
    pts = P;
    const m = pts.length;
    c.save(); c.lineCap = 'round'; c.lineJoin = 'round';
    for (let i = 1; i < m; i++) {
      const k = i / (m - 1);
      const col = k < 0.5 ? mix(K.magenta, K.purple, k * 2) : mix(K.purple, K.teal, (k - 0.5) * 2);
      c.strokeStyle = col.replace('rgb(', 'rgba(').replace(')', ',' + (a * 0.3 * k).toFixed(3) + ')');
      c.lineWidth = C.physics.ballR * 3.3 * k;
      c.beginPath(); c.moveTo(pts[i - 1][0], pts[i - 1][1]); c.lineTo(pts[i][0], pts[i][1]); c.stroke();
      c.strokeStyle = 'rgba(255,255,255,' + (a * 0.3 * k * k).toFixed(3) + ')';
      c.lineWidth = C.physics.ballR * 1.05 * k;
      c.stroke();
    }
    c.restore();
  }

  // Lightning for fast balls: jagged bolts along the recent path, re-rolled 30x a second so they
  // crackle, longer and brighter the faster the ball goes. Teal glow, white-amber core.
  function drawLightning(c, pts, speed, t, seed) {
    const power = Math.min(1, (speed - 520) / 700);
    if (power <= 0 || pts.length < 2) return;
    const use = Math.max(2, Math.round(2 + power * (pts.length - 2)));
    const path = pts.slice(pts.length - use);
    const tick = Math.floor(t * 30) + seed * 17;
    const bolts = power > 0.6 ? 2 : 1;
    c.save();
    c.lineCap = 'round'; c.lineJoin = 'round';
    c.globalCompositeOperation = 'lighter';
    for (let bolt = 0; bolt < bolts; bolt++) {
      const zig = [];
      for (let i = 0; i < path.length - 1; i++) {
        const [x0, y0] = path[i], [x1, y1] = path[i + 1];
        const dx = x1 - x0, dy = y1 - y0, len = Math.hypot(dx, dy) || 1;
        const nx = -dy / len, ny = dx / len;
        const steps = Math.max(1, Math.round(len / 9));
        for (let s = 0; s < steps; s++) {
          const u = s / steps, k = (i + u) / (path.length - 1);
          const amp = (2.2 + 4.6 * power) * (1 - k * 0.6);
          const j = (noise(i * 7 + s + bolt * 31, tick) - 0.5) * 2 * amp;
          zig.push([x0 + dx * u + nx * j, y0 + dy * u + ny * j, k]);
        }
      }
      const head = path[path.length - 1];
      zig.push([head[0], head[1], 1]);
      // outer glow, then hot core; tail fades
      for (const [w, col, al] of [[7 + 4 * power, K.teal, 0.22], [3.2, K.tealBright, 0.6], [1.4, '#ffffff', 0.95]]) {
        c.lineWidth = w * 1.5;
        const z0 = zig[0], z1 = zig[zig.length - 1];
        const lg = c.createLinearGradient(z0[0], z0[1], z1[0], z1[1]);
        lg.addColorStop(0, alpha(col, al * power * 0.25)); lg.addColorStop(1, alpha(col, al * power));
        c.strokeStyle = lg;
        c.beginPath(); c.moveTo(z0[0], z0[1]);
        for (let i = 1; i < zig.length; i++) c.lineTo(zig[i][0], zig[i][1]);
        c.stroke();
      }
      // a short fork branching off the bolt
      if (zig.length > 4) {
        const m = zig[Math.floor(zig.length * (0.3 + 0.4 * noise(bolt, tick)))];
        const ang = noise(bolt + 5, tick) * TAU, fl = 6 + 10 * power;
        c.strokeStyle = alpha(K.magentaBright, 0.8 * power); c.lineWidth = 1.3;
        c.beginPath(); c.moveTo(m[0], m[1]);
        c.lineTo(m[0] + Math.cos(ang) * fl * 0.5 + 3, m[1] + Math.sin(ang) * fl * 0.5 - 2);
        c.lineTo(m[0] + Math.cos(ang) * fl, m[1] + Math.sin(ang) * fl); c.stroke();
      }
    }
    c.restore();
  }

  // The ball is a sphere resting on the floor (or riding the raised ramp): its centre is drawn
  // lifted by its height, its contact shadow stays on the floor, and it is pre-stretched by the
  // inverse of the local perspective squash so it lands on screen perfectly round.
  function drawBall(c, b, t, idx) {
    const speed = Math.hypot(b.vx, b.vy);
    const lift = ballLift(b.x, b.y, b.layer);
    if (!b.held) {
      const pts = recordHistory(b).map((p) => [p[0], p[1] - (b.layer === 1 ? ballLift(p[0], p[1], 1) : lift)]);
      drawTrail(c, pts, speed);
      // at DRIFT MAX every moving ball crackles, however slow
      drawLightning(c, pts, Game.state.driftT > 0 ? Math.max(speed, 1000) : speed, t, idx);
    }
    const R = C.physics.ballR;
    const floorLift = b.layer === 1 ? lift - R * HK : 0;
    const k = 1 / ratio(b.y);
    // contact shadow on whatever the ball rests on, cast down-right by the top-left light
    c.save();
    c.translate(b.x + 2.5 + floorLift * 0.3, b.y + 3 - floorLift + floorLift * 0.45);
    c.scale(1, k);
    const sw = c.createRadialGradient(0, 0, 1, 0, 0, R * 2);
    sw.addColorStop(0, 'rgba(0,0,0,0.5)'); sw.addColorStop(0.5, 'rgba(0,0,0,0.22)'); sw.addColorStop(1, 'rgba(0,0,0,0)');
    c.fillStyle = sw; c.beginPath(); c.ellipse(0, 0, R * 2, R * 1.45, 0, 0, TAU); c.fill();
    const sg = c.createRadialGradient(-1, -1.5, 0.5, -1, -1.5, R * 1.05);
    sg.addColorStop(0, 'rgba(0,0,0,0.95)'); sg.addColorStop(0.55, 'rgba(0,0,0,0.7)'); sg.addColorStop(1, 'rgba(0,0,0,0)');
    c.fillStyle = sg; c.beginPath(); c.ellipse(-1, -1.5, R * 1.05, R * 0.78, 0, 0, TAU); c.fill();
    c.restore();
    c.save();
    c.translate(b.x, b.y - lift);
    c.scale(1, k);
    // chrome: bright top-left, dark rim, rim light from the teal floor
    const g = c.createRadialGradient(-R * 0.35, -R * 0.4, R * 0.1, 0, 0, R);
    g.addColorStop(0, '#ffffff'); g.addColorStop(0.35, '#dfe7ef'); g.addColorStop(0.75, '#7d8b9a'); g.addColorStop(1, '#2b3541');
    c.fillStyle = g;
    c.beginPath(); c.arc(0, 0, R, 0, TAU); c.fill();
    c.strokeStyle = 'rgba(8,4,20,0.9)'; c.lineWidth = 1.3; c.beginPath(); c.arc(0, 0, R + 0.4, 0, TAU); c.stroke();
    // bright outer halo ring: the ball reads first in any still
    c.save();
    c.shadowColor = '#ffffff'; c.shadowBlur = 10 * scale * dpr;
    c.strokeStyle = 'rgba(255,255,255,0.9)'; c.lineWidth = 1.6; c.beginPath(); c.arc(0, 0, R + 2.6, 0, TAU); c.stroke();
    c.restore();
    c.strokeStyle = alpha(K.magentaBright, 0.6); c.lineWidth = 1.2;
    c.beginPath(); c.arc(0, 0, R - 0.6, Math.PI * 0.15, Math.PI * 0.85); c.stroke();
    c.fillStyle = 'rgba(255,255,255,0.95)';
    c.beginPath(); c.ellipse(-R * 0.35, -R * 0.42, R * 0.28, R * 0.18, -0.6, 0, TAU); c.fill();
    c.restore();
  }

  function drawPlunger(c, st) {
    const ch = st.plunger.charge;
    const y = 781 + ch * 14;
    stud(c, 447.5, y + 2, 7, K.steel, 6);
    c.fillStyle = K.wallSoft; c.fillRect(445.5, y + 7, 4, 12);
    if (st.plunger.charging || ch > 0) {
      roundRect(c, 473, 618, 6, 154, 3); c.fillStyle = 'rgba(0,0,0,0.5)'; c.fill();
      c.save(); glow(c, K.amberBright, 0.8);
      c.fillStyle = K.amber; c.fillRect(474, 770 - 150 * ch, 4, 150 * ch);
      c.restore();
    }
  }

  // score pop-ups float above the table, so they are placed in screen space at the projected point
  function drawFloaters(c, st) {
    for (const f of st.floaters) {
      const [x, y, k] = project(f.x, f.y - 12 * HK);
      c.globalAlpha = Math.min(1, f.t * 2);
      label(c, f.text, x, y, { size: (f.amber ? 11 : 10) * (0.5 + 0.5 * k), color: f.amber ? K.amberBright : K.text, weight: 800, spacing: 0.5, haloW: 3.5 });
    }
    c.globalAlpha = 1;
  }

  function plate(c, x, y, w, h, r, edge) {
    c.save();
    c.shadowColor = 'rgba(0,0,0,0.7)'; c.shadowBlur = 16 * dpr; c.shadowOffsetY = 6 * dpr;
    roundRect(c, x, y, w, h, r);
    const g = c.createLinearGradient(0, y, 0, y + h);
    g.addColorStop(0, 'rgba(28,16,60,0.96)'); g.addColorStop(1, 'rgba(8,4,20,0.96)');
    c.fillStyle = g; c.fill();
    c.restore();
    c.save();
    roundRect(c, x, y, w, h, r);
    c.shadowColor = edge; c.shadowBlur = 10 * scale * dpr;
    c.strokeStyle = edge; c.lineWidth = 1.8; c.stroke();
    c.restore();
    roundRect(c, x + 2, y + 2, w - 4, h - 4, r - 2);
    c.strokeStyle = 'rgba(255,255,255,0.07)'; c.lineWidth = 1; c.stroke();
  }

  function drawBanner(c, st) {
    const b = st.banner;
    if (!b) return;
    const k = Math.min(1, (b.max - b.t) * 6, b.t * 4);
    c.globalAlpha = k;
    const tone = { mission: [K.amber, K.amberBright], lock: [K.magenta, K.magentaBright], jackpot: [K.teal, K.tealBright], multiball: ['#ffffff', '#ffffff'] }[b.tone] || [K.amber, K.amberBright];
    plate(c, 92, 418, 296, b.sub ? 66 : 48, 12, alpha(tone[0], 0.9));
    label(c, b.text, 240, b.sub ? 443 : 442, { size: 20, color: tone[1], weight: 800, spacing: 3, glow: tone[0] });
    if (b.sub) label(c, b.sub.toUpperCase(), 240, 468, { size: 8.5, color: K.text, spacing: 1 });
    c.globalAlpha = 1;
  }

  function fmt(n) { return Math.floor(n).toLocaleString('en-US'); }

  function drawHud(c, st) {

    label(c, 'SCORE', 24, 21, { align: 'left', size: 8.5, color: K.tealBright, spacing: 2 });
    label(c, fmt(st.score), 24, 44, { align: 'left', size: 24, weight: 800, color: '#ffffff', spacing: 0.5, glow: alpha(K.teal, 0.8) });
    // centre: multiplier badge, like a lit insert on the backglass
    label(c, '×' + st.mult, 240, 37.5, { size: 15, weight: 800, color: st.mult > 1 ? K.amberBright : alpha(K.amberBright, 0.5), spacing: 1 });
    label(c, 'MULTIPLIER', 240, 63, { size: 6.5, color: K.textDim, spacing: 2.5 });
    label(c, 'HI-SCORE', 456, 21, { align: 'right', size: 8.5, color: K.magentaBright, spacing: 2 });
    label(c, fmt(Math.max(st.high, st.score)), 456, 40, { align: 'right', size: 15, weight: 800, color: K.amberBright, spacing: 0.5 });
    const total = st.ballsTotal;
    for (let i = 0; i < total; i++) {
      const x = 456 - (total - 1 - i) * 13, used = st.mode === 'play' ? i < st.ball - 1 : st.mode === 'over';
      const cur = st.mode === 'play' && i === st.ball - 1;
      c.save();
      if (cur) glow(c, K.amberBright, 0.8);
      c.beginPath(); c.arc(x, 60, 4.2, 0, TAU);
      c.fillStyle = cur ? K.amber : used ? 'rgba(0,0,0,0.4)' : K.magenta; c.fill();
      c.restore();
      c.strokeStyle = cur ? K.amberBright : alpha(K.magentaBright, 0.8); c.lineWidth = 1.2;
      c.beginPath(); c.arc(x, 60, 4.2, 0, TAU); c.stroke();
    }
    label(c, 'BALL', 456 - total * 13 - 4, 60.5, { align: 'right', size: 7.5, color: K.textDim });
    if (st.combo > 1 && st.time - st.lastHitT < C.scoring.comboWindow) label(c, 'COMBO ' + st.combo, 24, 62, { align: 'left', size: 8.5, color: K.amberBright });
    if (st.tilted) label(c, 'TILT', 240, 70, { size: 9, color: K.amberBright, spacing: 3 });
  }

  function drawFooter(c) {
    const y = C.HUD_H + C.H + C.FOOT_H / 2;
    label(c, 'Z / ←  LEFT  ·  X / →  RIGHT  ·  HOLD SPACE  LAUNCH  ·  N  NUDGE  ·  P  PAUSE  ·  M  MUTE', 240, y, { size: 8, color: K.textDim, spacing: 1 });
  }

  function panel(c, h, y0, dim) {
    // dim the table only; the backbox status and HUD stay readable above it
    c.fillStyle = 'rgba(6,3,14,' + (dim == null ? 0.55 : dim) + ')'; c.fillRect(4, T_TOP - C.HUD_H, C.W - 8, T_BOT - T_TOP);
    plate(c, 70, y0 || 230, 340, h, 16, alpha(K.magenta, 0.8));
  }

  function drawBoard(c, st, x0, y0, w, hiRank) {
    label(c, 'TOP 5 DRIFTERS', x0 + w / 2, y0, { size: 9, weight: 800, color: K.tealBright, spacing: 2.5 });
    st.board.slice(0, 5).forEach((e, i) => {
      const y = y0 + 18 + i * 16, me = i === hiRank;
      if (me) { roundRect(c, x0 + 4, y - 7.5, w - 8, 15, 7); c.fillStyle = alpha(K.amber, 0.22); c.fill(); }
      const col = me ? K.amberBright : i === 0 ? '#ffffff' : K.text;
      label(c, String(i + 1), x0 + 18, y, { size: 9, weight: 800, color: K.magentaBright, spacing: 0 });
      label(c, e.n, x0 + 40, y, { align: 'left', size: 10, weight: 800, color: col, spacing: 2 });
      label(c, fmt(e.s), x0 + w - 14, y, { align: 'right', size: 10, weight: 800, color: col, spacing: 0.5 });
    });
  }

  function drawAttract(c, st, t) {
    panel(c, 392, 236, 0.3);
    neonWord(c, 'NEON', 186, 270, 32, K.teal, K.tealBright);
    neonWord(c, 'DRIFT', 294, 302, 32, K.magenta, K.magentaBright);
    label(c, 'HIGH SCORE  ' + fmt(st.high), 240, 334, { size: 11, color: K.amberBright, spacing: 2 });
    const rules = [
      ['5 MISSIONS', ' → NEON OVERDRIVE (2x, 3-ball)', K.amberBright],
      ['3 APEX or 1 ORBIT', ' → Drift Gate MULTIBALL', K.magentaBright],
      ['JACKPOT', ' at the Drift Gate, grows with combos', K.tealBright],
      ['DRIFT METER', ' full → 2x scoring + lightning', '#ffffff'],
    ];
    rules.forEach(([a, b, col], i) => {
      const y = 356 + i * 15;
      c.font = font(8.5, 800);
      const wa = c.measureText(a).width; c.font = font(8.5, 600); const wb = c.measureText(b).width;
      const x = 240 - (wa + wb) / 2;
      label(c, a, x, y, { align: 'left', size: 8.5, color: col, spacing: 0 });
      label(c, b, x + wa, y, { align: 'left', size: 8.5, weight: 600, color: K.text, spacing: 0 });
    });
    drawBoard(c, st, 120, 432, 240, -1);
    c.globalAlpha = 0.65 + 0.35 * Math.sin(t * 3);
    label(c, 'PRESS ENTER  OR  CLICK TO START', 240, 548, { size: 11, color: K.amberBright, spacing: 3, glow: K.amber });
    c.globalAlpha = 1;
    label(c, 'Z / X flippers  ·  hold SPACE launch  ·  N nudge  ·  P pause  ·  R restart', 240, 572, { size: 8, color: K.textDim, spacing: 0.5 });
  }

  function drawOver(c, st, t) {
    panel(c, 330, 200);
    if (st.breaches > 0) {
      label(c, 'CORE BREACH', 240, 222, { size: 22, color: '#ffffff', spacing: 5, weight: 800, glow: K.amber });
      label(c, 'GAME OVER  ·  DRIFT CIRCUIT CLEARED', 240, 243, { size: 8, color: K.amberBright, spacing: 1.5, weight: 800 });
    } else label(c, 'GAME OVER', 240, 226, { size: 22, color: K.text, spacing: 6, weight: 800 });
    label(c, fmt(st.score), 240, st.breaches > 0 ? 268 : 262, { size: 32, color: K.tealBright, spacing: 1, weight: 800, glow: K.teal });
    if (st.newHigh) {
      c.globalAlpha = 0.65 + 0.35 * Math.sin(t * 5);
      label(c, 'NEW HIGH SCORE', 240, 294, { size: 13, color: K.amberBright, spacing: 4, glow: K.amber });
      c.globalAlpha = 1;
    } else label(c, 'HIGH SCORE  ' + fmt(st.high), 240, 294, { size: 11, color: K.amberBright, spacing: 2 });
    // summary: missions, jackpots, best combo
    const stats = [['MISSIONS', st.missionsDone + (st.level > 1 ? '' : '/5'), K.amberBright], ['JACKPOTS', String(st.jackpots), K.tealBright], ['BEST COMBO', String(st.bestCombo), K.magentaBright]];
    stats.forEach(([k, v, col], i) => {
      const x = 130 + i * 110;
      label(c, v, x, 324, { size: 18, weight: 800, color: col, spacing: 0.5 });
      label(c, k, x, 343, { size: 7.5, color: K.textDim, spacing: 1.5 });
    });
    if (st.entry) {
      label(c, 'ENTER YOUR INITIALS', 240, 370, { size: 10, weight: 800, color: K.amberBright, spacing: 2 });
      st.entry.chars.forEach((ci, i) => {
        const x = 204 + i * 36, cur = i === st.entry.pos;
        roundRect(c, x - 14, 382, 28, 32, 6); c.fillStyle = 'rgba(10,6,24,0.95)'; c.fill();
        c.save(); if (cur) glow(c, K.amber, 1);
        c.strokeStyle = cur ? K.amber : alpha(K.purple, 0.8); c.lineWidth = 1.6; roundRect(c, x - 14, 382, 28, 32, 6); c.stroke();
        c.restore();
        label(c, Game.ABC[ci], x, 398, { size: 18, weight: 800, color: cur ? '#ffffff' : K.text, spacing: 0 });
      });
      label(c, '◀ ▶ flippers pick  ·  SPACE confirms', 240, 428, { size: 8, color: K.textDim, spacing: 0.5 });
    } else {
      drawBoard(c, st, 120, 372, 240, st.rank);
      label(c, 'ENTER  play again  ·  R restart', 240, 508, { size: 9.5, color: K.textDim, spacing: 1.5 });
    }
  }

  function drawEndBonus(c, st) {
    const e = st.endBonus;
    plate(c, 108, 398, 264, 90, 12, alpha(K.teal, 0.8));
    label(c, 'END OF BALL BONUS', 240, 421, { size: 9.5, color: K.textDim, spacing: 2 });
    label(c, fmt(e.shown), 240, 450, { size: 26, color: K.amberBright, weight: 800, glow: K.amber });
    label(c, 'BONUS x' + e.bonusX, 240, 476, { size: 9, color: K.tealBright });
  }

  function frame(st, t, dt) {
    const zone = Game.zone();
    if (staticLayer && zone !== staticZone) staticLayer = null;
    if (!backLayer) backLayer = buildBack();
    if (!staticLayer) { staticLayer = buildStatic(st.world, zone); staticZone = zone; }
    // 1) the table, top-down, into the plan-space field canvas
    const f = fctx;
    f.setTransform(1, 0, 0, 1, 0, 0);
    f.drawImage(staticLayer, 0, 0);
    f.setTransform(scale * dpr, 0, 0, scale * dpr, 0, 0);
    f.save();
    drawInserts(f, st, t);
    drawRing(f, st, t);
    drawOrbitLight(f, st);
    drawLockLamps(f, st, t);
    drawSlings(f, st);
    const W = st.world;
    const skillBlink = st.skillActive && st.mode === 'play' ? st.skillLane + ':' + Math.floor(t * 20) : '-';
    const tKey = W.drops.map((d) => (d.down ? 'd' : 'u') + q(d.flash)).join('') + W.standups.map((u) => (u.lit ? 'l' : 'o') + q(u.flash)).join('') +
      W.lanes.map((l) => (l.lit ? 'l' : 'o') + q(l.flash)).join('') + W.bank.map((b) => (b.lit ? 'l' : 'o') + q(b.flash)).join('') + skillBlink;
    const mid = missionId(st);
    const pulseKey = (mid === 'drop' || mid === 'lane' || (st.boss && st.boss.active) ? mid + Math.round(missionPulse(t) * 8) : '') + (st.boss && st.boss.active ? 'B' : '');
    cachedRegion(f, 'targets', tKey + pulseKey, 60, 120, 440, 520, (x) => drawTargets(x, st, t));
    drawSaucer(f, st, t);
    for (const [i, side] of [[0, 'left'], [1, 'right']]) {
      const fl = W.flippers[i], k = Math.round(fl.angle * 400) + ':' + Math.round(Math.min(1, Math.abs(fl.omega || 0) / 18) * 5);
      cachedRegion(f, 'flip' + i, k, fl.x - 80, fl.y - 80, fl.x + 80, fl.y + 40, (x) => drawFlipper(x, fl, side));
    }
    drawPlunger(f, st);
    // balls behind a bumper are hidden by its body; the rest stand in front of it
    const behind = (b) => st.world.bumpers.some((u) => b.y < u.y && Math.abs(b.x - u.x) < u.r + C.physics.ballR);
    st.balls.forEach((b, i) => { if (b.layer === 0 && behind(b)) drawBall(f, b, t, i); });
    cachedRegion(f, 'bumpers', W.bumpers.map((b) => q(b.flash)).join(','), 100, 160, 380, 380, (x) => drawBumpers(x, st, t));
    st.balls.forEach((b, i) => { if (b.layer === 0 && !behind(b)) drawBall(f, b, t, i); });
    drawRamp(f, st, t);
    bigArrow(f, C.ramp.mouthX[0] + 14, C.ramp.mouthY + 26, -1.15, K.magentaBright, '#ffe0fa');
    st.balls.forEach((b, i) => { if (b.layer === 1) drawBall(f, b, t, i); });
    Particles.draw(f, K);
    f.restore();
    // 2) cabinet, then the table warped into perspective, then flat overlays
    const c = ctx;
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.drawImage(backLayer, 0, 0);
    shake = Math.max(0, shake - dt * 30);
    const sx = shake > 0.2 ? Math.sin(t * 91) * shake * 0.6 : 0, sy = shake > 0.2 ? Math.cos(t * 77) * shake * 0.6 : 0;
    c.imageSmoothingEnabled = true; c.imageSmoothingQuality = 'low';
    warp(c, field, sx, sy);
    c.setTransform(scale * dpr, 0, 0, scale * dpr, 0, 0);
    drawSideRails(c);
    drawChrome(c, st);
    drawStatus(c, st, t);
    drawBossBar(c, st, t);
    drawFloaters(c, st);
    c.save();
    c.translate(0, C.HUD_H);
    if (st.endBonus) drawEndBonus(c, st); else drawBanner(c, st);
    if (st.mode === 'attract') drawAttract(c, st, t);
    if (st.mode === 'over') drawOver(c, st, t);
    if (st.paused) { panel(c, 90); label(c, 'PAUSED', 240, 266, { size: 22, color: K.text, spacing: 6 }); label(c, 'P  resume   ·   R  restart', 240, 296, { size: 10, color: K.amberBright, spacing: 1 }); }
    c.restore();
    drawHud(c, st);
    drawFooter(c);
  }

  return { init, resize, frame, addShake, toTable, VIEW_H };
})();
