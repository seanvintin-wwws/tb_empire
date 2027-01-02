// Regression tests for GAC Scout+. Run: node --test tools/gac-scout/test/
// The script is loaded in a Node sandbox with globalThis.__gacScoutTest set, so it builds no overlay and exposes its
// internals. Each test builds a small, hand-made scout state for one known case.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), path = require('path'), vm = require('vm');
const SRC = fs.readFileSync(process.env.GAC_SRC || path.join(__dirname, '..', 'scout_plus.js'), 'utf8');

function load({ storage = {}, fetch, now, DOMParser } = {}) {
  const T = {}, ls = new Map(Object.entries(storage));
  // now: fix the clock for tests whose result depends on today's date
  const FixedDate = now === undefined ? Date : class extends Date {
    constructor(...a) { super(...(a.length ? a : [now])); }
    static now() { return now; }
  };
  const ctx = {
    __gacScoutTest: T, console, fetch, DOMParser, Date: FixedDate,
    location: { hostname: 'swgoh.gg', pathname: '/' },
    localStorage: { getItem: k => (ls.has(k) ? ls.get(k) : null), setItem: (k, v) => { if (T.failWrites) throw new Error('full'); ls.set(k, String(v)); }, removeItem: k => ls.delete(k) },
    setTimeout, clearTimeout,
  };
  vm.runInNewContext(SRC, ctx);
  assert.ok(T.plan, 'test hooks were not exposed');
  T.saved = () => JSON.parse(ls.get('gacScoutPlus:settings') || '{}');
  return T;
}
const plain = x => JSON.parse(JSON.stringify(x));
const unit = (id, o = {}) => ({ id, ship: false, gear: 13, relic: 7, stars: 7, power: 30000, zetas: 0, omis: 0, omi: [], gl: false, score: 20, spd: 0, ...o });
function mkS(T, { mine = [], theirs = [] } = {}) {
  const S = {
    me: { ally: '111111111', name: 'Me', units: {}, dcs: [], league: 'Kyber', division: 3 },
    opp: { ally: '222222222', name: 'Opp', units: {}, dcs: [] },
    myHist: { battles: [], rounds: [], seasons: [], fmt: '3v3' }, oppHist: { battles: [], rounds: [], seasons: [], fmt: '3v3' },
    G: {}, HU: null, INS: null, metaSG: {}, filter: 'own', rank: 'odds', keepGL: true, defSq: [], locked: new Set(), fleet: new Set(),
    all: [], H: {}, defs: [], unseen: [], atts: [], fleetSeen: {}, myFleetByCap: {}, myDefByLead: {}, span: 6, defaultBan: 60,
  };
  mine.forEach(u => (S.me.units[u.id] = u));
  theirs.forEach(u => (S.opp.units[u.id] = u));
  T.setNames(Object.fromEntries([...mine, ...theirs].map(u => [u.id, u.id])));
  T.setSets({ 1: { n: 'Test set', active: true, exp: 0 } });
  T.setS(S);
  return S;
}
const setDefence = (S, squads) => { S.defSq = squads.map(q => [...q]); S.locked = new Set(squads.flat()); };
const ins = (n, h, dBand = 3) => ({ n, h, scope: 'div', b: {}, dBand });

test('lead order counts: General Syndulla-led squad is not merged with the GL Ahsoka-led one', () => {
  const T = load();
  const S = mkS(T, { mine: [unit('SYNDULLA'), unit('EZRAEXILE'), unit('GLAHSOKA', { gl: true })] });
  setDefence(S, [['SYNDULLA', 'EZRAEXILE', 'GLAHSOKA']]);
  S.metaSG = T.metaMap([[18300, 0.23, 55, ['SYNDULLA', 'EZRAEXILE', 'GLAHSOKA']], [20000, 0.20, 55, ['GLAHSOKA', 'EZRAEXILE', 'SYNDULLA']]]);
  const cands = T.defenceCandidates(S);
  const mineC = cands.find(c => c.onDef);
  assert.strictEqual(mineC.sg.h, 0.23);
  assert.strictEqual(mineC.sgAlt[0].h, 0.20);
  const other = cands.find(c => c.squad[0] === 'GLAHSOKA');
  assert.ok(other && !other.onDef, 'the Ahsoka-led order is its own candidate, not "on your defence"');
  assert.strictEqual(other.sg.h, 0.20);
});

test('rated without a datacron never shows the with-datacron Insight figure (Rey / Ben / Cal 29% vs 15%)', () => {
  const T = load();
  const S = mkS(T, { mine: [unit('REY'), unit('BEN'), unit('CAL')] });
  T.ALIGN.REY = 'Light Side';
  S.me.dcs = [{ id: 'd1', s: 1, lv: 3, f: false, ab: [{ i: 3, type: 2, id: '', name: 'Light Side' }] }];
  const key = T.ldKey(['REY', 'BEN', 'CAL']);
  S.metaSG = T.metaMap([[5000, 0.15, 55, ['REY', 'BEN', 'CAL']]]);
  S.HU = { league: 'KYBER', season: 85, ctr: {}, mine: {}, meta: T.metaMap([[3000, 0.15, 55, ['REY', 'BEN', 'CAL']]]) };
  S.INS = { league: 'KYBER', dn: 3, ctr: {}, cand: { [key]: { dc: ins(400, 0.29) } } }; // the no-datacron read failed
  const c = T.defenceCandidates(S).find(x => T.ldKey(x.squad) === key);
  assert.ok(c.dc, 'a fitting datacron was found');
  assert.ok(c.no && c.no.fallback, 'the without-datacron rating is marked as a fallback');
  assert.notStrictEqual(c.no.meta.src, 'ins');
  assert.strictEqual(T.insEff(c), null, 'no Insight figure is claimed for the without-datacron rating');
  assert.ok(T.effS(c) < 0.2, `rated ${T.effS(c)}, should be about 15%, not 29%`);
});

test('a freed datacron is not loaned when its thin with-datacron figure is worse (Snowtrooper 16% -> 5%)', () => {
  // Veers' squad has datacron d1. The Snowtroopers were rated with d2, but the attack plan takes d2, so they come in
  // rated without one (16%). When Veers goes out, d1 is freed; its with-datacron figure is 5% of 165, so it must not be loaned.
  const T = load();
  const mineIds = ['VEERS', 'DARKTROOPER', 'STORMCONCEPT', 'SNOW', 'DTP', 'NIGHT', 'K1', 'K2', 'K3'];
  const S = mkS(T, { mine: mineIds.map(id => unit(id)), theirs: ['O1', 'O2', 'O3'].map(id => unit(id)) });
  mineIds.forEach(u => (T.ALIGN[u] = 'Dark Side'));
  const cron = id => ({ id, s: 1, lv: 3, f: false, ab: [{ i: 3, type: 2, id: '', name: 'Dark Side' }] });
  S.me.dcs = [cron('d1'), cron('d2')];
  setDefence(S, [['VEERS', 'DARKTROOPER', 'STORMCONCEPT']]);
  const kV = T.ldKey(['VEERS', 'DARKTROOPER', 'STORMCONCEPT']), kS = T.ldKey(['SNOW', 'DTP', 'NIGHT']), kO = T.ldKey(['O1', 'O2', 'O3']);
  S.defs = [{ lead: 'O1', squad: ['O1', 'O2', 'O3'], likely: 1, recent: true, n: 5, held: 1, holdRate: 0.2, rounds: new Set(), zone: null, ships: false, theirLv: 20 }];
  S.relPop = { [kV]: 7, [kS]: 7 }; // R7 is usual for both, so relics change nothing here
  S.metaSG = T.metaMap([[1000, 0.16, 55, ['SNOW', 'DTP', 'NIGHT']]]);
  S.INS = { league: 'KYBER', dn: 3, cand: { [kV]: { dc: ins(800, 0.10) }, [kS]: { dc: ins(165, 0.05), no: ins(900, 0.16, 0) } },
    ctr: { [kO]: { scope: 'div', dBand: 0, b: { none: [], low: [[100, 0.8, 55, ['K1', 'K2', 'K3']]], high: [] } } } };
  S.defCands = T.defenceCandidates(S);
  T.plan(S);
  assert.strictEqual(S.plan[0].dcX && S.plan[0].dcX.dc.id, 'd2', 'the attack plan uses d2');
  const R = S.review;
  assert.strictEqual(R.swaps.length, 1, 'Veers is swapped for the Snowtroopers');
  const inC = R.swaps[0].in;
  assert.strictEqual(T.ldKey(inC.squad), kS);
  assert.notStrictEqual(inC.useDc, true, 'the freed datacron is not loaned');
  assert.ok(Math.abs(T.effS(inC) - 0.16) < 0.01, `rated ${T.effS(inC)}`);
});

test('ticking their actual defence makes the attack plan use exactly those teams', () => {
  const T = load();
  const S = mkS(T, { theirs: ['A1', 'A2', 'A3', 'B1', 'B2', 'B3', 'C1', 'C2', 'C3'].map(id => unit(id)) });
  const d = (lead, sq, likely, extra = {}) => ({ lead, squad: sq, likely, recent: true, n: 4, held: 1, holdRate: 0.25, rounds: new Set(), zone: null, ships: false, theirLv: 20, counters: [], ...extra });
  S.defs = [d('A1', ['A1', 'A2', 'A3'], 0.9), d('B1', ['B1', 'B2', 'B3'], 0.5)];
  S.unseen = [d('C1', ['C1', 'C2', 'C3'], 0, { unseen: true, n: 0 })];
  S.defCands = [];
  T.plan(S);
  assert.deepStrictEqual(plain(S.plan.map(p => p.d.lead)), ['A1', 'B1'], 'without ticks: their history');
  T.setSeen(['B1', 'C1']);
  T.plan(S);
  assert.deepStrictEqual(plain(S.plan.map(p => p.d.lead)), ['B1', 'C1'], 'with ticks: only the ticked teams, unseen ones included');
  T.setSeen([]);
  T.plan(S);
  assert.deepStrictEqual(plain(S.plan.map(p => p.d.lead)), ['A1', 'B1']);
});

test('fill from my last round takes the recent round with the most of your defence recorded, leader first, with zones and fleet', () => {
  const T = load();
  const ids = ['P1', 'P2', 'P3', 'Q1', 'Q2', 'Q3', 'R1', 'R2', 'R3'];
  const S = mkS(T, { mine: [...ids.map(id => unit(id)), unit('CAPSHIP', { ship: true }), unit('SHIPB', { ship: true })] });
  T.SHIP.CAPSHIP = 1; T.SHIP.SHIPB = 1; T.CAP.CAPSHIP = 1;
  const b = (r, def, zone) => ({ side: 'DEF', r, def, zone, zn: 4, att: ['X'], win: true });
  // three events: the oldest has the fullest round, but only the last two events count
  const oldest = '/p/1/gac-history/O500/1/', old = '/p/1/gac-history/O1000/3/', r2 = '/p/1/gac-history/O2000/2/', r3 = '/p/1/gac-history/O2000/3/';
  S.myHist.battles = [b(oldest, ['R1', 'R2', 'R3'], 0), b(oldest, ['P1', 'P2', 'P3'], 0), b(oldest, ['Q1', 'Q2', 'Q3'], 0), b(old, ['R1', 'R2', 'R3'], 0),
    b(r2, ['P1', 'P2', 'P3'], 0), b(r2, ['Q1', 'Q2', 'Q3'], 3), b(r2, ['Q1', 'Q2', 'Q3'], 3), b(r2, ['CAPSHIP', 'SHIPB'], 2),
    b(r3, ['R1', 'R2', 'R3'], 1)]; // their last opponent barely attacked
  S.myHist.rounds = [{ h: r2, season: 85, rn: 2, foe: 'Someone' }];
  const L = T.lastRoundDefence();
  assert.deepStrictEqual(plain(L.squads), [['P1', 'P2', 'P3'], ['Q1', 'Q2', 'Q3']]);
  assert.strictEqual(L.zones[T.ldKey(['P1', 'P2', 'P3'])], 'North');
  assert.strictEqual(L.zones[T.ldKey(['Q1', 'Q2', 'Q3'])], 'Trap');
  assert.deepStrictEqual(plain(L.ships).sort(), ['CAPSHIP', 'SHIPB']);
  assert.strictEqual(L.round.foe, 'Someone');
});

test('speed flag only when their team is clearly faster', () => {
  const T = load();
  const S = mkS(T, { mine: [unit('M1', { spd: 300 }), unit('M2', { spd: 250 })], theirs: [unit('T1', { spd: 345 }), unit('T2', { spd: 320 })] });
  const c = { squad: ['M1', 'M2'] };
  assert.match(T.speedH(c, { squad: ['T1'], ships: false }), /\+45/);
  assert.strictEqual(T.speedH(c, { squad: ['T2'], ships: false }), '');
  assert.strictEqual(T.speedH(c, { squad: ['T1'], ships: true }), '');
  void S;
});

test('roster compare: every unit A to Z, characters and ships in separate drop-downs', () => {
  const T = load();
  const S = mkS(T, { mine: [unit('ZEB'), unit('ADMIRAL'), unit('XWING', { ship: true })], theirs: [unit('BOBA')] });
  T.SHIP.XWING = 1;
  S.me.gp = S.opp.gp = 1; S.me.cgp = S.opp.cgp = 1; S.me.sgp = S.opp.sgp = 1;
  const h = T.viewRoster();
  const ch = h.slice(h.indexOf('<b>Characters</b>'), h.indexOf('<b>Ships</b>'));
  assert.ok(ch.indexOf('>ADMIRAL<') < ch.indexOf('>BOBA<') && ch.indexOf('>BOBA<') < ch.indexOf('>ZEB<'), 'characters A to Z');
  assert.ok(!ch.includes('XWING'), 'ships are not in the characters list');
  assert.ok(h.slice(h.indexOf('<b>Ships</b>')).includes('>XWING<'));
});

test('decision brief: short view, no expiry column, warnings only in the export', () => {
  const T = load();
  const S = mkS(T, { mine: [unit('REY'), unit('BEN'), unit('CAL')] });
  setDefence(S, [['REY', 'BEN', 'CAL']]);
  S.metaSG = T.metaMap([[5000, 0.15, 55, ['REY', 'BEN', 'CAL']]]);
  S.me.dcs = [{ id: 'd1', s: 1, lv: 3, f: false, ab: [] }];
  S.defCands = T.defenceCandidates(S);
  T.plan(S);
  assert.ok(T.viewBrief().includes('HotUtils · all leagues'), 'the short view is the default');
  T.store.briefShort = false;
  const full = T.viewBrief();
  assert.ok(!/expires/i.test(full), 'no datacron expiry warnings');
  assert.ok(!full.includes('Warnings and gaps'), 'warnings are kept off the screen');
  assert.match(full, /<details class="fold" data-fold="lineup">/, 'line-up starts folded');
  assert.match(full, /<details class="fold" data-fold="dcs">/, 'datacrons start folded');
  T.setExporting(true);
  const exp = T.viewBrief();
  assert.ok(exp.includes('Warnings and gaps'), 'but kept in the export');
  assert.ok(exp.includes('Unverified') && exp.includes('wasn\'t ticked as matching the game'), 'unticked defence: review marked unverified in the export');
  assert.ok(exp.includes('<h3>7. Track record</h3>') && !exp.includes('data-act="defok"'), 'track record in the export, no tick box');
  assert.ok(full.includes('data-act="defok"') && !full.includes('Track record'), 'tick box on screen, track record export-only');
  T.setDefConfirmed(true);
  assert.ok(!T.viewBrief().includes('Unverified'), 'ticked: no unverified note');
  T.setDefConfirmed(false);
  assert.ok(exp.includes('<h3>3. Final line-up</h3>') && exp.includes('<h3>4. Datacrons</h3>') && !exp.includes('data-fold'), 'export shows folded sections as plain headings');
  T.setExporting(false);
  T.store.briefShort = true;
  const short = T.viewBrief();
  assert.ok(short.includes('HotUtils · all leagues') && short.includes('KEEP'), 'short view has one line per squad');
  assert.ok(!short.includes('Defence as a package'));
});

test('stale defence: flagged when saved before this event started', () => {
  const T = load();
  const S = mkS(T, { mine: [unit('REY'), unit('BEN'), unit('CAL')] });
  setDefence(S, [['REY', 'BEN', 'CAL']]);
  T.store.myDefenceByFmt = { '3v3': { saved: '2026-11-10T00:00:00Z' } };
  T.setEvStart(Date.parse('2026-11-18T00:00:00Z'));
  assert.strictEqual(T.staleDefence().length, 1);
  T.store.myDefenceByFmt['3v3'] = { saved: '2026-11-19T00:00:00Z' };
  assert.strictEqual(T.staleDefence().length, 0);
  void S;
});

test('HotUtils daily copy: feed rows are checked and trimmed', () => {
  const { trim, script } = require('../hotutils-fetch.js');
  const j = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'hotutils-kyber-3v3.json'), 'utf8'));
  const d = trim(j, '3v3', 'KYBER');
  assert.strictEqual(d.season, 85);
  assert.strictEqual(d.rows.length, j.rows.length);
  const [n, h, ban, units] = d.rows[0];
  assert.ok(n >= 100 && h >= 0 && h <= 1 && ban > 0 && units[0] === j.rows[0].units[0]);
  assert.throws(() => trim(j, '5v5', 'KYBER'), /expected 5v5/);
  const W = {};
  vm.runInNewContext(script(d), { window: W });
  assert.strictEqual(W.__gacScoutHU['3v3|KYBER'].rows.length, d.rows.length);
});

test('zones are North / South / Trap, and old saved zone names are renamed', () => {
  const T = {}, ls = new Map([['gacScoutPlus:settings', JSON.stringify({ defZones: { 'A>B,C': 'Front top', 'D>E,F': 'Front bottom', 'G>H,I': 'Back' } })]]);
  vm.runInNewContext(SRC, { __gacScoutTest: T, console, location: { hostname: 'swgoh.gg', pathname: '/' }, setTimeout, clearTimeout,
    localStorage: { getItem: k => (ls.has(k) ? ls.get(k) : null), setItem: (k, v) => { if (T.failWrites) throw new Error('full'); ls.set(k, String(v)); }, removeItem: k => ls.delete(k) } });
  assert.deepStrictEqual(plain(T.store.defZones), { 'A>B,C': 'North', 'D>E,F': 'South', 'G>H,I': 'Trap' });
  assert.ok(!/Front top|Front bottom/.test(SRC.replace(/\/\/.*$/gm, '').replace(/'Front top': 'North', 'Front bottom': 'South'/, '')), 'no old zone names left in the tool');
});

test('decision brief: placed squads in North, South, Trap order, then a divider before suggested additions', () => {
  const T = load();
  const ids = ['A1', 'A2', 'A3', 'B1', 'B2', 'B3', 'C1', 'C2', 'C3', 'D1', 'D2', 'D3'];
  const S = mkS(T, { mine: ids.map(id => unit(id)) });
  setDefence(S, [['A1', 'A2', 'A3'], ['B1', 'B2', 'B3'], ['C1', 'C2', 'C3']]);
  T.store.defZones = { [T.ldKey(['A1', 'A2', 'A3'])]: 'Trap', [T.ldKey(['B1', 'B2', 'B3'])]: 'North', [T.ldKey(['C1', 'C2', 'C3'])]: 'South' };
  S.metaSG = T.metaMap([[5000, 0.10, 55, ['A1', 'A2', 'A3']], [5000, 0.30, 55, ['B1', 'B2', 'B3']], [5000, 0.30, 55, ['C1', 'C2', 'C3']], [5000, 0.40, 55, ['D1', 'D2', 'D3']]]);
  S.defCands = T.defenceCandidates(S);
  T.plan(S);
  for (const short of [true, false]) {
    T.store.briefShort = short;
    const h = T.viewBrief();
    const at = id => h.indexOf('>' + id + '<');
    assert.ok(at('B1') < at('C1') && at('C1') < at('A1'), `North, South, Trap order (${short ? 'short' : 'full'})`);
    assert.ok(at('A1') < h.indexOf('Suggested addition') && h.indexOf('Suggested addition') < at('D1'), `divider before the added squad (${short ? 'short' : 'full'})`);
  }
});

test('swap buttons: Done puts the new squad on your defence in the same zone; Not doing hides that suggestion', () => {
  const T = load();
  const ids = ['A1', 'A2', 'A3', 'B1', 'B2', 'B3', 'D1', 'D2', 'D3', 'E1', 'E2', 'E3'];
  const S = mkS(T, { mine: ids.map(id => unit(id)) });
  setDefence(S, [['A1', 'A2', 'A3'], ['B1', 'B2', 'B3']]);
  const kA = T.ldKey(['A1', 'A2', 'A3']), kD = T.ldKey(['D1', 'D2', 'D3']);
  T.store.defZones = { [kA]: 'Trap', [T.ldKey(['B1', 'B2', 'B3'])]: 'North' };
  S.metaSG = T.metaMap([[5000, 0.10, 55, ['A1', 'A2', 'A3']], [5000, 0.30, 55, ['B1', 'B2', 'B3']], [5000, 0.40, 55, ['D1', 'D2', 'D3']], [5000, 0.35, 55, ['E1', 'E2', 'E3']]]);
  S.defCands = T.defenceCandidates(S);
  T.plan(S);
  assert.strictEqual(T.ldKey(S.review.swaps[0].in.squad), kD, 'first suggestion: D for A');
  assert.ok(T.viewBrief().includes('data-do="yes"'), 'the ✓ / ✕ buttons are on the swap line');
  // Not doing: the next best (E) is offered instead
  T.store.swapNo = { t: Date.now(), ev: 0, pairs: [kA + '|' + kD] };
  S.defCands = T.defenceCandidates(S); T.plan(S);
  assert.strictEqual(T.ldKey(S.review.swaps[0].in.squad), T.ldKey(['E1', 'E2', 'E3']), 'after ✕, the next option');
  delete T.store.swapNo;
  S.defCands = T.defenceCandidates(S); T.plan(S);
  // Done: D replaces A in the same place and zone
  const e = T.applySwap(S.review.swaps[0]);
  assert.strictEqual(e.zone, 'Trap');
  assert.deepStrictEqual(plain(S.defSq), [['D1', 'D2', 'D3'], ['B1', 'B2', 'B3']]);
  assert.strictEqual(T.store.defZones[kD], 'Trap');
  assert.ok(!(kA in T.store.defZones));
  assert.ok(S.locked.has('D1') && !S.locked.has('A1'));
});

test('swap needs every meta source: a higher whole-league Insight figure cannot outvote a lower HotUtils one and a missing swgoh.gg one (Veers vs Dash, Pyxroy 21 Nov)', () => {
  const T = load();
  const V = ['VEERS', 'DT', 'STC'], D = ['DASH', 'L3', 'VCHEW'];
  const S = mkS(T, { mine: [...V, ...D].map(id => unit(id)) });
  setDefence(S, [V]);
  const kV = T.ldKey(V), kD = T.ldKey(D);
  S.metaSG = T.metaMap([[2734, 0.15, 55, V]]); // Dash isn't on the swgoh.gg squads page with Dash leading
  S.HU = { league: 'KYBER', season: 85, ctr: {}, mine: {}, meta: T.metaMap([[3019, 0.159, 55, V], [1671, 0.144, 55, D]]) };
  S.INS = { league: 'KYBER', dn: 3, ctr: {}, cand: { [kV]: { no: ins(834, 0.127, 0) }, [kD]: { no: { ...ins(178, 0.185, 0), scope: 'league' } } } };
  S.defCands = T.defenceCandidates(S); T.plan(S);
  const dash = S.defCands.find(c => T.ldKey(c.squad) === kD);
  assert.ok(dash && T.effS(dash) >= T.effS(S.review.mine[0]) + 0.03, 'Dash scores higher, so only the source check can stop the swap');
  assert.strictEqual(S.review.swaps.length, 0, 'no swap');
  // control: better on all three sources, Insight from the same pool -> swapped
  S.metaSG = T.metaMap([[2734, 0.15, 55, V], [2000, 0.17, 55, D]]);
  S.HU.meta = T.metaMap([[3019, 0.159, 55, V], [1671, 0.17, 55, D]]);
  S.INS.cand[kD] = { no: ins(500, 0.185, 0) };
  S.defCands = T.defenceCandidates(S); T.plan(S);
  assert.strictEqual(S.review.swaps.length, 1, 'swapped when it holds at least as well everywhere');
});

test('a swap that lowers the expected holds against their attackers is dropped, and noted in the export only', () => {
  const T = load();
  const A = ['A1', 'A2', 'A3'], X = ['X1', 'X2', 'X3'], O = ['O1', 'O2', 'O3'];
  const S = mkS(T, { mine: [...A, ...X].map(id => unit(id)), theirs: O.map(id => unit(id)) });
  setDefence(S, [A]);
  const kA = T.ldKey(A), kX = T.ldKey(X);
  S.atts = [{ lead: 'O1', squads: { 'O1,O2,O3': 10 }, n: 10, w: 8 }];
  // X holds better in the meta (40% vs 20%) but worse against their one attack team (50% vs 60%)
  S.metaSG = T.metaMap([[5000, 0.20, 55, A], [5000, 0.40, 55, X]]);
  S.INS = { league: 'KYBER', dn: 3, ctr: {}, cand: { [kA]: { no: { ...ins(1000, 0.20, 0), b: { none: [[200, 0.4, 55, O]] } } }, [kX]: { no: { ...ins(1000, 0.40, 0), b: { none: [[200, 0.5, 55, O]] } } } } };
  S.defCands = T.defenceCandidates(S); T.plan(S);
  assert.strictEqual(S.review.swaps.length, 0, 'the swap is not suggested');
  assert.strictEqual(S.review.dropped.length, 1, 'it is recorded as dropped');
  assert.strictEqual(S.pkg.rec, null);
  const h = T.viewBrief();
  assert.ok(!/REMOVE/.test(h) && !/Swap not suggested/.test(h), 'nothing about it on the page');
});

test('roster compare has a Relic 10 row above Relic 9+', () => {
  const T = load();
  const S = mkS(T, { mine: [unit('M1', { relic: 10 }), unit('M2', { relic: 9 })], theirs: [unit('O1', { relic: 9 })] });
  S.me.gp = S.opp.gp = 1; S.me.cgp = S.opp.cgp = 1; S.me.sgp = S.opp.sgp = 1;
  const h = T.viewRoster ? T.viewRoster() : null;
  assert.ok(h, 'viewRoster is exposed');
  const i10 = h.indexOf('Relic 10'), i9 = h.indexOf('Relic 9+');
  assert.ok(i10 > 0 && i10 < i9, 'Relic 10 comes before Relic 9+');
  assert.match(h.slice(i10, i9), />1<[\s\S]*>0</, 'me 1, them 0');
});

// an opponent history: rounds newest first, each listing the leaders on their defence that round
const histOf = (rounds, attacks = []) => {
  // latest round is round 2 of season 85, so the next round is in the same season
  const rs = rounds.map((_, i) => ({ h: `/gac-history/O${1000 - Math.floor((i + 1) / 3)}/${3 - ((i + 1) % 3)}/`, epoch: 1000 - Math.floor((i + 1) / 3), rn: 3 - ((i + 1) % 3), season: 85 - Math.floor((i + 1) / 3) }));
  const battles = [];
  rounds.forEach((leads, i) => leads.forEach(L => battles.push({ side: 'DEF', def: [L, L + '2', L + '3'], att: ['X'], r: rs[i].h, season: rs[i].season, win: true })));
  attacks.forEach((leads, i) => (leads || []).forEach(L => battles.push({ side: 'ATT', att: [L, L + '2', L + '3'], def: ['Y'], r: rs[i].h, season: rs[i].season, win: true })));
  return { rounds: rs, battles, seasons: [...new Set(rs.map(r => r.season))] };
};
const dOf = (lead, share) => ({ lead, squad: [lead, lead + '2', lead + '3'], share, likely: share, recent: true, n: 3, held: 0, holdRate: 0, rounds: new Set(), zone: null, ships: false, theirLv: 20 });

test('likely next round: a team set in their last two rounds beats one they set often but dropped (Darth Jar Jar, Pyxroy)', () => {
  const T = load();
  const core = ['A', 'B', 'C'];
  // DJJ set in the latest 2 of 12 rounds (17%); OLD set in 6 of 12 but not the last 6
  const rounds = Array.from({ length: 12 }, (_, i) => [...core, ...(i < 2 ? ['DJJ'] : []), ...(i >= 6 ? ['OLD'] : [])]);
  const S = mkS(T, { mine: [unit('M1')], theirs: [] });
  S.oppHist = histOf(rounds);
  S.defs = [dOf('A', 1), dOf('B', 1), dOf('C', 1), dOf('OLD', 0.5), dOf('DJJ', 2 / 12)];
  S.unseen = [];
  T.likelyModel(S);
  const L = Object.fromEntries(S.defs.map(x => [x.lead, x.likely]));
  if (process.env.SHOW) console.log(L, S.likelyFit);
  assert.ok(S.defs.find(x => x.lead === 'DJJ').lastRound, 'flagged as set last round');
  assert.ok(L.DJJ > 0.6, `DJJ likely ${L.DJJ}, should be well above its 17% share`);
  assert.ok(L.OLD < 0.2, `OLD likely ${L.OLD}, dropped 6 rounds ago`);
  assert.ok(L.A > 0.9, 'an every-round squad stays near certain');
  assert.ok(S.likelyFit.hit >= S.likelyFit.hitOld, 'its own backtest is at least as good as counting rounds equally');
});

test('likely next round: a leader they keep using on attack is less likely on defence', () => {
  const T = load();
  const rounds = Array.from({ length: 10 }, (_, i) => ['A', 'B', ...(i % 2 ? ['ATK'] : []), ...(i % 2 ? ['DEFONLY'] : [])]);
  const attacks = Array.from({ length: 10 }, () => ['ATK']);
  const S = mkS(T, { mine: [unit('M1')] });
  S.oppHist = histOf(rounds, attacks);
  S.defs = [dOf('A', 1), dOf('B', 1), dOf('ATK', 0.5), dOf('DEFONLY', 0.5)];
  S.unseen = [];
  T.likelyModel(S);
  const L = Object.fromEntries(S.defs.map(x => [x.lead, x.likely]));
  assert.ok(L.ATK < L.DEFONLY, `ATK ${L.ATK} should be below DEFONLY ${L.DEFONLY}`);
});

test('likely next round: no history leaves the old share alone', () => {
  const T = load();
  const S = mkS(T, { mine: [unit('M1')] });
  S.oppHist = { rounds: [], battles: [], seasons: [] };
  S.defs = [{ lead: 'A', squad: ['A'], share: 0.4, likely: 0.4, ships: false }];
  T.likelyModel(S);
  assert.strictEqual(S.defs[0].likely, 0.4);
});

test('the attack plan weighs all their defences together: a 94% team does not take the counter a 90% team needs far more (Ahsoka vs Baylan, Pyxroy)', () => {
  const T = load();
  const sq = p => [p + '1', p + '2', p + '3'];
  const fill = Array.from({ length: 12 }, (_, i) => 'F' + String.fromCharCode(65 + i));
  const mineIds = [...fill.flatMap(f => sq('K' + f)), ...sq('X'), ...sq('Y'), ...sq('Z')];
  const theirs = [...fill, 'A', 'B'].flatMap(sq);
  const S = mkS(T, { mine: mineIds.map(id => unit(id)), theirs: theirs.map(id => unit(id)) });
  const d = (p, likely) => ({ lead: p + '1', squad: sq(p), likely, recent: true, n: 4, held: 1, holdRate: 0.25, rounds: new Set(), zone: null, ships: false, theirLv: 20 });
  S.defs = [...fill.map(f => d(f, 0.95)), d('A', 0.94), d('B', 0.9)];
  S.unseen = []; S.defCands = [];
  const ctr = rows => ({ scope: 'div', dBand: 0, b: { none: rows, low: [], high: [] } });
  S.INS = { league: 'KYBER', dn: 3, cand: {}, ctr: Object.fromEntries([
    ...fill.map(f => [T.ldKey(sq(f)), ctr([[200, 0.9, 55, sq('K' + f)]])]),
    [T.ldKey(sq('A')), ctr([[500, 0.89, 55, sq('X')], [300, 0.82, 55, sq('Y')]])],
    [T.ldKey(sq('B')), ctr([[2400, 0.99, 55, sq('X')], [200, 0.43, 55, sq('Z')]])]]) };
  T.plan(S);
  const pick = lead => { const p = S.plan.find(p => p.d.lead === lead); return p && p.pick ? p.pick.squad[0] : null; };
  assert.strictEqual(pick('B1'), 'X1', 'Baylan gets the 99% counter');
  assert.strictEqual(pick('A1'), 'Y1', 'Ahsoka takes the next best');
  assert.ok(S.planSearch.complete, 'search finished');
});

test('format: the GAC event running now decides, not the last finished one (season 86 5v5 scouted as 3v3, 3 Dec 2026)', () => {
  const T = load();
  const now = Date.parse('2026-12-03T06:00:00Z');
  const c = { activeEventId: 'E86', activeSeason: { id: 'S86', events: [{ id: 'E86', startTime: '2026-12-01 18:00:00', endTime: '2026-12-08 18:00:00' }] }, seasons: [{ id: 'S86', squadSize: 5 }, { id: 'S85', squadSize: 3 }] };
  assert.strictEqual(T.liveFormat(c, now), '5v5');
  assert.strictEqual(T.liveFormat({ ...c, activeSeason: { ...c.activeSeason, squadSize: 3 } }, now), '3v3');
  assert.strictEqual(T.liveFormat(c, Date.parse('2026-12-10T00:00:00Z')), null, 'event over: fall back to Auto');
  assert.strictEqual(T.liveFormat({ ...c, activeEventId: null }, now), null, 'no event running');
  assert.strictEqual(T.liveFormat(null, now), null);
});

test('saved defence is per format: an old 3v3 list never blocks units in a 5v5 scout', () => {
  const old = { myAlly: '111111111', myDefence: { ids: [], squads: [['A1', 'A2', 'A3'], ['B1', 'B2', 'B3'], ['C1', 'C2', 'C3', 'C4', 'C5'], ['P1']], saved: '2026-11-20T00:00:00Z' } };
  const T = load({ storage: { 'gacScoutPlus:settings': JSON.stringify(old) } });
  assert.ok(!T.store.myDefence, 'old single list removed');
  assert.deepStrictEqual(plain(T.store.myDefenceByFmt['3v3'].squads), [['A1', 'A2', 'A3'], ['B1', 'B2', 'B3'], ['P1']], 'squads of 3 and the part squad (list is mostly 3s) go to 3v3');
  assert.deepStrictEqual(plain(T.store.myDefenceByFmt['5v5'].squads), [['C1', 'C2', 'C3', 'C4', 'C5']]);
  assert.strictEqual(T.myDefStore('5v5').ids.includes('A1'), false, 'no 3v3 unit is on the 5v5 list');
  const mine = ['A1', 'A2', 'A3', 'B1', 'B2', 'B3', 'D1', 'D2', 'D3', 'D4', 'D5'].map(id => unit(id));
  const S = mkS(T, { mine });
  S.oppHist.fmt = '5v5'; S.myHist.fmt = '5v5';
  setDefence(S, []);
  S.metaSG = T.metaMap([[5000, 0.2, 60, ['D1', 'D2', 'D3', 'D4', 'D5']]]);
  S.defCands = T.defenceCandidates(S);
  T.setExporting(true);
  T.plan(S);
  const html = T.viewBrief();
  T.setExporting(false);
  assert.ok(html.includes('No 5v5 defence saved yet') && html.includes('only used in 3v3 scouts'), 'the export says the 3v3 list is set aside');
});

test('HotUtils daily copy: last season of the format is still used in week 1 (5v5 Kyber, season 84 dated 27 Nov)', () => {
  const T = load();
  const d = { mode: '5v5', league: 'KYBER', season: 84, asOf: '2026-11-27T02:18:48.735Z', rows: [[67883, 0.2176, 63.03, ['GLAHSOKATANO', 'EZRAEXILE', 'GENERALSYNDULLA', 'HUYANG', 'PADAWANSABINE']]] };
  const hu = T.huCopy(d, '5v5', 'KYBER', Date.parse('2026-12-03T06:00:00Z'));
  assert.ok(hu && hu.season === 84 && Object.keys(hu.meta).length === 1);
  assert.strictEqual(T.huCopy(d, '3v3', 'KYBER', Date.parse('2026-12-03T06:00:00Z')), null, 'wrong format is refused');
  assert.strictEqual(T.huCopy(d, '5v5', 'KYBER', Date.parse('2027-02-01T00:00:00Z')), null, 'very old copy is refused');
});

test('Insight: squads still missing are listed in the export', () => {
  const T = load();
  const S = mkS(T, { mine: [unit('A'), unit('B'), unit('C')] });
  setDefence(S, [['A', 'B', 'C']]);
  S.INS = { league: 'KYBER', dn: 2, cand: {}, ctr: {} };
  T.setInsMiss({ 'cand|A>B,C|dc': { kind: 'cand', sq: ['A', 'B', 'C'] }, 'ctr|X>Y,Z|': { kind: 'ctr', sq: ['X', 'Y', 'Z'] } });
  const w = T.insMissingW().join(' ');
  assert.ok(w.includes('your defence: A / B / C') && w.includes('counters for their: X / Y / Z'));
  assert.deepStrictEqual(plain(T.insMissList().counters), [['X', 'Y', 'Z']]);
});

test('roster compare: datacron rows count live sets cumulatively and level 9s that fit a likely team', () => {
  const T = load();
  const S = mkS(T, { mine: [unit('REY'), unit('BEN'), unit('CAL')], theirs: [unit('VADER'), unit('PALP'), unit('MARA')] });
  T.setSets({ 1: { n: 'Live', active: true, exp: 0 }, 2: { n: 'Old', active: false, exp: 0 } });
  const ch = (id, i = 9) => ({ i, type: 4, id, name: id });
  S.me.dcs = [
    { id: 'm1', s: 1, lv: 15, f: false, ab: [ch('REY')] }, // fits the attack plan team
    { id: 'm2', s: 1, lv: 9, f: false, ab: [ch('NOBODY')] }, // fits nothing
    { id: 'm3', s: 1, lv: 6, f: false, ab: [] },
    { id: 'm4', s: 1, lv: 3, f: false, ab: [] },
    { id: 'm5', s: 2, lv: 15, f: false, ab: [ch('REY')] }, // expired set: not counted
  ];
  S.opp.dcs = [{ id: 'o1', s: 1, lv: 9, f: false, ab: [ch('VADER')] }, { id: 'o2', s: 1, lv: 9, f: false, ab: [ch('MARA')] }];
  S.defs = [{ lead: 'VADER', squad: ['VADER', 'PALP'], likely: 0.8, ships: false, rounds: new Set() }];
  S.plan = [{ d: S.defs[0], pick: { squad: ['REY', 'BEN', 'CAL'] } }]; S.defPlan = [];
  Object.assign(S.me, { gp: 1, cgp: 1, sgp: 0 }); Object.assign(S.opp, { gp: 1, cgp: 1, sgp: 0 });
  const d = T.dcStats();
  assert.deepStrictEqual(plain(d.me), { live: 4, l15: 1, l9: 2, l6: 3, l3: 4, fit9: 1 });
  assert.deepStrictEqual(plain(d.opp), { live: 2, l15: 0, l9: 2, l6: 2, l3: 2, fit9: 1 });
  const h = T.viewRoster();
  assert.ok(h.includes('Datacrons (live sets)') && h.includes('Level 9s that fit their likely teams') && h.includes('could be used'));
  assert.ok(/Level 9\+<\/span><\/td><td class="me">2<\/td><td class="opp">2<\/td><td class="pos">\+0/.test(h), 'same columns and colouring as the other rows');
  assert.ok(/<tr class="dcgap"><td colspan="4"><\/td><\/tr><tr class="dcsec" data-dctog><td colspan="4">Datacrons <span class="arr">▸<\/span><\/td><\/tr>/.test(h), 'a gap, then a closed "Datacrons ▸" subheading row');
  assert.ok(/<tr class="dcx hide"><td>Datacrons \(live sets\)/.test(h), 'the total is a normal row');
  assert.ok(/<tr class="dcx dcsub hide"><td><span class="dcind">Level 9\+<\/span>/.test(h) && /<p class="sub dcx hide">/.test(h), 'level rows are indented sub-rows, hidden by default with the note');
  T.uiSet('rosterDc', true);
  const open = T.viewRoster();
  assert.ok(open.includes('<span class="arr">▾</span>') && /<tr class="dcx dcsub"><td><span class="dcind">Level 9\+/.test(open), 'remembered open in this browser');
  T.setExporting(true);
  const exp = T.viewRoster();
  T.setExporting(false);
  assert.ok(!exp.includes('data-dctog') && !exp.includes('hide') && exp.includes('<b>Datacrons</b>') && exp.includes('↳ Level 9s that fit their likely teams'), 'export shows everything, sub-rows marked');
  assert.strictEqual(T.reportData().rosterDatacrons.me.level9plusFitLikelyTeams, 1);
});

test('attack plan: a counter that leans on your datacron gets a backup without one, clear of units used elsewhere', () => {
  const T = load();
  const S = mkS(T, { mine: ['A1', 'A2', 'A3', 'B1', 'B2', 'B3', 'C1', 'C2', 'C3'].map(id => unit(id)) });
  const pick = { lead: 'A1', squad: ['A1', 'A2', 'A3'], own: true, est: 0.9, estNo: 0.7, gNoN: 100, myDc: {}, total: 200, n: 0 };
  const noDc = { lead: 'B1', squad: ['B1', 'B2', 'B3'], own: true, est: 0.8, myDc: null, total: 150, n: 0 };
  const clash = { lead: 'C1', squad: ['C1', 'C2', 'C3'], own: true, est: 0.95, myDc: null, total: 300, n: 0 };
  const p = { d: { counters: [pick, clash, noDc] }, pick, dcX: {}, est: 0.9 };
  const b = T.backupFor(p, new Set(['A1', 'A2', 'A3', 'C1']), new Set());
  assert.strictEqual(b.c.lead, 'B1', 'C1 is used in another battle');
  assert.strictEqual(T.backupFor({ ...p, pick: { ...pick, estNo: 0.88 } }, new Set(), new Set()), undefined, 'no backup when the datacron barely matters');
  assert.strictEqual(T.backupFor({ ...p, d: { counters: [pick] } }, new Set(), new Set()), null, 'none found');
});

test('expired datacron: a hold % from a season when an expired set had a level 9 roll for a squad unit is flagged', () => {
  const T = load({ now: Date.parse('2026-12-01T00:00:00Z') }); // season 85 is recent on this date
  const S = mkS(T, { mine: [unit('REY'), unit('BEN'), unit('CAL')] });
  T.setNames({ REY: 'Rey', BEN: 'Ben', CAL: 'Cal' });
  T.setSets({ 7: { n: 'Old set', active: false, exp: Date.parse('2026-11-25T00:00:00Z') }, 8: { n: 'Live set', active: true, exp: 0 } });
  S.oppHist.rounds = [{ season: 85, epoch: Date.parse('2026-11-01T00:00:00Z') }];
  S.oppHist.battles = [{ adc: { s: 7, t: 9, f: false, c: ['Rey'] }, ddc: { s: 8, t: 9, f: true, c: ['Ben'] } }];
  T.setEvStart(Date.parse('2026-11-30T00:00:00Z'));
  const c = { squad: ['REY', 'BEN', 'CAL'], sg: { h: 0.3, n: 500 } };
  const w = T.expiredWarn(c);
  assert.strictEqual(w.length, 1, 'only the expired set counts');
  assert.match(w[0], /hold % may be inflated: Old set had a level 9 datacron for Rey, ended/);
  assert.strictEqual(T.expiredWarn({ squad: ['REY'], hu: { h: 0.3, n: 500 } }).length, 0, 'HotUtils leaves expired datacrons out');
});

test('datacron edge and At a glance: built from loaded data, no invented win chance', () => {
  const T = load();
  const S = mkS(T, { mine: ['A1', 'A2', 'A3'].map(id => unit(id)), theirs: ['X1', 'X2', 'X3'].map(id => unit(id)) });
  const dc = (id, lv, band) => ({ dc: { id, s: 1, lv, f: false }, band, hit: ['Hero'] });
  S.me.dcs = [{ id: 'm1', s: 1, lv: 9, f: false, ab: [] }];
  const d = { lead: 'X1', squad: ['X1', 'X2', 'X3'], likely: 0.9, ships: false, rounds: new Set() };
  const pick = { lead: 'A1', squad: ['A1', 'A2', 'A3'], est: 0.97, conf: 'high', total: 400 };
  S.oppDcDef = { X1: dc('o1', 6, 6) }; S.oppDcAtt = {};
  S.plan = [{ d, pick, dcX: { ...dc('m1', 9, 9), dc: S.me.dcs[0] }, est: 0.97, backup: undefined }];
  S.defPlan = []; S.review = { mine: [], swaps: [], outSet: new Set(), dropped: [] };
  const rows = T.dcEdgeRows();
  assert.strictEqual(rows[0].edge, 'yours');
  const g = T.atGlance();
  assert.ok(g.includes('Top risks') && g.includes('You beat their X1 / X2 / X3 with A1 / A2 / A3 at 97%'));
  assert.ok(/Confidence: <b>(low|medium|normal)<\/b>/.test(g) && g.includes('no division figures'));
});

test('roster compare: a level 9 "fits" only on a character or faction tier, never alignment alone (FireFight 18 of 18, 3 Dec 2026)', () => {
  const T = load();
  const S = mkS(T, { mine: [unit('REY'), unit('BEN'), unit('CAL'), unit('HAN')] });
  T.ALIGN.REY = 'Light Side'; T.ALIGN.BEN = 'Light Side'; T.ALIGN.CAL = 'Light Side';
  T.CATS.CAL = new Set(['Jedi']);
  const ab = (i, type, id, name) => ({ i, type, id, name });
  S.me.dcs = [
    { id: 'a', s: 1, lv: 9, f: false, ab: [ab(3, 2, '', 'Light Side'), ab(6, 3, '', 'Rebel'), ab(9, 4, 'HAN', 'Han')] }, // only the alignment tier matches the team
    { id: 'b', s: 1, lv: 9, f: false, ab: [ab(3, 2, '', 'Light Side'), ab(6, 3, '', 'Jedi'), ab(9, 4, 'LUKE', 'Luke')] }, // faction tier: Cal is a Jedi
    { id: 'c', s: 1, lv: 9, f: false, ab: [ab(3, 2, '', 'Dark Side'), ab(6, 3, '', 'Sith'), ab(9, 4, 'REY', 'Rey')] }, // character tier: Rey
  ];
  S.plan = []; S.defPlan = []; setDefence(S, [['REY', 'BEN', 'CAL']]);
  const team = ['REY', 'BEN', 'CAL'];
  assert.strictEqual(T.dcFitsTeam(S.me.dcs[0], team), false, 'alignment tier alone is not a fit');
  assert.strictEqual(T.dcFitsTeam(S.me.dcs[1], team), true);
  assert.strictEqual(T.dcFitsTeam(S.me.dcs[2], team), true);
  assert.strictEqual(T.dcStats().me.fit9, 2);
});

// ---------- v3.11.0 ----------
const dcOf = (id, lv, ab) => ({ id, s: 1, lv, f: false, ab });
const fac = name => ({ i: 6, type: 3, id: '', name });
const chr = id => ({ i: 9, type: 4, id, name: id });

test('a defence that only uses the faction tier leaves the Lvl 9 with the Tarkin tier for the Tarkin team (Grand Magus #7/#18)', () => {
  const T = load();
  const S = mkS(T, { mine: ['SNOW', 'DTP', 'NIGHT', 'TARKIN', 'DCT', 'SCORCH'].map(id => unit(id)) });
  ['SNOW', 'DTP', 'NIGHT', 'TARKIN', 'DCT', 'SCORCH'].forEach(u => (T.CATS[u] = new Set(['Empire'])));
  const d7 = dcOf('d7', 9, [fac('Empire'), chr('TARKIN')]), d18 = dcOf('d18', 9, [fac('Empire'), chr('THRAWN')]);
  S.me.dcs = [d7, d18];
  setDefence(S, [['SNOW', 'DTP', 'NIGHT']]);
  T.assignDcs(S);
  assert.strictEqual(S.myDefDc[T.ldKey(['SNOW', 'DTP', 'NIGHT'])].dc.id, 'd18', 'the defence takes the one whose character tier fits none of your other characters');
  const x = T.bestDc(S.me.dcs, ['TARKIN', 'DCT', 'SCORCH'], S.myDcRes);
  assert.strictEqual(x.dc.id, 'd7');
  assert.strictEqual(x.band, 9, 'Tarkin gets his character tier');
  // a real character match still wins over the tie-break
  assert.strictEqual(T.bestDc(S.me.dcs, ['TARKIN', 'DCT', 'SCORCH']).dc.id, 'd7');
});

test('datacrons go first to the defence squads Insight says they help most', () => {
  const T = load();
  const A = ['A1', 'A2', 'A3'], B = ['B1', 'B2', 'B3'];
  const S = mkS(T, { mine: [...A, ...B].map(id => unit(id)) });
  [...A, ...B].forEach(u => (T.CATS[u] = new Set(['Empire'])));
  S.me.dcs = [dcOf('d1', 9, [fac('Empire')])];
  setDefence(S, [A, B]);
  const v = (n, h, dBand) => ({ n, h, scope: 'div', b: {}, dBand });
  S.INS = { league: 'KYBER', dn: 3, ctr: {}, cand: { [T.ldKey(A)]: { dc: v(300, 0.30, 6), no: v(300, 0.28, 0) }, [T.ldKey(B)]: { dc: v(300, 0.40, 6), no: v(300, 0.20, 0) } } };
  T.assignDcs(S);
  assert.ok(S.myDefDc[T.ldKey(B)], 'B (+20 points with it) gets the datacron');
  assert.ok(!S.myDefDc[T.ldKey(A)], 'A (+2 points) does not');
  assert.strictEqual(+T.dcGain(B).gain.toFixed(2), 0.2);
  // a "with" figure that fell back to all battles (no datacron split) is not a measured gain
  S.INS.cand[T.ldKey(B)].dc.dBand = null;
  assert.strictEqual(T.dcGain(B), null);
});

const DAY = 864e5;
function histS(T) {
  const ids = ['GM', 'MORGAN', 'NT', 'VEERS', 'DT', 'STC', 'REY', 'BEN', 'CAL'];
  const S = mkS(T, { mine: ids.map(id => unit(id)) });
  const ep = Date.parse('2026-11-10T00:00:00Z'), h = rn => `/p/111111111/gac-history/O${ep}/${rn}/`;
  S.myHist.rounds = [1, 2, 3].map(rn => ({ h: h(rn), epoch: ep, rn, season: 85, foe: 'Foe ' + rn }));
  S.myHist.battles = [
    { r: h(3), side: 'DEF', def: ['GM', 'MORGAN', 'NT'], att: ['X'], win: true, date: '2026-11-15T10:00:00Z', ddc: null },
    { r: h(3), side: 'DEF', def: ['REY', 'BEN', 'CAL'], att: ['Y'], win: false, date: '2026-11-15T11:00:00Z', ddc: { s: 1, t: 3 } },
    { r: h(1), side: 'DEF', def: ['VEERS', 'DT', 'STC'], att: ['Z'], win: true, date: '2026-11-11T10:00:00Z', ddc: null },
  ];
  return { S, ep, h };
}

test('history check: a squad on your defence last round but missing from an older saved list is flagged; a newer list is not', () => {
  const T = load();
  const { S } = histS(T);
  setDefence(S, [['VEERS', 'DT', 'STC'], ['REY', 'BEN', 'CAL']]);
  T.store.myDefenceByFmt = { '3v3': { squads: S.defSq, saved: '2026-11-12T00:00:00Z' } };
  let c = T.historyCheck();
  assert.deepStrictEqual(plain(c.missing), [['GM', 'MORGAN', 'NT']], 'Great Mothers was on defence in round 3 but not in the list saved in round 1');
  assert.strictEqual(c.round.foe, 'Foe 3');
  T.store.myDefenceByFmt['3v3'].saved = '2026-11-20T00:00:00Z';
  c = T.historyCheck();
  assert.strictEqual(c.missing.length, 0, 'a list changed after the round ended is newer than the round: no note');
});

test('history check: a squad planned on a Lvl 9 that last ran a Lvl 3 gets a check note', () => {
  const T = load();
  const { S } = histS(T);
  T.ALIGN.REY = 'Light Side';
  S.me.dcs = [dcOf('d9', 9, [{ i: 3, type: 2, id: '', name: 'Light Side' }, chr('REY')])];
  setDefence(S, [['REY', 'BEN', 'CAL']]);
  T.store.myDefenceByFmt = { '3v3': { squads: S.defSq, saved: '2026-11-20T00:00:00Z' } };
  T.assignDcs(S);
  const c = T.historyCheck();
  assert.strictEqual(c.dcLow.length, 1);
  assert.strictEqual(c.dcLow[0].ran, 3);
  assert.match(T.histCheckLines()[0], /ran a Lvl 3 datacron/);
});

test('the "defence matches the game" tick is per opponent and event', () => {
  const T = load();
  const S = mkS(T);
  T.setEvStart(1000);
  assert.strictEqual(T.defConfirmed(), false);
  T.setDefConfirmed(true);
  assert.strictEqual(T.defConfirmed(), true);
  S.opp.ally = '333333333';
  assert.strictEqual(T.defConfirmed(), false, 'a new opponent needs a new tick');
  S.opp.ally = '222222222'; T.setEvStart(2000);
  assert.strictEqual(T.defConfirmed(), false, 'a new event needs a new tick');
});

test('track record: predictions saved at the first scout are scored once the round is in your history', () => {
  const T = load();
  const { S, ep, h } = histS(T);
  T.setEvStart(ep);
  S.opp.name = 'Foe 3';
  S.defs = [{ lead: 'THEIRA', squad: ['THEIRA'], likely: 0.9 }, { lead: 'THEIRB', squad: ['THEIRB'], likely: 0.2 }];
  S.pkg = { cur: { rows: [{ c: { squad: ['GM', 'MORGAN', 'NT'] }, hold: 0.3 }, { c: { squad: ['REY', 'BEN', 'CAL'] }, hold: 0.6 }] } };
  S.plan = [{ d: { lead: 'THEIRA', squad: ['THEIRA'] }, pick: { lead: 'VEERS', squad: ['VEERS', 'DT', 'STC'] }, est: 0.8 }];
  T.logPredictions();
  // a later scout after ticking what they set doesn't overwrite the first likely figures
  S.defs[1].likely = 0.99; T.store.theirSeen = { [S.opp.ally]: { t: Date.now(), ev: ep, leads: ['THEIRB'] } };
  T.logPredictions();
  const e = Object.values(T.store.outLog)[0];
  assert.deepStrictEqual(plain(e.likely), [['THEIRA', 0.9], ['THEIRB', 0.2]]);
  S.myHist.battles.push({ r: h(3), side: 'ATT', def: ['THEIRA'], att: ['VEERS'], win: true, date: '2026-11-15T12:00:00Z' });
  T.resolveOutcomes();
  const t = T.trackRecord();
  assert.strictEqual(t.rounds, 1);
  assert.strictEqual(t.likely.n, 2);
  assert.strictEqual(t.likely.actual, 0.5, 'THEIRA was set, THEIRB was never attacked so counts as not set');
  assert.strictEqual(t.defenceBattles.n, 2, 'one battle each on GM (lost) and Rey (held)');
  assert.strictEqual(t.defenceBattles.actual, 0.5);
  assert.strictEqual(t.attackFirstTries.n, 1);
  assert.strictEqual(t.attackFirstTries.actual, 1);
});

test('chance of a new team: share of their well-recorded rounds with a leader not seen before', () => {
  const T = load();
  const S = mkS(T);
  const ep = Date.parse('2026-01-01T00:00:00Z');
  // 14 rounds, newest first in swgoh.gg order; the same 3 teams, plus a brand-new leader in 3 of the last 10 rounds
  const rounds = [], battles = [];
  for (let i = 0; i < 14; i++) {
    const h = `/p/222222222/gac-history/O${ep + i * 7 * DAY}/1/`;
    rounds.push({ h, epoch: ep + i * 7 * DAY, rn: 1, season: 80 });
    const leads = ['L1', 'L2', 'L3', ...([6, 9, 12].includes(i) ? ['NEW' + i] : [])];
    leads.forEach(L => battles.push({ r: h, side: 'DEF', def: [L], att: ['X'], win: true }));
  }
  S.oppHist = { rounds: rounds.reverse(), battles, fmt: '3v3', seasons: [80] };
  const v = T.novelty();
  assert.strictEqual(v.rounds, 10);
  assert.strictEqual(v.k, 3);
  assert.ok(v.lo < 0.3 && v.hi > 0.3);
  assert.match(T.noveltyLine(), /about 30%/);
});

test('plan search weighs datacron choices with counter choices (a datacron goes where it helps most)', () => {
  const T = load();
  const dc = { dc: { id: 'd1' } };
  // two certain defences, different counters, one shared datacron: it barely helps A but makes B's counter work
  const A = { lead: 'A1', squad: ['A1', 'A2', 'A3'], est: 0.81, estNo: 0.80, myDc: dc, myDc2: null };
  const B = { lead: 'B1', squad: ['B1', 'B2', 'B3'], est: 0.90, estNo: 0.10, myDc: dc, myDc2: null };
  const val = (c, x) => (x ? c.est : c.estNo);
  const dcAlts = (c, busy) => [c.myDc, c.myDc2].filter(x => x && !busy.has(x.dc.id)).concat([null]);
  const R = T.searchPicks([[A], [B]], [1, 1], val, dcAlts);
  assert.ok(Math.abs(R.best.score - 1.70) < 1e-9, `best total ${R.best.score}`);
  assert.strictEqual(R.best.pick[0], A); assert.strictEqual(R.best.dc[0], null, 'A goes without the datacron');
  assert.strictEqual(R.best.pick[1], B); assert.strictEqual(R.best.dc[1], dc, 'B gets it');
  assert.ok(R.nodes <= 2e6, 'search completes');
});

// ---------- 3.12.0: CodeRabbit's whole-code review (#68) ----------
test('plan search never spends a datacron that does not help, and starts from the quick plan', () => {
  const T = load();
  const dc = { dc: { id: 'd1' } };
  const c = { squad: ['A1'], est: 0.7, estNo: 0.75, myDc: dc, myDc2: null };
  const val = (c, x) => (x ? c.est : c.estNo), alts = (c, busy) => [c.myDc].filter(x => x && !busy.has(x.dc.id)).concat([null]);
  const R = T.searchPicks([[c]], [1], val, alts);
  assert.strictEqual(R.best.dc[0], null);
  assert.strictEqual(R.best.score, 0.75);
});

test('ticks for their actual defence only count in the format they were made in', () => {
  const T = load();
  const S = mkS(T);
  T.setSeen(['O1']);
  assert.deepStrictEqual([...T.seenSet()], ['O1']);
  S.oppHist.fmt = '5v5';
  assert.strictEqual(T.seenSet().size, 0, 'a 3v3 tick is ignored in 5v5');
  S.oppHist.fmt = '3v3';
  assert.strictEqual(T.seenSet().size, 1, 'and is still there for 3v3');
});

test('season of the next round comes from the running season, not from round 3', () => {
  const T = load();
  const now = Date.parse('2026-12-10T00:00:00Z');
  const ev = (id, a, b) => ({ id, startTime: a, endTime: b });
  const cfg = { activeEventId: 'e2', activeSeason: { id: 'CHAMPIONSHIPS_GRAND_ARENA_GA2_EVENT_SEASON_86', squadSize: 5, events: [ev('e1', '2026-12-01T00:00:00Z', '2026-12-08T00:00:00Z'), ev('e2', '2026-12-08T00:00:00Z', '2026-12-15T00:00:00Z')] } };
  const last = { rn: 3, season: 86 };
  assert.strictEqual(T.nextSeasonOf(cfg, last, '5v5', now), 86, 'round 3 of week 1: week 2 is the same season');
  assert.strictEqual(T.nextSeasonOf(cfg, { rn: 3, season: 84 }, '5v5', now), 86, 'first event of a new season');
  assert.strictEqual(T.nextSeasonOf(cfg, { rn: 3, season: 85 }, '3v3', now), -1, 'the other format is running');
  assert.strictEqual(T.nextSeasonOf(cfg, last, '5v5', now + 30 * 864e5), -1, 'the season is over');
  assert.strictEqual(T.nextSeasonOf(null, last, '5v5', now), -1, 'no config: the old rule');
  assert.strictEqual(T.nextSeasonOf(null, { rn: 2, season: 86 }, '5v5', now), 86);
});

test('likely next round: round 3 of a mid-season event does not mark last round down as a new season', () => {
  const T = load();
  const S = mkS(T, { mine: [unit('M1')] });
  const rounds = Array.from({ length: 9 }, () => ['A', 'B']);
  S.oppHist = histOf(rounds); S.oppHist.fmt = '3v3';
  S.oppHist.rounds.forEach((r, i) => { r.epoch = 1000 - Math.floor(i / 3); r.rn = 3 - (i % 3); r.season = 85; });
  S.defs = [dOf('A', 1), dOf('B', 1)];
  T.likelyModel(S); const before = S.defs[0].likely;
  T.setCfg({ data: { activeSeason: { id: 'X_SEASON_85', squadSize: 3, events: [] } } });
  T.likelyModel(S);
  assert.ok(S.defs[0].likely > before, `${S.defs[0].likely} vs ${before}`);
});

test('a replaced copy of the tool saves nothing', () => {
  const T = load(); mkS(T);
  T.store.x = 1; T.save();
  assert.strictEqual(T.saved().x, 1);
  T.replaced = true;
  T.store.x = 2; T.save(); T.setSeen(['O1']);
  assert.strictEqual(T.saved().x, 1, 'the newer copy\'s settings are left alone');
});

test('Insight figure matches the strength of the datacron a squad has now', () => {
  const T = load();
  const sq = ['A1', 'A2', 'A3'], key = T.ldKey(sq);
  const S = mkS(T, { mine: sq.map(id => unit(id)) });
  T.ALIGN.A1 = 'Light Side';
  S.me.dcs = [{ id: 'd1', s: 1, lv: 3, f: false, ab: [{ i: 3, type: 2, id: '', name: 'Light Side' }] }]; // low strength
  setDefence(S, [sq]);
  S.metaSG = T.metaMap([[5000, 0.15, 55, sq]]);
  // read when it was going to carry a high-strength datacron
  const cd = { dcBand: 9, dc: ins(400, 0.40, 9), no: ins(400, 0.12, 0) };
  S.INS = { league: 'KYBER', dn: 3, ctr: {}, cand: { [key]: cd } };
  let c = T.defenceCandidates(S).find(x => x.onDef);
  assert.strictEqual(c.dc.band, 3);
  assert.notStrictEqual(c.meta.src, 'ins', 'the 40% for a stronger datacron is not shown as its own');
  assert.strictEqual(c.meta.h, 0.15);
  cd.low = ins(300, 0.21, 3);
  c = T.defenceCandidates(S).find(x => x.onDef);
  assert.strictEqual(c.meta.h, 0.21, 'the matching reading is used once it is in');
  assert.strictEqual(T.insKey({ dcBand: 0 }, 0), 'dc'); assert.strictEqual(T.insKey({ dcBand: 0 }, 9), 'high'); assert.strictEqual(T.insKey({ dcBand: 6 }, 9), 'dc'); assert.strictEqual(T.insKey({ dcBand: 6 }, 0), 'no');
});

test('a datacron borrowed from a squad that stays on defence goes back', () => {
  const T = load();
  const A = ['A1', 'A2', 'A3'], B = ['B1', 'B2', 'B3'], X = ['X1', 'X2', 'X3'], Y = ['Y1', 'Y2', 'Y3'];
  const S = mkS(T, { mine: [...A, ...B, ...X, ...Y].map(id => unit(id)) });
  [...A, ...X].forEach(u => (T.CATS[u] = new Set(['Empire'])));
  const d = dcOf('dA', 9, [fac('Empire')]);
  S.me.dcs = [d];
  setDefence(S, [A, B]);
  const x = { squad: X, dc: { dc: d, band: 6 }, score: 0.5, eff: 0.4, useDc: false }, y = { squad: Y };
  S.defPlan = [x, y]; S.myDefDc = { [T.ldKey(A)]: { dc: d, band: 6 } }; S.busyDc = new Set(['dA']);
  const BX = { out: { squad: B }, in: x }, AY = { out: { squad: A }, in: y };
  T.loanFreed(S, [BX, AY]);
  assert.strictEqual(x.useDc, true, 'A is swapped out, so X may use its datacron');
  T.loanFreed(S, [BX]);
  assert.strictEqual(x.useDc, false, 'A stays, so it keeps its datacron');
  assert.strictEqual(x.eff, 0.4);
});

test('HotUtils daily copy: rewritten when the numbers change or their date moves on a week', () => {
  const { script, unchanged } = require('../hotutils-fetch.js');
  const d = { mode: '3v3', league: 'KYBER', season: 85, asOf: '2026-12-01T00:00:00Z', rows: [[100, 0.2, 50, ['A']]] }, old = script(d);
  assert.strictEqual(unchanged(old, { ...d, asOf: '2026-12-03T00:00:00Z' }), true);
  assert.strictEqual(unchanged(old, { ...d, asOf: '2026-12-09T00:00:00Z' }), false);
  assert.strictEqual(unchanged(old, { ...d, rows: [[101, 0.2, 50, ['A']]] }), false);
});

test('likely study: the held-out player does not feed the prior', () => {
  const M = require('../likely-study/model.js');
  const mk = (leads, id) => ({ ally: id, name: id, rounds: Array.from({ length: 9 }, (_, i) => ({ ep: 100 - i, rn: 1, season: 85, b: leads(i).map(L => ['D', L + ',x,y', 'Q,q,q', 0, 'W', 0, 0]) })) });
  const players = [mk(() => ['A', 'B'], 'p1'), mk(i => (i % 2 ? ['A'] : ['B', 'C']), 'p2'), mk(i => (i % 3 ? ['A', 'C'] : ['B']), 'p3')].map(M.prep);
  const at = base => M.looScore(players, {}, { w: 0.5, kappa: 0.5, qs: 0.5, base }, 1).s.brier;
  assert.ok(Math.abs(at(0.1) - at(0.9)) < 1e-9, 'held-out scores do not depend on the full-data prior');
});

// ---------- 3.13.0: accuracy ----------
test('win rates are corrected to what players really win first try, and lower for thin or leader-only data', () => {
  const T = load();
  assert.ok(Math.abs(T.calWin(0.974, 500, true) - 0.93) < 0.015, String(T.calWin(0.974, 500, true)));
  assert.ok(Math.abs(T.calWin(0.53, 500, true) - 0.57) < 0.02);
  assert.ok(T.calWin(0.9, 50, true) < T.calWin(0.9, 500, true));
  assert.ok(T.calWin(0.9, 500, false) < T.calWin(0.9, 500, true));
  for (let p = 0.02; p < 0.98; p += 0.02) assert.ok(T.calWin(p + 0.02, 500, true) > T.calWin(p, 500, true), 'keeps the order');
});

test('defence import: waits for the right scout, needs every name, and only a complete list is ticked as matching', () => {
  const sq = ['Boushh (Leia Organa)', 'KRRSANTAN', 'Jabba the Hutt'];
  const go = (o, storage = {}) => {
    const T = load({ storage: { 'gacScoutPlus:import': JSON.stringify({ me: '111-111-111', opp: '222222222', fmt: '3v3', squads: [{ units: sq, zone: 'Front Bot' }], ...o }),
      'gacScoutPlus:settings': JSON.stringify({ myDefenceByFmt: { '3v3': { ids: ['OLD'], squads: [['OLD']] } }, defConfirm: { opp: '222222222', fmt: '3v3', ev: 0, t: Date.now() } }), ...storage } });
    mkS(T, { mine: [unit('BOUSHH'), unit('KRRSANTAN'), unit('JABBA')] });
    T.setNames({ BOUSHH: 'Boushh (Leia Organa)', KRRSANTAN: 'Krrsantan', JABBA: 'Jabba the Hutt' });
    return T;
  };
  const take = (T, opp = '222222222', fmt = '3v3') => plain(T.takeImport(T.getS().me, opp, fmt));
  let T = go({ complete: true });
  assert.strictEqual(take(T, '333333333'), null, 'another opponent: left waiting');
  assert.strictEqual(take(T, '222222222', '5v5'), null, 'another format: left waiting');
  assert.deepStrictEqual(take(T), { n: 1, complete: true });
  assert.deepStrictEqual(T.saved().myDefenceByFmt['3v3'].squads, [['BOUSHH', 'KRRSANTAN', 'JABBA']]);
  assert.strictEqual(T.saved().defZones[T.ldKey(['BOUSHH', 'KRRSANTAN', 'JABBA'])], 'South');
  assert.strictEqual(T.defConfirmed(), true);
  assert.strictEqual(take(T), null, 'used only once');
  T = go({}); assert.strictEqual(take(T).complete, false);
  assert.strictEqual(T.defConfirmed(), false, 'a part list also takes off an earlier tick');
  T = go({ squads: [{ units: ['Boushh (Leia Organa)', 'Nobody', 'Jabba the Hutt'] }] });
  assert.match(take(T).error, /Nobody/);
  assert.deepStrictEqual(plain(T.store.myDefenceByFmt['3v3'].squads), [['OLD']], 'the saved defence is unchanged');
  T = go({ complete: true }); T.failWrites = true; take(T); T.failWrites = false;
  assert.ok(take(T), 'if saving failed, the list is still there to try again');
});

test('hold back: the riskiest battle gets a spare team that shares no unit with the plan', () => {
  const T = load(); const S = mkS(T);
  const c = (sq, est, n = 100) => ({ lead: sq[0], squad: sq, est, total: n, n: 0, own: true, myDc: null, estNo: null });
  const p1 = c(['A1', 'A2', 'A3'], 0.9), p2 = c(['B1', 'B2', 'B3'], 0.6);
  const d2 = { lead: 'Y', squad: ['Y'], likely: 1, counters: [p2, c(['C1', 'A2', 'C3'], 0.8), c(['D1', 'D2', 'D3'], 0.7), c(['E1', 'E2', 'E3'], 0.95, 5)] };
  S.plan = [{ d: { lead: 'X', squad: ['X'], likely: 1, counters: [p1] }, pick: p1, est: 0.9 }, { d: d2, pick: p2, est: 0.6 }, { d: { lead: 'Z', squad: ['Z'], likely: 1, counters: [] }, pick: c(['Q1', 'Q2', 'Q3'], 0.5), est: 0.5 }];
  T.holdBack(S, new Set([...p1.squad, ...p2.squad]), new Set());
  assert.strictEqual(S.plan[1].cleanup.c.lead, 'D1', 'C needs a planned unit and E has 5 battles');
  assert.strictEqual(S.plan[0].cleanup, null);
});

test('speed mods: the gap is theirs minus yours per unit, and unknown when mods are missing', () => {
  const T = load(); const S = mkS(T, { mine: [unit('A', { ms: 80 }), unit('B', { ms: 60 })], theirs: [unit('X', { ms: 100 }), unit('Y', { ms: 90 }), unit('Z')] });
  assert.strictEqual(T.modGap(['A', 'B'], ['X', 'Y']), 25);
  assert.strictEqual(T.modGap(['A', 'B'], ['X', 'Z']), null);
  assert.ok(S);
});

test('a suggested defence that is also a hold-back team says so', () => {
  const T = load(); const ids = ['H1', 'H2', 'H3']; const S = mkS(T, { mine: ids.map(id => unit(id)) });
  S.metaSG = T.metaMap([[5000, 0.3, 55, ids]]); S.defCands = T.defenceCandidates(S); S.defPlan = S.defCands; S.review = null;
  S.plan = [{ d: { lead: 'X', squad: ['X'] }, cleanup: { c: { squad: ids }, est: 0.7, n: 50 } }];
  assert.match(T.viewDefPlan(), /Shares units with your hold-back team for their X/);
  S.plan[0].cleanup = null;
  assert.doesNotMatch(T.viewDefPlan(), /hold-back team/);
});

// ---------- 3.14.0: relic levels ----------
test('a high-relic defence is rated to hold better than the same squad at low relics, and is suggested first', () => {
  const G = ['NASS', 'TARPALS', 'JARJAR'], O = ['P1', 'P2', 'P3'];
  const at = (g, pop) => {
    const T = load(), S = mkS(T, { mine: [...G.map(id => unit(id, { relic: g, score: 13 + g })), ...O.map(id => unit(id))] });
    S.metaSG = T.metaMap([[1000, 0.20, 55, G], [1000, 0.24, 55, O]]);
    S.relPop = { [T.ldKey(G)]: pop, [T.ldKey(O)]: 7 };
    const c = T.defenceCandidates(S);
    return { first: c[0].lead, g: c.find(x => x.lead === 'NASS') };
  };
  const r9 = at(9, 6.6), r5 = at(5, 6.6);
  assert.ok(r9.g.score > 0.38 && r9.g.score < 0.44, String(r9.g.score));
  assert.ok(r5.g.score < 0.2, String(r5.g.score));
  assert.strictEqual(r9.first, 'NASS'); assert.strictEqual(r5.first, 'P1');
  assert.strictEqual(r9.g.meta.h, 0.20, 'the meta figure itself is shown unchanged');
  assert.ok(at(9, 8.8).g.score < 0.23, 'where nearly everyone has it at R9, R9 barely helps');
});

test('their attack relics count: R9 attackers lower my hold, R5 attackers raise it', () => {
  const D = ['D1', 'D2', 'D3'], A = ['A1', 'A2', 'A3'];
  const go = r => {
    const T = load(), S = mkS(T, { mine: D.map(id => unit(id)), theirs: A.map(id => unit(id, { relic: r })) });
    S.metaSG = T.metaMap([[1000, 0.3, 55, D]]); S.relPop = { [T.ldKey(D)]: 7 };
    S.atts = [{ lead: 'A1', n: 5, w: 4, squads: { [A.join(',')]: 5 } }];
    return T.defenceCandidates(S)[0].score;
  };
  assert.ok(go(9) < go(7) - 0.03 && go(5) > go(7) + 0.02, [go(9), go(7), go(5)].join());
});

test('relic gap in the attack estimate follows the measured size, both ways, and stops at 3 levels', () => {
  const D = ['D1', 'D2', 'D3'], A = ['A1', 'A2', 'A3'];
  const go = (mine, theirs) => {
    const T = load(), S = mkS(T, { mine: A.map(id => unit(id, { relic: mine })), theirs: D.map(id => unit(id, { relic: theirs })) });
    S.G = { D1: [[1000, 0.8, 55, A, D]] };
    S.defs = [{ lead: 'D1', squad: D, likely: 1, recent: true, n: 5, held: 1, holdRate: 0.2, rounds: new Set(), zone: null, ships: false, theirLv: 20 }];
    S.defCands = T.defenceCandidates(S); T.plan(S);
    return S.defs[0].counters[0];
  };
  const even = go(7, 7), up = go(9, 7), down = go(7, 9);
  const lo = p => Math.log(p / (1 - p));
  assert.ok(Math.abs(lo(up.est) - lo(even.est) - 0.56) < 0.03, String(lo(up.est) - lo(even.est)));
  assert.ok(Math.abs(lo(even.est) - lo(down.est) - 0.56) < 0.03);
  assert.strictEqual(go(10, 5).delta, 3);
  assert.strictEqual(go(5, 6).delta, 0, 'no difference was measured below R6');
});

test('Roster compare: speed mod counts and Galactic Legend speeds for both players', async () => {
  const mod = (v, p = 48) => ({ character: 'GLX', primary_stat: { stat_id: p, value: 300000 }, secondary_stats: [{ stat_id: 5, value: v * 10000 }] });
  const pl = (mods, spd) => ({ data: { name: 'P' }, mods, datacrons: [], units: [{ data: { base_id: 'GLX', combat_type: 1, gear_level: 13, relic_tier: 11, rarity: 7, power: 1, stats: { 5: spd }, is_galactic_legend: true } }] });
  const T = load({ fetch: async u => ({ ok: true, status: 200, json: async () => (/111/.test(u) ? pl([mod(25), mod(24), mod(19), mod(5, 5)], 462) : pl([mod(30), mod(26), mod(20)], 566)) }) });
  const S = mkS(T); T.setNames({ GLX: 'Legend X' });
  S.me = await T.loadRoster('111111111'); S.opp = await T.loadRoster('222222222');
  assert.deepStrictEqual(plain(S.me.modSpd), { m20: 2, m25: 1 }, 'a speed primary (arrow) does not count');
  const h = T.viewRoster().replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
  assert.match(h, /Mods with \+25 speed or more 1 2 -1/); assert.match(h, /Mods with \+20 speed or more 2 3 -1/);
  assert.match(h, /Legend X R9 · 462 R9 · 566/);
  S.opp.modSpd = null; assert.doesNotMatch(T.viewRoster(), /\+25 speed/);
});

test('tabs: three on screen and the rest behind More, while the export keeps every tab and every attack team', () => {
  const T = load(); const S = mkS(T);
  const keys = h => [...h.matchAll(/data-t="(\w+)"/g)].map(m => m[1]);
  assert.deepStrictEqual(keys(T.tabBar('brief')), ['brief', 'time', 'roster']);
  assert.deepStrictEqual(keys(T.tabBar('atts')), ['brief', 'time', 'roster', 'plan', 'defs', 'atts'], 'a tab behind More opens it');
  assert.deepStrictEqual(plain(T.TABS.map(t => t[0])), ['brief', 'plan', 'defs', 'atts', 'time', 'roster'], 'export list and order unchanged');
  S.dcAtt = {}; S.atts = Array.from({ length: 20 }, (_, i) => ({ lead: 'L' + i, n: 5, w: 4, squads: { ['L' + i]: 5 }, lostTo: {}, beat: {} }));
  T.setNames(Object.fromEntries(S.atts.map(a => [a.lead, a.lead])));
  assert.match(T.viewAtts(), /12 more attack teams/);
  T.setExporting(true); const e = T.viewAtts(); T.setExporting(false);
  assert.ok(!/more attack teams/.test(e) && (e.match(/<table/g) || []).length === 1 && /L19/.test(e));
});

// ---------- 3.15.0: attack or defence ----------
// Sean, 29 Dec 2026: The Mandalorian and Grogu (86% hold) were left off defence because the attack plan had them at 42%
const MG = ['MANDOGROGU', 'ANZELLANS', 'ZEB'], BB = ['BAYLAN', 'SHIN', 'MARROK'], W1 = ['VEERS', 'DARK', 'STORM'], W2 = ['REY', 'BEN', 'CAL'];
const aod = ({ win = 0.42, alt = 0.35, hold = 0.86, keepGL = false, full = true } = {}) => {
  const T = load(), S = mkS(T, { mine: [...MG.map((id, i) => unit(id, { gl: i === 0 })), ...BB.map(id => unit(id)), ...W1.map(id => unit(id)), ...W2.map(id => unit(id))], theirs: MG.map(id => unit(id)) });
  S.keepGL = keepGL;
  setDefence(S, full ? [W1, W2] : []);
  S.metaSG = T.metaMap([[13000, hold, 55, MG], [4000, 0.14, 55, W1], [50000, 0.23, 55, W2]]);
  S.relPop = Object.fromEntries([MG, W1, W2].map(q => [T.ldKey(q), 7]));
  S.G = { MANDOGROGU: [[4000, win, 40, MG, MG], [4000, alt, 40, BB, MG]] };
  S.defs = [{ lead: 'MANDOGROGU', squad: MG, likely: 0.9, recent: true, n: 5, held: 1, holdRate: 0.2, rounds: new Set(), zone: null, ships: false }];
  S.myHist.battles = [W1, W2].map((d, i) => ({ side: 'DEF', def: d, zone: i, r: 'R1', season: 85, win: true, att: ['X'] }));
  S.defCands = T.defenceCandidates(S);
  return { T, S, go: () => { T.plan(S); return { att: S.plan[0].pick && S.plan[0].pick.squad[0], add: S.review.swaps.map(x => x.in.squad[0]), sug: S.defPlan.map(c => c.squad[0]) }; } };
};
test('attack or defence: an 86% defence is never spent on a 42% attack', () => {
  const { T, S, go } = aod(); const r = go();
  assert.deepStrictEqual(plain(r.add), ['MANDOGROGU']); assert.strictEqual(r.att, 'BAYLAN');
  assert.strictEqual(S.review.swaps[0].out.squad[0], 'VEERS', 'replaces the weakest squad');
  assert.match(T.swapLine(S.review.swaps[0], 0, true).replace(/<[^>]+>/g, ''), /best used on defence: holds about \d+%\. Attack on MANDOGROGU: \d+% with it, \d+% without/);
  assert.ok(!S.plan.some(p => p.pick && p.pick.squad.some(u => MG.includes(u))), 'and never in both');
  assert.strictEqual(aod({ full: false }).go().sug[0], 'MANDOGROGU', 'also with no saved defence');
});
test('attack or defence: a team stays in attack when that is worth more', () => {
  const r = aod({ win: 0.95, alt: 0.15, hold: 0.4 }).go();
  assert.strictEqual(r.att, 'MANDOGROGU'); assert.deepStrictEqual(plain(r.add), []);
});
test('attack or defence: not once their board is ticked, not with GLs kept for attack, not after "Not doing"', () => {
  const a = aod(); a.T.setSeen(['MANDOGROGU']); assert.strictEqual(a.go().att, 'MANDOGROGU');
  assert.strictEqual(aod({ keepGL: true }).go().att, 'MANDOGROGU');
  const c = aod(), k = c.T.ldKey; c.T.store.swapNo = { t: Date.now(), ev: 0, pairs: [W1, W2].map(w => k(w) + '|' + k(MG)) };
  const r = c.go(); assert.strictEqual(r.att, 'MANDOGROGU', 'goes back to attack'); assert.deepStrictEqual(plain(r.add), []);
});

// swgoh.gg shut off Sean's Insight access over heavy reads (28 Dec 2026) and restored it on the understanding that it's used
// less. These tests hold the limits. 100 per opponent is Sean's number (30 Dec 2026). Never loosen or remove them unless he asks.
const SEAN = '456752632', NOW = Date.parse('2026-12-31T06:00:00Z');
const okRes = d => ({ ok: true, status: 200, json: async () => ({ data: d }) });
test('Insight limits: 100 requests per opponent and 300 per event, one each, still counted after a page reload', async () => {
  const urls = [], storage = {};
  let T = load({ now: NOW, storage, fetch: async u => { urls.push(u); return okRes({ battles: [] }); } });
  const me = { ally: SEAN, league: 'Kyber', division: 2 };
  mkS(T);
  const ask = async (T, opp, tag, n) => { const I = T.insightInit('3v3', me, opp, NOW); I.gap = 0; for (let i = 0; i < n; i++) await T.insightSquad(I, [tag + i, 'B', 'C']); };
  await ask(T, '1', 'P', 130); assert.strictEqual(urls.length, 100); assert.strictEqual(T.INS_CAP, 100);
  await ask(T, '1', 'P', 100); assert.strictEqual(urls.length, 100, 'already read: nothing is asked again');
  assert.ok(urls.every(u => /season_id=CHAMPIONSHIPS_GRAND_ARENA_GA2_EVENT_SEASON_85&league=KYBER&division=20&/.test(u) && /exclude_expired_datacrons=true/.test(u)));
  T = load({ now: NOW, storage: { 'gacScoutPlus:settings': JSON.stringify(T.saved()) }, fetch: async u => { urls.push(u); return okRes({ battles: [] }); } }); mkS(T);
  await ask(T, '1', 'Q', 5); assert.strictEqual(urls.length, 100, 'the count survives a reload');
  for (const o of ['2', '1', '3', '4', '5']) await ask(T, o, 'R' + o, 130);
  assert.strictEqual(urls.length, 300, 'no more than 300 in one event, whoever is scouted');
});
test('Insight limits: the first refusal stops it for a day, with no retry', async () => {
  let n = 0;
  const T = load({ now: NOW, fetch: async () => { n++; return { ok: false, status: 429, headers: { get: () => '1' } }; } });
  mkS(T);
  const me = { ally: SEAN, league: 'Kyber', division: 2 }, I = T.insightInit('3v3', me, '1', NOW); I.gap = 0;
  for (const x of ['A', 'D', 'E']) assert.strictEqual(await T.insightSquad(I, [x, 'B', 'C']), null);
  assert.strictEqual(n, 1);
  assert.strictEqual(T.insightInit('3v3', me, '1', NOW + 36e5).off, true, 'an hour later: still resting');
  assert.ok(!T.insightInit('3v3', me, '1', NOW + 25 * 36e5).off, 'a day later: allowed again');
});
test('Insight limits: only for people who ticked it on (on from the start for Sean), and nothing is asked when the count cannot be saved', async () => {
  let n = 0;
  const T = load({ now: NOW, fetch: async () => { n++; return okRes({ battles: [] }); } });
  mkS(T);
  assert.strictEqual(T.insightInit('3v3', { ally: '111111111', league: 'Kyber', division: 2 }, '1', NOW), null, 'a guildmate who has not ticked it');
  T.setInsOn(true); assert.ok(T.insightInit('3v3', { ally: '111111111', league: 'Kyber', division: 2 }, '1', NOW), 'ticked on');
  T.setInsOn(false); assert.strictEqual(T.insightInit('3v3', { ally: SEAN, league: 'Kyber', division: 2 }, '1', NOW), null, 'Sean can turn it off');
  T.setInsOn(undefined);
  const I = T.insightInit('3v3', { ally: SEAN, league: 'Kyber', division: 2 }, '1', NOW); I.gap = 0;
  T.failWrites = true; await T.insightSquad(I, ['A', 'B', 'C']); assert.strictEqual(n, 0);
});
test('Insight: one place in the code asks, 1.5 seconds apart', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'scout_plus.js'), 'utf8');
  assert.strictEqual(src.split('\n').filter(l => !/^\s*\/\//.test(l) && /api\/v1/.test(l)).length, 1);
  assert.match(src, /INS_GAP = 1500/);
});
test('Insight split: a squad read with, without and across all datacrons is labelled as what it is', () => {
  const T = load(); mkS(T);
  const all = { n: 200, h: 0.3, dBand: null, b: { any: [] } }, dc = { ...all, n: 80, h: 0.4, dBand: 9 };
  const cd = { dcBand: 9, dc, no: { ...all }, low: all, high: all };
  assert.strictEqual(cd[T.insKey(cd, 9)], dc, 'the datacron it was read with');
  assert.strictEqual(cd[T.insKey(cd, 3)].dBand, null, 'another strength: the figure for all datacrons, not this one');
  assert.strictEqual(cd[T.insKey(cd, 0)].dBand, null, 'too few without one: not claimed as without');
});
test('Insight label follows the figure shown, not the other reading (CodeRabbit, PR 86)', () => {
  const T = load(), ins = { src: 'ins' }, sq = (dBand, no, x) => ({ dc: {}, meta: ins, dBand, no: { meta: ins, dBand: no }, ...x });
  assert.strictEqual(T.insBandTxt(sq(null, 0)), 'without', 'datacron used elsewhere, no-datacron battles read');
  assert.strictEqual(T.insBandTxt(sq(9, null)), 'any', 'datacron used elsewhere, too few without one');
  assert.strictEqual(T.insBandTxt(sq(9, 0, { useDc: true })), 'with');
  assert.strictEqual(T.insBandTxt(sq(null, 0, { onDef: true })), 'any');
  assert.strictEqual(T.insBandTxt({ dc: null, meta: ins, dBand: null }), 'any');
  assert.strictEqual(T.insBandTxt({ dc: null, meta: ins, dBand: 0 }), 'without');
});
test('a suggested squad gets a spare datacron that fits, with or without Insight (Grogu & Anzellans, 29 Dec)', () => {
  const T = load(), A = ['A1', 'A2', 'A3'], X = ['X1', 'X2', 'X3'];
  const S = mkS(T, { mine: [...A, ...X].map(id => unit(id)) });
  X.forEach(u => (T.CATS[u] = new Set(['Mandalorian'])));
  const d = dcOf('dX', 9, [fac('Mandalorian')]);
  S.me.dcs = [d]; S.INS = null; setDefence(S, [A]);
  S.metaSG = T.metaMap([[5000, 0.15, 55, A], [5000, 0.7, 55, X]]);
  S.defCands = T.defenceCandidates(S); T.plan(S);
  const c = S.defPlan.find(q => T.ldKey(q.squad) === T.ldKey(X));
  assert.ok(c && c.useDc && c.dc.dc === d);
  // the strongest one is taken: without an Insight figure the next one that fits is used (CodeRabbit, PR 87)
  const Y = ['Y1', 'Y2', 'Y3']; Y.forEach(u => { S.me.units[u] = unit(u)[1] || S.me.units.X1; T.CATS[u] = new Set(['Mandalorian']); }); [...X, ...Y].forEach(u => (T.ALIGN[u] = 'Light Side'));
  const low = { id: 'dL', s: 1, lv: 3, f: false, ab: [{ i: 3, type: 2, id: '', name: 'Light Side' }] };
  S.me.dcs = [d, low]; S.metaSG = T.metaMap([[5000, 0.15, 55, A], [5000, 0.7, 55, X], [5000, 0.6, 55, Y]]);
  S.defCands = T.defenceCandidates(S); T.plan(S);
  assert.deepStrictEqual([X, Y].map(k => { const q = S.defPlan.find(z => T.ldKey(z.squad) === T.ldKey(k)); return q.useDc && q.dc.dc.id; }).sort(), ['dL', 'dX']);
});
test('Insight season: last season of the format until the running one has a week of battles', () => {
  const T = load(), me = { ally: SEAN, league: 'Kyber', division: 2 }, sn = (f, d) => { const t = Date.parse(d); return T.insightInit(f, me, '1', t).sn; };
  assert.strictEqual(sn('3v3', '2026-12-31T06:00:00Z'), 85); assert.strictEqual(sn('3v3', '2027-01-07T06:00:00Z'), 87); assert.strictEqual(sn('5v5', '2026-12-31T06:00:00Z'), 86);
});

test('GAC calendar: matches the real start of every event in seasons 84 to 87, by daylight saving, without asking swgoh.gg', () => {
  const T = load();
  // event starts from swgoh.gg's GAC history (the number in each round's link)
  const real = { 84: ['5v5', 1791406800, 1792011600, 1792616400], 85: ['3v3', 1793829600, 1794434400, 1795039200], 86: ['5v5', 1796248800, 1796853600, 1797458400] };
  Object.entries(real).forEach(([sn, [fmt, ...st]]) => st.forEach(t => {
    const now = t * 1000 + 36e5, c = T.gacCalendar(now), ev = c.activeSeason.events.find(e => e.id === c.activeEventId);
    assert.ok(c.activeSeason.id.endsWith('SEASON_' + sn)); assert.strictEqual(Date.parse(ev.startTime), t * 1000);
    assert.strictEqual(T.liveFormat(c, now), fmt);
  }));
  const off = Date.parse('2026-12-29T00:00:00Z'), on = Date.parse('2026-12-30T22:30:00Z');
  assert.strictEqual(T.liveFormat(T.gacCalendar(off), off), null, 'week off: no event running');
  assert.strictEqual(T.liveFormat(T.gacCalendar(on), on), '3v3', 'season 87');
  assert.strictEqual(T.nextSeasonOf(T.gacCalendar(on), { rn: 3, season: 85 }, '3v3', on), 87);
});

// ---------- squads with no 3v3 record (3.20.0) ----------
function untestedState(T, { placed = 0.17 } = {}) {
  const S = mkS(T, { mine: [unit('EMBO', { relic: 8 }), unit('B1M', { omis: 1 }), unit('FENNEC', { relic: 8 }), unit('CAD', { relic: 8 }), unit('AURRA', { relic: 3 }), unit('OLD'), unit('OLD2'), unit('OLD3')], theirs: [unit('X')] });
  S.me.dcs = [{ id: 'e', s: 1, lv: 15, f: true, ab: [{ i: 3, type: 4, id: 'FENNEC', name: 'FENNEC' }, { i: 12, type: 4, id: 'B1M', name: 'B1M' }, { i: 15, type: 4, id: 'EMBO', name: 'EMBO' }] }];
  setDefence(S, [['OLD', 'OLD2', 'OLD3']]);
  S.HU = { league: 'KYBER', season: 85, meta: T.metaMap([[5000, placed, 55, ['OLD', 'OLD2', 'OLD3']]]), ctr: {}, mine: {} };
  S.HU5 = { league: 'KYBER', season: 86, meta: T.metaMap([[9000, 0.28, 60, ['EMBO', 'AURRA', 'B1M', 'CAD', 'FENNEC']], [1500, 0.27, 60, ['EMBO', 'B1M', 'CAD', 'FENNEC', 'ZAM']], [9000, 0.5, 60, ['OLD', 'OLD2', 'OLD3', 'CAD', 'FENNEC']]]) };
  return S;
}
test('untested squads: a new leader with 5v5 battles only is estimated, with the partners its datacron names', () => {
  const T = load(), S = untestedState(T), l = plain(T.untestedSquads(S));
  assert.strictEqual(l.length, 1, 'a leader with a 3v3 record is never estimated');
  assert.deepStrictEqual(l[0].squad, ['EMBO', 'B1M', 'FENNEC']);
  assert.deepStrictEqual(l[0].others, ['CAD'], 'Aurra is under Relic 5');
  assert.ok(l[0].est > 0.2 && l[0].est < 0.26, 'about 23%, not the 28% it holds in 5v5');
  assert.ok(l[0].lo < 0.13 && l[0].hi > 0.32, 'the range is wide and shown');
});
test('untested squads: never in the candidates, so never in scores or swaps', () => {
  const T = load(), S = untestedState(T);
  assert.ok(!T.defenceCandidates(S).some(c => c.squad[0] === 'EMBO'));
});
test('untested squads: nothing in 5v5, without the 3v3 copy, or once the leader is on your defence', () => {
  const T = load(); let S = untestedState(T);
  S.oppHist.fmt = '5v5'; assert.strictEqual(T.untestedSquads(S).length, 0);
  S = untestedState(T); S.HU = null; assert.strictEqual(T.untestedSquads(S).length, 0);
  S = untestedState(T); S.locked.add('EMBO'); assert.strictEqual(T.untestedSquads(S).length, 0);
});
test('untested squads: on screen only when it matches the weakest placed squad, always in the export', () => {
  const T = load(), show = p => { const S = untestedState(T, { placed: p }); return T.untestedH({ mine: [{ meta: { h: p } }] }); };
  assert.match(show(0.17), /Worth a test/); assert.strictEqual(show(0.4), '');
  T.setExporting(true); assert.match(show(0.4), /Not part of the swaps or scores/);
});
test('predictions are saved with the relic and speed gap; old three-part entries still count', () => {
  const T = load(), S = untestedState(T);
  S.me.units.OLD.spd = 300; S.opp.units.X.spd = 340;
  assert.strictEqual(T.spdDiff(['OLD'], ['X']), -40);
  assert.strictEqual(T.spdDiff(['OLD'], ['NOBODY']), null);
  T.store.outLog = { a: { fmt: '3v3', res: { theirSet: ['X'], def: {}, att: { 'X|OLD': { first: true, n: 1 } } }, att: [['X', 'OLD', 0.8]] }, b: { fmt: '3v3', res: { theirSet: ['X'], def: {}, att: { 'X|OLD': { first: false, n: 1 } } }, att: [['X', 'OLD', 0.6, 1.5, -40]] } };
  assert.strictEqual(T.trackRecord().attackFirstTries.n, 2);
});
test('logPredictions saves the relic and speed gap itself', () => {
  const T = load(), S = untestedState(T);
  S.me.units.OLD.spd = 300; S.opp.units.X.spd = 340;
  S.plan = [{ d: { lead: 'X', squad: ['X'] }, pick: { lead: 'OLD', squad: ['OLD'], delta: 1.5 }, est: 0.8 }];
  T.logPredictions();
  assert.deepStrictEqual(plain(Object.values(T.saved().outLog)[0].att), [['X', 'OLD', 0.8, 1.5, -40]]);
});
// a page as nested boxes, innermost first: each box lists the links added at that level
const pageOf = levels => {
  const a = h => ({ getAttribute: () => h });
  let links = [], first = null, prev = null;
  levels.forEach(l => {
    links = [...links, ...l]; const mine = links;
    const el = { parentElement: null, querySelectorAll: () => mine.filter(h => h.startsWith('/p/')).map(a) };
    if (prev) prev.parentElement = el; else first = el;
    prev = el;
  });
  return { querySelectorAll: () => (links.some(h => h.includes('/accounts/logout')) ? [{ parentElement: first }] : []) };
};
const OUT = '/accounts/logout/?next=%2F';
test('guild check: reads the signed-in account, never the player whose page is open', () => {
  const T = load();
  assert.strictEqual(T.signedAlly(pageOf([[OUT], [], ['/p/111111111/characters/', '/p/111111111/'], [], ['/p/222222222/']])), '111111111');
  assert.strictEqual(T.signedAlly(pageOf([['/p/222222222/']])), null, 'not signed in');
  assert.strictEqual(T.signedAlly(pageOf([[OUT], [], [], [], [], [], [], [], ['/p/222222222/']])), '', 'signed in, no ally code linked');
});
test('guild check: by guild id, not name; Sean always allowed; no guild is refused', async () => {
  const get = d => { const T = load({ fetch: async () => ({ ok: true, status: 200, json: async () => ({ units: [], data: d }) }) }); return T.loadRoster('111111111').then(p => T.inGuild(p)); };
  assert.strictEqual(await get({ guild_id: 'M09pPLnpTVCIOoYqwV6rNQ', guild_name: 'Renamed' }), true);
  assert.strictEqual(await get({ guild_id: 'other', guild_name: 'ANZGC' }), false);
  assert.strictEqual(await get({}), false);
  const T = load(); assert.strictEqual(T.inGuild({ ally: '456752632', guildId: '' }), true); assert.strictEqual(T.inGuild(null), false);
  assert.match(T.GUILDMSG.no({ name: '<b>x', guild: '' }), /&lt;b/);
});

// ---- pages that don't answer, don't exist or can't be read (3.21.1, Codex review Jan 2027)
const never = () => new Promise(() => {});
test('a request that never answers is dropped, tried once more, and reported', async () => {
  let n = 0;
  const T = load({ fetch: () => { n++; return never(); } }); T.setReqMs(5);
  assert.strictEqual(await T.get('/x'), null);
  assert.strictEqual(n, 2); assert.strictEqual(T.fails.n, 1); assert.match(T.loadNote(), /didn't load \(error no answer\)/);
});
test('a body that never finishes is dropped too', async () => {
  const T = load({ fetch: async () => ({ ok: true, status: 200, text: never }) }); T.setReqMs(5); T.fails.waited = 45000;
  assert.strictEqual(await T.get('/x'), null); assert.strictEqual(T.fails.codes['no answer'], 1);
});
test('after 6 requests in a row with no answer, the scout stops asking; any answer resets the count', async () => {
  let n = 0, ok = false;
  const T = load({ fetch: () => { n++; return ok ? Promise.resolve({ ok: true, status: 200, text: async () => 'hi' }) : never(); } });
  T.setReqMs(2); T.fails.waited = 45000;
  for (let i = 0; i < 5; i++) await T.get('/x');
  ok = true; assert.strictEqual(await T.get('/x'), 'hi'); assert.strictEqual(T.fails.slow, 0);
  ok = false; n = 0; for (let i = 0; i < 20; i++) await T.get('/x');
  assert.strictEqual(n, 6); assert.strictEqual(T.fails.n, 25);
});
test('Insight: no answer stops it for this scout, with no retry', async () => {
  let n = 0;
  const T = load({ now: NOW, fetch: () => { n++; return never(); } }); mkS(T); T.setReqMs(5);
  const I = T.insightInit('3v3', { ally: SEAN, league: 'Kyber', division: 2 }, '1', NOW); I.gap = 0;
  for (const x of ['A', 'D']) assert.strictEqual(await T.insightSquad(I, [x, 'B', 'C']), null);
  assert.strictEqual(n, 1); assert.strictEqual(I.slow, true);
});
test('not found counts as a page that did not load only where the page should exist', async () => {
  const T = load({ fetch: async () => ({ ok: false, status: 404, headers: { get: () => null } }) });
  await T.get('/api/player/1/', 'json'); assert.strictEqual(T.fails.n, 0);
  assert.deepStrictEqual(plain(await T.globalFor('REY', '3v3')), []);
  assert.strictEqual(T.fails.n, 1); assert.match(T.loadNote(), /error 404/);
});
// a stand-in page: just the text of <main>, plus whatever each selector should find
const page = (text, find = {}) => class { parseFromString() { return { title: "Opp's GAC History", querySelector: q => (q === 'main' ? (text == null ? null : { textContent: text }) : (find[q] || [])[0] || null), querySelectorAll: q => find[q] || [] }; } };
const okText = async () => ({ ok: true, status: 200, text: async () => '<html>' });
test('counters page: an empty list is kept, an unreadable page is reported and not kept', async () => {
  let T = load({ fetch: okText, DOMParser: page('Season: 86 - 5v5 No results found. Add unit') });
  await T.globalFor('BIBFORTUNA', '5v5');
  assert.strictEqual(T.fails.odd, 0); assert.ok(T.gstore.leads['BIBFORTUNA|5v5']);
  T = load({ fetch: okText, DOMParser: page('Season: 86 - 5v5 something new') });
  await T.globalFor('REY', '5v5');
  assert.strictEqual(T.fails.odd, 1); assert.ok(!T.gstore.leads['REY|5v5']); assert.match(T.loadNote(), /couldn't be read/);
});
test('round page: battles with no heading are left out, never counted as attacks', async () => {
  const T = load({ fetch: okText, DOMParser: page('Round 1', { '.gac-counters-battle-summary': [{}] }) });
  assert.strictEqual(await T.parseRound({ h: '/r/' }, 'Opp'), null); assert.strictEqual(T.fails.odd, 1);
});
test('history page: seasons listed but no rounds found means a changed page; nothing listed is an empty history', async () => {
  let T = load({ fetch: okText, DOMParser: page('Season 86 (5v5)') });
  assert.strictEqual((await T.loadHistory('2', '5v5')).odd, true);
  T = load({ fetch: okText, DOMParser: page('Nothing here yet') });
  assert.strictEqual((await T.loadHistory('2', '5v5')).odd, false); assert.strictEqual(T.fails.odd, 0);
});
test('a page that loads without its main part is reported, whichever page it is', async () => {
  for (const read of [T => T.parseRound({ h: '/r/' }, 'Opp'), T => T.globalFor('REY', '5v5'), T => T.loadMetaSG('5v5'), T => T.loadSets(), T => T.loadHistory('2', '5v5')]) {
    const T = load({ fetch: okText, DOMParser: page(null) });
    await read(T); assert.strictEqual(T.fails.odd, 1, String(read));
  }
  const T = load({ fetch: okText, DOMParser: page('Datacrons') });
  await T.loadSets(); assert.strictEqual(T.fails.odd, 1, 'a datacron page with no sets on it');
});
test('a blank page is reported, not skipped silently (CodeRabbit, PR 90)', async () => {
  const T = load({ fetch: async () => ({ ok: true, status: 200, text: async () => '' }), DOMParser: page('x') });
  await T.parseRound({ h: '/r/' }, 'Opp'); assert.strictEqual(T.fails.odd, 1); assert.strictEqual(T.fails.n, 0);
});

// ---- exact-squad counters pages (3.22.0)
const full = (L, n = 50) => Array.from({ length: n }, (_, i) => [100, 0.5, 50, ['A' + i, 'B', 'C'], [L, 'P', 'Q']]);
test('exact squads to look up: only where the leader page is full, ticked teams first, then most likely, capped', () => {
  const T = load(), S = mkS(T), d = (lead, o = {}) => ({ lead, squad: [lead, 'X', 'Y'], ships: false, likely: 0.5, ...o });
  S.defs = [d('LOW', { likely: 0.2 }), d('HIGH', { likely: 0.9 }), d('SHORTPAGE', { likely: 0.95 }), d('SHIPS', { ships: true }), d('OLD', { likely: 0.01 }), d('TWO', { squad: ['TWO', 'X'] }), d('TICKED', { likely: 0.01 })];
  S.defs.forEach(x => (S.G[x.lead] = full(x.lead, x.lead === 'SHORTPAGE' ? 12 : 50)));
  S.defs.push(d('ALLSHOWN', { likely: 0.99 })); S.G.ALLSHOWN = full('ALLSHOWN').map(r => [r[0], r[1], r[2], r[3], ['ALLSHOWN', 'X', 'Y']]);
  S.defs.push(d('MIXED', { likely: 0.3 })); S.G.MIXED = full('MIXED').map((r, i) => [r[0], r[1], r[2], r[3], i < 45 ? ['MIXED', 'X', 'Y'] : r[4]]);
  T.setSeen(['TICKED']);
  assert.deepStrictEqual(plain(T.exactJobs()).map(q => q[0]), ['TICKED', 'HIGH', 'MIXED', 'LOW']);
  S.defs = Array.from({ length: 40 }, (_, i) => d('D' + i));
  assert.strictEqual(T.exactJobs().length, T.EXACT_MAX); assert.strictEqual(T.EXACT_MAX, 20);
});
test('exact-squad page: asks for the other members, keeps the answer, and reads nothing twice', async () => {
  const urls = [];
  const T = load({ fetch: async u => { urls.push(u); return okText(); }, DOMParser: page('Season: 86 - 5v5 No results found.') }); mkS(T);
  await T.exactFor(['L', 'A', 'B', 'C', 'D'], '5v5'); await T.exactFor(['L', 'D', 'C', 'B', 'A'], '5v5');
  assert.deepStrictEqual(urls, ['/gac/counters/L/?sort=seen&d_member=A,B,C,D']);
});
test('a counter cut off the leader page is found on the exact squad page (GL Rey / Ben Solo / Rey, 3v3 season 85)', () => {
  const T = load(), S = mkS(T, { mine: ['HERO', 'H2', 'H3'].map(x => unit(x)), theirs: ['REY', 'BEN', 'R2'].map(x => unit(x)) }), sq = ['REY', 'BEN', 'R2'];
  S.G.REY = full('REY');
  assert.ok(!T.counters(S, 'REY', sq).some(c => c.lead === 'HERO'));
  S.GX = { [T.ldKey(sq)]: [[60, 0.9, 55, ['HERO', 'H2', 'H3'], sq], [500, 0.1, 55, ['OTHER', 'H2', 'H3'], ['REY', 'BEN', 'ELSE']]] };
  const c = T.counters(S, 'REY', sq), hero = c.find(x => x.lead === 'HERO');
  assert.strictEqual(hero.gN, 60); assert.strictEqual(hero.own, true); assert.strictEqual(hero.exact, true); assert.strictEqual(hero.src, 'gg');
  assert.ok(!c.some(x => x.lead === 'OTHER'), 'rows for another squad are ignored');
});
test('with Insight: its figures stay, and only counters it has no battles for come from swgoh.gg, labelled as such, with 20+ battles', () => {
  const T = load(), S = mkS(T, { mine: ['INS', 'GG', 'THIN', 'M1', 'M2'].map(x => unit(x)), theirs: ['D', 'E', 'F'].map(x => unit(x)) }), sq = ['D', 'E', 'F'], m = x => [x, 'M1', 'M2'];
  S.INS = { league: 'KYBER', dn: 2, cand: {}, ctr: { [T.ldKey(sq)]: { scope: 'div', n: 100, h: 0.2, dBand: null, b: { any: [[100, 0.8, 50, m('INS')]] } } } };
  S.GX = { [T.ldKey(sq)]: [[900, 0.1, 50, m('INS'), sq], [40, 0.95, 50, m('GG'), sq], [5, 1, 50, m('THIN'), sq]] };
  const c = T.counters(S, 'D', sq), by = l => c.find(x => x.lead === l);
  assert.strictEqual(by('INS').src, 'ins'); assert.strictEqual(by('INS').gN, 100);
  assert.strictEqual(by('GG').src, 'gg'); assert.strictEqual(by('GG').gN, 40); assert.strictEqual(by('GG').gSquad, true);
  assert.ok(!by('THIN'));
});
