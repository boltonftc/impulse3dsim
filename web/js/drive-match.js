// "Match my robot": reads PowerLogger CSVs from the real robot and works out the four drive sliders in
// Settings > robot tuning. Also owns the acceleration rule, so the physics and the fit always agree.
// No DOM and no physics engine in here: it runs the same in the page and in a plain Node test.

export const DRIVE = {
  TOP_IPS: 65.3,          // forward speed at drive speed 1.0 (ideal 312 RPM on 4 in wheels), in/s
  SPIN_DPS: 267.6,        // spin rate at drive speed 1.0 and turn speed 1.0, deg/s
  MOTOR_TAU: 0.15,        // SimDrivetrain's motor lag, s
  BODY_TAU: 0.12,         // chassis lag with no acceleration limit, s
  BODY_TAU_LIMITED: 0.06, // chassis lag once an acceleration limit is doing the work, s
  LIN_DAMP: 0.5, ROT_TAU: 0.10,
  NO_LIMIT: 1.5,          // accel slider at its top end = no limit (the sim's original feel)
  BRAKE: 0.65,            // stopping power compared with a launch from rest
  FADE: 0.75,             // how much of the push is gone by top speed: motors get weaker as they spin faster
};
const IN_PER_G = 386.1;

/** Largest acceleration (in g) the wheels can give at speed `v`, for an accel setting `g` and top speed `vTop`. */
export function accelLimit(g, v, vTop, speedingUp) {
  if (!(g < DRIVE.NO_LIMIT)) return Infinity;
  if (!speedingUp) return g * DRIVE.BRAKE;            // braking doesn't fade, but skidding tires grip less
  return g * (1 - DRIVE.FADE * Math.min(1, Math.max(0, v / vTop)));
}

/** Steps the sim's straight-line drive. `power(t)` is 0..1. Returns speeds (in/s) at the times asked for. */
export function simLaunch(scale, g, power, times) {
  const vTop = DRIVE.TOP_IPS * scale, tau = g < DRIVE.NO_LIMIT ? DRIVE.BODY_TAU_LIMITED : DRIVE.BODY_TAU, h = 0.002;
  let wheel = 0, v = 0, t = 0; const out = [];
  for (const until of times) {
    while (t < until) {
      wheel += (power(t) * vTop - wheel) * h / DRIVE.MOTOR_TAU;
      let a = (wheel - v) / tau;
      const lim = accelLimit(g, v, vTop, a > 0) * IN_PER_G;
      a = Math.max(-lim, Math.min(lim, a));
      v += (a - DRIVE.LIN_DAMP * v) * h; t += h;
    }
    out.push(v);
  }
  return out;
}

/** Seconds from a stop to `ips` at full power, or null if the robot never gets there. */
export function timeTo(scale, g, ips) {
  const ts = Array.from({ length: 60 }, (_, i) => (i + 1) * 0.05), vs = simLaunch(scale, g, () => 1, ts);
  const i = vs.findIndex(v => v >= ips);
  return i < 0 ? null : ts[i];
}

export function parsePowerCsv(text) {
  const lines = String(text || '').split(/\r?\n/).filter(l => l && l[0] !== '#');
  if (lines.length < 20) return null;
  const head = lines[0].split(',').map(s => s.trim());
  const need = ['t_s', 'cmd_fl', 'cmd_fr', 'cmd_bl', 'cmd_br', 'vx', 'vy', 'omega'];
  if (need.some(k => !head.includes(k))) return null;
  const at = need.map(k => head.indexOf(k)), rows = [];
  for (let i = 1; i < lines.length; i++) {
    const c = lines[i].split(','), v = at.map(k => parseFloat(c[k]));
    if (v.every(Number.isFinite)) rows.push(v);
  }
  if (rows.length < 20) return null;
  return rows.map(([t, fl, fr, bl, br, vx, vy, om]) => ({
    t, v: Math.hypot(vx, vy), om: Math.abs(om),
    f: Math.abs(fl + fr + bl + br) / 4, s: Math.abs(fl - fr - bl + br) / 4, r: Math.abs(fl - fr + bl - br) / 4,
  }));
}

const pct = (a, p) => { const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(p * s.length))]; };
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

/**
 * Fits the drive sliders to one or more logs.
 * @returns {{ok:boolean, values:object, measured:object, notes:string[]}} `values` holds only what the logs could show.
 */
export function fitDrive(texts) {
  const fwd = [], strafe = [], spin = [], launches = [], notes = []; let used = 0;
  for (const text of texts) {
    const R = parsePowerCsv(text); if (!R) continue;
    used++;
    for (let i = 3; i < R.length - 3; i++) {
      const a = (R[i + 3].v - R[i - 3].v) / Math.max(1e-3, R[i + 3].t - R[i - 3].t), q = R[i];
      if (Math.abs(a) < 20) {                         // cruising, not still speeding up
        if (q.f > 0.9 && q.v > 20) fwd.push(q.v);
        if (q.s > 0.9 && q.v > 15) strafe.push(q.v);
      }
      if (q.r > 0.9 && q.om > 60) spin.push(q.om);
    }
    // launches: from a stop, straight ahead, power up quickly and held at least 0.7 s
    for (let i = 1; i < R.length - 1; i++) {
      if (!(R[i].f > 0.15 && R[i - 1].f <= 0.15 && R[i].v < 4)) continue;
      const t0 = R[i].t; let j = i;
      while (j < R.length && R[j].t - t0 < 1.2 && R[j].f > (R[j].t - t0 > 0.2 ? 0.8 : 0.1)) j++;
      if (R[j - 1].t - t0 > 0.7) launches.push(R.slice(i, j).map(q => ({ t: q.t - t0, v: q.v, p: q.f })));
    }
  }
  if (!used) return { ok: false, values: {}, measured: {}, notes: ['No drive data found. Use a PowerLogger v3 file (it needs the wheel power and Pinpoint speed columns).'] };

  const values = {}, measured = { files: used };
  const limDamp = 1 / (1 + DRIVE.LIN_DAMP * DRIVE.BODY_TAU_LIMITED), rotDamp = 1 / (1 + DRIVE.LIN_DAMP * DRIVE.ROT_TAU);
  if (fwd.length >= 15) {
    measured.forwardIps = pct(fwd, 0.75);
    values.driveSpeedScale = clamp(measured.forwardIps / (DRIVE.TOP_IPS * limDamp), 0.4, 1.6);
  } else notes.push('Not enough straight full-speed driving: do three runs of 3+ tiles at full stick.');
  const scale = values.driveSpeedScale;
  if (strafe.length >= 15 && scale) {
    measured.strafeIps = pct(strafe, 0.75);
    values.strafeScale = clamp(measured.strafeIps / measured.forwardIps, 0.4, 1);
  } else notes.push('Not enough full-speed strafing: strafe 3 tiles each way at full stick.');
  if (spin.length >= 15 && scale) {
    measured.spinDps = pct(spin, 0.75);
    values.turnScale = clamp(measured.spinDps / (DRIVE.SPIN_DPS * rotDamp * scale), 0.4, 2);
  } else notes.push('Not enough full-power spinning: spin in place for two seconds each way.');
  // replay each launch's own power through the sim's drive and keep the setting that tracks it best; the middle
  // launch wins, so one odd run can't skew it. A launch that stays slow was blocked (a wall, another robot).
  const good = launches.filter(L => scale && L[L.length - 1].v > 0.55 * measured.forwardIps);
  if (good.length) {
    const fits = good.map(L => {
      let best = null;
      for (let g = 0.10; g < 1.2; g += 0.01) {
        let k = 0; const p = t => { while (k < L.length - 1 && L[k + 1].t <= t) k++; return L[k].p; };
        const e = Math.sqrt(simLaunch(scale, g, p, L.map(q => q.t)).reduce((s, v, i) => s + (v - L[i].v) ** 2, 0) / L.length);
        if (!best || e < best.e) best = { g, e };
      }
      return best;
    }).sort((x, y) => x.g - y.g);
    const mid = fits[Math.floor(fits.length / 2)];
    values.driveAccelG = Math.round(mid.g * 100) / 100;
    measured.launches = good.length; measured.launchErrorIps = mid.e;
  } else notes.push('No clean launch found: from a stop, push the stick straight to full and hold it for a second.');
  for (const k of ['driveSpeedScale', 'strafeScale', 'turnScale']) if (values[k] != null) values[k] = Math.round(values[k] * 100) / 100;
  return { ok: Object.keys(values).length > 0, values, measured, notes };
}
