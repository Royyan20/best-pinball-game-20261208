'use strict';
// Canvas drawing only: a cached static playfield, then lit elements, balls, flippers, ramp,
// HUD and overlays each frame. Calm palette: slate field, teal and amber accents, thin lines.
const Render = (() => {
  const C = CONFIG, K = C.colors;
  const VIEW_H = C.HUD_H + C.H + C.FOOT_H;
  const SANS = 'system-ui, -apple-system, "Segoe UI", Roboto, Helvetica, Arial, sans-serif';
  let canvas, ctx, staticLayer = null, scale = 1, dpr = 1, shake = 0;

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
    staticLayer = null;
  }

  function addShake(a) { shake = Math.min(8, shake + a); }

  function font(px, weight) { return (weight || 600) + ' ' + px + 'px ' + SANS; }

  function label(c, text, x, y, opt) {
    const o = opt || {};
    c.save();
    c.translate(x, y);
    if (o.rot) c.rotate(o.rot);
    c.font = font(o.size || 8.5, o.weight || 600);
    c.fillStyle = o.color || K.textDim;
    c.textAlign = o.align || 'center';
    c.textBaseline = 'middle';
    if (c.letterSpacing !== undefined) c.letterSpacing = (o.spacing == null ? 1.6 : o.spacing) + 'px';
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

  // ---- static playfield, rendered once per resize ----
  function buildStatic(world) {
    const cv = document.createElement('canvas');
    cv.width = canvas.width; cv.height = canvas.height;
    const c = cv.getContext('2d');
    c.setTransform(scale * dpr, 0, 0, scale * dpr, 0, 0);
    c.fillStyle = K.page; c.fillRect(0, 0, C.W, VIEW_H);
    c.translate(0, C.HUD_H);

    roundRect(c, 4, 4, C.W - 8, C.H - 2, 18);
    c.fillStyle = K.bezel; c.fill();
    c.strokeStyle = K.wallSoft; c.lineWidth = 1; c.stroke();

    const field = world.arch.map((p) => [p[0], p[1]]).concat([[470, 800], [60, 800]]);
    const g = c.createLinearGradient(0, 30, 0, 800);
    g.addColorStop(0, K.fieldTop); g.addColorStop(1, K.fieldBot);
    pathPoly(c, field, true); c.fillStyle = g; c.fill();

    // out-of-play pockets and the plunger lane read darker
    c.fillStyle = 'rgba(8,12,18,0.45)';
    pathPoly(c, [[60, 585], [90, 622], [90, 800], [60, 800]], true); c.fill();
    pathPoly(c, [[425, 585], [390, 622], [390, 800], [425, 800]], true); c.fill();
    c.fillStyle = 'rgba(8,12,18,0.3)';
    c.fillRect(425, 205, 45, 575);

    // faint racing-line guide strokes: calm decoration, not geometry
    c.strokeStyle = 'rgba(94,196,184,0.07)'; c.lineWidth = 14;
    c.beginPath(); c.moveTo(120, 560); c.bezierCurveTo(150, 380, 330, 420, 360, 200); c.stroke();
    c.lineWidth = 1; c.strokeStyle = 'rgba(94,196,184,0.12)'; c.setLineDash([4, 8]);
    c.beginPath(); c.moveTo(240, 760); c.lineTo(240, 600); c.stroke(); c.setLineDash([]);

    // walls
    c.lineCap = 'round'; c.lineJoin = 'round';
    for (const s of world.segs) {
      if (s.layer !== 0 || s.kind === 'drop' || s.kind === 'standup' || s.kind === 'sling') continue;
      c.strokeStyle = s.kind === 'gate' ? K.tealDim : K.wall;
      c.lineWidth = s.kind === 'post' ? 6 : 3;
      c.beginPath(); c.moveTo(s.ax, s.ay); c.lineTo(s.bx, s.by); c.stroke();
    }
    for (const ci of world.circles) if (ci.kind === 'post') { c.fillStyle = K.wall; c.beginPath(); c.arc(ci.x, ci.y, ci.r, 0, Math.PI * 2); c.fill(); }

    // sling bodies
    for (const s of world.slings) {
      pathPoly(c, s.pts, true);
      c.fillStyle = 'rgba(94,196,184,0.05)'; c.fill();
      c.strokeStyle = K.wallSoft; c.lineWidth = 2; c.stroke();
    }

    // saucer chute
    c.strokeStyle = 'rgba(94,196,184,0.25)'; c.lineWidth = 1; c.setLineDash([3, 4]);
    c.beginPath(); c.moveTo(world.saucer.x + 12, world.saucer.y + 8); c.quadraticCurveTo(340, 128, C.chuteExit[0], C.chuteExit[1]); c.stroke();
    c.setLineDash([]);

    // plunger lane floor marks
    c.strokeStyle = K.wallSoft; c.lineWidth = 1;
    for (let y = 300; y < 740; y += 40) { c.beginPath(); c.moveTo(441, y); c.lineTo(454, y); c.stroke(); }

    // labels
    label(c, 'RACING LINE', 210, 128, { size: 8, color: K.textDim });
    label(c, 'DRIFT GATE ORBIT', 80, 318, { rot: -Math.PI / 2, size: 8 });
    label(c, 'CLIPPING POINTS', 150, 486, { size: 8, rot: 0.08 });
    label(c, 'APEX TARGETS', 330, 470, { size: 8, rot: -0.75 });
    label(c, 'CHICANE', 240, 340, { size: 8, color: 'rgba(125,145,166,0.7)' });
    label(c, 'KERB', 158, 625, { size: 7, rot: 1.2 });
    label(c, 'KERB', 322, 625, { size: 7, rot: -1.2 });
    label(c, 'INSIDE LINE', 134, 612, { size: 6.5, rot: -Math.PI / 2, spacing: 1 });
    label(c, 'INSIDE LINE', 346, 600, { size: 6.5, rot: Math.PI / 2, spacing: 1 });
    label(c, 'RUN-OFF', 104, 720, { size: 6.5, rot: -Math.PI / 2, spacing: 1 });
    label(c, 'RUN-OFF', 376, 720, { size: 6.5, rot: Math.PI / 2, spacing: 1 });
    label(c, 'LAUNCH', 447.5, 690, { size: 7, rot: -Math.PI / 2, spacing: 2 });
    label(c, 'DRAIN', 240, 792, { size: 7, color: 'rgba(125,145,166,0.5)', spacing: 3 });
    return cv;
  }

  // ---- dynamic pieces ----
  function glowStroke(c, color, alpha) {
    // the only "glow": one soft shadow on lit things
    c.shadowColor = color; c.shadowBlur = 8 * alpha;
  }

  function drawBumpers(c, st, t) {
    for (const b of st.world.bumpers) {
      const jack = st.multiball && st.jackpotLit && b.idx === 1;
      const f = b.flash;
      const accent = jack || f > 0 ? K.amber : K.teal;
      c.fillStyle = '#1a2534';
      c.beginPath(); c.arc(b.x, b.y, b.r, 0, Math.PI * 2); c.fill();
      c.lineWidth = 2;
      c.strokeStyle = K.wall; c.stroke();
      c.save();
      if (f > 0 || jack) glowStroke(c, K.amber, jack ? 0.6 + 0.4 * Math.sin(t * 6) : f);
      c.strokeStyle = accent; c.lineWidth = 2.5;
      c.beginPath(); c.arc(b.x, b.y, b.r - 6 + f * 3, -Math.PI * 0.85, -Math.PI * 0.15); c.stroke();
      c.globalAlpha = 0.5;
      c.beginPath(); c.arc(b.x, b.y, b.r - 6 + f * 3, Math.PI * 0.15, Math.PI * 0.85); c.stroke();
      c.restore();
      label(c, jack ? 'JACKPOT' : '100', b.x, b.y + 1, { size: jack ? 7 : 10, color: jack ? K.amber : K.text, spacing: jack ? 1 : 0.5 });
    }
  }

  function drawSlings(c, st) {
    for (const s of st.world.slings) {
      const p = s.pts;
      c.save();
      if (s.flash > 0) glowStroke(c, K.amber, s.flash);
      c.strokeStyle = s.flash > 0 ? K.amber : K.teal; c.lineWidth = 3; c.lineCap = 'round';
      c.beginPath(); c.moveTo(p[0][0], p[0][1]); c.lineTo(p[2][0], p[2][1]); c.stroke();
      c.restore();
    }
  }

  function drawBar(c, ref, half, color, fill, alpha, thick, cap) {
    const h = thick || 9;
    c.save();
    c.translate(ref.x, ref.y); c.rotate(ref.ang);
    c.globalAlpha = alpha;
    roundRect(c, -half, -h / 2, half * 2, h, 3);
    if (fill) { c.fillStyle = fill; c.fill(); }
    c.strokeStyle = color; c.lineWidth = 1.5; c.stroke();
    if (cap) {
      // amber face on the side the ball hits, so standing targets read at a glance
      c.strokeStyle = cap; c.lineWidth = 2.5;
      c.beginPath(); c.moveTo(-half + 3, h / 2 - 1); c.lineTo(half - 3, h / 2 - 1); c.stroke();
    }
    c.restore();
  }

  function drawTargets(c, st, t) {
    st.world.drops.forEach((d) => {
      if (d.down) {
        c.save(); c.setLineDash([2, 3]);
        drawBar(c, d, C.dropHalf, K.tealDim, null, 0.6, 11);
        c.restore();
      } else {
        c.save();
        if (d.flash > 0) glowStroke(c, K.amber, d.flash);
        drawBar(c, d, C.dropHalf, d.flash > 0 ? K.amber : K.teal, '#244058', 1, 11, K.amber);
        c.restore();
      }
      label(c, String(d.idx + 1), d.x + Math.sin(d.ang) * 15, d.y - Math.cos(d.ang) * 15, { size: 7, color: d.down ? K.amber : K.textDim, spacing: 0 });
    });
    st.world.standups.forEach((s) => {
      c.save();
      if (s.lit || s.flash > 0) glowStroke(c, K.amber, s.lit ? 0.5 : s.flash);
      drawBar(c, s, C.standupHalf, s.lit || s.flash > 0 ? K.amber : K.teal, s.lit ? 'rgba(240,179,91,0.55)' : '#20344a', 1);
      c.restore();
    });
    for (const l of st.world.lanes) {
      const skill = st.skillActive && st.skillLane === l.idx && st.mode === 'play';
      c.save();
      c.lineWidth = 1.5;
      if (l.lit || l.flash > 0) glowStroke(c, K.amber, 0.6);
      c.beginPath(); c.arc(l.x, l.y, 6, 0, Math.PI * 2);
      c.fillStyle = l.lit ? K.amber : 'rgba(0,0,0,0.25)'; c.fill();
      c.strokeStyle = l.lit ? K.amber : K.tealDim; c.stroke();
      c.restore();
      if (skill) {
        c.strokeStyle = K.amber; c.globalAlpha = 0.55 + 0.45 * Math.sin(t * 10); c.lineWidth = 1.5;
        c.beginPath(); c.arc(l.x, l.y, 10.5, 0, Math.PI * 2); c.stroke(); c.globalAlpha = 1;
      }
    }
    if (st.skillActive && st.mode === 'play') label(c, 'SKILL SHOT', st.world.lanes[st.skillLane].x, 180, { size: 7, color: K.amber });
  }

  function drawSaucer(c, st, t) {
    const s = st.world.saucer;
    c.fillStyle = '#0d141d';
    c.beginPath(); c.arc(s.x, s.y, s.r, 0, Math.PI * 2); c.fill();
    c.save();
    const lit = s.lit;
    if (lit || s.flash > 0) glowStroke(c, K.amber, lit ? 0.5 + 0.5 * Math.sin(t * 5) : s.flash);
    c.strokeStyle = lit || s.flash > 0 ? K.amber : K.teal; c.lineWidth = 2;
    c.beginPath(); c.arc(s.x, s.y, s.r, 0, Math.PI * 2); c.stroke();
    c.restore();
    label(c, 'DRIFT GATE', s.x + 4, s.y - 28, { size: 8, color: lit ? K.amber : K.textDim });
    if (lit) label(c, 'LOCK', s.x, s.y + 1, { size: 7, color: K.amber, spacing: 1 });
  }

  function drawRamp(c, st, t) {
    const A = st.world.railA, B = st.world.railB;
    const band = A.concat(B.slice().reverse());
    pathPoly(c, band, true);
    c.fillStyle = st.rampLit ? 'rgba(240,179,91,0.10)' : 'rgba(94,196,184,0.08)'; c.fill();
    c.lineWidth = 2; c.lineCap = 'round';
    c.strokeStyle = st.rampLit ? 'rgba(240,179,91,0.75)' : 'rgba(94,196,184,0.6)';
    pathPoly(c, A, false); c.stroke();
    pathPoly(c, B, false); c.stroke();
    // entrance chevrons light in sequence when the ramp is lit
    const n = 3;
    for (let i = 0; i < n; i++) {
      const y = C.ramp.mouthY - 24 - i * 15, mx = (C.ramp.mouthX[0] + C.ramp.mouthX[1]) / 2 + 6 + i * 5;
      const on = st.rampLit ? ((Math.floor(t * 6) % n) === i ? 1 : 0.35) : 0.3;
      c.strokeStyle = st.rampLit ? K.amber : K.teal; c.globalAlpha = on; c.lineWidth = 2;
      c.beginPath(); c.moveTo(mx - 8, y + 6); c.lineTo(mx, y); c.lineTo(mx + 8, y + 6); c.stroke();
    }
    c.globalAlpha = 1;
    label(c, 'POWER SLIDE RAMP', 401, 380, { rot: -Math.PI / 2 + 0.04, size: 8, color: st.rampLit ? K.amber : K.textDim });
  }

  function drawInserts(c, st, t) {
    // multiplier ladder
    for (let i = 2; i <= 5; i++) {
      const x = 240 + (i - 3.5) * 30, y = 548, on = st.mult >= i;
      c.beginPath(); c.arc(x, y, 9, 0, Math.PI * 2);
      c.fillStyle = on ? 'rgba(240,179,91,0.85)' : 'rgba(0,0,0,0.25)'; c.fill();
      c.strokeStyle = on ? K.amber : K.tealDim; c.lineWidth = 1; c.stroke();
      label(c, 'x' + i, x, y + 0.5, { size: 8, color: on ? '#1a1f27' : K.textDim, spacing: 0 });
    }
    label(c, 'MULTIPLIER', 240, 530, { size: 7, color: K.textDim });
    // bonus x and ball save
    label(c, 'BONUS x' + st.bonusX, 240, 572, { size: 7.5, color: st.bonusX > 1 ? K.amber : K.textDim });
    const save = st.ballSaveT > 0 && st.mode === 'play';
    c.beginPath(); c.arc(240, 742, 11, 0, Math.PI * 2);
    c.fillStyle = save ? (Math.sin(t * 8) > -0.3 ? 'rgba(240,179,91,0.85)' : 'rgba(240,179,91,0.3)') : 'rgba(0,0,0,0.25)'; c.fill();
    c.strokeStyle = save ? K.amber : K.tealDim; c.lineWidth = 1; c.stroke();
    label(c, 'SAVE', 240, 742.5, { size: 6.5, color: save ? '#1a1f27' : K.textDim, spacing: 0.5 });
    if (st.multiball) label(c, 'MULTIBALL', 240, 596, { size: 9, color: K.amber, spacing: 3 });
  }

  function drawFlipper(c, f, side) {
    const tip = Table.flipperTip(f);
    const a = Math.atan2(tip[1] - f.y, tip[0] - f.x);
    const rb = C.flipper.rBase, rt = C.flipper.rTip, L = f.len;
    c.save();
    c.translate(f.x, f.y); c.rotate(a);
    c.beginPath();
    c.arc(0, 0, rb, Math.PI / 2, Math.PI * 1.5);
    c.lineTo(L, -rt);
    c.arc(L, 0, rt, -Math.PI / 2, Math.PI / 2);
    c.closePath();
    c.fillStyle = side === 'left' ? '#4faea3' : '#d9a253';
    c.fill();
    c.strokeStyle = side === 'left' ? '#8fe0d6' : '#f6cf8f'; c.lineWidth = 1.2; c.stroke();
    c.fillStyle = '#1a2534'; c.beginPath(); c.arc(0, 0, 3, 0, Math.PI * 2); c.fill();
    c.restore();
  }

  function drawBall(c, b) {
    const tr = b.trail;
    for (let i = 0; i < tr.length; i += 2) {
      const k = (i / tr.length);
      c.globalAlpha = k * 0.22;
      c.fillStyle = K.teal;
      c.beginPath(); c.arc(tr[i], tr[i + 1], C.physics.ballR * (0.5 + 0.5 * k), 0, Math.PI * 2); c.fill();
    }
    c.globalAlpha = 1;
    const R = C.physics.ballR * (b.layer === 1 ? 1.08 : 1);
    const g = c.createRadialGradient(b.x - 3, b.y - 3, 1, b.x, b.y, R);
    g.addColorStop(0, '#ffffff'); g.addColorStop(0.5, '#c8d2dc'); g.addColorStop(1, '#6d7a88');
    c.fillStyle = g;
    c.beginPath(); c.arc(b.x, b.y, R, 0, Math.PI * 2); c.fill();
    c.strokeStyle = 'rgba(15,20,28,0.6)'; c.lineWidth = 0.8; c.stroke();
  }

  function drawPlunger(c, st) {
    const ch = st.plunger.charge;
    const y = 781 + ch * 14;
    c.fillStyle = K.wall; c.fillRect(440, y, 15, 5);
    c.fillStyle = K.wallSoft; c.fillRect(445.5, y + 5, 4, 12);
    if (st.plunger.charging || ch > 0) {
      c.fillStyle = 'rgba(0,0,0,0.35)'; c.fillRect(474, 620, 4, 150);
      c.fillStyle = K.amber; c.fillRect(474, 770 - 150 * ch, 4, 150 * ch);
    }
  }

  function drawFloaters(c, st) {
    for (const f of st.floaters) {
      c.globalAlpha = Math.min(1, f.t * 2);
      label(c, f.text, f.x, f.y, { size: f.amber ? 10 : 9, color: f.amber ? K.amber : K.text, weight: 700, spacing: 0.5 });
    }
    c.globalAlpha = 1;
  }

  function drawBanner(c, st) {
    const b = st.banner;
    if (!b) return;
    const k = Math.min(1, (b.max - b.t) * 6, b.t * 4);
    c.globalAlpha = k;
    roundRect(c, 110, 420, 260, b.sub ? 62 : 46, 12);
    c.fillStyle = 'rgba(13,19,28,0.88)'; c.fill();
    c.strokeStyle = 'rgba(240,179,91,0.6)'; c.lineWidth = 1; c.stroke();
    label(c, b.text, 240, b.sub ? 444 : 443, { size: 18, color: K.amber, weight: 700, spacing: 3 });
    if (b.sub) label(c, b.sub.toUpperCase(), 240, 467, { size: 8, color: K.teal });
    c.globalAlpha = 1;
  }

  function fmt(n) { return Math.floor(n).toLocaleString('en-US'); }

  function drawHud(c, st) {
    c.fillStyle = K.page; c.fillRect(0, 0, C.W, C.HUD_H);
    label(c, 'SCORE', 24, 20, { align: 'left', size: 8.5 });
    label(c, fmt(st.score), 24, 46, { align: 'left', size: 26, weight: 600, color: K.text, spacing: 0.5 });
    label(c, 'NEON', 240, 19, { size: 10, color: K.textDim, spacing: 6, weight: 500 });
    label(c, 'DRIFT', 240, 40, { size: 22, color: K.teal, spacing: 7, weight: 500 });
    label(c, 'PINBALL', 240, 60, { size: 7, color: K.textDim, spacing: 4 });
    label(c, 'HI-SCORE', 456, 20, { align: 'right', size: 8.5 });
    label(c, fmt(Math.max(st.high, st.score)), 456, 42, { align: 'right', size: 15, color: K.text, spacing: 0.5 });
    // balls: filled = still to play
    const total = st.ballsTotal;
    for (let i = 0; i < total; i++) {
      const x = 456 - (total - 1 - i) * 13, used = st.mode === 'play' ? i < st.ball - 1 : st.mode === 'over';
      const cur = st.mode === 'play' && i === st.ball - 1;
      c.beginPath(); c.arc(x, 62, 4, 0, Math.PI * 2);
      c.fillStyle = cur ? K.amber : used ? 'rgba(0,0,0,0)' : K.teal; c.fill();
      c.strokeStyle = cur ? K.amber : K.tealDim; c.lineWidth = 1; c.stroke();
    }
    label(c, 'BALL', 456 - total * 13 - 4, 62.5, { align: 'right', size: 7 });
    if (st.mult > 1 || st.combo > 1) {
      const txt = (st.mult > 1 ? 'x' + st.mult + ' MULT' : '') + (st.mult > 1 && st.combo > 1 ? '   ' : '') + (st.combo > 1 && st.time - st.lastHitT < C.scoring.comboWindow ? 'COMBO ' + st.combo : '');
      label(c, txt, 24, 66, { align: 'left', size: 8, color: K.amber });
    }
    if (st.tilted) label(c, 'TILT', 156, 22, { size: 11, color: K.amber, spacing: 3 });
  }

  function drawFooter(c) {
    const y = C.HUD_H + C.H + C.FOOT_H / 2;
    label(c, 'Z / ←  LEFT  ·  X / →  RIGHT  ·  HOLD SPACE  LAUNCH  ·  N  NUDGE  ·  P  PAUSE  ·  M  MUTE', 240, y, { size: 7.5, color: K.textDim, spacing: 1 });
  }

  function panel(c, h, y0, dim) {
    c.fillStyle = 'rgba(9,13,19,' + (dim == null ? 0.55 : dim) + ')'; c.fillRect(4, 4, C.W - 8, C.H - 4);
    roundRect(c, 70, y0 || 230, 340, h, 16);
    c.fillStyle = 'rgba(16,23,33,0.92)'; c.fill();
    c.strokeStyle = 'rgba(94,196,184,0.4)'; c.lineWidth = 1; c.stroke();
  }

  function drawAttract(c, st, t) {
    panel(c, 232, 318, 0.18);
    label(c, 'NEON', 240, 344, { size: 12, color: K.textDim, spacing: 10, weight: 500 });
    label(c, 'DRIFT', 240, 374, { size: 34, color: K.teal, spacing: 12, weight: 500 });
    label(c, 'HIGH SCORE  ' + fmt(st.high), 240, 406, { size: 11, color: K.amber, spacing: 2 });
    const rules = [
      'Clipping Points \u2192 multiplier  \u00b7  Apex Targets \u2192 lock lit',
      'Drift Gate lock \u2192 multiball + jackpot',
      'Power Slide Ramp, Drift Orbit, Racing Line lanes',
    ];
    rules.forEach((r, i) => label(c, r, 240, 434 + i * 17, { size: 8.5, color: K.text, spacing: 0.3, weight: 500 }));
    c.globalAlpha = 0.6 + 0.4 * Math.sin(t * 3);
    label(c, 'PRESS ENTER  OR  CLICK TO START', 240, 506, { size: 10.5, color: K.amber, spacing: 3 });
    c.globalAlpha = 1;
    label(c, 'Z / X  flippers  \u00b7  hold SPACE to launch', 240, 530, { size: 8, color: K.textDim, spacing: 1 });
  }

  function drawOver(c, st, t) {
    panel(c, 200);
    label(c, 'GAME OVER', 240, 272, { size: 22, color: K.text, spacing: 6 });
    label(c, fmt(st.score), 240, 314, { size: 32, color: K.teal, spacing: 1 });
    if (st.newHigh) {
      c.globalAlpha = 0.6 + 0.4 * Math.sin(t * 5);
      label(c, 'NEW HIGH SCORE', 240, 352, { size: 14, color: K.amber, spacing: 4 });
      c.globalAlpha = 1;
    } else label(c, 'HIGH SCORE  ' + fmt(st.high), 240, 352, { size: 11, color: K.amber, spacing: 2 });
    label(c, 'PRESS ENTER TO DRIFT AGAIN', 240, 400, { size: 10, color: K.textDim, spacing: 2 });
  }

  function drawEndBonus(c, st) {
    const e = st.endBonus;
    roundRect(c, 110, 400, 260, 86, 12);
    c.fillStyle = 'rgba(13,19,28,0.92)'; c.fill();
    c.strokeStyle = 'rgba(94,196,184,0.5)'; c.lineWidth = 1; c.stroke();
    label(c, 'END OF BALL BONUS', 240, 422, { size: 9, color: K.textDim, spacing: 2 });
    label(c, fmt(e.shown), 240, 450, { size: 24, color: K.amber });
    label(c, 'BONUS x' + e.bonusX, 240, 474, { size: 8, color: K.teal });
  }

  function frame(st, t, dt) {
    const c = ctx;
    if (!staticLayer) staticLayer = buildStatic(st.world);
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.drawImage(staticLayer, 0, 0);
    c.setTransform(scale * dpr, 0, 0, scale * dpr, 0, 0);
    shake = Math.max(0, shake - dt * 30);
    const sx = shake > 0.2 ? Math.sin(t * 91) * shake * 0.6 : 0, sy = shake > 0.2 ? Math.cos(t * 77) * shake * 0.6 : 0;
    c.save();
    c.translate(sx, C.HUD_H + sy);
    drawInserts(c, st, t);
    drawSlings(c, st);
    drawTargets(c, st, t);
    drawSaucer(c, st, t);
    drawBumpers(c, st, t);
    for (const b of st.balls) if (b.layer === 0) drawBall(c, b);
    drawRamp(c, st, t);
    for (const b of st.balls) if (b.layer === 1) drawBall(c, b);
    drawFlipper(c, st.world.flippers[0], 'left');
    drawFlipper(c, st.world.flippers[1], 'right');
    drawPlunger(c, st);
    Particles.draw(c, K);
    drawFloaters(c, st);
    if (st.endBonus) drawEndBonus(c, st); else drawBanner(c, st);
    if (st.mode === 'attract') drawAttract(c, st, t);
    if (st.mode === 'over') drawOver(c, st, t);
    if (st.paused) { panel(c, 80); label(c, 'PAUSED', 240, 270, { size: 20, color: K.text, spacing: 6 }); label(c, 'P TO RESUME', 240, 294, { size: 8 }); }
    c.restore();
    drawHud(c, st);
    drawFooter(c);
  }

  return { init, resize, frame, addShake, VIEW_H };
})();
