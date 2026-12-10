'use strict';
// Single source of truth: table coordinates (480 x 800 table units, origin top-left),
// physics tuning, scoring values and the calm palette. Other files read, never write, this.
const CONFIG = Object.freeze({
  W: 480,
  H: 800,
  HUD_H: 76,
  FOOT_H: 30,

  physics: {
    dt: 1 / 120,
    gravity: 1000,
    maxSpeed: 1400,
    drag: 0.9996,
    ballR: 9,
    wallE: 0.42,
    tangentKeep: 0.992,
    stuckSpeed: 18,
    stuckTime: 2.0,
  },

  flipper: {
    len: 58,
    rBase: 9,
    rTip: 6,
    upSpeed: 24,     // rad/s while rising: fast snap is what makes shots land
    downSpeed: 13,
    e: 0.32,
    grip: 0.55,
    left: { x: 172, y: 702, rest: 0.62, up: -0.44 },
    right: { x: 308, y: 702, rest: Math.PI - 0.62, up: Math.PI + 0.44 },
  },

  // Outer shell. The arch spans the playfield and plunger lane.
  arch: { cx: 265, cy: 205, rx: 205, ry: 172, steps: 120 },
  walls: [
    [[60, 205], [60, 585], [90, 622], [90, 800]],               // left wall, run-off deflector, left run-off outer
    [[425, 252], [425, 585], [390, 622], [390, 800]],           // right wall, deflector, right run-off outer
    [[119, 648], [119, 672], [169, 692]],                       // left inside-line divider + guide to flipper
    [[361, 648], [361, 672], [311, 692]],                       // right divider + guide
    [[100, 392], [100, 244], [106, 214], [118, 192]],           // Drift Gate Orbit inner wall
    [[425, 585], [425, 780], [470, 780], [470, 205]],           // plunger lane
    [[412, 518], [425, 506]],                                   // funnel: right of the ramp mouth feeds into it
  ],
  // How each wall above is smoothed: a number is the corner fillet radius, 'curve' a
  // Catmull-Rom spline through the points. Same samples feed physics and rendering.
  wallShape: [16, 16, 12, 12, 'curve', 10, 0],
  laneGate: { a: [470, 224], b: [426, 250] },                   // one-way: launched balls pass upward only
  plunger: { x: 447.5, y: 770, chargeTime: 1.2, minV: 720, maxV: 1390 },

  slings: [
    { pts: [[146, 590], [146, 640], [172, 654]], kick: [0, 2], side: 'L' },
    { pts: [[334, 590], [334, 640], [308, 654]], kick: [0, 2], side: 'R' },
  ],
  slingKick: 330,

  bumpers: [
    { x: 165, y: 305, r: 26 },
    { x: 232, y: 228, r: 26 },     // moved up-left (from 245,235) to open the Drift Gate corridor
    { x: 332, y: 318, r: 26 },     // moved down-right (from 315,290): the saucer line now clears it
  ],
  bumperKick: 380,
  bumperE: 0.6,

  // Clipping Points: four drop targets on an arc whose concave side faces the flippers.
  dropTargets: [
    { x: 118, y: 422, ang: 0.82 },
    { x: 139, y: 444, ang: 0.5 },
    { x: 164, y: 457, ang: 0.2 },
    { x: 192, y: 461, ang: -0.04 },
  ],
  dropHalf: 14,

  // Apex Targets: standups facing the left flipper.
  standups: [
    { x: 330, y: 380, ang: -0.55 },
    { x: 365, y: 420, ang: -0.75 },
    { x: 366, y: 454, ang: -1.0 },     // off the ramp approach (was 398,472); 11 px clear of the ramp rail
  ],
  standupHalf: 12,

  // Wormhole Ring: 8 rollover dots (sensors, no collision) round a centre core standup.
  ring: {
    x: 240, y: 530, r: 46, dotR: 7, sense: 11,
    dots: [[286, 530], [273, 563], [240, 576], [207, 563], [194, 530], [207, 497], [240, 484], [273, 497]],
    core: { x: 240, y: 530, ang: -0.5 }, coreHalf: 12, coreLights: 2,
  },
  // Ramp Bank: 3 small standups beside the Drift Ramp (orbit) inner wall.
  rampBank: [
    { x: 118, y: 280, ang: 0.82 },
    { x: 118, y: 320, ang: 0.5 },
    { x: 118, y: 360, ang: 0.2 },
  ],
  bankHalf: 12,

  // Racing Line rollovers (sensors) and the posts that separate them.
  lanes: [150, 190, 230, 270],
  laneY: 152,
  lanePosts: [130, 170, 210, 250, 290],
  lanePostTop: 140,
  lanePostBot: 166,

  saucer: { x: 300, y: 118, r: 18, hold: 1.0 },
  chuteExit: [360, 150],

  // Power Slide Ramp centreline, from the exit at top-centre down through the entrance
  // (378,514; moved from 392,548 onto the left flipper's natural -54 degree shot line) and on as the return wire that drops into the right Inside Line.
  ramp: {
    path: [[288, 164], [322, 157], [355, 162], [382, 179], [399, 208], [404, 250], [402, 330], [405, 415], [397, 468], [378, 514], [364, 560], [352, 596], [346, 624]],
    half: 15,
    // Rails flare open toward the mouth so the whole 52-unit mouth leads inside them.
    flare: { 8: 19, 9: 27, 10: 19 },
    mouthIndex: 9,
    mouthY: 514,
    mouthX: [352, 404],
  },

  orbitSensor: { x0: 60, x1: 100, y: 262 },

  scoring: {
    bumper: 100, sling: 30, drop: 250, standup: 150, orbit: 500, ramp: 750,
    ringDot: 1000, ringCore: 2500, ringCharged: 25000, bank: 500, bankComplete: 10000,
    rampLit: 2000, saucer: 1000, skill: 2000, rollover: 200, lanesComplete: 3000,
    jackpot: 5000, extraBallAt: 50000, multCap: 5, comboWindow: 1.5,
  },

  // Mission ladder (played in order, carried across balls). `goal` counts the mission's own
  // event; COMBO RUN counts the best combo reached. Rewards scale with the ladder level.
  missions: [
    { id: 'lane', name: 'LANE DRIFT', goal: 4, reward: 25000, hint: 'light the 4 Racing Line lanes' },
    { id: 'drop', name: 'DROP SWEEP', goal: 4, reward: 40000, hint: 'knock down the Clipping Points' },
    { id: 'saucer', name: 'SAUCER LOCK', goal: 2, reward: 50000, hint: 'hit the Drift Gate twice' },
    { id: 'combo', name: 'COMBO RUN', goal: 5, reward: 75000, hint: 'chain a 5-shot combo' },
    { id: 'jackpot', name: 'JACKPOT HEIST', goal: 1, reward: 100000, hint: 'collect a multiball jackpot' },
  ],
  overdrive: { time: 20, boost: 2 },
  // Boss Core: spawns with NEON OVERDRIVE; Apex standups are its weak points. Phase 2 at
  // hp <= phase2At adds a scoring boost; hp 0 is CORE BREACH (award x mult x boosts).
  boss: { hp: 3, phase2At: 1, phase2Boost: 1.5, hit: 10000, breach: 250000 },
  // Circuit zones by missions completed in the current ladder: STREET 0-1, REACTOR 2-3, CORE 4-5.
  circuit: { zones: ['STREET', 'REACTOR', 'CORE'], from: [0, 2, 4] },
  // One orbit lock (or all 3 Apex standups) lights the Drift Gate for 3-ball multiball; the
  // jackpot is collected there.
  lock: { needed: 1 },
  jackpotSys: { base: 25000, perCombo: 2500, perDrop: 5000 },
  // Drift Meter: fills from combos and lanes; at full it boosts scoring for `time` seconds.
  drift: { perCombo: 0.08, perLane: 0.06, lanesComplete: 0.2, perOrbit: 0.05, perDot: 0.02, bankComplete: 0.1, time: 15, boost: 2 },

  ballSave: { launch: 6, multiball: 8 },
  balls: 3,
  tilt: { decay: 0.4, limit: 3 },

  colors: {
    // neon arcade palette: deep indigo field, organised neon accents (cyan = left / guides,
    // magenta = right / outer rails, purple = structure, green + blue + pink = targets,
    // amber = lit / scoring), chrome for metal.
    page: '#06030e',
    bezel: '#120a26',
    fieldTop: '#170d36',
    fieldBot: '#0b0720',
    wall: '#8c88b4',
    wallSoft: '#4a4470',
    teal: '#22e0ff',
    tealBright: '#a6f7ff',
    tealDim: '#0d5a74',
    amber: '#ffb13b',
    amberBright: '#ffdc93',
    amberDim: '#7a5220',
    magenta: '#ff2fd2',
    magentaBright: '#ffa6f1',
    pink: '#ff4f9a',
    purple: '#a057ff',
    purpleBright: '#d4b0ff',
    green: '#3dff86',
    greenBright: '#c0ffd6',
    blue: '#3f8cff',
    blueBright: '#b6d4ff',
    text: '#f4efff',
    textDim: '#b9addc',
    ball: '#e8edf2',
    // tube tones: shadowed base, lit body, hot core; `glow` makes the tube a neon light
    steel: { dark: '#17132b', mid: '#8a87b0', hi: '#f6f4ff' },
    guide: { dark: '#04303f', mid: '#1fd8f5', hi: '#e2fdff', glow: '#22e0ff' },
    neonM: { dark: '#3d0838', mid: '#ff38d6', hi: '#ffe0fa', glow: '#ff2fd2' },
    neonP: { dark: '#24104a', mid: '#a35cff', hi: '#efe2ff', glow: '#a057ff' },
    gold: { dark: '#3d2608', mid: '#ffb13b', hi: '#fff1d2', glow: '#ffb13b' },
  },
});
