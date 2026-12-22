// ---- Psychrometric core (IP units internally; ASHRAE Handbook—Fundamentals 2017, Ch. 1) ----
const Psy = (() => {
  const R = 459.67;
  // Saturation pressure over ice (<32 F) / liquid water (>=32 F), psia. Hyland-Wexler, ASHRAE eq. 5-6 (IP).
  function pws(tF) {
    const T = tF + R;
    let ln;
    if (tF < 32) {
      ln = -1.0214165e4 / T - 4.8932428 - 5.3765794e-3 * T + 1.9202377e-7 * T * T
        + 3.5575832e-10 * T ** 3 - 9.0344688e-14 * T ** 4 + 4.1635019 * Math.log(T);
    } else {
      ln = -1.0440397e4 / T - 1.129465e1 - 2.7022355e-2 * T + 1.289036e-5 * T * T
        - 2.4780681e-9 * T ** 3 + 6.5459673 * Math.log(T);
    }
    return Math.exp(ln);
  }
  // Standard atmosphere, ASHRAE eq. 3 (IP): psia from elevation in ft
  const pAlt = ft => 14.696 * Math.pow(1 - 6.8754e-6 * ft, 5.2559);
  // above the boiling point at the site pressure there is no saturation limit
  const Ws = (t, p) => { const e = pws(t); return e < p ? 0.621945 * e / (p - e) : Infinity; };
  // Humidity ratio from dry bulb + thermodynamic wet bulb, ASHRAE eq. 33 (water) / 35 (ice)
  function W_dbwb(t, tw, p) {
    const ws = Ws(tw, p);
    if (tw >= 32) return ((1093 - 0.556 * tw) * ws - 0.240 * (t - tw)) / (1093 + 0.444 * t - tw);
    return ((1220 - 0.04 * tw) * ws - 0.240 * (t - tw)) / (1220 + 0.444 * t - 0.48 * tw);
  }
  const h = (t, W) => 0.240 * t + W * (1061 + 0.444 * t);                 // Btu/lb_da
  const v = (t, W, p) => 0.370486 * (t + R) * (1 + 1.607858 * W) / p;    // ft3/lb_da
  const pw = (W, p) => p * W / (0.621945 + W);
  function bisect(f, lo, hi, n = 80) {
    let flo = f(lo);
    for (let i = 0; i < n; i++) {
      const mid = (lo + hi) / 2, fm = f(mid);
      if ((fm > 0) === (flo > 0)) { lo = mid; flo = fm; } else hi = mid;
    }
    return (lo + hi) / 2;
  }
  const dew = (W, p) => { const e = pw(W, p); return W <= 0 ? NaN : bisect(t => pws(t) - e, -148, 250); };
  // Eq. 33 (water bulb) and eq. 35 (ice bulb) don't meet at 32 °F. In dry air with a wet bulb near freezing,
  // some humidity ratios satisfy both: one root below 32 °F (ice) and one above (water). Like PsychroLib,
  // take the ice root whenever it exists; wbRoots() reports both so the UI can flag the overlap.
  const ICE = 32 - 1e-9;
  function wb(t, W, p) {
    if (t > 32 && W > W_dbwb(t, ICE, p)) return bisect(tw => W_dbwb(t, tw, p) - W, 32, t);
    return bisect(tw => W_dbwb(t, tw, p) - W, -148, Math.min(t, ICE));
  }
  // water-bulb root wherever one exists (used when a wet bulb ≥ 32 °F is entered)
  function wbWater(t, W, p) {
    if (t > 32 && W >= W_dbwb(t, 32, p)) return bisect(tw => W_dbwb(t, tw, p) - W, 32, t);
    return wb(t, W, p);
  }
  function wbRoots(t, W, p) {
    if (!(t > 32)) return null;
    const wWater = W_dbwb(t, 32, p), wIce = W_dbwb(t, ICE, p);
    if (!(W >= wWater && W <= wIce)) return null;
    return { ice: bisect(tw => W_dbwb(t, tw, p) - W, -148, ICE), water: bisect(tw => W_dbwb(t, tw, p) - W, 32, t) };
  }
  const rh = (t, W, p) => pw(W, p) / pws(t);
  function state(t, W, p) {
    return { t, W, h: h(t, W), v: v(t, W, p), rh: rh(t, W, p), wb: wb(t, W, p), dp: dew(W, p) };
  }
  // streams: [{q, t, tw}] q in CFM. basis: 'actual' (CFM at stream state) or 'standard' (0.075 lb/ft3 moist air)
  function mix(streams, p, basis) {
    const S = streams.map(s => {
      const W = W_dbwb(s.t, s.tw, p);
      const st = state(s.t, W, p);
      st.m = basis === 'standard' ? s.q * 0.075 / (1 + W) : s.q / st.v;   // lb_da/min
      st.q = s.q;
      return st;
    });
    const m = S.reduce((a, s) => a + s.m, 0);
    const Wm = S.reduce((a, s) => a + s.m * s.W, 0) / m;
    const hm = S.reduce((a, s) => a + s.m * s.h, 0) / m;
    let tm = (hm - 1061 * Wm) / (0.240 + 0.444 * Wm);
    const tLine = tm;
    let fog = null, Wv = Wm;
    if (Wm > Ws(tm, p)) {
      // Supersaturated: mixture fogs. Equilibrium = saturated air + entrained liquid at the same temperature.
      tm = bisect(t => h(t, Ws(t, p)) + (Wm - Ws(t, p)) * (t - 32) - hm, tm - 5, tm + 40);
      Wv = Ws(tm, p);
      fog = { liquid: Wm - Wv };
    }
    const M = state(tm, Wv, p);
    M.h = hm; M.m = m; M.fog = fog; M.Wtotal = Wm; M.tLine = tLine;
    M.qActual = m * M.v;
    M.qStd = m * (1 + Wv) / 0.075;
    const qSum = streams.reduce((a, s) => a + s.q, 0);
    M.tSimple = streams.reduce((a, s) => a + s.q * s.t, 0) / qSum;
    M.qSum = qSum;
    return { streams: S, mix: M };
  }

  // ---- Any-two-inputs solver ----
  // Variables: DB, WB, DP (°F), RH (fraction), W (lb/lb), h (Btu/lb IP, or kJ/kg SI when si=true), v (ft3/lb)
  const hSI = (t, W) => { const c = (t - 32) / 1.8; return 1.006 * c + W * (2501 + 1.86 * c); };
  const DEPENDENT = [['DP', 'W'], ['WB', 'h']];
  function props(t, W, p, si) {
    const st = state(t, W, p);
    const e = pw(W, p), ws = Ws(t, p);
    return { wbRoots: wbRoots(t, W, p), DB: t, WB: st.wb, DP: st.dp, RH: st.rh, W, h: si ? hSI(t, W) : st.h, hIP: st.h, hSI: hSI(t, W), v: st.v,
      pw: e, Ws: Number.isFinite(ws) ? ws : NaN, mu: Number.isFinite(ws) ? W / ws : NaN, rho: (1 + W) / st.v };
  }
  function solve(inp, p, si) {
    const keys = Object.keys(inp);
    if (keys.length !== 2) return { error: 'Enter two values.' };
    if (DEPENDENT.some(([a, b]) => keys.includes(a) && keys.includes(b)))
      return { error: keys.includes('DP') ? 'Dew point and humidity ratio describe the same thing. Pick one of them plus another property.' : 'Wet bulb and enthalpy are nearly parallel on the chart, so together they do not fix a state. Pick another pair.' };
    // an entered WB ≥ 32 °F can only be a water-bulb root, one below 32 °F only an ice-bulb root
    const G = {
      DB: (t, W) => t, WB: (t, W) => inp.WB >= 32 ? wbWater(t, W, p) : wb(t, W, p), DP: (t, W) => dew(W, p), RH: (t, W) => rh(t, W, p),
      W: (t, W) => W, h: (t, W) => si ? hSI(t, W) : h(t, W), v: (t, W) => v(t, W, p),
    };
    // humidity ratio at temperature t implied by one variable (closed form)
    const Wat = (k, x, t) => {
      switch (k) {
        case 'W': return x;
        case 'DP': return Ws(x, p);
        case 'WB': return t >= x ? W_dbwb(t, x, p) : NaN;
        case 'RH': { const e = x * pws(t); return e < p ? 0.621945 * e / (p - e) : Infinity; }
        case 'h': if (si) { const c = (t - 32) / 1.8; return (x - 1.006 * c) / (2501 + 1.86 * c); } return (x - 0.240 * t) / (1061 + 0.444 * t);
        case 'v': return (x * p / (0.370486 * (t + R)) - 1) / 1.607858;
      }
    };
    // 3e-4 tolerance: ASHRAE eq. 35 (ice bulb) returns slightly above Ws when t = t* (≈0.02% at −60 °F)
    const okW = (t, W) => Number.isFinite(W) && W >= -1e-9 && W <= Ws(t, p) * (1 + 3e-4);
    let t, W;
    const [k1, k2] = keys.includes('DB') ? ['DB', keys.find(k => k !== 'DB')] : keys;
    if (k1 === 'DB') {
      t = inp.DB; W = Wat(k2, inp[k2], t);
    } else {
      // scan temperature for the root of the second variable's residual
      const a = ['W', 'DP'].includes(k2) ? k2 : k1, b = a === k1 ? k2 : k1;
      const res = tt => { const w = Wat(a, inp[a], tt); return okW(tt, w) ? G[b](tt, w) - inp[b] : NaN; };
      let prev = null, lo = null, hi = null;
      // residual treated as zero at a region boundary; sized to a ~1e-4 relative error in W (the eq. 35 mismatch)
      const tol = { RH: 2e-4, DB: 2e-3, WB: 2e-3, DP: 2e-3, W: 2e-4 * Math.abs(inp[b]) + 1e-9, h: 5e-3, v: 5e-5 }[b];
      // start exactly on the saturation boundary when the first variable fixes it, so saturated states are found
      const t0 = a === 'W' ? dew(inp.W, p) : a === 'DP' ? inp.DP : a === 'WB' ? inp.WB : -100;
      if (Number.isFinite(t0)) {
        const r0 = res(t0);
        // on the saturation boundary, accept a near-zero residual (eq. 35 is not exactly consistent at t = t*)
        if (Number.isFinite(r0)) { if (Math.abs(r0) < tol) { lo = hi = t0; } else prev = { t: t0, r: r0 }; }
      }
      // fine steps just above the boundary (narrow valid bands in cold or very dry air), then a 0.25 °F grid
      const start = Math.max(-100, Number.isFinite(t0) ? t0 : -100), grid = [];
      if (Number.isFinite(t0)) for (const d of [0.003, 0.01, 0.03, 0.08, 0.16]) grid.push(t0 + d);
      for (let g = Math.ceil(start * 4) / 4; g <= 250; g += 0.25) if (g > start + 0.16 || !Number.isFinite(t0)) grid.push(g);
      let lastBad = null;
      for (const tt of grid) {
        if (lo != null) break;
        let r = res(tt);
        if (Number.isFinite(r) && !prev && lastBad != null) {
          // just entered the valid region: test its edge so a root right at the boundary is not skipped
          let a0 = lastBad, b0 = tt;
          for (let k = 0; k < 50; k++) { const m = (a0 + b0) / 2; if (Number.isFinite(res(m))) b0 = m; else a0 = m; }
          const re = res(b0);
          if (Number.isFinite(re)) { if (Math.abs(re) < tol) { lo = hi = b0; break; } if (Math.sign(re) !== Math.sign(r)) { lo = b0; hi = tt; break; } }
        }
        if (!Number.isFinite(r)) {
          lastBad = tt;
          // stepped out of the valid region (e.g. W < 0 in very dry air): find its edge and test for a crossing there
          if (prev) {
            let a0 = prev.t, b0 = tt;
            for (let k = 0; k < 50; k++) { const m = (a0 + b0) / 2; if (Number.isFinite(res(m))) a0 = m; else b0 = m; }
            const re = res(a0);
            if (Number.isFinite(re) && Math.abs(re) < tol) { lo = hi = a0; break; }
            if (Number.isFinite(re) && Math.sign(re) !== Math.sign(prev.r)) { lo = prev.t; hi = a0; break; }
          }
          prev = null; continue;
        }
        if (r === 0) { lo = hi = tt; break; }
        if (prev && Math.sign(r) !== Math.sign(prev.r)) { lo = prev.t; hi = tt; break; }
        prev = { t: tt, r };
      }
      if (lo == null) return { error: 'No air state matches those two values. Check that the combination is below saturation.' };
      if (lo !== hi) {
        let rlo = res(lo);
        for (let i = 0; i < 60; i++) { const mid = (lo + hi) / 2, rm = res(mid); if (!Number.isFinite(rm)) break; if (Math.sign(rm) === Math.sign(rlo)) { lo = mid; rlo = rm; } else hi = mid; }
      }
      t = (lo + hi) / 2; W = Wat(a, inp[a], t);
    }
    if (W === Infinity) return { error: 'That much water vapor would exceed the site pressure at this temperature. Lower the value.' };
    if (!Number.isFinite(W) || W < -1e-9) return { error: 'That combination is drier than bone-dry air (humidity ratio below zero).' };
    if (W > Ws(t, p) * (1 + 3e-4)) return { error: 'That combination is above saturation (over 100% RH).' };
    W = Math.min(W, Ws(t, p));
    W = Math.max(0, W);
    // confirm the solved state reproduces both inputs (guards against roots straddling a discontinuity)
    for (const k of keys) { const got = G[k](t, W), want = inp[k], sc = k === 'RH' ? 1e-3 : k === 'W' ? 1e-3 * want + 1e-7 : k === 'v' ? 1e-4 : 0.02;
      if (!(Math.abs(got - want) <= sc)) return { error: 'No air state matches those two values. Check that the combination is below saturation.' }; }
    const P = props(t, W, p, si);
    if ('WB' in inp && P.wbRoots) P.WB = inp.WB;   // both roots are valid in the overlap; keep the one entered
    return { t, W, P };
  }

  // ---- Cooling coil: entering {t, W (total), h (total), m lb_da/min} → leaving DB/WB ----
  function coil(ent, t2, tw2, p) {
    const t1 = ent.t, W1 = ent.W, h1 = ent.h, m = ent.m;
    const W2 = W_dbwb(t2, tw2, p), h2 = h(t2, W2);
    const dW = W1 - W2, wet = dW > 0;
    const hw = t2 - 32;                                    // condensate enthalpy, leaves near leaving air temp
    const qT = m * ((h1 - h2) - (wet ? dW * hw : 0));      // Btu/min
    const qS = m * (h(t1, W1) - h(t2, W1));                // sensible: cool at constant W
    const qL = qT - qS;
    let adp = null, bf = null;
    if (wet && t2 < t1) {
      const T = s => t1 + s * (t2 - t1), Wl = s => W1 + s * (W2 - W1), f = s => Wl(s) - Ws(T(s), p);
      let lo = 1, hi = null;
      for (let s = 1; s < 200; s += 0.25) { if (T(s) < -100 || Wl(s) < 0) break; if (f(s) >= 0) { hi = s; break; } lo = s; }
      if (hi != null) {
        for (let i = 0; i < 60; i++) { const mid = (lo + hi) / 2; if (f(mid) >= 0) hi = mid; else lo = mid; }
        adp = { t: T(hi), W: Wl(hi) };
        bf = (t2 - adp.t) / (t1 - adp.t);
      }
    }
    return { ...state(t2, W2, p), W2, h2, dW, wet, cond: wet ? m * dW : 0, qT, qS, qL, shr: qT !== 0 ? qS / qT : NaN, adp, bf, m };
  }
  return { coil, wbRoots, pws, pAlt, Ws, W_dbwb, h, hSI, v, pw, dew, wb, rh, state, mix, props, solve, DEPENDENT };
})();
if (typeof module !== 'undefined') module.exports = Psy;
