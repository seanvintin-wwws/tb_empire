// How often do swgoh.gg's counter win rates come true for one player's first attack? Run in a swgoh.gg tab after a few
// scouts: it reads only what Scout+ has cached (GAC histories and counters pages) and changes nothing.
// Result: the coefficients of WIN_FIT in scout_plus.js, a table of raw / corrected / actual, and 10-fold scores.
(() => {
  const R = JSON.parse(localStorage['gacScoutPlus:rounds'] || '{}').rounds || {}, G = JSON.parse(localStorage['gacScoutPlus:global'] || '{}').leads || {};
  const key = x => [...x].sort().join(), sum = (a, f) => a.reduce((s, x) => s + f(x), 0), sg = z => 1 / (1 + Math.exp(-z)), lg = p => Math.log(p / (1 - p));
  const rows = [];
  Object.keys(R).forEach(k => {
    const seen = {};
    [...(R[k].b || [])].sort((a, b) => String(a.date).localeCompare(String(b.date))).forEach(b => {
      const id = b.side + b.def[0]; if (seen[id]) return; seen[id] = 1; // first attack on each defence only
      if (/^CAPITAL/.test(b.def[0])) return; // no fleets
      const g = G[b.def[0] + '|' + (b.def.length > 3 ? '5v5' : '3v3')]; if (!g || !g.rows) return;
      let rs = g.rows.filter(z => z[4][0] === b.def[0] && key(z[4]) === key(b.def)); if (sum(rs, z => z[0]) < 20) rs = g.rows.filter(z => z[4][0] === b.def[0]);
      let sm = rs.filter(z => z[3][0] === b.att[0] && key(z[3]) === key(b.att)), exact = 1; if (sum(sm, z => z[0]) < 20) { sm = rs.filter(z => z[3][0] === b.att[0]); exact = 0; }
      const n = sum(sm, z => z[0]); if (!n) return;
      rows.push({ k, p: (sum(sm, z => z[0] * z[1]) + 1) / (n + 2), n, exact, y: b.win ? 1 : 0 });
    });
  });
  const fx = r => [1, lg(r.p), r.n < 100 ? 1 : 0, 1 - r.exact];
  const fit = (rs, l2 = 5) => { // logistic regression, pulled toward "leave the rate as it is"
    const b0 = [0, 1, 0, 0]; let b = [...b0];
    for (let it = 0; it < 30; it++) {
      const g = [0, 0, 0, 0], H = g.map(() => [0, 0, 0, 0]);
      rs.forEach(r => { const x = fx(r), p = sg(sum(x.map((v, i) => v * b[i]), v => v)); x.forEach((v, i) => { g[i] += (p - r.y) * v; x.forEach((w, j) => (H[i][j] += p * (1 - p) * v * w)); }); });
      g.forEach((_, i) => { g[i] += l2 * (b[i] - b0[i]); H[i][i] += l2; });
      const M = H.map((r, i) => [...r, g[i]]);
      for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) if (r !== c) { const f = M[r][c] / M[c][c]; for (let q = c; q <= 4; q++) M[r][q] -= f * M[c][q]; }
      b = b.map((v, i) => v - M[i][4] / M[i][i]);
    }
    return b;
  };
  const pr = (b, r) => sg(sum(fx(r).map((v, i) => v * b[i]), v => v)), b = fit(rows), ks = [...new Set(rows.map(r => r.k))];
  let raw = 0, cor = 0; const ll = (p, y) => { p = Math.min(0.99, Math.max(0.01, p)); return -Math.log(y ? p : 1 - p); };
  for (let f = 0; f < 10; f++) { const te = new Set(ks.filter((_, i) => i % 10 === f)), bb = fit(rows.filter(r => !te.has(r.k))); rows.filter(r => te.has(r.k)).forEach(r => { raw += ll(r.p, r.y); cor += ll(pr(bb, r), r.y); }); }
  const m = (l, f) => +(sum(l, f) / (l.length || 1)).toFixed(3);
  return { battles: rows.length, b: b.map(x => +x.toFixed(3)), logLoss: { raw: +(raw / rows.length).toFixed(4), corrected: +(cor / rows.length).toFixed(4) },
    table: [[0, 0.7], [0.7, 0.8], [0.8, 0.88], [0.88, 0.94], [0.94, 1.01]].map(([a, c]) => { const l = rows.filter(r => r.p >= a && r.p < c); return { from: a, battles: l.length, raw: m(l, r => r.p), corrected: m(l, r => pr(b, r)), actual: m(l, r => r.y) }; }) };
})();
