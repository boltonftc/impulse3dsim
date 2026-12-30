// AI opponent for 1v1. It plays the blue robot: collect POLLEN, launch it into the raised HIVE cell, tip, PARK.
//
// It gets a plain snapshot of the field each frame and answers with stick-like commands, so it drives through the same
// physics as everyone else (same tire grip, same intake, same flywheel). No DOM, no physics engine, no three.js in here.
//
// The path planner and the path follower are adapted from caryden/ftc-biobuzz-sim (MIT; NCSSM FTC teams 5064, 8569 and
// 22377). See THIRD_PARTY_NOTICES.txt.
//
// World axes: x to the red drivers' right, z toward the red drivers, meters. yaw 0 faces +z, positive turns toward +x.

// Everything that makes a level easier or harder is in this one table. Players pick a level; nothing else is adjustable.
//   tuning     the robot itself (same meaning as the sliders in Settings > robot tuning)
//   throttle   share of top speed it dares to use
//   react      seconds of "thinking" between one job and the next
//   plan       how it picks what to collect: 'random' (any nearby piece), 'nearest', 'route' (best order of pickups)
//   turret     aims with a turret on the move; without one it has to stop and turn the whole robot
//   aimDeg / speedPct   shot-to-shot error (1 standard deviation)
//   shotGap    least time between shots, s        settle   time it lines up before the first shot, s
//   flowers    'last' (only if nothing is on the floor), 'yes'
//   countLoad  counts what the HIVE needs, and doesn't waste shots on a cell that is already tipping
//   avoid      plans around the other robot       defend   how far it will go to disrupt a loaded opponent, m (0 = never)
//   parkLead   extra seconds it leaves for the PARK (null = forgets to PARK in AUTO)
export const BOT_LEVELS = {
  rookie: { label: 'Rookie', blurb: 'slow, wanders, misses a lot',
    tuning: { driveSpeedScale: 0.62, driveAccelG: 0.20, strafeScale: 0.7, turnScale: 0.75, rpmLossPerShot: 0.16, feedRateScale: 1 },
    throttle: 0.75, react: 1.3, plan: 'random', turret: false, aimDeg: 6.0, speedPct: 4.5, shotGap: 1.3, settle: 1.0, rpmTol: 0.05,
    flowers: 'last', countLoad: false, fill: 3, avoid: false, defend: 0, parkLead: 1.0, autoPark: false, turnFirst: true, prespin: false },
  solid: { label: 'Solid', blurb: 'a good league robot',
    tuning: { driveSpeedScale: 0.92, driveAccelG: 0.38, strafeScale: 0.75, turnScale: 1.0, rpmLossPerShot: 0.14, feedRateScale: 1.5 },
    throttle: 0.9, react: 0.5, plan: 'nearest', turret: false, aimDeg: 3.0, speedPct: 2.2, shotGap: 0.6, settle: 0.35, rpmTol: 0.03,
    flowers: 'yes', countLoad: false, fill: 4, avoid: true, defend: 0, parkLead: 1.5, autoPark: true, turnFirst: false, prespin: true },
  states: { label: 'States', blurb: 'fast, plans its route, wastes little',
    tuning: { driveSpeedScale: 1.15, driveAccelG: 0.52, strafeScale: 0.8, turnScale: 1.3, rpmLossPerShot: 0.10, feedRateScale: 3 },
    throttle: 0.95, react: 0.3, plan: 'route', turret: true, aimDeg: 2.0, speedPct: 1.6, shotGap: 0.42, settle: 0.2, rpmTol: 0.02,
    flowers: 'yes', countLoad: true, fill: 4, avoid: true, defend: 0.9, parkLead: 1.2, autoPark: true, turnFirst: false, prespin: true },
  worlds: { label: 'Worlds', blurb: 'very fast, shoots on the move, plays defense',
    tuning: { driveSpeedScale: 1.5, driveAccelG: 0.85, strafeScale: 0.85, turnScale: 1.6, rpmLossPerShot: 0.07, feedRateScale: 5 },
    throttle: 1, react: 0.02, plan: 'route', turret: true, aimDeg: 0.6, speedPct: 0.5, shotGap: 0.12, settle: 0, rpmTol: 0.015,
    flowers: 'yes', countLoad: true, fill: 4, avoid: true, defend: 1.6, parkLead: 0.9, autoPark: true, turnFirst: false, prespin: true, rolling: true },
};

const TIP_LOAD = 8, CAPACITY = 4;
const clamp = (v, lo = -1, hi = 1) => Math.max(lo, Math.min(hi, v));
const wrap = a => Math.atan2(Math.sin(a), Math.cos(a));
const dist = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
const gauss = () => Math.sqrt(-2 * Math.log(1 - Math.random())) * Math.cos(2 * Math.PI * Math.random());

// ---------------------------------------------------------------- path planning (after ftc-biobuzz-sim, MIT)
const distPtSeg = (p, a, b) => {
  const dx = b.x - a.x, dz = b.z - a.z, l2 = dx * dx + dz * dz, t = l2 === 0 ? 0 : clamp(((p.x - a.x) * dx + (p.z - a.z) * dz) / l2, 0, 1);
  return Math.hypot(a.x + t * dx - p.x, a.z + t * dz - p.z);
};
const cross = (o, a, b) => (a.x - o.x) * (b.z - o.z) - (a.z - o.z) * (b.x - o.x);
function distSegSeg(p1, p2, q1, q2) {
  if (cross(q1, q2, p1) * cross(q1, q2, p2) < 0 && cross(p1, p2, q1) * cross(p1, p2, q2) < 0) return 0;
  return Math.min(distPtSeg(p1, q1, q2), distPtSeg(p2, q1, q2), distPtSeg(q1, p1, p2), distPtSeg(q2, p1, p2));
}
const MARGIN = 0.05;
/** Shortest route around capsule obstacles {a, b, r, soft}: a visibility graph and Dijkstra's algorithm. */
export function planPath(start, goal, R, obstacles, lim, depth = 0) {
  const grow = R + MARGIN, deep = R * 0.72;
  const inside = obstacles.filter(o => !o.soft && distPtSeg(goal, o.a, o.b) > o.r + grow).map(o => ({ o, d: distPtSeg(start, o.a, o.b) }))
    .filter(q => q.d < q.o.r + deep).sort((a, b) => a.d - b.d)[0];
  if (inside && depth < 2) {                          // wedged against something: first straight out of it
    const { a, b, r } = inside.o, dx = b.x - a.x, dz = b.z - a.z, l2 = dx * dx + dz * dz;
    const t = l2 === 0 ? 0 : clamp(((start.x - a.x) * dx + (start.z - a.z) * dz) / l2, 0, 1);
    const cx = a.x + t * dx, cz = a.z + t * dz, nx = start.x - cx, nz = start.z - cz, n = Math.hypot(nx, nz) || 1e-6, out = r + grow * 0.9;
    return [start, ...planPath({ x: clamp(cx + nx / n * out, -lim, lim), z: clamp(cz + nz / n * out, -lim, lim) }, goal, R, obstacles, lim, depth + 1)];
  }
  const active = obstacles.filter(o => distPtSeg(goal, o.a, o.b) > o.r + grow)
    .map(o => ({ ...o, reach: Math.min(o.r + grow, Math.max(o.soft ? 0 : o.r + deep, distPtSeg(start, o.a, o.b) - 0.01)) }));
  const clear = (p, q) => active.every(o => distSegSeg(p, q, o.a, o.b) >= o.reach);
  if (clear(start, goal)) return [start, goal];
  const nodes = [start, goal];
  for (const o of active) for (const end of o.a === o.b ? [o.a] : [o.a, o.b]) for (let i = 0; i < 10; i++) {
    const ang = i * Math.PI / 5, q = (o.r + grow) * 1.12, p = { x: end.x + q * Math.cos(ang), z: end.z + q * Math.sin(ang) };
    if (Math.abs(p.x) < lim && Math.abs(p.z) < lim && active.every(k => distPtSeg(p, k.a, k.b) > k.reach)) nodes.push(p);
  }
  const n = nodes.length, d = Array(n).fill(Infinity), prev = Array(n).fill(-1), done = Array(n).fill(false); d[0] = 0;
  for (;;) {
    let u = -1; for (let i = 0; i < n; i++) if (!done[i] && (u < 0 || d[i] < d[u])) u = i;
    if (u < 0 || d[u] === Infinity || u === 1) break;
    done[u] = true;
    for (let v = 0; v < n; v++) {
      if (done[v]) continue;
      const nd = d[u] + dist(nodes[u], nodes[v]);
      if (nd < d[v] && clear(nodes[u], nodes[v])) { d[v] = nd; prev[v] = u; }
    }
  }
  if (d[1] === Infinity) return [start, goal];
  const path = []; for (let i = 1; i >= 0; i = prev[i]) path.unshift(nodes[i]);
  return path;
}
const pathLength = p => p.slice(1).reduce((s, q, i) => s + dist(q, p[i]), 0);
function pointAlong(path, ahead) {
  for (let i = 1; i < path.length; i++) {
    const d = dist(path[i], path[i - 1]);
    if (ahead <= d) { const u = d === 0 ? 0 : ahead / d; return { x: path[i - 1].x + (path[i].x - path[i - 1].x) * u, z: path[i - 1].z + (path[i].z - path[i - 1].z) * u }; }
    ahead -= d;
  }
  return path[path.length - 1];
}

// ---------------------------------------------------------------- ballistics
const DRAG = 0.5 * 1.2 * 0.47 * Math.PI * 0.0356 ** 2 / (230 * 4 / 3 * Math.PI * 0.0356 ** 3);   // same drag as the sim's POLLEN, per meter
// Flies one shot. Returns its height and steepness when it has gone `D` meters out, or null if it falls short.
function fly(speed, elev, D, y0) {
  let x = 0.12 * Math.cos(elev), y = y0 + 0.12 * Math.sin(elev), vx = speed * Math.cos(elev), vy = speed * Math.sin(elev), lip = 0;
  const h = 0.004;
  for (let i = 0; i < 700; i++) {
    const v = Math.hypot(vx, vy); vx -= DRAG * v * vx * h; vy -= (9.81 + DRAG * v * vy) * h;
    x += vx * h; y += vy * h;
    if (!lip && x >= D - 0.09) lip = y;
    if (x >= D) return { y, lip, down: -Math.atan2(vy, vx) };
    if (y < 0) return null;
  }
  return null;
}
/** Launch angle and exit speed that drop a POLLEN into the cell mouth `D` meters away, or null if out of range. */
export function solveShot(D, y0, target, lipY) {
  let best = null;
  for (let deg = 62; deg <= 82; deg += 2) {
    const e = deg * Math.PI / 180; let lo = 3, hi = 7.2;
    const high = v => { const f = fly(v, e, D, y0); return f && f.y > target; };
    if (!high(hi)) continue;
    for (let i = 0; i < 16; i++) { const m = (lo + hi) / 2; if (high(m)) hi = m; else lo = m; }
    const f = fly(hi, e, D, y0);
    if (!f || f.lip < lipY || f.down < 0.6) continue;
    const cost = Math.abs(f.down - 1.08) + 0.05 * hi;   // come down at about 60 deg: into the mouth, not across it
    if (!best || cost < best.cost) best = { cost, elev: e, speed: hi };
  }
  return best;
}

// ---------------------------------------------------------------- the player
/**
 * @param {string} level a key of BOT_LEVELS
 * @param {object} F field facts: { wall, rx, rz, barZ, barX, flowers:[{id,x,z,yaw}], topSpeed (m/s), topSpin (rad/s), exitPerRpm, maxRpm }
 */
export function createBot(level, F) {
  const L = BOT_LEVELS[level], R = Math.hypot(F.rx, F.rz), lim = F.wall - 0.215;
  const vTop = F.topSpeed * L.tuning.driveSpeedScale, wTop = F.topSpin * L.tuning.driveSpeedScale * L.tuning.turnScale;
  const decel = L.tuning.driveAccelG * 9.81 * 0.62;
  const bars = [-1, 1].map(s => ({ a: { x: -F.barX, z: s * F.barZ }, b: { x: F.barX, z: s * F.barZ }, r: 0.03 }));
  const posts = F.flowers.map(f => { const p = { x: f.x, z: f.z }; return { a: p, b: p, r: 0.09 }; });
  const solid = [...bars, ...posts];
  const shots = new Map();                            // distance (cm) -> solved shot
  let S, t, task, thinkUntil, path, planAt, planKey, lastHeld, lastShot, err, avoidUntil, escape, probe, restUntil, contact, turretYaw, turretTo, linedUp, checkAt, dbg;

  function reset() {
    t = 0; task = null; thinkUntil = L.react * 0.5; path = []; planAt = 0; planKey = ''; lastHeld = 0; lastShot = -9; err = null;
    avoidUntil = new Map(); escape = null; probe = null; restUntil = 0; contact = 0; turretYaw = turretTo = 0; linedUp = 0; checkAt = 0;
  }
  reset();

  // AUTO (G402): the whole robot stays on its own half. The center line is a wall to the planner, no job is picked that
  // needs standing past it, and `holdLine` stops any leftover motion toward it.
  const keepOut = R + 0.02, line = { a: { x: -2, z: 0 }, b: { x: 2, z: 0 }, r: 0 };
  const ours = p => S.period !== 'AUTO' || p.z * S.home >= keepOut;
  const free = p => ours(p) && Math.abs(p.x) < lim && Math.abs(p.z) < lim && solid.every(o => distPtSeg(p, o.a, o.b) > o.r + 0.215);
  const obstacles = () => [...solid, ...(S.period === 'AUTO' ? [line] : []), ...(L.avoid && S.foe ? [{ a: S.foe, b: S.foe, r: 0.24, soft: true }] : [])];
  function holdLine(cmd) {
    if (S.period !== 'AUTO') return cmd;
    const me = S.me, s = Math.sin(me.yaw), c = Math.cos(me.yaw), k = L.tuning.strafeScale;
    const room = me.z * S.home - keepOut, vz = me.vz * S.home, brake = vz < 0 ? vz * vz / (2 * decel) + 0.02 - vz * 0.12 : 0;
    const uz = (cmd.fwd * c + cmd.right * k * s) * S.home;                      // where the command would take us: + = home
    if (room > brake || uz > 0.25) return cmd;
    const ux = cmd.fwd * s - cmd.right * k * c, wz = (vz < -0.05 || room < 0 ? 0.6 : 0) * S.home;
    return { ...cmd, fwd: clamp(ux * s + wz * c), right: clamp((-ux * c + wz * s) / k) };
  }
  const mySide = p => S.period !== 'AUTO' || p.z * S.home > 0.05;     // AUTO: stay on our own half
  // quick travel estimate: straight, plus a detour if a HIVE foot bar is in the way
  const travel = (a, b) => dist(a, b) + (bars.some(o => distSegSeg(a, b, o.a, o.b) < o.r + R * 0.8) ? 0.7 : 0);
  const seconds = m => m / (0.62 * vTop * L.throttle) + 0.18 / L.tuning.driveAccelG * 0.5;

  // ---- what the HIVE needs
  function hive() {
    const h = S.hive, coming = h.load + S.inflight * (L.countLoad ? 0.93 : 0);
    const tipping = h.moving || h.load >= TIP_LOAD || (L.countLoad && coming >= TIP_LOAD);
    return { side: tipping ? h.nextSide : h.side, open: !h.moving && !(L.countLoad && coming >= TIP_LOAD), need: tipping ? TIP_LOAD : Math.ceil(TIP_LOAD - coming - 1e-6), tipping };
  }

  // ---- launch spots: a fan in front of the raised cell, clear of the foot bars
  function mouth(side) { return { x: side * F.mouthX, z: S.hive.z, y: F.mouthY }; }
  function shotFor(D) {
    const k = Math.round(D * 50);
    if (!shots.has(k)) shots.set(k, solveShot(k / 50, S.me.muzzle.y, F.mouthY + 0.01, F.lipY + 0.075));
    return shots.get(k);
  }
  function launchSpot(side) {
    if (!L.avoid) return { x: side * 1.12, z: S.hive.z };                      // (the HIVE is just far enough on our side)
    let best = null;
    for (const dx of [0.62, 0.74, 0.88]) for (const dz of [-0.45, -0.25, 0, 0.25, 0.45]) {
      const p = { x: side * (F.mouthX + dx), z: S.hive.z + dz };
      if (!free(p)) continue;
      const c = travel(S.me, p) + Math.abs(dz) * 0.5 + (S.foe && dist(p, S.foe) < 0.5 ? 1.5 : 0);
      if (!best || c < best.c) best = { c, p };
    }
    return best ? best.p : { x: side * 1.12, z: S.hive.z };
  }

  // ---- what can be picked up
  function floorPieces() {
    return S.balls.filter(b => b.floor && !(avoidUntil.get(b.id) > t) && mySide(b) && approach(b)).map(b => ({ kind: 'floor', id: b.id, x: b.x, z: b.z, n: 1 }));
  }
  function flowerPieces() {
    return S.flowers.filter(f => f.pollen > 0 && !(avoidUntil.get(f.id) > t) && mySide(f) && !(S.foe && L.avoid && dist(f, S.foe) < 0.6))
      .map(f => { const n = { x: Math.sin(f.yaw), z: Math.cos(f.yaw) }; return { kind: 'flower', id: f.id, x: f.x + n.x * 0.5, z: f.z + n.z * 0.5, n: f.pollen }; });
  }
  // where the robot stands to put its intake on a floor piece: from here if possible, else from any side with room
  function approach(b) {
    const here = Math.atan2(b.x - S.me.x, b.z - S.me.z);
    let best = null;
    for (let i = 0; i < 9; i++) {
      const yaw = i ? (i - 1) * Math.PI / 4 : here, p = { x: b.x - Math.sin(yaw) * 0.27, z: b.z - Math.cos(yaw) * 0.27, yaw };
      if (!free(p)) continue;
      const c = travel(S.me, p) + (i ? 0.12 * Math.abs(wrap(yaw - here)) : 0);
      if (!best || c < best.c) best = { c, p };
    }
    return best && best.p;
  }
  function pickCollect() {
    const floor = floorPieces(), flower = flowerPieces(), room = CAPACITY - S.me.held;
    if (L.plan === 'random') {
      const near = floor.sort((a, b) => travel(S.me, a) - travel(S.me, b)).slice(0, 5);
      if (near.length) return near[Math.floor(Math.random() * near.length)];
      return flower.sort((a, b) => travel(S.me, a) - travel(S.me, b))[0] || null;
    }
    if (L.plan === 'nearest') {
      const c = o => seconds(travel(S.me, o)) + (o.kind === 'flower' ? 1.8 / Math.min(room, o.n) + 0.6 : 0);
      return [...floor, ...flower].sort((a, b) => c(a) - c(b))[0] || null;
    }
    // 'route': try short pickup orders and keep the one with the most pieces per second, counting the drive to launch
    const goal = launchSpot(hive().side), want = Math.min(CAPACITY, Math.max(hive().need, 1)), foe = S.foe;
    const near = floor.sort((a, b) => travel(S.me, a) - travel(S.me, b)).slice(0, 7);
    // a piece the opponent will reach first isn't worth the trip
    const pool = [...near.filter(b => !(foe && dist(foe, b) < 0.45 && travel(S.me, b) > dist(foe, b) + 0.3)), ...flower];
    let best = null;
    const search = (at, held, time, first, left) => {
      if (first) {
        const total = time + seconds(travel(at, goal)), got = held - S.me.held, rate = (got + (held >= want ? 1.5 : 0)) / total;
        if (!best || rate > best.rate) best = { rate, first };
      }
      if (held >= CAPACITY || time > 9) return;
      for (const o of left) {
        const gain = Math.min(CAPACITY - held, o.n);
        search(o, held + gain, time + seconds(travel(at, o)) + (o.kind === 'flower' ? 0.9 + 0.25 * gain : 0.1), first || o, left.filter(q => q !== o));
      }
    };
    search(S.me, S.me.held, 0, null, pool);
    return best && best.first;
  }

  // ---- decide what to do next
  function parkTime() { return 1.15 * seconds(travel(S.me, S.lz)) + L.parkLead; }
  function decide() {
    const held = S.me.held, H = hive(), timed = S.period !== 'FREE';
    if (timed && S.period === 'TELEOP' && S.remaining < parkTime()) return { kind: 'park' };
    if (timed && S.period === 'AUTO' && L.autoPark && S.remaining < parkTime()) return { kind: 'park' };
    const spot = launchSpot(H.side), shootTime = seconds(travel(S.me, spot)) + held * (L.shotGap + 0.15) + L.settle;
    // last trip: with little time left, launch what we hold (2 points a piece, 20 for a tip) and then PARK
    if (timed && held && S.remaining < shootTime + seconds(travel(spot, S.lz)) + L.parkLead + 2.5) return { kind: 'shoot' };
    if (canDefend()) return { kind: 'defend', until: t + 2.6 };
    const want = Math.min(CAPACITY, L.countLoad ? Math.max(1, H.need) : L.fill);
    if (held >= want) return { kind: 'shoot' };
    const c = pickCollect();
    if (c) return { kind: c.kind, id: c.id };
    return held ? { kind: 'shoot' } : { kind: 'wait' };
  }
  // Defense: bump an opponent that is loaded and lining up in front of its own HIVE, never for long (no PINS), then leave.
  function canDefend() {
    const f = S.foe;
    if (!L.defend || !f || t < restUntil || S.period === 'AUTO' || f.held < 2 || S.me.held >= CAPACITY) return false;
    if (S.period === 'TELEOP' && S.remaining < 12) return false;
    const h = S.foeHive, lining = f.x * h.side > 0.55 && Math.abs(f.z - h.z) < 0.7 && Math.hypot(f.vx, f.vz) < 0.8;
    return lining && travel(S.me, f) < L.defend;
  }

  // ---- driving. `heading` null = keep the current one
  function drive(goal, heading, opt = {}) {
    const me = S.me, key = goal.x.toFixed(1) + ',' + goal.z.toFixed(1);
    if (opt.direct) { path = [me, goal]; planAt = 0; }
    else if (t >= planAt || key !== planKey) { path = planPath({ x: me.x, z: me.z }, goal, R, obstacles(), lim); planAt = t + (L.avoid ? 0.12 : 0.4); planKey = key; }
    while (path.length > 2 && dist(me, path[1]) < 0.12) path.splice(1, 1);
    const live = [me, ...path.slice(1, -1), goal], left = pathLength(live), sp = Math.hypot(me.vx, me.vz);
    const aim = pointAlong(live, clamp(0.12 + 0.16 * sp, 0.12, 0.45)), dx = aim.x - me.x, dz = aim.z - me.z, d = Math.hypot(dx, dz) || 1e-6;
    let v = Math.min(vTop * L.throttle * (opt.speed || 1), opt.through ? Infinity : Math.sqrt(2 * decel * Math.max(0, left - 0.01)));
    if (left < 0.25 && !opt.through) v = Math.min(v, 3.2 * left);
    let want = heading;
    if (L.turnFirst && left > 0.45 && !opt.direct) want = Math.atan2(dx, dz);      // a rookie points where it drives
    const e = want == null ? 0 : wrap(want - me.yaw);
    if (L.turnFirst && Math.abs(e) > 0.6) v = 0;                                    // ...and stops to turn
    const kv = 0.9, ux = dx / d * v + kv * (dx / d * v - me.vx), uz = dz / d * v + kv * (dz / d * v - me.vz);
    const s = Math.sin(me.yaw), c = Math.cos(me.yaw);
    let f = (ux * s + uz * c) / vTop, r = (-ux * c + uz * s) / (vTop * L.tuning.strafeScale), w = clamp((7 * e - 0.55 * me.w) / wTop);
    const m = Math.max(1, Math.hypot(f, r)); f /= m; r /= m;
    const n = Math.max(1, Math.abs(f) + Math.abs(r) + Math.abs(w));
    return { fwd: f / n, right: r / n, turn: w / n, left, off: Math.abs(e) };
  }
  const STOP = { fwd: 0, right: 0, turn: 0, left: 0, off: 0 };

  // ---- shooting
  function newError() { err = { yaw: gauss() * L.aimDeg * Math.PI / 180, speed: 1 + gauss() * L.speedPct / 100 }; }
  function aimAt(side) {
    const m = mouth(side), D = dist(S.me.muzzle, m), s = shotFor(clamp(D, 0.4, 1.5));
    return { D, yaw: Math.atan2(m.x - S.me.muzzle.x, m.z - S.me.muzzle.z), shot: s, slant: Math.abs(Math.atan2(S.me.muzzle.z - m.z, (S.me.muzzle.x - m.x) * side)) };
  }
  function flywheel(rpm) {                             // a decent shooter pushes full power until it is back up to speed
    if (!L.prespin) return rpm / F.maxRpm * 1.02;
    return S.me.rpm < rpm * (1 - L.rpmTol * 0.4) ? 1 : S.me.rpm > rpm * (1 + L.rpmTol * 0.4) ? 0 : rpm / F.maxRpm;
  }

  function finish(delay = L.react) { task = null; thinkUntil = t + delay * (0.6 + 0.8 * Math.random()); path = []; planAt = 0; linedUp = 0; }

  /** One control step. Returns wheel-level drive (fwd, right, turn: -1..1, turn toward +yaw) and mechanism commands. */
  function update(dt, snapshot) {
    if (S && S.period !== snapshot.period && task) { task = null; thinkUntil = t + L.react; }   // new period, new plan
    S = snapshot; t += dt;
    const me = S.me, out = { ...STOP, intake: false, bar: false, feed: false, power: null, elev: null, turretYaw: 0, note: '' };
    if (!err) newError();
    if (me.held < lastHeld && task && task.kind === 'shoot') { lastShot = t; newError(); }
    lastHeld = me.held;

    // time to PARK beats everything; a better idea can replace a pickup, but not a half-done FLOWER or launch
    const timed = S.period !== 'FREE';
    if (timed && task && task.kind !== 'park' && S.remaining < parkTime() && (S.period === 'TELEOP' || L.autoPark)) { task = { kind: 'park' }; escape = null; }
    if (!task && t >= thinkUntil) task = decide();
    else if (task && L.plan === 'route' && t >= checkAt && (task.kind === 'floor' || task.kind === 'wait' || (task.kind === 'flower' && !task.in))) {
      checkAt = t + 0.3; const next = decide();
      if (next.kind !== task.kind || next.id !== task.id) { task = next; planAt = 0; }
    }

    let cmd = STOP; const H = hive();
    if (task) {
      out.note = task.kind;
      if (task.kind === 'floor') {
        const b = S.balls.find(q => q.id === task.id);
        const p = b && b.floor && me.held < CAPACITY && approach(b);
        if (!p) finish(); else { out.intake = true; cmd = drive(p, Math.atan2(b.x - me.x, b.z - me.z)); if (cmd.left < 0.05 && (task.t0 = task.t0 || t) + 1 < t) { avoidUntil.set(b.id, t + 5); finish(); } }
      } else if (task.kind === 'flower') cmd = flower(out);
      else if (task.kind === 'shoot') cmd = shoot(out, H, dt);
      else if (task.kind === 'park') { cmd = drive(S.lz, null); out.intake = me.held < CAPACITY; }
      else if (task.kind === 'defend') {
        const f = S.foe, near = f && dist(me, f) < 0.62; contact = near ? contact + dt : contact;
        if (!f || t > task.until || contact > 1.4) { restUntil = t + 7; contact = 0; finish(0); }
        else cmd = drive({ x: f.x + f.vx * 0.15, z: f.z + f.vz * 0.15 }, Math.atan2(f.x - me.x, f.z - me.z), { direct: true, through: true });
      } else {                                         // nothing to collect: wait where the next spill lands
        cmd = drive({ x: H.side * 0.95, z: S.hive.z + S.home * 0.55 }, Math.atan2(-H.side, 0)); out.intake = true;
        if (t >= (task.again = task.again || t + 0.5 + L.react)) finish(0);
      }
    }
    // keep the flywheel warm so the first shot doesn't wait on it
    if (L.prespin && me.held && out.power == null) { const a = aimAt(H.side); if (a.shot) out.power = flywheel(a.shot.speed / F.exitPerRpm); }

    out.power = out.power || 0;

    cmd = holdLine(unstick(cmd, task));
    out.fwd = cmd.fwd; out.right = cmd.right; out.turn = cmd.turn;
    // the turret keeps tracking the cell whatever the robot does
    if (L.turret) {
      const a = aimAt(H.side), step = 9 * dt;
      const to = a.yaw + err.yaw - me.yaw;
      turretTo += wrap(to - turretTo);                                          // keep turning the same way...
      if (Math.abs(turretTo) > 3.45) turretTo = wrap(to);                       // ...until it runs out of travel, then unwind
      turretYaw += clamp(turretTo - turretYaw, -step, step); out.turretYaw = turretYaw;
      if (a.shot && out.elev == null) out.elev = a.shot.elev;
    }
    return out;
  }

  function shoot(out, H, dt) {
    const me = S.me;
    if (!me.held) { finish(); return STOP; }
    // counting robots leave as soon as the cell has enough, if that leaves room to collect more on the way
    if (L.countLoad && H.tipping && me.held < CAPACITY && S.remaining > 12 && t - lastShot < 0.6) { finish(0); return STOP; }
    if (task.side !== H.side) { task.side = H.side; task.spot = launchSpot(H.side); linedUp = 0; }
    if (S.foe && L.avoid && dist(task.spot, S.foe) < 0.42 && dist(me, task.spot) > 0.3) task.spot = launchSpot(H.side);
    const a = aimAt(H.side), yaw = a.yaw + err.yaw;
    const cmd = drive(task.spot, L.turret ? null : yaw);
    if (!a.shot) return cmd;
    const rpm = a.shot.speed / F.exitPerRpm * err.speed;
    out.elev = a.shot.elev; out.power = flywheel(rpm);
    if (!L.prespin && cmd.left > 0.5) out.power = 0;                              // a rookie only spins up once it is there
    const sp = Math.hypot(me.vx, me.vz), there = L.rolling ? cmd.left < 0.4 && sp < 1.2 : cmd.left < 0.10 && sp < 0.15;
    const pointed = Math.abs(wrap(yaw - me.yaw - (L.turret ? turretYaw : 0))) < (L.turret ? 0.025 : 0.05);
    linedUp = there && pointed ? linedUp + dt : 0;
    const upToSpeed = Math.abs(me.rpm - rpm) < rpm * L.rpmTol;
    dbg = { left: cmd.left, there, pointed, slant: a.slant, linedUp, upToSpeed, rpm, open: H.open, spot: task.spot, D: a.D };
    if (H.open && there && pointed && a.slant < 0.75 && linedUp >= L.settle && upToSpeed && t - lastShot >= L.shotGap) out.feed = true;
    return cmd;
  }

  // FLOWER: line up square, lower the bar, push it under the stack, let the POLLEN stream in, back out
  function flower(out) {
    const f = S.flowers.find(q => q.id === task.id), me = S.me, n = { x: Math.sin(f.yaw), z: Math.cos(f.yaw) }, face = Math.atan2(-n.x, -n.z);
    const at = d => ({ x: f.x + n.x * d, z: f.z + n.z * d }), side = Math.abs((me.x - f.x) * n.z - (me.z - f.z) * n.x);
    out.intake = true;
    if (task.back) {
      const cmd = drive(at(0.5), face, { direct: true });
      if (cmd.left < 0.12 || t > task.back + 1.2) finish();
      return cmd;
    }
    if (!task.in) {
      const cmd = drive(at(0.46), face);
      if (!f.pollen) { finish(0); return STOP; }
      out.bar = cmd.left < 0.35 && me.held < CAPACITY;
      if (cmd.left < 0.07 && cmd.off < 0.08 && side < 0.05) task.in = t;
      return cmd;
    }
    out.bar = true;
    if (!f.pollen || me.held + S.me.pending >= CAPACITY || t - task.in > 3.5) { if (f.pollen && me.held < CAPACITY) avoidUntil.set(f.id, t + 6); task.back = t; }
    return drive(at(0.232), face, { direct: true, speed: 0.5 });
  }

  // no progress for a while: back away, and leave that target alone for a bit
  function unstick(cmd, job) {
    const me = S.me;
    if (escape) {
      if (t > escape.until) { escape = null; probe = null; return STOP; }
      const s = Math.sin(me.yaw), c = Math.cos(me.yaw);
      return { ...STOP, fwd: 0.8 * (escape.x * s + escape.z * c), right: 0.8 * (-escape.x * c + escape.z * s) };
    }
    const pushing = Math.abs(cmd.fwd) + Math.abs(cmd.right) > 0.25 && cmd.left > 0.12 && job && job.kind !== 'defend' && !job.in;
    if (!pushing) { probe = null; return cmd; }
    if (!probe) probe = { x: me.x, z: me.z, yaw: me.yaw, t };
    if (t - probe.t < 0.9) return cmd;
    const moved = dist(me, probe), turned = Math.abs(wrap(me.yaw - probe.yaw)); probe = null;
    if (moved > 0.07 || turned > 0.3) return cmd;
    const goal = path[path.length - 1] || me, d = dist(goal, me) || 1, k = Math.random() < 0.5 ? 1 : -1;
    const bx = -(goal.x - me.x) / d, bz = -(goal.z - me.z) / d;
    escape = { x: bx * 0.7 - bz * 0.7 * k, z: bz * 0.7 + bx * 0.7 * k, until: t + 0.45 };
    if (job.id != null) { avoidUntil.set(job.id, t + 5); task = null; thinkUntil = escape.until; }
    planAt = 0;
    return cmd;
  }

  return { level, label: L.label, tuning: L.tuning, reset, update, get job() { return task ? task.kind : 'think'; }, get debug() { return dbg; } };
}
