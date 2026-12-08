'use strict';
// Canvas drawing only. A cached static playfield (field, raised rails, flow arrows, labels),
// then per frame: lit inserts, targets, bumpers, ball trails / lightning, balls, the glass ramp,
// flippers, HUD and overlays. Calm palette (slate, teal, amber); depth comes from shadows,
// bevels and specular highlights rather than extra colours.
const Render = (() => {
  const C = CONFIG, K = C.colors;
  const VIEW_H = C.HUD_H + C.H + C.FOOT_H;
  const SANS = 'system-ui, -apple-system, "Segoe UI", Roboto, Helvetica, Arial, sans-serif';
  const TAU = Math.PI * 2;
  let canvas, ctx, staticLayer = null, scale = 1, dpr = 1, shake = 0;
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
    staticLayer = null;
  }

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
    if (o.glow) { c.shadowColor = o.glow; c.shadowBlur = 8; }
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

  // A raised, glossy rail: soft cast shadow, dark base, lit body, specular line offset to the
  // upper-left (the table's light comes from the top-left).
  function tube(c, pts, w, tone, lift) {
    const L = lift == null ? 1 : lift;
    c.save();
    c.lineCap = 'round'; c.lineJoin = 'round';
    c.shadowColor = 'rgba(0,0,0,0.65)'; c.shadowBlur = 5 * L; c.shadowOffsetX = 2 * L; c.shadowOffsetY = 3.5 * L;
    c.strokeStyle = tone.dark; c.lineWidth = w + 2.5;
    pathPoly(c, pts); c.stroke();
    c.shadowColor = 'transparent';
    c.strokeStyle = tone.mid; c.lineWidth = w;
    pathPoly(c, pts); c.stroke();
    c.translate(-w * 0.16, -w * 0.2);
    c.strokeStyle = tone.hi; c.globalAlpha = 0.85; c.lineWidth = Math.max(1.1, w * 0.3);
    pathPoly(c, pts); c.stroke();
    c.restore();
  }

  // Metal stud (posts, pivots): shadow, radial-lit body, rim.
  function stud(c, x, y, r, tone) {
    c.save();
    c.shadowColor = 'rgba(0,0,0,0.6)'; c.shadowBlur = 4; c.shadowOffsetX = 1.5; c.shadowOffsetY = 2.5;
    const g = c.createRadialGradient(x - r * 0.4, y - r * 0.5, r * 0.1, x, y, r);
    g.addColorStop(0, tone.hi); g.addColorStop(0.55, tone.mid); g.addColorStop(1, tone.dark);
    c.fillStyle = g; c.beginPath(); c.arc(x, y, r, 0, TAU); c.fill();
    c.restore();
  }

  function chevron(c, x, y, ang, size, color, a, w) {
    c.save();
    c.translate(x, y); c.rotate(ang);
    c.globalAlpha = a;
    c.strokeStyle = color; c.lineWidth = w || 2.4; c.lineCap = 'round'; c.lineJoin = 'round';
    c.beginPath(); c.moveTo(-size * 0.6, -size); c.lineTo(size * 0.6, 0); c.lineTo(-size * 0.6, size); c.stroke();
    c.restore();
  }

  // ---- static playfield, rendered once per resize ----
  function buildStatic(world) {
    const cv = document.createElement('canvas');
    cv.width = canvas.width; cv.height = canvas.height;
    const c = cv.getContext('2d');
    c.setTransform(scale * dpr, 0, 0, scale * dpr, 0, 0);
    c.fillStyle = K.page; c.fillRect(0, 0, C.W, VIEW_H);
    c.translate(0, C.HUD_H);

    // cabinet bezel: beveled frame
    roundRect(c, 3, 3, C.W - 6, C.H - 1, 20);
    const bz = c.createLinearGradient(0, 0, C.W, C.H);
    bz.addColorStop(0, '#24324a'); bz.addColorStop(0.5, K.bezel); bz.addColorStop(1, '#0b1018');
    c.fillStyle = bz; c.fill();
    c.strokeStyle = 'rgba(160,190,220,0.28)'; c.lineWidth = 1.5; c.stroke();

    // playfield: vertical gradient, centre light pool, inner shadow at the edges
    const field = world.arch.map((p) => [p[0], p[1]]).concat([[470, 800], [60, 800]]);
    const g = c.createLinearGradient(0, 30, 0, 800);
    g.addColorStop(0, K.fieldTop); g.addColorStop(1, K.fieldBot);
    pathPoly(c, field, true); c.fillStyle = g; c.fill();
    c.save();
    pathPoly(c, field, true); c.clip();
    const pool = c.createRadialGradient(235, 380, 20, 235, 400, 330);
    pool.addColorStop(0, 'rgba(110,190,200,0.12)'); pool.addColorStop(1, 'rgba(110,190,200,0)');
    c.fillStyle = pool; c.fillRect(40, 0, 440, 800);
    // fine engineering grid, barely there, so the floor reads as a surface
    c.strokeStyle = 'rgba(150,190,220,0.045)'; c.lineWidth = 1;
    for (let x = 60; x < 470; x += 24) { c.beginPath(); c.moveTo(x, 0); c.lineTo(x, 800); c.stroke(); }
    for (let y = 30; y < 800; y += 24) { c.beginPath(); c.moveTo(40, y); c.lineTo(480, y); c.stroke(); }
    // inner shadow: a thick blurred dark stroke along the field edge, clipped inside
    c.shadowColor = 'rgba(0,0,0,0.9)'; c.shadowBlur = 26;
    c.strokeStyle = 'rgba(0,0,0,0.55)'; c.lineWidth = 22;
    pathPoly(c, field, true); c.stroke();
    c.restore();

    // out-of-play pockets and the plunger lane sit lower: darker, with a top shadow
    c.fillStyle = 'rgba(4,7,12,0.55)';
    pathPoly(c, [[60, 585], [90, 622], [90, 800], [60, 800]], true); c.fill();
    pathPoly(c, [[425, 585], [390, 622], [390, 800], [425, 800]], true); c.fill();
    const lane = c.createLinearGradient(425, 0, 470, 0);
    lane.addColorStop(0, 'rgba(0,0,0,0.5)'); lane.addColorStop(0.5, 'rgba(20,30,44,0.2)'); lane.addColorStop(1, 'rgba(0,0,0,0.5)');
    c.fillStyle = lane; c.fillRect(425, 205, 45, 575);

    // inlane/apron floor glow strips (where the ball returns to the flippers)
    for (const [x0, x1] of [[119, 146], [334, 361]]) {
      const s = c.createLinearGradient(0, 600, 0, 690);
      s.addColorStop(0, 'rgba(94,196,184,0)'); s.addColorStop(1, 'rgba(94,196,184,0.13)');
      c.fillStyle = s; c.fillRect(x0 + 2, 600, x1 - x0 - 4, 75);
    }

    // the "racing line": a soft lit sweep through the table, the ideal ball path
    c.save();
    c.lineCap = 'round';
    c.strokeStyle = 'rgba(94,196,184,0.06)'; c.lineWidth = 22;
    c.beginPath(); c.moveTo(120, 560); c.bezierCurveTo(150, 380, 330, 420, 360, 200); c.stroke();
    c.strokeStyle = 'rgba(143,240,227,0.16)'; c.lineWidth = 1.6; c.setLineDash([2, 9]);
    c.beginPath(); c.moveTo(120, 560); c.bezierCurveTo(150, 380, 330, 420, 360, 200); c.stroke();
    c.setLineDash([]);
    c.restore();

    // sling bodies: raised plastic with a gradient top and a shadow
    for (const s of world.slings) {
      c.save();
      c.shadowColor = 'rgba(0,0,0,0.6)'; c.shadowBlur = 6; c.shadowOffsetX = 2; c.shadowOffsetY = 4;
      pathPoly(c, s.pts, true);
      const sg = c.createLinearGradient(s.pts[0][0], s.pts[0][1], s.pts[2][0], s.pts[2][1]);
      sg.addColorStop(0, '#2c4058'); sg.addColorStop(1, '#16202d');
      c.fillStyle = sg; c.fill();
      c.restore();
      c.save(); pathPoly(c, s.pts, true); c.clip();
      c.strokeStyle = 'rgba(200,225,245,0.25)'; c.lineWidth = 3; pathPoly(c, s.pts, true); c.stroke();
      c.restore();
      tube(c, [s.pts[0], s.pts[1], s.pts[2]], 3, K.steel, 0.8);
    }

    // rails: steel outer walls, teal guide rails (orbit wall and inlane guides) so the paths read
    tube(c, world.arch, 4.5, K.steel);
    C.walls.forEach((w, i) => tube(c, w, i >= 2 && i <= 4 ? 4.5 : 4, i >= 2 && i <= 4 ? K.guide : K.steel));
    for (const s of world.segs) {
      if (s.layer !== 0) continue;
      if (s.kind === 'post') tube(c, [[s.ax, s.ay], [s.bx, s.by]], 5.5, K.steel, 1.2);
      if (s.kind === 'gate') tube(c, [[s.ax, s.ay], [s.bx, s.by]], 2.5, K.guide, 0.6);
    }
    for (const ci of world.circles) if (ci.kind === 'post') stud(c, ci.x, ci.y, ci.r + 1, K.steel);

    // saucer chute: a dashed guide groove
    c.save();
    c.strokeStyle = 'rgba(143,240,227,0.45)'; c.lineWidth = 1.8; c.setLineDash([4, 4]); c.lineCap = 'round';
    c.beginPath(); c.moveTo(world.saucer.x + 14, world.saucer.y + 9); c.quadraticCurveTo(340, 128, C.chuteExit[0], C.chuteExit[1]); c.stroke();
    c.restore();

    // flow arrows: orbit (up the left channel), lanes (down into the chicane), plunger lane (up)
    for (let i = 0; i < 4; i++) chevron(c, 80, 372 - i * 26, -Math.PI / 2, 6, K.tealBright, 0.35 + i * 0.15, 2.6);
    chevron(c, 92, 205, -Math.PI * 0.72, 5, K.tealBright, 0.8, 2.4);
    for (const x of C.lanes) chevron(c, x, 178, Math.PI / 2, 4.2, K.tealBright, 0.7, 2.2);
    for (let i = 0; i < 4; i++) chevron(c, 447.5, 620 - i * 34, -Math.PI / 2, 6, K.amber, 0.25 + i * 0.17, 2.6);
    chevron(c, 448, 228, -Math.PI * 0.82, 5, K.amber, 0.85, 2.4);

    // labels: bright, heavy, haloed
    label(c, 'RACING LINE', 210, 122, { size: 9, color: K.textDim, spacing: 2 });
    label(c, 'DRIFT GATE ORBIT', 80, 470, { rot: -Math.PI / 2, size: 8.5, color: K.tealBright, spacing: 1.8 });
    label(c, 'CLIPPING POINTS', 152, 488, { size: 9, rot: 0.08 });
    label(c, 'APEX TARGETS', 326, 466, { size: 9, rot: -0.75 });
    label(c, 'CHICANE', 240, 342, { size: 9, color: 'rgba(170,192,214,0.85)' });
    label(c, 'KERB', 158, 625, { size: 7.5, rot: 1.2, color: K.text });
    label(c, 'KERB', 322, 625, { size: 7.5, rot: -1.2, color: K.text });
    label(c, 'INSIDE LINE', 134, 612, { size: 7, rot: -Math.PI / 2, spacing: 1, color: K.tealBright });
    label(c, 'INSIDE LINE', 346, 600, { size: 7, rot: Math.PI / 2, spacing: 1, color: K.tealBright });
    label(c, 'RUN-OFF', 104, 720, { size: 7, rot: -Math.PI / 2, spacing: 1 });
    label(c, 'RUN-OFF', 376, 720, { size: 7, rot: Math.PI / 2, spacing: 1 });
    label(c, 'LAUNCH', 447.5, 700, { size: 8, rot: -Math.PI / 2, spacing: 2.5, color: K.amber });
    label(c, 'DRAIN', 240, 792, { size: 7.5, color: 'rgba(157,177,197,0.6)', spacing: 3 });
    return cv;
  }

  // ---- dynamic pieces ----
  function glow(c, color, strength) { c.shadowColor = color; c.shadowBlur = 12 * strength; c.shadowOffsetX = 0; c.shadowOffsetY = 0; }

  function drawBumpers(c, st, t) {
    for (const b of st.world.bumpers) {
      const jack = st.multiball && st.jackpotLit && b.idx === 1;
      const f = b.flash;
      const lit = jack || f > 0;
      const acc = lit ? K.amber : K.teal, accB = lit ? K.amberBright : K.tealBright;
      const pulse = jack ? 0.6 + 0.4 * Math.sin(t * 6) : f;
      // underglow pool on the floor
      const ug = c.createRadialGradient(b.x, b.y + 4, b.r * 0.6, b.x, b.y + 4, b.r * 2.1);
      ug.addColorStop(0, alpha(acc, 0.22 + 0.3 * pulse)); ug.addColorStop(1, alpha(acc, 0));
      c.fillStyle = ug; c.beginPath(); c.arc(b.x, b.y + 4, b.r * 2.1, 0, TAU); c.fill();
      // skirt with cast shadow
      c.save();
      c.shadowColor = 'rgba(0,0,0,0.7)'; c.shadowBlur = 8; c.shadowOffsetX = 3; c.shadowOffsetY = 6;
      const sk = c.createLinearGradient(b.x, b.y - b.r, b.x, b.y + b.r);
      sk.addColorStop(0, '#5a718b'); sk.addColorStop(0.5, '#2a394b'); sk.addColorStop(1, '#141c27');
      c.fillStyle = sk; c.beginPath(); c.arc(b.x, b.y, b.r, 0, TAU); c.fill();
      c.restore();
      // lit ring around the skirt
      c.save();
      glow(c, accB, 0.5 + pulse);
      c.strokeStyle = acc; c.lineWidth = 3;
      c.beginPath(); c.arc(b.x, b.y, b.r - 3, 0, TAU); c.stroke();
      c.restore();
      // cap: domed, lit from the top-left
      const cr = b.r - 7 + f * 1.5;
      const cap = c.createRadialGradient(b.x - cr * 0.35, b.y - cr * 0.45, cr * 0.1, b.x, b.y, cr);
      cap.addColorStop(0, lit ? '#6a5a3e' : '#4a6582'); cap.addColorStop(0.7, lit ? '#3b3020' : '#24354a'); cap.addColorStop(1, '#151e2a');
      c.fillStyle = cap; c.beginPath(); c.arc(b.x, b.y, cr, 0, TAU); c.fill();
      c.lineWidth = 1.5;
      c.strokeStyle = 'rgba(220,235,250,0.45)'; c.beginPath(); c.arc(b.x, b.y, cr, Math.PI * 1.05, Math.PI * 1.75); c.stroke();
      c.strokeStyle = 'rgba(0,0,0,0.6)'; c.beginPath(); c.arc(b.x, b.y, cr, Math.PI * 0.05, Math.PI * 0.75); c.stroke();
      // inner accent ring + gloss
      c.strokeStyle = alpha(accB, 0.75 + 0.25 * pulse); c.lineWidth = 2;
      c.beginPath(); c.arc(b.x, b.y, cr - 4, 0, TAU); c.stroke();
      c.fillStyle = 'rgba(255,255,255,0.22)';
      c.beginPath(); c.ellipse(b.x - cr * 0.3, b.y - cr * 0.5, cr * 0.45, cr * 0.2, -0.5, 0, TAU); c.fill();
      label(c, jack ? 'JACKPOT' : '100', b.x, b.y + 1, { size: jack ? 7.5 : 11, color: jack ? K.amberBright : K.text, spacing: jack ? 1 : 0.5 });
    }
  }

  function drawSlings(c, st) {
    for (const s of st.world.slings) {
      const p = s.pts, f = s.flash;
      c.save();
      if (f > 0) glow(c, K.amberBright, f);
      tube(c, [p[0], p[2]], 4.5, f > 0 ? K.gold : K.guide, 0.7);
      c.restore();
    }
  }

  // 3D block target: cast shadow, gradient body, specular top edge, coloured strike face.
  function drawBlock(c, ref, half, h, body, face, edgeHi, a) {
    c.save();
    c.translate(ref.x, ref.y); c.rotate(ref.ang);
    c.globalAlpha = a;
    c.save();
    c.shadowColor = 'rgba(0,0,0,0.7)'; c.shadowBlur = 5; c.shadowOffsetX = 2; c.shadowOffsetY = 3.5;
    roundRect(c, -half, -h / 2, half * 2, h, 3);
    const g = c.createLinearGradient(0, -h / 2, 0, h / 2);
    g.addColorStop(0, body[0]); g.addColorStop(1, body[1]);
    c.fillStyle = g; c.fill();
    c.restore();
    c.strokeStyle = 'rgba(0,0,0,0.55)'; c.lineWidth = 1; roundRect(c, -half, -h / 2, half * 2, h, 3); c.stroke();
    c.strokeStyle = edgeHi; c.lineWidth = 1.4;
    c.beginPath(); c.moveTo(-half + 3, -h / 2 + 1.2); c.lineTo(half - 3, -h / 2 + 1.2); c.stroke();
    if (face) {
      c.strokeStyle = face; c.lineWidth = 3; c.lineCap = 'round';
      c.beginPath(); c.moveTo(-half + 3, h / 2 - 1.6); c.lineTo(half - 3, h / 2 - 1.6); c.stroke();
    }
    c.restore();
  }

  function drawTargets(c, st, t) {
    st.world.drops.forEach((d) => {
      if (d.down) {
        // dropped: a dark slot in the floor
        c.save(); c.translate(d.x, d.y); c.rotate(d.ang);
        roundRect(c, -C.dropHalf, -3, C.dropHalf * 2, 6, 3);
        c.fillStyle = 'rgba(0,0,0,0.55)'; c.fill();
        c.strokeStyle = alpha(K.teal, 0.35); c.lineWidth = 1; c.stroke();
        c.restore();
      } else {
        c.save();
        if (d.flash > 0) glow(c, K.amberBright, d.flash);
        drawBlock(c, d, C.dropHalf, 12, d.flash > 0 ? ['#ffd596', '#a86f2a'] : ['#4d7390', '#1d2d40'], d.flash > 0 ? K.amberBright : K.amber, 'rgba(220,240,255,0.7)', 1);
        c.restore();
      }
      label(c, String(d.idx + 1), d.x + Math.sin(d.ang) * 16, d.y - Math.cos(d.ang) * 16, { size: 8, color: d.down ? K.amber : K.textDim, spacing: 0 });
    });
    st.world.standups.forEach((s) => {
      c.save();
      const on = s.lit || s.flash > 0;
      if (on) glow(c, K.amberBright, s.lit ? 0.7 : s.flash);
      drawBlock(c, s, C.standupHalf, 11, on ? ['#ffd596', '#b9792e'] : ['#4d7390', '#1d2d40'], on ? '#fff1d6' : K.teal, 'rgba(220,240,255,0.7)', 1);
      c.restore();
    });
    for (const l of st.world.lanes) {
      const skill = st.skillActive && st.skillLane === l.idx && st.mode === 'play';
      // recessed rollover insert: dark well + lens
      c.save();
      c.fillStyle = 'rgba(0,0,0,0.55)'; c.beginPath(); c.arc(l.x, l.y, 8, 0, TAU); c.fill();
      if (l.lit || l.flash > 0) glow(c, K.amberBright, 0.9);
      const lg = c.createRadialGradient(l.x - 2, l.y - 2, 0.5, l.x, l.y, 6.5);
      if (l.lit) { lg.addColorStop(0, '#fff1d6'); lg.addColorStop(0.5, K.amber); lg.addColorStop(1, '#8a5d24'); }
      else { lg.addColorStop(0, '#4f6f8c'); lg.addColorStop(1, '#16212e'); }
      c.fillStyle = lg; c.beginPath(); c.arc(l.x, l.y, 6.5, 0, TAU); c.fill();
      c.restore();
      c.strokeStyle = l.lit ? K.amberBright : alpha(K.teal, 0.7); c.lineWidth = 1.5;
      c.beginPath(); c.arc(l.x, l.y, 7.5, 0, TAU); c.stroke();
      if (skill) {
        c.save(); glow(c, K.amberBright, 1);
        c.strokeStyle = K.amberBright; c.globalAlpha = 0.6 + 0.4 * Math.sin(t * 10); c.lineWidth = 2.2;
        c.beginPath(); c.arc(l.x, l.y, 11.5, 0, TAU); c.stroke(); c.restore();
      }
    }
    if (st.skillActive && st.mode === 'play') label(c, 'SKILL SHOT', st.world.lanes[st.skillLane].x, 192, { size: 8, color: K.amberBright });
  }

  function drawSaucer(c, st, t) {
    const s = st.world.saucer, lit = s.lit;
    const on = lit || s.flash > 0;
    // bevelled rim
    c.save();
    c.shadowColor = 'rgba(0,0,0,0.6)'; c.shadowBlur = 6; c.shadowOffsetX = 2; c.shadowOffsetY = 3;
    const rim = c.createLinearGradient(s.x - s.r, s.y - s.r, s.x + s.r, s.y + s.r);
    rim.addColorStop(0, '#8aa2bb'); rim.addColorStop(0.5, '#34465b'); rim.addColorStop(1, '#121a24');
    c.fillStyle = rim; c.beginPath(); c.arc(s.x, s.y, s.r + 3, 0, TAU); c.fill();
    c.restore();
    // deep hole: dark centre, inner shadow on the top-left
    const hole = c.createRadialGradient(s.x + 3, s.y + 4, 1, s.x, s.y, s.r);
    hole.addColorStop(0, '#05080c'); hole.addColorStop(0.8, '#0c131c'); hole.addColorStop(1, '#1d2a38');
    c.fillStyle = hole; c.beginPath(); c.arc(s.x, s.y, s.r, 0, TAU); c.fill();
    c.save();
    if (on) glow(c, K.amberBright, lit ? 0.7 + 0.3 * Math.sin(t * 5) : s.flash);
    c.strokeStyle = on ? K.amber : K.teal; c.lineWidth = 2.6;
    c.beginPath(); c.arc(s.x, s.y, s.r - 1, 0, TAU); c.stroke();
    c.restore();
    label(c, 'DRIFT GATE', s.x + 4, s.y - 31, { size: 9, color: lit ? K.amberBright : K.textDim });
    if (lit) label(c, 'LOCK', s.x, s.y + 1, { size: 8, color: K.amberBright, spacing: 1 });
  }

  // Glass ramp: tinted band, raised glossy rails, running chevrons up the ramp; glows while a
  // ball rides it.
  function drawRamp(c, st, t) {
    const A = st.world.railA, B = st.world.railB;
    const riding = st.balls.some((b) => b.layer === 1);
    const tone = st.rampLit ? K.amber : K.teal;
    const band = A.concat(B.slice().reverse());
    c.save();
    c.shadowColor = 'rgba(0,0,0,0.55)'; c.shadowBlur = 14; c.shadowOffsetX = 4; c.shadowOffsetY = 8;
    pathPoly(c, band, true);
    c.fillStyle = alpha(tone, riding ? 0.2 : 0.11); c.fill();
    c.restore();
    if (riding) {
      c.save(); c.lineCap = 'round'; c.lineJoin = 'round';
      glow(c, st.rampLit ? K.amberBright : K.tealBright, 1.2);
      c.strokeStyle = alpha(st.rampLit ? K.amberBright : K.tealBright, 0.35); c.lineWidth = 10;
      pathPoly(c, C.ramp.path); c.stroke();
      c.restore();
    }
    const rail = st.rampLit ? K.gold : K.guide;
    tube(c, A, 4, rail, 1.6);
    tube(c, B, 4, rail, 1.6);
    // chevrons along the centreline pointing up the ramp (toward the exit), lit in sequence
    const P = C.ramp.path, top = C.ramp.mouthIndex;
    let k = 0;
    for (let i = top; i >= 2; i--) {
      const a = P[i], b = P[i - 1];
      const ang = Math.atan2(b[1] - a[1], b[0] - a[0]);
      const run = ((k - t * 8) % 7 + 7) % 7;
      const on = run < 1.2 ? 1 : 0.4;
      chevron(c, (a[0] + b[0]) / 2, (a[1] + b[1]) / 2, ang, 5.5, st.rampLit || riding ? K.amberBright : K.tealBright, on, 2.6);
      k++;
    }
    label(c, 'POWER SLIDE RAMP', 404, 370, { rot: -Math.PI / 2 + 0.03, size: 8.5, color: st.rampLit ? K.amberBright : K.tealBright, spacing: 1.8 });
  }

  // Orbit channel lights up while a ball is travelling it.
  function drawOrbitLight(c, st) {
    const inOrbit = st.balls.some((b) => !b.held && b.layer === 0 && b.x < 100 && b.y < 400 && b.y > 120);
    if (!inOrbit) return;
    c.save(); c.lineCap = 'round';
    glow(c, K.tealBright, 1.2);
    c.strokeStyle = alpha(K.tealBright, 0.3); c.lineWidth = 12;
    c.beginPath(); c.moveTo(80, 395); c.lineTo(80, 230); c.quadraticCurveTo(84, 150, 140, 95); c.stroke();
    c.restore();
  }

  function insertLamp(c, x, y, r, on, text, size) {
    c.save();
    c.fillStyle = 'rgba(0,0,0,0.55)'; c.beginPath(); c.arc(x, y, r + 2, 0, TAU); c.fill();
    if (on) glow(c, K.amberBright, 0.9);
    const g = c.createRadialGradient(x - r * 0.35, y - r * 0.4, 1, x, y, r);
    if (on) { g.addColorStop(0, '#fff1d6'); g.addColorStop(0.55, K.amber); g.addColorStop(1, '#8a5d24'); }
    else { g.addColorStop(0, '#3e5670'); g.addColorStop(1, '#141d29'); }
    c.fillStyle = g; c.beginPath(); c.arc(x, y, r, 0, TAU); c.fill();
    c.restore();
    c.strokeStyle = on ? K.amberBright : alpha(K.teal, 0.6); c.lineWidth = 1.3;
    c.beginPath(); c.arc(x, y, r, 0, TAU); c.stroke();
    label(c, text, x, y + 0.5, { size: size || 8, color: on ? '#2a1c08' : K.textDim, spacing: 0, halo: !on });
  }

  function drawInserts(c, st, t) {
    for (let i = 2; i <= 5; i++) insertLamp(c, 240 + (i - 3.5) * 30, 548, 10, st.mult >= i, 'x' + i, 8.5);
    label(c, 'MULTIPLIER', 240, 528, { size: 7.5, color: K.textDim, spacing: 2 });
    label(c, 'BONUS x' + st.bonusX, 240, 573, { size: 8.5, color: st.bonusX > 1 ? K.amberBright : K.textDim });
    const save = st.ballSaveT > 0 && st.mode === 'play';
    insertLamp(c, 240, 742, 12, save && Math.sin(t * 8) > -0.3, 'SAVE', 6.5);
    if (st.multiball) label(c, 'MULTIBALL', 240, 596, { size: 10, color: K.amberBright, spacing: 3, glow: K.amber });
  }

  function drawFlipper(c, f, side) {
    const tip = Table.flipperTip(f);
    const a = Math.atan2(tip[1] - f.y, tip[0] - f.x);
    const rb = C.flipper.rBase, rt = C.flipper.rTip, L = f.len;
    const tone = side === 'left' ? ['#b6f5ec', '#4faea3', '#1f5a54'] : ['#ffe3b0', '#d9a253', '#6e4a1c'];
    const shape = () => {
      c.beginPath();
      c.arc(0, 0, rb, Math.PI / 2, Math.PI * 1.5);
      c.lineTo(L, -rt);
      c.arc(L, 0, rt, -Math.PI / 2, Math.PI / 2);
      c.closePath();
    };
    c.save();
    c.translate(f.x, f.y); c.rotate(a);
    c.save();
    c.shadowColor = 'rgba(0,0,0,0.75)'; c.shadowBlur = 7;
    c.shadowOffsetX = 3 * scale * dpr; c.shadowOffsetY = 5 * scale * dpr;   // shadow offsets ignore the transform
    shape();
    const g = c.createLinearGradient(0, -rb, 0, rb);
    g.addColorStop(0, tone[0]); g.addColorStop(0.45, tone[1]); g.addColorStop(1, tone[2]);
    c.fillStyle = g; c.fill();
    c.restore();
    c.strokeStyle = 'rgba(0,0,0,0.6)'; c.lineWidth = 1.4; shape(); c.stroke();
    // specular streak along the top edge
    c.strokeStyle = 'rgba(255,255,255,0.75)'; c.lineWidth = 1.6; c.lineCap = 'round';
    c.beginPath(); c.moveTo(2, -rb + 2.6); c.lineTo(L - 4, -rt + 2); c.stroke();
    c.restore();
    stud(c, f.x, f.y, 3.6, K.steel);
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
    if (h.length > 18) h.shift();
    return h;
  }

  // Soft tapered trail for rolling balls.
  function drawTrail(c, pts, speed) {
    const n = pts.length;
    if (n < 2) return;
    const a = Math.min(0.55, 0.15 + speed / 2200);
    c.save(); c.lineCap = 'round';
    for (let i = 1; i < n; i++) {
      const k = i / (n - 1);
      c.strokeStyle = alpha(K.tealBright, a * k);
      c.lineWidth = C.physics.ballR * 1.6 * k;
      c.beginPath(); c.moveTo(pts[i - 1][0], pts[i - 1][1]); c.lineTo(pts[i][0], pts[i][1]); c.stroke();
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
        const steps = Math.max(1, Math.round(len / 7));
        for (let s = 0; s < steps; s++) {
          const u = s / steps, k = (i + u) / (path.length - 1);
          const amp = (3 + 6 * power) * (1 - k * 0.6);
          const j = (noise(i * 7 + s + bolt * 31, tick) - 0.5) * 2 * amp;
          zig.push([x0 + dx * u + nx * j, y0 + dy * u + ny * j, k]);
        }
      }
      const head = path[path.length - 1];
      zig.push([head[0], head[1], 1]);
      // outer glow, then hot core; tail fades
      for (const [w, col, al] of [[7 + 4 * power, K.teal, 0.22], [3.2, K.tealBright, 0.6], [1.4, '#fff4dc', 0.95]]) {
        c.lineWidth = w;
        for (let i = 1; i < zig.length; i++) {
          c.strokeStyle = alpha(col, al * power * (0.25 + 0.75 * zig[i][2]));
          c.beginPath(); c.moveTo(zig[i - 1][0], zig[i - 1][1]); c.lineTo(zig[i][0], zig[i][1]); c.stroke();
        }
      }
      // a short fork branching off the bolt
      if (zig.length > 4) {
        const m = zig[Math.floor(zig.length * (0.3 + 0.4 * noise(bolt, tick)))];
        const ang = noise(bolt + 5, tick) * TAU, fl = 6 + 10 * power;
        c.strokeStyle = alpha(K.amberBright, 0.7 * power); c.lineWidth = 1.3;
        c.beginPath(); c.moveTo(m[0], m[1]);
        c.lineTo(m[0] + Math.cos(ang) * fl * 0.5 + 3, m[1] + Math.sin(ang) * fl * 0.5 - 2);
        c.lineTo(m[0] + Math.cos(ang) * fl, m[1] + Math.sin(ang) * fl); c.stroke();
      }
    }
    c.restore();
  }

  function drawBall(c, b, t, idx) {
    const speed = Math.hypot(b.vx, b.vy);
    const pts = b.held ? [] : recordHistory(b);
    if (!b.held) {
      drawTrail(c, pts, speed);
      drawLightning(c, pts, speed, t, idx);
    }
    const R = C.physics.ballR * (b.layer === 1 ? 1.1 : 1);
    // contact shadow (further away when the ball is up on the ramp)
    const off = b.layer === 1 ? 6 : 3;
    c.fillStyle = 'rgba(0,0,0,0.45)';
    c.beginPath(); c.ellipse(b.x + off * 0.7, b.y + off, R * 0.95, R * 0.75, 0, 0, TAU); c.fill();
    // chrome: bright top-left, dark rim, horizon band, rim light from the teal floor
    const g = c.createRadialGradient(b.x - R * 0.35, b.y - R * 0.4, R * 0.1, b.x, b.y, R);
    g.addColorStop(0, '#ffffff'); g.addColorStop(0.35, '#dfe7ef'); g.addColorStop(0.75, '#7d8b9a'); g.addColorStop(1, '#2b3541');
    c.fillStyle = g;
    c.beginPath(); c.arc(b.x, b.y, R, 0, TAU); c.fill();
    c.strokeStyle = alpha(K.tealBright, 0.55); c.lineWidth = 1.2;
    c.beginPath(); c.arc(b.x, b.y, R - 0.6, Math.PI * 0.15, Math.PI * 0.85); c.stroke();
    c.fillStyle = 'rgba(255,255,255,0.95)';
    c.beginPath(); c.ellipse(b.x - R * 0.35, b.y - R * 0.42, R * 0.28, R * 0.18, -0.6, 0, TAU); c.fill();
  }

  function drawPlunger(c, st) {
    const ch = st.plunger.charge;
    const y = 781 + ch * 14;
    stud(c, 447.5, y + 2, 7, K.steel);
    c.fillStyle = K.wallSoft; c.fillRect(445.5, y + 7, 4, 12);
    if (st.plunger.charging || ch > 0) {
      roundRect(c, 473, 618, 6, 154, 3); c.fillStyle = 'rgba(0,0,0,0.5)'; c.fill();
      c.save(); glow(c, K.amberBright, 0.8);
      c.fillStyle = K.amber; c.fillRect(474, 770 - 150 * ch, 4, 150 * ch);
      c.restore();
    }
  }

  function drawFloaters(c, st) {
    for (const f of st.floaters) {
      c.globalAlpha = Math.min(1, f.t * 2);
      label(c, f.text, f.x, f.y, { size: f.amber ? 11 : 10, color: f.amber ? K.amberBright : K.text, weight: 800, spacing: 0.5, haloW: 3.5 });
    }
    c.globalAlpha = 1;
  }

  function plate(c, x, y, w, h, r, edge) {
    c.save();
    c.shadowColor = 'rgba(0,0,0,0.7)'; c.shadowBlur = 16; c.shadowOffsetY = 6;
    roundRect(c, x, y, w, h, r);
    const g = c.createLinearGradient(0, y, 0, y + h);
    g.addColorStop(0, 'rgba(30,44,62,0.96)'); g.addColorStop(1, 'rgba(11,17,26,0.96)');
    c.fillStyle = g; c.fill();
    c.restore();
    roundRect(c, x, y, w, h, r);
    c.strokeStyle = edge; c.lineWidth = 1.6; c.stroke();
    roundRect(c, x + 2, y + 2, w - 4, h - 4, r - 2);
    c.strokeStyle = 'rgba(255,255,255,0.07)'; c.lineWidth = 1; c.stroke();
  }

  function drawBanner(c, st) {
    const b = st.banner;
    if (!b) return;
    const k = Math.min(1, (b.max - b.t) * 6, b.t * 4);
    c.globalAlpha = k;
    plate(c, 108, 418, 264, b.sub ? 66 : 48, 12, alpha(K.amber, 0.8));
    label(c, b.text, 240, b.sub ? 443 : 442, { size: 20, color: K.amberBright, weight: 800, spacing: 3, glow: K.amber });
    if (b.sub) label(c, b.sub.toUpperCase(), 240, 468, { size: 9, color: K.tealBright });
    c.globalAlpha = 1;
  }

  function fmt(n) { return Math.floor(n).toLocaleString('en-US'); }

  function drawHud(c, st) {
    const g = c.createLinearGradient(0, 0, 0, C.HUD_H);
    g.addColorStop(0, '#111a26'); g.addColorStop(1, K.page);
    c.fillStyle = g; c.fillRect(0, 0, C.W, C.HUD_H);
    plate(c, 12, 8, 150, 62, 10, alpha(K.teal, 0.45));
    plate(c, 330, 8, 138, 62, 10, alpha(K.teal, 0.45));
    label(c, 'SCORE', 24, 21, { align: 'left', size: 8.5, color: K.textDim, spacing: 2 });
    label(c, fmt(st.score), 24, 44, { align: 'left', size: 24, weight: 800, color: '#ffffff', spacing: 0.5 });
    label(c, 'NEON', 240, 18, { size: 10.5, color: K.textDim, spacing: 7, weight: 600 });
    label(c, 'DRIFT', 240, 40, { size: 24, color: K.tealBright, spacing: 8, weight: 800, glow: K.teal });
    label(c, 'PINBALL', 240, 61, { size: 7.5, color: K.textDim, spacing: 4 });
    label(c, 'HI-SCORE', 456, 21, { align: 'right', size: 8.5, color: K.textDim, spacing: 2 });
    label(c, fmt(Math.max(st.high, st.score)), 456, 40, { align: 'right', size: 15, weight: 800, color: K.amberBright, spacing: 0.5 });
    const total = st.ballsTotal;
    for (let i = 0; i < total; i++) {
      const x = 456 - (total - 1 - i) * 13, used = st.mode === 'play' ? i < st.ball - 1 : st.mode === 'over';
      const cur = st.mode === 'play' && i === st.ball - 1;
      c.save();
      if (cur) glow(c, K.amberBright, 0.8);
      c.beginPath(); c.arc(x, 60, 4.2, 0, TAU);
      c.fillStyle = cur ? K.amber : used ? 'rgba(0,0,0,0.4)' : K.teal; c.fill();
      c.restore();
      c.strokeStyle = cur ? K.amberBright : alpha(K.teal, 0.8); c.lineWidth = 1.2;
      c.beginPath(); c.arc(x, 60, 4.2, 0, TAU); c.stroke();
    }
    label(c, 'BALL', 456 - total * 13 - 4, 60.5, { align: 'right', size: 7.5, color: K.textDim });
    if (st.mult > 1 || st.combo > 1) {
      const txt = (st.mult > 1 ? 'x' + st.mult + ' MULT' : '') + (st.mult > 1 && st.combo > 1 ? '   ' : '') + (st.combo > 1 && st.time - st.lastHitT < C.scoring.comboWindow ? 'COMBO ' + st.combo : '');
      label(c, txt, 24, 62, { align: 'left', size: 8.5, color: K.amberBright });
    }
    if (st.tilted) label(c, 'TILT', 240, 70, { size: 9, color: K.amberBright, spacing: 3 });
  }

  function drawFooter(c) {
    const y = C.HUD_H + C.H + C.FOOT_H / 2;
    label(c, 'Z / ←  LEFT  ·  X / →  RIGHT  ·  HOLD SPACE  LAUNCH  ·  N  NUDGE  ·  P  PAUSE  ·  M  MUTE', 240, y, { size: 8, color: K.textDim, spacing: 1 });
  }

  function panel(c, h, y0, dim) {
    c.fillStyle = 'rgba(6,10,16,' + (dim == null ? 0.55 : dim) + ')'; c.fillRect(4, 4, C.W - 8, C.H - 4);
    plate(c, 70, y0 || 230, 340, h, 16, alpha(K.teal, 0.6));
  }

  function drawAttract(c, st, t) {
    panel(c, 236, 316, 0.18);
    label(c, 'NEON', 240, 343, { size: 13, color: K.textDim, spacing: 10, weight: 600 });
    label(c, 'DRIFT', 240, 374, { size: 36, color: K.tealBright, spacing: 12, weight: 800, glow: K.teal });
    label(c, 'HIGH SCORE  ' + fmt(st.high), 240, 408, { size: 12, color: K.amberBright, spacing: 2 });
    const rules = [
      'Clipping Points → multiplier  ·  Apex Targets → lock lit',
      'Drift Gate lock → multiball + jackpot',
      'Power Slide Ramp, Drift Orbit, Racing Line lanes',
    ];
    rules.forEach((r, i) => label(c, r, 240, 436 + i * 17, { size: 9, color: K.text, spacing: 0.3, weight: 600 }));
    c.globalAlpha = 0.65 + 0.35 * Math.sin(t * 3);
    label(c, 'PRESS ENTER  OR  CLICK TO START', 240, 508, { size: 11, color: K.amberBright, spacing: 3, glow: K.amber });
    c.globalAlpha = 1;
    label(c, 'Z / X  flippers  ·  hold SPACE to launch', 240, 532, { size: 8.5, color: K.textDim, spacing: 1 });
  }

  function drawOver(c, st, t) {
    panel(c, 200);
    label(c, 'GAME OVER', 240, 272, { size: 24, color: K.text, spacing: 6, weight: 800 });
    label(c, fmt(st.score), 240, 316, { size: 34, color: K.tealBright, spacing: 1, weight: 800, glow: K.teal });
    if (st.newHigh) {
      c.globalAlpha = 0.65 + 0.35 * Math.sin(t * 5);
      label(c, 'NEW HIGH SCORE', 240, 356, { size: 15, color: K.amberBright, spacing: 4, glow: K.amber });
      c.globalAlpha = 1;
    } else label(c, 'HIGH SCORE  ' + fmt(st.high), 240, 356, { size: 12, color: K.amberBright, spacing: 2 });
    label(c, 'PRESS ENTER TO DRIFT AGAIN', 240, 400, { size: 10.5, color: K.textDim, spacing: 2 });
  }

  function drawEndBonus(c, st) {
    const e = st.endBonus;
    plate(c, 108, 398, 264, 90, 12, alpha(K.teal, 0.6));
    label(c, 'END OF BALL BONUS', 240, 421, { size: 9.5, color: K.textDim, spacing: 2 });
    label(c, fmt(e.shown), 240, 450, { size: 26, color: K.amberBright, weight: 800, glow: K.amber });
    label(c, 'BONUS x' + e.bonusX, 240, 476, { size: 9, color: K.tealBright });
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
    drawOrbitLight(c, st);
    drawSlings(c, st);
    drawTargets(c, st, t);
    drawSaucer(c, st, t);
    drawBumpers(c, st, t);
    st.balls.forEach((b, i) => { if (b.layer === 0) drawBall(c, b, t, i); });
    drawRamp(c, st, t);
    st.balls.forEach((b, i) => { if (b.layer === 1) drawBall(c, b, t, i); });
    drawFlipper(c, st.world.flippers[0], 'left');
    drawFlipper(c, st.world.flippers[1], 'right');
    drawPlunger(c, st);
    Particles.draw(c, K);
    drawFloaters(c, st);
    if (st.endBonus) drawEndBonus(c, st); else drawBanner(c, st);
    if (st.mode === 'attract') drawAttract(c, st, t);
    if (st.mode === 'over') drawOver(c, st, t);
    if (st.paused) { panel(c, 80); label(c, 'PAUSED', 240, 270, { size: 22, color: K.text, spacing: 6 }); label(c, 'P TO RESUME', 240, 294, { size: 9 }); }
    c.restore();
    drawHud(c, st);
    drawFooter(c);
  }

  return { init, resize, frame, addShake, VIEW_H };
})();
