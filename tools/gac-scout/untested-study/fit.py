# Does a leader's 5v5 hold rate say anything about its 3v3 hold rate? Reads data/hotutils only (no requests).
# Run from the repo root: python3 tools/gac-scout/untested-study/fit.py
import json, math
from collections import Counter
def L(f):
    s = open(f'data/hotutils/{f}.js').read(); return json.loads(s[s.index(']=') + 2:].rstrip().rstrip(';'))
lo = lambda p: math.log(max(p, .005) / (1 - max(p, .005)))
sg = lambda z: 1 / (1 + math.exp(-z))
def fit(p):  # least squares on log-odds, each leader counted once
    C = Counter(x[2] for x in p); w = [1 / C[x[2]] for x in p]; W = sum(w)
    mx = sum(a * x[0] for a, x in zip(w, p)) / W; my = sum(a * x[1] for a, x in zip(w, p)) / W
    b = sum(a * (x[0] - mx) * (x[1] - my) for a, x in zip(w, p)) / sum(a * (x[0] - mx) ** 2 for a, x in zip(w, p))
    return my - b * mx, b
for lg in ['KYBER', 'AURODIUM', 'CHROMIUM', 'BRONZIUM', 'CARBONITE']:
    a, b = L('3v3-' + lg), L('5v5-' + lg); p = []
    for n, h, _, u in a['rows']:
        c = [x for x in b['rows'] if x[3][0] == u[0] and set(u) <= set(x[3])]; N = sum(x[0] for x in c)
        if n >= 500 and N >= 1000: p.append((lo(sum(x[0] * x[1] for x in c) / N), lo(h), u[0], h))
    e, m, r = [], [], []
    for l in sorted({x[2] for x in p}):  # leave the whole leader out
        tr = [x for x in p if x[2] != l]; te = [x for x in p if x[2] == l]; A, B = fit(tr); mm = sum(x[1] for x in tr) / len(tr)
        for x in te: e.append((abs(sg(A + B * x[0]) - x[3]), 1 / len(te))); m.append((abs(sg(mm) - x[3]), 1 / len(te))); r.append(x[1] - A - B * x[0])
    avg = lambda l: sum(v * q for v, q in l) / sum(q for _, q in l); r.sort(); A, B = fit(p)
    print(f"{lg}: {len(p)} squads, {len({x[2] for x in p})} leaders, a {A:.3f} b {B:.3f}, off by {avg(e):.3f} (average: {avg(m):.3f}), 80% range {r[int(.1*len(r))]:.2f} to {r[int(.9*len(r))]:.2f}")
