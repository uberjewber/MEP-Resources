// Engine round-trip tests: node tools/test_engines.js
// Build a random state, feed every allowed pair of its values back in, and require the same state out.
const path = require('path'), src = f => require(path.join(__dirname, '..', 'src', f));
const Psy = src('psychro.js'), Duct = src('duct.js'), Pipe = src('pipe.js');
let seed = 1, fails = 0, n = 0;
const u = (a, b) => a + (b - a) * ((seed = (seed * 16807) % 2147483647) / 2147483647);
const near = (a, b, tol) => Math.abs(a - b) <= tol;
const check = (ok, msg) => { n++; if (!ok) { fails++; if (fails <= 10) console.log('FAIL', msg); } };

// Psychrometrics, −20 to 150 °F, −500 to 9,000 ft
const K = ['DB', 'WB', 'DP', 'RH', 'W', 'h', 'v'];
for (let i = 0; i < 2000; i++) {
  const t = u(-20, 150), p = Psy.pAlt(u(-500, 9000)), a = Psy.solve({ DB: t, RH: u(0.03, 1) }, p);
  check(!a.error, `DB+RH ${t} ${a.error}`); if (a.error) continue;
  for (const x of K) for (const y of K) {
    if (x >= y || Psy.DEPENDENT.some(d => d.includes(x) && d.includes(y))) continue;
    const r = Psy.solve({ [x]: a.P[x], [y]: a.P[y] }, p);
    check(!r.error && near(r.t, t, 0.1) && near(r.W, a.W, 2e-5 + a.W * 2e-3), `${x}+${y} at ${t.toFixed(1)} °F: ${r.error || r.t}`);
  }
}
// Above boiling at site pressure there is no saturation limit
check(!Psy.solve({ DB: 230, W: 0.01 }, 14.696).error, '230 °F air');

// Duct: any two of flow, size, velocity, friction (turbulent range)
const PAIRS = [['Q', 'V'], ['Q', 'fr'], ['S', 'V'], ['S', 'fr'], ['V', 'fr']];
for (let i = 0; i < 1500; i++) {
  const air = Duct.air(u(40, 130), u(0, 7000)), eps = [0.0001, 0.0003, 0.003, 0.01][i % 4], shape = ['round', 'rect', 'sq'][i % 3], H = u(6, 40), x = u(5, 60);
  const Q = u(200, 4000) * Duct.section(Duct.secOf(shape, x, H)).A, b = Duct.solve({ shape, H, pins: ['Q', 'S'], eps, air, Q, x });
  for (const pins of PAIRS) { const r = Duct.solve({ shape, H, pins, eps, air, Q, x, V: b.c.V, fr: b.c.fr }); check(near(r.x / x, 1, 1e-3) && near(r.Q / Q, 1, 1e-3), `duct ${shape} ${pins}`); }
}
// Pipe: every material and size
for (const m of Object.values(Pipe.MATERIALS)) for (const [nps, , d] of m.sizes) for (let i = 0; i < 6; i++) {
  const w = Pipe.water(u(35, 205)), V = u(0.5, 14), Q = V * Math.PI * d * d / 4 / 144 * 60 / 0.13368055, b = Pipe.flow(Q, d, m.eps, w);
  for (const pins of PAIRS) { const r = Pipe.solve({ pins, Q, d, V, fr: b.fr, eps: m.eps, w }); check(near(r.d / d, 1, 1e-3) && near(r.Q / Q, 1, 1e-3), `pipe ${m.name} ${nps} ${pins}`); }
}
console.log(`${n} checks, ${fails} failed`);
process.exit(fails ? 1 : 0);
