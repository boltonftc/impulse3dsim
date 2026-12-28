/* <rear-aim-widget>: a robot with a FIXED shooter on its BACK aims by turning the whole robot,
 * using the same push (P) + brake (D) math as HiveAim.java. Drag the robot, toggle AIM, run a snap test. */
(function () {
  if (customElements.get('rear-aim-widget')) return;

  const CELLS = { L: { x: -11.4, y: -12.75 }, R: { x: 10.2, y: -12.75 } };
  const DEAD = 6, ON_T = 1.5, MIN_TURN = 0.08;
  const OMEGA_MAX = 280, TAU = 0.12, CTRL_DT = 0.02, PHYS_DT = 1 / 400;
  const wrap = d => { while (d > 180) d -= 360; while (d <= -180) d += 360; return d; };
  const deg = r => r * 180 / Math.PI, rad = d => d * Math.PI / 180;
  const PRESETS = [
    { name: 'Gentle (P only)', kp: 0.005, kd: 0 },
    { name: 'Aggressive P only', kp: 0.06, kd: 0 },
    { name: 'Aggressive + brake (our code)', kp: 0.04, kd: 0.004 },
  ];

  class RearAimWidget extends HTMLElement {
    connectedCallback() {
      if (this._init) { this._start(); return; }
      this._init = true;
      const s = this.attachShadow({ mode: 'open' });
      s.innerHTML = `<style>
        :host{display:block;font-family:inherit;color:#e2e8f0}
        .wrap{max-width:680px}
        canvas{width:100%;display:block;border-radius:10px;background:#0b1220;touch-action:none;cursor:grab}
        .row{display:flex;flex-wrap:wrap;gap:6px;margin:8px 0;align-items:center}
        button{font:inherit;font-size:.85rem;padding:6px 10px;border-radius:8px;border:1px solid #334155;background:#0f172a;color:#e2e8f0;cursor:pointer}
        button.on{background:#14b8a6;color:#04201c;border-color:#14b8a6;font-weight:700}
        button.aim.on{background:#f28c28;border-color:#f28c28;color:#1a0d00}
        label{font-size:.82rem;color:#94a3b8;display:flex;gap:6px;align-items:center}
        input[type=range]{width:120px}
        .read{font-family:ui-monospace,Consolas,monospace;font-size:.8rem;line-height:1.5;background:#0f172a;border-radius:8px;padding:8px 10px}
        .res{font-weight:700;padding:6px 10px;border-radius:8px;background:#0f172a;display:none}
        .k{color:#94a3b8}.o{color:#f28c28}.s{color:#7dd3fc}.g{color:#4ade80}
      </style>
      <div class="wrap">
        <canvas class="fld"></canvas>
        <canvas class="chart" style="margin-top:6px;height:90px;cursor:default"></canvas>
        <div class="row">
          <button class="aim">AIM: OFF</button>
          <button class="snap">&#9889; Snap test</button>
          <label>heading <input type="range" class="hdg" min="-180" max="180" step="1"></label>
        </div>
        <div class="row presets"></div>
        <div class="row">
          <label>KP <input type="range" class="kp" min="0.005" max="0.10" step="0.005"><span class="kpv"></span></label>
          <label>KD <input type="range" class="kd" min="0" max="0.010" step="0.0005"><span class="kdv"></span></label>
        </div>
        <div class="res"></div>
        <div class="read"></div>
      </div>`;
      this.$ = q => s.querySelector(q);
      this.cv = this.$('.fld'); this.ch = this.$('.chart');
      this.st = { x: 30, y: -45, h: 90, rate: 0, aim: false, right: true, kp: 0.04, kd: 0.004,
                  cmd: 0, push: 0, brake: 0, err: NaN, seen: { h: 90, rate: 0 }, ctrlT: 0, hist: [], t: 0 };
      this.snap = null; this.trail = []; this.ball = null;
      const pr = this.$('.presets');
      PRESETS.forEach(p => { const b = document.createElement('button'); b.textContent = p.name;
        b.onclick = () => { this.st.kp = p.kp; this.st.kd = p.kd; this._syncInputs(); }; pr.appendChild(b); });
      this.$('.aim').onclick = () => { this.st.aim = !this.st.aim; this.snap = null; this.$('.res').style.display = 'none'; this._syncInputs(); };
      this.$('.snap').onclick = () => this._snapTest();
      this.$('.kp').oninput = e => { this.st.kp = +e.target.value; this._syncInputs(); };
      this.$('.kd').oninput = e => { this.st.kd = +e.target.value; this._syncInputs(); };
      this.$('.hdg').oninput = e => { this.st.h = +e.target.value; this.st.rate = 0; this.st.seen.h = this.st.h; };
      this.$('.hdg').addEventListener('pointerdown', () => { this._dragHdg = true; });
      window.addEventListener('pointerup', () => { this._dragHdg = false; });
      this._bindDrag();
      this._syncInputs();
      this._ro = new ResizeObserver(() => this._size()); this._ro.observe(this.cv);
      this._io = new IntersectionObserver(es => { this._vis = es[0].isIntersecting; if (this._vis) this._start(); });
      this._io.observe(this);
      this._size(); this._start();
    }
    disconnectedCallback() { cancelAnimationFrame(this._raf); this._raf = 0; }

    _syncInputs() {
      const st = this.st;
      this.$('.kp').value = st.kp; this.$('.kd').value = st.kd;
      this.$('.kpv').textContent = st.kp.toFixed(3); this.$('.kdv').textContent = st.kd.toFixed(4);
      const a = this.$('.aim'); a.textContent = 'AIM: ' + (st.aim ? 'ON' : 'OFF'); a.classList.toggle('on', st.aim);
      this.$('.presets').querySelectorAll('button').forEach((b, i) =>
        b.classList.toggle('on', PRESETS[i].kp === st.kp && PRESETS[i].kd === st.kd));
    }
    _size() {
      const w = Math.max(280, this.cv.clientWidth || 600), dpr = window.devicePixelRatio || 1;
      this.W = w; this.cv.width = w * dpr; this.cv.height = w * dpr; this.cv.style.height = w + 'px';
      this.cv.getContext('2d').setTransform(dpr, 0, 0, dpr, 0, 0);
      this.ch.width = w * dpr; this.ch.height = 90 * dpr; this.ch.getContext('2d').setTransform(dpr, 0, 0, dpr, 0, 0);
    }
    _px(x, y) { const k = this.W / 144; return [(x + 72) * k, (72 - y) * k]; }
    _fromPx(px, py) { const k = this.W / 144; return [px / k - 72, 72 - py / k]; }
    _bindDrag() {
      const pos = e => { const r = this.cv.getBoundingClientRect(); return this._fromPx(e.clientX - r.left, e.clientY - r.top); };
      this.cv.addEventListener('pointerdown', e => {
        const [x, y] = pos(e); if (Math.hypot(x - this.st.x, y - this.st.y) > 16) return;
        this._drag = true; this.cv.setPointerCapture(e.pointerId); this.cv.style.cursor = 'grabbing';
      });
      this.cv.addEventListener('pointermove', e => {
        if (!this._drag) return; const [x, y] = pos(e);
        this.st.x = Math.max(-63, Math.min(63, x)); this.st.y = Math.max(-63, Math.min(63, y));
      });
      const up = () => { this._drag = false; this.cv.style.cursor = 'grab'; };
      this.cv.addEventListener('pointerup', up); this.cv.addEventListener('pointercancel', up);
    }

    target() {   // HiveAim.targetHeading(): which cell, arrow, + 180
      const st = this.st;
      if (st.x > DEAD) st.right = true;
      if (st.x < -DEAD) st.right = false;
      const c = st.right ? CELLS.R : CELLS.L;
      const field = deg(Math.atan2(c.y - st.y, c.x - st.x));
      return { field, tgt: wrap(field + 180), cell: c };
    }
    _control() {  // HiveAim.turnPower(), with the PREVIOUS loop's readings (a real loop is never instant)
      const st = this.st, seen = st.seen;
      st.seen = { h: st.h, rate: st.rate };
      if (!st.aim) { st.cmd = 0; st.push = st.brake = 0; st.err = NaN; return; }
      const { tgt } = this.target();
      st.err = wrap(tgt - seen.h);
      st.push = st.kp * st.err; st.brake = -st.kd * seen.rate;
      let ccw = st.push + st.brake;
      if (Math.abs(st.err) < ON_T) ccw = 0;
      else if (Math.abs(ccw) < MIN_TURN) ccw = Math.sign(st.err) * MIN_TURN;
      st.cmd = Math.max(-1, Math.min(1, ccw));
    }
    _step(dt) {
      const st = this.st;
      for (let t = 0; t < dt; t += PHYS_DT) {
        st.ctrlT += PHYS_DT;
        if (st.ctrlT >= CTRL_DT) { st.ctrlT -= CTRL_DT; this._control(); }
        st.rate += (st.cmd * OMEGA_MAX - st.rate) / TAU * PHYS_DT;
        st.h = wrap(st.h + st.rate * PHYS_DT);
      }
      st.t += dt;
      const { tgt } = this.target(), e = wrap(tgt - st.h);
      st.hist.push([st.t, e]); while (st.hist.length && st.t - st.hist[0][0] > 3) st.hist.shift();
      this.trail.push([st.t, st.h]); while (this.trail.length && st.t - this.trail[0][0] > 1) this.trail.shift();
      if (this.snap) this._snapTrack(e, dt);
      if (st.aim && Math.abs(e) < ON_T && Math.abs(st.rate) < 20 && !this._wasOn) { this._wasOn = true; this._fire(); }
      if (Math.abs(e) > 5) this._wasOn = false;
      if (this.ball) { this.ball.t += dt / 0.6; if (this.ball.t >= 1) this.ball = null; }
      if (!this._dragHdg) this.$('.hdg').value = Math.round(st.h);
    }
    _fire() {
      const st = this.st, { cell } = this.target(), b = rad(st.h + 180);
      this.ball = { x0: st.x + 11 * Math.cos(b), y0: st.y + 11 * Math.sin(b), x1: cell.x, y1: cell.y, t: 0 };
    }
    _snapTest() {
      const st = this.st, { tgt } = this.target();
      st.h = wrap(tgt - 150); st.rate = 0; st.seen = { h: st.h, rate: 0 }; st.cmd = 0;
      st.aim = true; this._wasOn = false; this._syncInputs();
      this.snap = { t: 0, first: null, inSince: null, settled: null, sign: 1, over: 0, swings: 0, lastSign: 1 };
      this.$('.res').style.display = 'none';
    }
    _snapTrack(e, dt) {
      const sn = this.snap; sn.t += dt;
      const sg = Math.sign(e) || sn.lastSign;
      if (sn.first == null && Math.abs(e) < ON_T) sn.first = sn.t;
      if (sn.first != null && sg !== 1) sn.over = Math.max(sn.over, Math.abs(e));   // went past (the start error was +150)
      if (Math.abs(e) > ON_T && sg !== sn.lastSign) { sn.swings++; sn.lastSign = sg; }
      if (Math.abs(e) < ON_T) { if (sn.inSince == null) sn.inSince = sn.t; if (sn.t - sn.inSince >= 0.25 && sn.settled == null) sn.settled = sn.inSince; }
      else sn.inSince = null;
      const res = this.$('.res');
      if (sn.settled != null || sn.t > 3) {
        res.style.display = 'block';
        res.innerHTML = sn.settled != null
          ? `<span class="g">Settled in ${sn.settled.toFixed(2)} s</span> &middot; overshoot ${sn.over.toFixed(0)}&deg; &middot; ${sn.swings} swing${sn.swings === 1 ? '' : 's'}`
          : `<span class="o">Still wobbling after 3 s!</span> &middot; ${sn.swings} swings`;
        this.snap = null;
      }
    }

    _start() {
      if (this._raf) return;
      let last = performance.now();
      const loop = now => {
        if (!this._vis && this._vis !== undefined) { this._raf = 0; return; }
        const dt = Math.min(0.05, (now - last) / 1000); last = now;
        this._step(dt); this._draw();
        this._raf = requestAnimationFrame(loop);
      };
      this._raf = requestAnimationFrame(loop);
    }

    _draw() {
      const g = this.cv.getContext('2d'), W = this.W, k = W / 144, st = this.st;
      const { field, tgt, cell } = this.target();
      g.clearRect(0, 0, W, W);
      g.fillStyle = '#1e293b'; g.fillRect(0, 0, W, W);
      g.strokeStyle = '#334155'; g.lineWidth = 1;
      for (let i = 1; i < 6; i++) { g.beginPath(); g.moveTo(i * W / 6, 0); g.lineTo(i * W / 6, W); g.moveTo(0, i * W / 6); g.lineTo(W, i * W / 6); g.stroke(); }
      // dead zone
      const [dz0] = this._px(-DEAD, 0), [dz1] = this._px(DEAD, 0);
      g.fillStyle = 'rgba(148,163,184,.10)'; g.fillRect(dz0, 0, dz1 - dz0, W);
      g.fillStyle = '#64748b'; g.font = '11px sans-serif'; g.textAlign = 'center'; g.fillText('dead zone', (dz0 + dz1) / 2, 14);
      // drivers wall
      g.fillStyle = '#ef4444'; g.fillRect(0, W - 4, W, 4);
      g.fillStyle = '#fca5a5'; g.fillText('YOUR DRIVERS', W / 2, W - 8);
      // hive
      const [hl] = this._px(-16, 0), [hr] = this._px(15, 0), [, hy] = this._px(0, -12.75);
      g.strokeStyle = '#94a3b8'; g.lineWidth = 3; g.beginPath(); g.moveTo(hl, hy); g.lineTo(hr, hy); g.stroke();
      for (const key of ['L', 'R']) {
        const c = CELLS[key], [cx, cy] = this._px(c.x, c.y), active = c === cell;
        g.beginPath(); g.arc(cx, cy, 2.6 * k, 0, 7); g.fillStyle = active ? '#facc15' : '#475569'; g.fill();
        g.fillStyle = '#e2e8f0'; g.fillText(key === 'L' ? 'left cell' : 'right cell', cx, cy - 4 * k);
      }
      const [rx, ry] = this._px(st.x, st.y), [cx, cy] = this._px(cell.x, cell.y);
      // line robot -> cell
      g.setLineDash([5, 5]); g.strokeStyle = '#7dd3fc'; g.lineWidth = 1.5;
      g.beginPath(); g.moveTo(rx, ry); g.lineTo(cx, cy); g.stroke(); g.setLineDash([]);
      // heading trail
      if (this.trail.length > 1) {
        g.strokeStyle = 'rgba(242,140,40,.25)'; g.lineWidth = 6; g.beginPath();
        const a0 = rad(this.trail[0][1] + 180), a1 = rad(st.h + 180);
        let d = wrap(deg(a1 - a0)); g.arc(rx, ry, 14 * k, -a0, -(a0 + rad(d)), d > 0); g.stroke();
      }
      // shooter aim line (out the BACK)
      const on = st.aim && Math.abs(wrap(tgt - st.h)) < ON_T, bk = rad(st.h + 180);
      g.strokeStyle = on ? '#4ade80' : '#f28c28'; g.lineWidth = 2; g.setLineDash([3, 4]);
      g.beginPath(); g.moveTo(rx, ry); g.lineTo(rx + Math.cos(bk) * 60 * k, ry - Math.sin(bk) * 60 * k); g.stroke(); g.setLineDash([]);
      // robot body (18" square), rotated: canvas y is down, so rotate by -heading
      g.save(); g.translate(rx, ry); g.rotate(-rad(st.h));
      const h = 9 * k;
      g.fillStyle = '#334155'; g.strokeStyle = '#cbd5e1'; g.lineWidth = 2; g.fillRect(-h, -h, 2 * h, 2 * h); g.strokeRect(-h, -h, 2 * h, 2 * h);
      g.fillStyle = '#22c55e'; g.fillRect(h - 3, -h + 2, 5, 2 * h - 4);            // intake on the FRONT (+x local)
      g.fillStyle = '#f28c28'; g.fillRect(-h - 2, -h * 0.45, h * 0.7, h * 0.9);     // shooter on the BACK
      g.fillStyle = '#04201c'; g.font = `bold ${Math.max(9, 3.2 * k)}px sans-serif`; g.textAlign = 'center';
      g.restore();
      g.fillStyle = '#e2e8f0'; g.font = '11px sans-serif';
      g.fillText('drag me', rx, ry + 15 * k);
      // ball
      if (this.ball) {
        const b = this.ball, t = b.t, [bx, by] = this._px(b.x0 + (b.x1 - b.x0) * t, b.y0 + (b.y1 - b.y0) * t);
        g.beginPath(); g.arc(bx, by, (1.6 + Math.sin(t * Math.PI) * 1.4) * k, 0, 7); g.fillStyle = '#facc15'; g.fill();
      }
      if (on) {
        g.fillStyle = '#4ade80'; g.font = 'bold 16px sans-serif'; g.textAlign = 'right'; g.fillText('ON TARGET \u2713', W - 10, 24);
      }
      // legend
      g.textAlign = 'left'; g.font = '11px sans-serif';
      g.fillStyle = '#22c55e'; g.fillText('\u25a0 intake (front)', 8, 18);
      g.fillStyle = '#f28c28'; g.fillText('\u25a0 shooter (back)', 8, 32);
      this._drawChart(); this._readout(field, tgt);
    }
    _drawChart() {
      const g = this.ch.getContext('2d'), W = this.W, H = 90, st = this.st, hist = st.hist;
      g.clearRect(0, 0, W, H); g.fillStyle = '#0b1220'; g.fillRect(0, 0, W, H);
      const ys = e => H / 2 - Math.max(-1, Math.min(1, e / 60)) * (H / 2 - 6);
      g.fillStyle = 'rgba(74,222,128,.18)'; g.fillRect(0, ys(ON_T * 4), W, ys(-ON_T * 4) - ys(ON_T * 4));
      g.strokeStyle = '#334155'; g.beginPath(); g.moveTo(0, H / 2); g.lineTo(W, H / 2); g.stroke();
      g.fillStyle = '#64748b'; g.font = '10px sans-serif'; g.textAlign = 'left';
      g.fillText('error (deg), last 3 s  \u00b7  +60', 6, 11); g.fillText('-60', 6, H - 3);
      if (hist.length < 2) return;
      const t0 = st.t - 3; g.strokeStyle = '#f28c28'; g.lineWidth = 2; g.beginPath();
      hist.forEach(([t, e], i) => { const x = (t - t0) / 3 * W, y = ys(e); i ? g.lineTo(x, y) : g.moveTo(x, y); }); g.stroke();
    }
    _readout(field, tgt) {
      const st = this.st, f = (v, d = 1) => (v >= 0 ? '+' : '') + v.toFixed(d);
      const bar = (v, cls) => `<span class="${cls}">${'\u2588'.repeat(Math.round(Math.min(1, Math.abs(v)) * 12)).padEnd(12, '\u00b7')}</span> ${f(v, 2)}`;
      this.$('.read').innerHTML =
        `<span class="k">field angle to cell</span> ${f(field)}&deg; <span class="k">+ 180 (shooter on the back) = target</span> <b>${f(tgt)}&deg;</b><br>` +
        `<span class="k">robot heading</span> ${f(st.h)}&deg; &nbsp; <span class="k">error</span> <b>${isNaN(st.err) ? '--' : f(st.err) + '&deg;'}</b> &nbsp; <span class="k">turn rate</span> ${f(st.rate, 0)}&deg;/s<br>` +
        `<span class="o">push  = KP &times; error</span> ${bar(st.push, 'o')}<br>` +
        `<span class="s">brake = &minus;KD &times; rate</span> ${bar(st.brake, 's')}<br>` +
        `<span class="g">turn power (+ = CCW)</span> ${bar(st.cmd, 'g')} <span class="k">(Drivebase gets &minus;this)</span>`;
    }
  }
  customElements.define('rear-aim-widget', RearAimWidget);
})();
