/* GAC Scout+  (FireFight / ANZGC)
   GAC Scout+ for ANZGC.
   Runs on swgoh.gg from a bookmark. Reads public swgoh.gg pages in your own browser; sends nothing anywhere else.

   What's new compared with Scout+ V2:
   - Your ally code is asked once and remembered (no hard-coded code), and can be changed in the header.
   - Counter odds blend the two players' own battles with swgoh.gg's GAC counters page (thousands of battles),
     matched to their exact defence squad where swgoh.gg has enough battles for it.
   - Suggested defence uses swgoh.gg hold data too, and stops tiny samples outranking solid ones.
   - "Keep GLs for attack" switch for the suggested defence (on by default).
   - Zones named (North, South, Trap, Fleet) instead of swgoh.gg's numbers.
   - Round by round report: result, score, first attack time and delay, their holds and their drops (export only since v3.7.2).
*/
(async () => {
  const VERSION = '3.22.0';
  // tests (tools/gac-scout/test) load this file in Node with globalThis.__gacScoutTest set: no overlay, internals exposed
  const TEST = typeof globalThis.__gacScoutTest === 'object' && globalThis.__gacScoutTest ? globalThis.__gacScoutTest : null;
  if (!/(^|\.)swgoh\.gg$/.test(location.hostname)) {
    alert('GAC Scout+ runs on swgoh.gg. Open https://swgoh.gg in this tab, then click the bookmark again.');
    return;
  }

  const HOWURL = 'https://seanvintin-wwws.github.io/tb_empire/gac-scout.html#how';
  const SKEY = 'gacScoutPlus:settings', RKEY = 'gacScoutPlus:rounds', GKEY = 'gacScoutPlus:global', REPKEY = 'gacScoutPlus:report';
  const DAY = 864e5, G_TTL = 3 * DAY;

  // ---------- small helpers ----------
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const inc = (o, k, v = 1) => (o[k] = (o[k] || 0) + v);
  const top = (o, n = 5) => Object.entries(o).sort((a, b) => b[1] - a[1]).slice(0, n);
  const pct = x => (x == null || isNaN(x) ? '–' : Math.round(100 * x) + '%');
  const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const mean = a => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : 0);
  const fmtAlly = a => String(a).replace(/(\d{3})(\d{3})(\d{3})/, '$1-$2-$3');
  const kNum = n => (n >= 1000 ? (n / 1000).toFixed(n >= 1e4 ? 0 : 1) + 'K' : String(Math.round(n)));
  const sqKey = s => [...s].sort().join(',');
  // the same units with a different leader are a different defence (e.g. General Syndulla / Ezra / GL Ahsoka holds better
  // than GL Ahsoka / Ezra / Syndulla), so meta hold % is matched on leader + members
  const ldKey = s => s[0] + '>' + [...s.slice(1)].sort().join(',');

  // every page that fails to load is counted, so the report can say when it is working from partial data
  // Retries share a 45-second waiting budget per scout, so a blocked or overloaded swgoh.gg fails quickly instead of hanging.
  // A request with no answer after 30 seconds is dropped and tried once more; after 6 of those in a row the rest of the scout
  // stops asking (3.21.1). odd = pages that loaded but couldn't be read, which means swgoh.gg changed its layout.
  const fails = { n: 0, codes: {}, waited: 0, slow: 0, odd: 0 };
  const BUDGET = 45000, SLOW_MAX = 6;
  let REQ_MS = 30000;
  async function timed(fn) {
    const ctl = typeof AbortController === 'function' ? new AbortController() : null;
    let t;
    try {
      return await Promise.race([fn(ctl ? { signal: ctl.signal } : {}), new Promise((_, no) => {
        t = setTimeout(() => { no(Object.assign(new Error('no answer'), { slow: true })); if (ctl) ctl.abort(); }, REQ_MS);
      })]);
    } finally { clearTimeout(t); }
  }
  // must: the page should exist, so "not found" counts as a page that didn't load
  async function get(url, type = 'text', tries = 4, must = false) {
    let code = 'no connection', slow = 0;
    for (let i = 0; i < tries; i++) {
      if (!alive()) return null; // a newer copy has taken over
      if (fails.waited >= BUDGET && i) break;
      if (fails.slow >= SLOW_MAX) { code = 'no answer'; break; }
      let wait = 1200 * (i + 1);
      try {
        const { r, body } = await timed(async o => {
          const r = await fetch(url, { credentials: 'include', ...o });
          return { r, body: r.ok ? await (type === 'json' ? r.json() : r.text()) : null };
        });
        fails.slow = 0;
        if (r.ok) return body;
        code = r.status;
        if (r.status === 404) { if (must) break; return null; }
        if (r.status === 403 && i) break; // blocked (usually swgoh.gg's bot check): one retry is enough
        if (r.status === 429 || r.status === 503) { // "slow down": wait as long as asked, up to 15 seconds
          const ra = parseFloat(r.headers.get('retry-after'));
          wait = Math.min(ra > 0 ? ra * 1000 : 3000 * (i + 1), 15000);
        }
      } catch (e) {
        code = e && e.slow ? 'no answer' : 'no connection';
        if (e && e.slow) { fails.slow++; if (++slow > 1) break; }
      }
      if (i < tries - 1 && fails.waited < BUDGET) { fails.waited += wait; await sleep(wait); }
    }
    fails.n++; inc(fails.codes, code);
    return null;
  }
  const getDoc = async (url, must) => {
    const t = await get(url, 'text', 4, must), doc = t ? new DOMParser().parseFromString(t, 'text/html') : null;
    if (must && (t === '' || (doc && !doc.querySelector('main')))) { fails.odd++; return null; } // loaded, but blank or not a page we know
    return doc;
  };
  async function pool(items, n, fn) {
    const out = new Array(items.length); let i = 0;
    await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
      while (i < items.length) { const k = i++; try { out[k] = await fn(items[k], k); } catch (e) { console.warn('[GAC Scout+]', e); out[k] = null; } }
    }));
    return out;
  }

  // ---------- one scout at a time ----------
  // Clicking the bookmark again starts a fresh copy. The older copy may still be reading pages, and its settings are out
  // of date by then, so only the newest copy may read more pages or save anything (3.12.0).
  const ME = {};
  if (!TEST) window.__gacScoutRun = ME;
  const alive = () => (TEST ? !TEST.replaced : window.__gacScoutRun === ME);

  // ---------- storage ----------
  // small page-view choices (which optional views are open), kept apart from the settings; failures are ignored
  const UKEY = 'gacScoutPlus:ui';
  const uiGet = k => { try { return !!(JSON.parse(localStorage.getItem(UKEY) || '{}') || {})[k]; } catch (e) { return false; } };
  const uiSet = (k, v) => { try { const o = JSON.parse(localStorage.getItem(UKEY) || '{}') || {}; o[k] = !!v; localStorage.setItem(UKEY, JSON.stringify(o)); } catch (e) {} };
  // Settings (your ally code, your defence) are kept apart from the page caches, so a full cache can never stop them saving.
  const load = k => { try { return JSON.parse(localStorage.getItem(k) || '{}') || {}; } catch (e) { return {}; } };
  const store = load(SKEY);
  const cache = load(RKEY); cache.rounds = cache.rounds || {};
  const gstore = load(GKEY); gstore.leads = gstore.leads || {};
  try { // carry settings over from v2.1 (and your defence from Scout+ V2), then drop the v2.1 cache
    const old = localStorage.getItem('gacScoutPlus:v2');
    if (old) {
      const o = JSON.parse(old);
      ['myAlly', 'lastOpp', 'myDefence', 'rank', 'keepGL', 'showShips'].forEach(k => { if (store[k] == null && o[k] != null) store[k] = o[k]; });
      localStorage.removeItem('gacScoutPlus:v2');
    }
    if (!store.myDefence && !store.myDefenceByFmt) { const v1 = load('gacScoutPlus:v1'); if (v1.myDefence && Array.isArray(v1.myDefence.ids)) store.myDefence = v1.myDefence; }
  } catch (e) {}
  // Your defence is saved per format (v3.9.0): a 3v3 list must never block units in a 5v5 scout or the other way round.
  // An older single list is split by squad size: squads of 3 go to 3v3, squads of 5 to 5v5, part squads go with
  // whichever size the list mostly has.
  function splitDefByFmt(md) {
    const sq = Array.isArray(md && md.squads) ? md.squads.filter(q => Array.isArray(q) && q.length) : [];
    const n3 = sq.filter(q => q.length === 3).length, n5 = sq.filter(q => q.length === 5).length;
    const main = md && /^[35]v[35]$/.test(md.fmt) ? md.fmt : n5 > n3 ? '5v5' : '3v3';
    const out = {};
    sq.forEach(q => { const f = q.length === 3 ? '3v3' : q.length === 5 ? '5v5' : main; (out[f] = out[f] || []).push([...q]); });
    if (!sq.length && md && Array.isArray(md.ids) && md.ids.length) out[main] = null; // ids only (very old): kept as is
    return { out, main };
  }
  if (store.myDefence) {
    const md = store.myDefence, by = (store.myDefenceByFmt = store.myDefenceByFmt || {}), { out, main } = splitDefByFmt(md);
    Object.keys(out).forEach(f => { if (by[f]) return; by[f] = out[f] ? { ids: [...new Set(out[f].flat())], squads: out[f], saved: md.saved } : { ids: md.ids, saved: md.saved }; });
    delete store.myDefence;
    try { localStorage.setItem(SKEY, JSON.stringify(store)); } catch (e) {}
  }
  const myDefStore = fmt => (store.myDefenceByFmt || {})[fmt || (S && S.oppHist && S.oppHist.fmt) || '3v3'] || null;
  // A defence list left in localStorage 'gacScoutPlus:import' by a helper that read HotUtils' GAC overview (bookmarks can't
  // run there): { me, fmt, opp (your and their ally codes), complete, squads: [{ units: [names or ids, leader first], zone }] }.
  // Used only by a scout of that opponent in that format from that account; until then it waits. Saved as your defence for
  // the format, and removed once that save has worked. If anything in it isn't recognised, the whole list is refused and
  // your saved defence stays as it was. Only a list marked complete (every squad placed) counts as "matches the game".
  const IKEY = 'gacScoutPlus:import';
  function takeImport(me, opp, fmt) {
    let j; try { j = JSON.parse(localStorage.getItem(IKEY) || 'null'); } catch (e) { j = null; }
    if (!j || !alive() || j.fmt !== fmt || digits(j.me) !== me.ally || digits(j.opp) !== opp) return null;
    const drop = () => { try { localStorage.removeItem(IKEY); } catch (e) {} };
    const n = x => String(x).toLowerCase().replace(/[^a-z0-9]/g, ''), by = {};
    Object.keys(NAME || {}).forEach(id => { by[n(id)] = by[n(id)] || id; }); Object.keys(NAME || {}).forEach(id => { by[n(NAME[id])] = id; });
    const size = fmt === '5v5' ? 5 : 3, bad = [], used = new Set(), squads = [], zones = {};
    const Z = { north: 'North', fronttop: 'North', south: 'South', frontbottom: 'South', frontbot: 'South', trap: 'Trap', back: 'Trap' };
    (Array.isArray(j.squads) ? j.squads : []).forEach(q => {
      const ids = (q && Array.isArray(q.units) ? q.units : []).map(u => { const id = by[n(u)]; if (!id || SHIP[id] || !me.units[id]) bad.push(String(u)); return id; });
      if (ids.length !== size) bad.push(`a squad of ${ids.length}`);
      ids.forEach(id => { if (id && used.has(id)) bad.push(`${nm(id)} twice`); used.add(id); });
      squads.push(ids); if (Z[n(q && q.zone)]) zones[ldKey(ids.map(String))] = Z[n(q.zone)];
    });
    if (!squads.length || bad.length) { drop(); return { error: `The imported defence wasn't used (${bad.slice(0, 3).map(esc).join(', ') || 'no squads in it'}). Your saved defence is unchanged.` }; }
    // the tick goes with the list: set for a complete one, taken off otherwise (it may be from an earlier list)
    if (j.complete === true) store.defConfirm = { opp, fmt, ev: EVSTART || 0, t: Date.now() }; else delete store.defConfirm;
    (store.myDefenceByFmt = store.myDefenceByFmt || {})[fmt] = { ids: squads.flat(), squads, saved: new Date().toISOString() };
    store.defZones = { ...(store.defZones || {}), ...zones };
    if (save()) drop();
    return { n: squads.length, complete: j.complete === true };
  }
  // zones were called Front top / Front bottom / Back before v3.7.1: rename any saved ones
  if (store.defZones) { const RN = { 'Front top': 'North', 'Front bottom': 'South', Back: 'Trap' }; Object.keys(store.defZones).forEach(k => { if (RN[store.defZones[k]]) store.defZones[k] = RN[store.defZones[k]]; }); }
  const save = () => {
    if (!alive()) return false;
    const put = () => localStorage.setItem(SKEY, JSON.stringify(store));
    try { put(); } catch (e) {
      try { localStorage.removeItem(RKEY); localStorage.removeItem(GKEY); put(); } catch (e2) { console.warn('[GAC Scout+] could not save settings', e2); return false; }
    }
    return true;
  };
  // caches keep the most recently used entries, and shrink further if the browser's storage for swgoh.gg is full
  const putCache = (key, obj, field, max) => {
    if (!alive()) return;
    const at = e => e.used || e.t; // last read (Insight entries) or written
    let ks = Object.keys(obj[field]).sort((a, b) => at(obj[field][b]) - at(obj[field][a]));
    for (let keep = Math.min(max, ks.length); ; keep = Math.floor(keep / 2)) {
      ks.slice(keep).forEach(k => delete obj[field][k]);
      ks = ks.slice(0, keep);
      try { if (keep) localStorage.setItem(key, JSON.stringify(obj)); else localStorage.removeItem(key); return; } catch (e) { if (!keep) return; }
    }
  };
  const csave = () => putCache(RKEY, cache, 'rounds', 300);
  const gsave = () => putCache(GKEY, gstore, 'leads', 300);
  let MY = store.myAlly || localStorage.getItem('gacScoutAlly') || localStorage.getItem('swgoh_gac_scout_ally') || '';

  // ---------- overlay ----------
  let host = null, root = null;
  if (!TEST) {
  const old = document.getElementById('gac-scout-plus'); if (old) old.remove();
  host = document.createElement('div');
  host.id = 'gac-scout-plus';
  host.style.cssText = 'position:fixed;inset:0;z-index:2147483647;';
  document.body.appendChild(host);
  root = host.attachShadow({ mode: 'open' });
  root.innerHTML = `<style>:host{all:initial}*{box-sizing:border-box}
  .wrap{position:absolute;inset:0;overflow:auto;background:#0b0f1a;color:#dde3f0;font:14px/1.45 system-ui,-apple-system,Segoe UI,sans-serif}
  header{position:sticky;top:0;z-index:2;display:flex;flex-wrap:wrap;gap:10px 18px;align-items:center;padding:12px 20px;background:#111829;border-bottom:1px solid #263050}
  .brand{font-weight:800;font-size:20px;color:#8cc8ff}.brand span{color:#ffd166}.ver{color:#5d6a88;font-size:11px;margin-left:4px;font-weight:400}
  form{display:flex;flex-wrap:wrap;gap:8px 14px;align-items:center}label{color:#9aa6c0;font-size:13px}
  input,select{background:#0b0f1a;color:#fff;border:1px solid #33406a;border-radius:8px;padding:8px 10px;font:inherit;width:140px;margin-left:6px}select{width:auto}
  #q{width:100%;max-width:320px;margin:0 0 10px}
  button{font:inherit;cursor:pointer}#go{background:#1f6feb;color:#fff;border:0;border-radius:8px;padding:8px 18px;font-weight:700}#go:disabled{opacity:.5}
  .x{margin-left:auto;background:none;border:0;color:#9aa6c0;font-size:20px}
  .status{padding:0 20px}.status span{display:block;margin-top:12px;color:#ffd166}.status .err{color:#ff7b72}
  nav{display:flex;gap:4px;flex-wrap:wrap;padding:12px 20px 0}nav button{background:#141b2e;color:#9aa6c0;border:1px solid #263050;border-radius:8px 8px 0 0;padding:8px 14px}
  nav button.on{background:#1b2440;color:#fff;border-bottom-color:#1b2440}nav .more{background:none;border-color:transparent}#exp{background:#238636;border-color:#238636;color:#fff;font-weight:700}
  main{padding:16px 20px 60px;max-width:none}h2{color:#8cc8ff;font-size:17px;margin:24px 0 8px}h3{color:#cfe3ff;font-size:14px;margin:14px 0 6px}
  .vs{display:flex;align-items:center;gap:16px}.vs b{display:block;font-size:18px}.vs small{color:#9aa6c0}.vs .v{color:#ffd166;font-weight:800}
  .sub{color:#8f9ab5;font-size:12px;margin:4px 0}.sub a,a.lnk{color:#8cc8ff}.warn{color:#ffb86b}.hu{color:#8cc8ff}label.confirm{display:block;margin:6px 0 10px;font-size:13px;cursor:pointer}label.confirm input{width:auto;padding:0;margin:0 6px 0 0;vertical-align:-2px;accent-color:#1f6feb}
  table{border-collapse:collapse;width:100%;color:inherit;font:inherit}th,td{text-align:left;vertical-align:top;padding:8px;border-bottom:1px solid #1e2742}th{color:#8cc8ff;font-weight:600;font-size:12px;text-transform:uppercase;letter-spacing:.04em}
  .sq{display:flex;flex-wrap:wrap;gap:4px}.u{display:inline-flex;align-items:center;gap:4px;background:#141b2e;border:1px solid #263050;border-radius:14px;padding:2px 8px 2px 2px;font-size:12px;max-width:230px}
  .u img{width:22px;height:22px;border-radius:50%}.u>span{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.u i{font-style:normal;font-weight:700;font-size:11px}
  .u.miss{opacity:.55;border-style:dashed}i.me,.me{color:#7ee787}i.opp,.opp{color:#ff9e9e}
  .bar{position:relative;display:inline-block;width:120px;height:20px;background:#1e2742;border-radius:10px;overflow:hidden;vertical-align:middle}
  .bar>span{position:absolute;inset:0 auto 0 0}.bar.g>span{background:#238636}.bar.y>span{background:#9e6a03}.bar.r>span{background:#b62324}
  .bar b{position:relative;display:block;text-align:center;font-size:12px;line-height:20px}
  .conf{display:inline-block;margin-left:6px;font-size:11px;border-radius:6px;padding:1px 6px}.conf.high{background:#123d1f;color:#7ee787}.conf.med{background:#3d2e05;color:#ffd166}.conf.low{background:#3a1416;color:#ff9e9e}
  .card{background:#111829;border:1px solid #263050;border-radius:12px;padding:12px;margin:12px 0}.dh{display:flex;flex-wrap:wrap;gap:12px;justify-content:space-between;align-items:center;margin-bottom:6px}
  .stats{display:flex;gap:16px;flex-wrap:wrap}.stats b{display:block;font-size:16px}.stats small{color:#8f9ab5;font-size:11px}
  tr.dim{opacity:.6}.filters{display:flex;gap:6px;align-items:center;flex-wrap:wrap;color:#9aa6c0;margin:6px 0}
  .chip{background:#141b2e;color:#dde3f0;border:1px solid #33406a;border-radius:14px;padding:4px 12px}.chip.on{background:#1f6feb;border-color:#1f6feb;color:#fff}
  .cmp td.me,.cmp td.opp{font-weight:700}.pos{color:#7ee787}.neg{color:#ff9e9e}.cmp{max-width:720px}.cmp tr.dcgap td{height:14px;border:0;padding:0}.cmp tr.dcsec td{cursor:pointer;user-select:none;color:#8cc8ff;font-weight:700;font-size:13px;text-transform:uppercase;letter-spacing:.06em;padding:10px 8px 6px;border-top:1px solid #1f6feb}.cmp tr.dcsec .arr{font-size:12px;margin-left:4px}.cmp tr.dcsub td:first-child{padding-left:22px}.cmp .dcind{color:#9aa6c0}.cmp tr.dcx.hide,p.dcx.hide{display:none}
  .gl{display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:6px}.gl div{display:flex;gap:8px;background:#111829;border:1px solid #263050;border-radius:8px;padding:6px 10px}.gl div>span{white-space:nowrap}
  .gl div span{margin-left:auto;font-weight:700}.gl div span+span{margin-left:8px}
  .hrs{display:flex;gap:2px;align-items:flex-end;height:90px;max-width:720px;margin:8px 0 16px}.hrs div{flex:1;height:100%;display:flex;flex-direction:column;justify-content:flex-end;align-items:center}
  .hrs span{display:block;width:100%;background:#1f6feb;border-radius:3px 3px 0 0;min-height:1px}.hrs small{color:#8f9ab5;font-size:10px}
  details.units>summary{font-size:14px;margin:8px 0}
  details{margin:6px 0}summary{cursor:pointer;font-size:13px}
  button.sw{border-radius:14px;padding:3px 12px;margin-left:6px;font-weight:700;border:1px solid}button.sw.ok{background:#123d1f;color:#7ee787;border-color:#238636}button.sw.no{background:#3a1416;color:#ff9e9e;border-color:#b62324}button.sw:hover{filter:brightness(1.3)}
  tr.divider td{border-top:3px solid #1f6feb;border-bottom:0;padding:10px 8px 4px;color:#8cc8ff;font-weight:700;font-size:12px;text-transform:uppercase;letter-spacing:.04em}
  details.fold>summary{list-style:none}details.fold>summary::-webkit-details-marker{display:none}
  details.fold>summary>h2,details.fold>summary>h3{display:inline-flex;align-items:center;gap:10px;margin:14px 0 6px;padding:6px 14px 6px 8px;background:#141b2e;border:1px solid #33406a;border-radius:10px}
  details.fold>summary:hover>*{border-color:#1f6feb}details.fold>summary small{color:#8f9ab5;font-weight:400;font-size:12px}
  .arr{display:inline-flex;align-items:center;justify-content:center;width:24px;height:24px;border-radius:50%;background:#1f6feb;color:#fff;font-size:11px;transition:transform .15s}details.fold[open]>summary .arr{transform:rotate(90deg)}
  label.seen{cursor:pointer;align-items:center}label.seen input{width:auto;margin:0 4px 0 2px;accent-color:#ff7b72}label.seen small{color:#8f9ab5;margin-left:auto}
  .dchint{border-bottom:1px dotted #5d6a88;cursor:help}
  .picker{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-bottom:8px}#addu{width:260px;margin:0}
  .locked{margin-bottom:8px}.dgrid{display:grid;grid-template-columns:repeat(auto-fill,minmax(340px,1fr));gap:6px;margin-bottom:8px}.dsq{display:flex;flex-wrap:wrap;gap:4px;align-content:flex-start;background:#0f1526;border:1px solid #263050;border-radius:10px;padding:4px}#defbox>summary{font-size:14px;margin:4px 0 8px}button.u.lk{cursor:pointer;color:inherit;font:inherit;font-size:12px}button.u.lk:hover{border-color:#ff7b72}
  .ban{font-size:16px;color:#ffd166}.sg{color:#d2a8ff}.gstat{color:#8f9ab5;font-size:12px}
  .tog{display:inline-flex;align-items:center;gap:6px;margin-left:12px;cursor:pointer}.tog input{width:auto;margin:0;accent-color:#1f6feb}
  .zones{display:grid;grid-template-columns:repeat(auto-fill,minmax(210px,1fr));gap:8px}.zone{background:#111829;border:1px solid #263050;border-radius:10px;padding:8px 12px}.zone b{display:block;color:#8cc8ff;margin-bottom:4px}.zone small{color:#8f9ab5}
  .kpis{display:grid;grid-template-columns:repeat(auto-fill,minmax(140px,1fr));gap:8px;max-width:760px}.kpi{background:#111829;border:1px solid #263050;border-radius:10px;padding:8px 12px}.kpi b{display:block;font-size:18px}.kpi small{color:#8f9ab5;font-size:11px}
  td.w{border-left:4px solid #238636}td.l{border-left:4px solid #b62324}.att li{margin:2px 0}.att{margin:4px 0 0 16px;padding:0}
  .lose{color:#ff9e9e;font-weight:700}.draw{color:#ffd166;font-weight:700}
  @media (max-width:700px){header{padding:10px;position:static}.x{position:absolute;top:8px;right:10px}main{padding:12px}table.stack,.stack tbody,.stack tr,.stack td{display:block;width:100%}.stack tr:first-child{display:none}.stack tr{border-bottom:1px solid #263050;padding:6px 0}.stack td{border:0;padding:4px 0}}</style>
  <div class="wrap"><header>
  <div class="brand">GAC Scout<span>+</span><span class="ver">v${VERSION}</span></div>
  <form id="f"><label>Your ally code <input id="me" inputmode="numeric" autocomplete="off" placeholder="123-456-789"></label>
  <label>Opponent ally code <input id="opp" inputmode="numeric" autocomplete="off" placeholder="123-456-789"></label>
  <label>Format <select id="fmt"><option value="">Auto</option><option>3v3</option><option>5v5</option></select></label>
  <button id="go">Scout</button><button type="button" id="exp" class="chip" hidden title="Every tab as one text file, with instructions for an AI assistant at the top">Export report</button><button type="button" id="exp2" class="chip" hidden title="About a third of the size: fits free AI chat tiers">Export for AI (short)</button></form>
  <button class="x" id="close" title="Close">✕</button></header>
  <div id="status" class="status"></div><nav id="tabs"></nav><main id="out"></main></div>`;
  }
  const DUMMY = { value: '', innerHTML: '', hidden: false, disabled: false, focus() {}, querySelector: () => null, querySelectorAll: () => [] };
  const $ = s => (TEST ? DUMMY : root.querySelector(s));
  $('#close').onclick = () => host && host.remove();
  const status = (msg, err) => { $('#status').innerHTML = msg ? `<span class="${err ? 'err' : ''}">${msg}</span>` : ''; };
  const digits = s => String(s || '').replace(/\D/g, '');
  const pageAlly = (location.pathname.match(/\/p\/(\d{9})\//) || [])[1];
  if (MY) $('#me').value = fmtAlly(MY);
  if (pageAlly && pageAlly !== MY) $('#opp').value = fmtAlly(pageAlly);
  else if (store.lastOpp) $('#opp').value = fmtAlly(store.lastOpp);
  (MY ? $('#opp') : $('#me')).focus();
  $('#f').onsubmit = e => { e.preventDefault(); run(digits($('#opp').value)); };

  // ---------- unit database ----------
  let NAME = null; const IMG = {}, SHIP = {}, CAP = {}, ALIGN = {}, CATS = {}, OMI = {};
  // the GAC omicrons that exist for a squad's units in this format; with a roster, only the ones that player has applied
  const gacOmis = (squad, fmt, roster) => squad.flatMap(u => (OMI[u] || []).filter(o => o.mode === 9 || o.mode === (fmt === '5v5' ? 15 : 14))
    .filter(o => !roster || (roster.units[u] && (roster.units[u].omi || []).includes(o.skill))));
  const nm = id => (NAME && NAME[id]) || id;
  async function loadUnits() {
    if (NAME) return;
    const [c, s] = await Promise.all([get('/api/characters/', 'json'), get('/api/ships/', 'json')]);
    NAME = {};
    (c || []).forEach(u => { NAME[u.base_id] = u.name; IMG[u.base_id] = u.image; ALIGN[u.base_id] = u.alignment || ''; CATS[u.base_id] = new Set(u.categories || []); });
    (s || []).forEach(u => { NAME[u.base_id] = u.name; IMG[u.base_id] = u.image; SHIP[u.base_id] = 1; if ((u.categories || []).includes('Capital Ship')) CAP[u.base_id] = 1; });
    if (!c || !s) { NAME = null; throw new Error("couldn't load swgoh.gg's unit list"); }
    // GAC omicrons: swgoh.gg's omicron_mode 9 = all GAC, 14 = GAC 3v3 only, 15 = GAC 5v5 only
    const ab = await get('/api/abilities/', 'json');
    (ab || []).filter(a => a.is_omicron && [9, 14, 15].includes(a.omicron_mode) && a.character_base_id)
      .forEach(a => (OMI[a.character_base_id] = OMI[a.character_base_id] || []).push({ key: a.character_base_id + ':' + a.base_id, skill: a.base_id, mode: a.omicron_mode, name: a.name }));
  }

  async function loadRoster(ally) {
    const j = await get(`/api/player/${ally}/`, 'json');
    if (!j) return null;
    const units = {};
    (j.units || []).forEach(x => {
      const d = x.data || x, ship = d.combat_type === 2;
      const relic = !ship && d.gear_level >= 13 ? Math.max(0, (d.relic_tier || 0) - 2) : null;
      units[d.base_id] = {
        id: d.base_id, ship, gear: d.gear_level || 0, relic, stars: d.rarity || 0, power: d.power || 0,
        spd: ship ? 0 : Math.round(+((d.stats || {})['5']) || 0),
        zetas: (d.zeta_abilities || []).length, omis: (d.omicron_abilities || []).length, omi: d.omicron_abilities || [], gl: !!d.is_galactic_legend,
        score: ship ? d.rarity : relic != null ? 13 + relic : d.gear_level || 0,
      };
    });
    // speed each unit gets from its mods, to compare how well two teams are modded
    // and how many mods have a big speed secondary, as in HotBot's compare (3.14.0)
    const modSpd = { m20: 0, m25: 0 };
    (j.mods || []).forEach(m => {
      const s = (m.secondary_stats || []).find(x => x && x.stat_id === 5), v = s ? Math.floor((+s.value || 0) / 10000) : 0;
      if (v >= 20) modSpd.m20++; if (v >= 25) modSpd.m25++;
    });
    (j.mods || []).forEach(m => { const u = units[m.character]; if (u) [m.primary_stat, ...(m.secondary_stats || [])].forEach(x => { if (x && x.stat_id === 5) u.ms = (u.ms || 0) + (+x.value || 0) / 10000; }); });
    // datacrons: only the ability tiers they have reached (3 alignment, 6 faction, 9 character; focused ones have a character at every third tier)
    const dcs = (j.datacrons || []).map((x, i) => ({
      id: x.id != null ? x.id : 'dc' + i, s: x.set_id | 0, lv: x.tier | 0, f: /focused/.test(x.template_base_id || ''),
      ab: (x.tiers || []).map((t, i) => ({ i: i + 1, type: t.scope_target_type, id: t.scope_target_id, name: t.scope_target_name || '' }))
        .filter(t => t.i <= (x.tier | 0) && t.type >= 2 && t.type <= 4),
    })).filter(x => x.lv > 0);
    const d = j.data || {};
    return { ally, name: d.name || ally, gp: d.galactic_power || 0, cgp: d.character_galactic_power || 0, sgp: d.ship_galactic_power || 0, guild: d.guild_name || '', league: d.league_name || '', division: d.division_number | 0, guildId: d.guild_id || '', units, dcs, modSpd: (j.mods || []).length ? modSpd : null };
  }

  // ---------- datacrons: how much of a datacron actually works for a squad ----------
  // Tier 3 (alignment) and 6 (faction) work if any squad member matches; tier 9+ (character) only if that character is in it.
  // "band" is the highest ability tier that works: 0 (none), 3, 6 or 9. Insight is filtered to battles with a datacron of
  // similar strength: none, level 1-5, or level 6+.
  const dcLive = dc => { const si = S0_sets[dc.s]; return !si || si.active; };
  function dcFit(dc, squad) {
    let band = 0; const hit = [];
    for (const t of dc.ab) {
      const ok = t.type === 4 ? squad.includes(t.id)
        : t.type === 3 ? squad.some(u => CATS[u] && CATS[u].has(t.name))
        : squad.some(u => ALIGN[u] === t.name);
      if (ok) { band = Math.max(band, t.i >= 9 ? 9 : t.i >= 6 ? 6 : 3); hit.push(t.name); }
    }
    return { band, hit };
  }
  // how many of the owner's other characters (not in this squad) a datacron's character tiers name: what it would be
  // worth to another team. Used so a squad that only uses a faction or alignment tier leaves those to the team they fit.
  function dcElsewhere(dc, squad, units) {
    return units ? dc.ab.filter(t => t.type === 4 && !squad.includes(t.id) && units[t.id] && !units[t.id].ship).length : 0;
  }
  // the strongest free datacron for a squad: highest working tier, then (v3.11.0) the one whose character tier fits none
  // of the owner's other characters, then most matching abilities, then the lower level. Before 3.11.0 a defence team
  // that only used the Empire tier could take a Lvl 9 whose Grand Moff Tarkin tier the attack team with Tarkin needed
  // (Grand Magus plan, 20 Nov 2026: #18 went to Tarkin / DCT / Scorch, #7 with the Tarkin tier sat spare).
  function bestDc(dcs, squad, used) {
    const who = S && S.opp && dcs === S.opp.dcs ? S.opp : S && S.me;
    const units = who && who.units;
    let best = null;
    for (const dc of dcs || []) {
      if (used && used.has(dc.id)) continue;
      if (!dcLive(dc) || squad.some(u => SHIP[u])) continue;
      const f = dcFit(dc, squad);
      if (!f.band) continue;
      const el = dcElsewhere(dc, squad, units);
      if (!best || f.band > best.band || (f.band === best.band && (el < best.el || (el === best.el && (f.hit.length > best.hit.length || (f.hit.length === best.hit.length && dc.lv < best.dc.lv)))))) best = { dc, band: f.band, hit: f.hit, el };
    }
    return best;
  }
  const bandKey = b => (!b ? 'none' : b >= 6 ? 'high' : 'low');
  const setName = s => (S0_sets[s] && S0_sets[s].n) || 'set ' + s;
  const dcTxt = (x, who) => x ? `${who} Lvl ${x.dc.lv} ${esc(setName(x.dc.s))}${x.dc.f ? ' (focused)' : ''} datacron${x.hit.length ? ' (' + esc(x.hit.slice(-1)[0]) + ')' : ''}` : '';
  const lv = u => (u ? (u.ship ? u.stars + '★' : u.relic != null ? 'R' + u.relic : u.stars < 7 ? u.stars + '★ G' + u.gear : 'G' + u.gear) : '—');

  // ---------- GAC history ----------
  const ZONES4 = ['North', 'South', 'Fleet', 'Trap']; // swgoh.gg's zone 0 front top, 1 front bottom, 2 fleet, 3 back
  const zoneName = (z, n) => (n === 4 && ZONES4[z]) || 'Zone ' + z;

  async function parseRound(r, owner) {
    const doc = await getDoc(r.h, true);
    if (!doc || !doc.querySelector('main')) return null;
    const txt = doc.querySelector('main').textContent.replace(/\s+/g, ' ');
    const m = txt.match(/Round \d Round \d Round \d (.+?) vs (.+?) ([\d,]+) - ([\d,]+)/) || txt.match(/Round \d Round \d Round \d (.+?) vs (.+?) \d/);
    const meta = m ? { foe: m[2].trim(), s1: m[3] ? +m[3].replace(/,/g, '') : null, s2: m[4] ? +m[4].replace(/,/g, '') : null } : { foe: '' };
    const defRe = new RegExp(`'s attacks / .*${owner.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}'s defenses`);
    // the page lists "<owner>'s attacks / ..." first, then ".../ <owner>'s defenses"; fall back to matching the name
    const heads = [...doc.querySelectorAll('main *')].filter(e => !e.children.length && /'s attacks \/ .*'s defenses/.test(e.textContent));
    const head = heads.length === 2 ? heads[1] : heads.find(e => defRe.test(e.textContent));
    const b = [], cards = doc.querySelectorAll('.gac-counters-battle-summary');
    // with no heading at all there's no telling attacks from defences, so the round is left out (one heading is fine: nobody
    // attacked that defence)
    if (cards.length && !heads.length) { fails.odd++; return null; }
    for (const card of cards) {
      const st = {};
      card.querySelectorAll('.gac-counters-battle-summary__stat').forEach(s => {
        const l = s.querySelector('.gac-counters-battle-summary__stat-label'), v = s.querySelector('.gac-counters-battle-summary__stat-value');
        if (!l || !v) return;
        const k = l.textContent.trim();
        if (k === 'Date') { const t = v.querySelector('time'); st.date = t ? t.getAttribute('datetime') : ''; }
        else if (k === 'Zone') { const ps = [...v.querySelectorAll('path')]; st.zone = ps.findIndex(p => /is-active/.test(p.getAttribute('class') || '')); st.zn = ps.length; }
        else st[k.toLowerCase()] = v.textContent.trim();
      });
      const ids = sel => [...card.querySelectorAll(sel + ' [data-unit-def-tooltip-app]')].map(e => e.getAttribute('data-unit-def-tooltip-app'));
      const att = ids('.gac-counters-battle-summary__side--attacker'), def = ids('.gac-counters-battle-summary__side--defense');
      if (!att.length || !def.length) continue;
      // relic levels as they were in this battle, in the same order as the squads (null: none shown). Kept so the relic
      // effect can be measured per format without asking for anything extra
      const rels = sel => [...card.querySelectorAll(sel + ' [data-unit-def-tooltip-app]')].map(e => { const r = e.querySelector('.relic-badge'), v = r ? parseInt(r.textContent) : NaN; return Number.isFinite(v) ? v : null; });
      // the datacron each side brought: set, level, name, focused, and which characters its top tiers boost
      const dc = sel => {
        const el = card.querySelector(sel + ' [data-player-datacron-tooltip-app]');
        if (!el) return null;
        try {
          const j = JSON.parse(el.getAttribute('data-player-datacron-tooltip-app'));
          const dv = j.derived || {};
          // character tiers carry unit_target_base_id; stat and reroll tiers don't, so this keeps only the boosted characters
          const charTiers = (dv.tiers || []).filter(x => x.derived && x.derived.unit_target_base_id && x.derived.scope_target_name);
          const chars = [...new Set(charTiers.map(x => x.derived.scope_target_name))];
          // their ability text, so hovering the datacron line shows what it actually does (capped to keep the cache small)
          const abil = charTiers.filter(x => x.derived.ability_description).slice(0, 3)
            .map(x => (x.derived.scope_target_name + ': ' + x.derived.ability_description.replace(/\s+/g, ' ')).slice(0, 180));
          return { s: j.set_id || 0, t: dv.tier || 0, n: dv.name || '', f: !!j.focused, c: chars, a: abil };
        } catch (e) { return null; }
      };
      const adc = dc('.gac-counters-battle-summary__side--attacker'), ddc = dc('.gac-counters-battle-summary__side--defense');
      const isDef = !!head && !!(head.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING);
      b.push({ side: isDef ? 'DEF' : 'ATT', date: st.date || '', zone: st.zone, zn: st.zn, out: st.outcome || '', win: st.outcome === 'Win', banners: parseInt(st.banners) || null, att, def, adc, ddc, ar: rels('.gac-counters-battle-summary__side--attacker'), dr: rels('.gac-counters-battle-summary__side--defense') });
    }
    if (cards.length && !b.length) { fails.odd++; return null; }
    return { m: meta, b };
  }

  async function loadHistory(ally, wantFmt) {
    const doc = await getDoc(`/p/${ally}/gac-history/`, true);
    if (!doc) return { name: ally, rounds: [], battles: [], fmt: wantFmt || '3v3', seasons: [], failed: true };
    const owner = (doc.title.match(/^(.*?)'s GAC History/) || [, ally])[1];
    const links = []; let season = null, fmt = null;
    doc.querySelectorAll('main *').forEach(el => {
      const sm = el.textContent.replace(/\s+/g, ' ').trim().match(/^Season (\d+) \((\dv\d)\)$/);
      if (sm) { season = +sm[1]; fmt = sm[2]; }
      if (el.tagName === 'A') {
        const h = el.getAttribute('href') || '';
        const lm = h.match(/gac-history\/O(\d+)\/(\d)\/$/);
        if (lm && !links.find(x => x.h === h)) links.push({ h, season, fmt, epoch: +lm[1], rn: +lm[2] });
      }
    });
    // rounds or seasons are on the page but couldn't be matched up: a changed page, not an empty history
    const odd = links.length ? links.some(x => !x.fmt) : /Season \d+/.test((doc.querySelector('main') || {}).textContent || '') || !!doc.querySelector('a[href*="gac-history/O"]');
    if (odd) fails.odd++;
    const useFmt = wantFmt || (links[0] && links[0].fmt) || '3v3';
    const same = links.filter(x => x.fmt === useFmt);
    const seasons = [...new Set(same.map(x => x.season))].slice(0, 8);
    const rounds = same.filter(x => seasons.includes(x.season));
    let done = 0;
    const res = await pool(rounds, 3, async r => {
      const k = ally + '|' + r.h;
      let c = cache.rounds[k];
      if (c && c.m && c.v === 4) c.t = Date.now();
      else {
        const p = await parseRound(r, owner);
        // only keep a round once its attack phase has been over for 12 hours, so a half-played round is never frozen
        const finished = Date.now() > r.epoch + 2 * r.rn * DAY + DAY / 2;
        if (p && p.b.length && finished) { c = { t: Date.now(), m: p.m, b: p.b, v: 4 }; cache.rounds[k] = c; }
        else c = p;
      }
      status(`Reading ${esc(owner)}'s GAC history: ${++done}/${rounds.length} rounds…`);
      return c;
    });
    csave();
    const battles = [];
    rounds.forEach((r, i) => {
      const c = res[i]; if (!c) return;
      r.foe = c.m.foe; r.my = c.m.s1; r.them = c.m.s2;
      r.result = r.my != null && r.them != null ? (r.my > r.them ? 'W' : 'L') : '';
      c.b.forEach(x => battles.push({ ...x, r: r.h, season: r.season, foe: c.m.foe }));
    });
    return { name: owner, rounds, battles, fmt: useFmt, seasons: seasons.filter(s => rounds.some(r => r.season === s)), listed: links.length, odd };
  }

  // ---------- swgoh.gg datacron catalogue (set id -> name, active, expiry) ----------
  async function loadSets() {
    if (gstore.sets && Date.now() - gstore.sets.t < DAY) return gstore.sets.map;
    const doc = await getDoc('/datacrons/', true);
    if (!doc) return (gstore.sets && gstore.sets.map) || {};
    const map = {};
    doc.querySelectorAll('main a[href]').forEach(a => {
      const m = (a.getAttribute('href') || '').match(/^\/datacrons\/(\d+)\/$/);
      if (!m) return;
      const txt = a.textContent.replace(/\s+/g, ' ').trim();
      const nm = txt.match(/^(.*?) (Active|Expired)\b/);
      const dt = txt.match(/(?:Expires|Expired) ([A-Z][a-z]{2} \d{1,2}, \d{4})/);
      if (nm) map[m[1]] = { n: nm[1], active: nm[2] === 'Active', exp: dt ? new Date(dt[1]).getTime() : 0 };
    });
    if (Object.keys(map).length) { gstore.sets = { t: Date.now(), map }; gsave(); }
    else { fails.odd++; return (gstore.sets && gstore.sets.map) || map; }
    return map;
  }

  const noResults = doc => /No results found/i.test((doc.querySelector('main') || {}).textContent || ''); // swgoh.gg's own words for an empty list

  // ---------- swgoh.gg squad meta page (defence hold %, all leagues) ----------
  async function loadMetaSG(fmt) {
    const ck = 'meta2|' + fmt, c = gstore.leads[ck];
    if (c && Date.now() - c.t < DAY && c.t > EVSTART) { SG.season = c.season || null; return c.rows; }
    const rows = [], seenKeys = new Set();
    let sp = seasonParam[fmt] || '';
    for (let page = 1; page <= 6; page++) {
      const doc = await getDoc(`/gac/squads/?sort=percent&cutoff=0.1${sp}&page=${page}`, page === 1);
      if (!doc || !doc.querySelector('main')) break;
      if (page === 1) { const ss = doc.querySelector('main').textContent.replace(/\s+/g, ' ').match(/Season:\s*(\d+)\s*-\s*\dv\d/); SG.season = ss ? +ss[1] : null; }
      if (page === 1 && !sp) {
        const sm = doc.querySelector('main').textContent.replace(/\s+/g, ' ').match(/Season:\s*\d+\s*-\s*(\dv\d)/);
        if (sm && sm[1] !== fmt) {
          const a = [...doc.querySelectorAll('a[href*="season_id="]')].find(x => new RegExp(`-\\s*${fmt}`).test(x.textContent));
          if (a) { sp = '&season_id=' + (a.getAttribute('href').match(/season_id=([^&]+)/) || [])[1]; page = 0; continue; }
        }
      }
      let added = 0;
      const done = new Set();
      doc.querySelectorAll('main [data-unit-def-tooltip-app]').forEach(t => {
        let row = t.parentElement;
        while (row && !/\bSeen\b/.test(row.textContent)) row = row.parentElement;
        if (!row || done.has(row)) return;
        done.add(row);
        const m = row.textContent.replace(/\s+/g, ' ').match(/Seen ([\d.,]+)(K?) Hold % (\d+)% Banners ([\d.]+)/);
        const u = [...row.querySelectorAll('[data-unit-def-tooltip-app]')].map(e => e.getAttribute('data-unit-def-tooltip-app'));
        if (!m || !u.length) return;
        const key = ldKey(u);
        if (seenKeys.has(key)) return;
        seenKeys.add(key); added++;
        rows.push([Math.round(parseFloat(m[1].replace(/,/g, '')) * (m[2] ? 1000 : 1)), +m[3] / 100, +m[4], u]);
      });
      if (!added) { if (page === 1 && !noResults(doc)) fails.odd++; break; }
    }
    if (rows.length) { gstore.leads[ck] = { t: Date.now(), rows, season: SG.season }; }
    return rows;
  }
  const metaMap = rows => { const o = {}; (rows || []).forEach(([n, h, b, u]) => (o[ldKey(u)] = { n, h, b, u })); return o; };
  // older caches were keyed without the leader: rebuild them so lead order counts
  const rekey = o => (o && Object.keys(o).length && !Object.keys(o).some(k => k.includes('>')) ? metaMap(Object.values(o).map(m => [m.n, m.h, m.b, m.u])) : o || {});
  const SG = { season: null };
  // your defence list split into squads in the order they were added (adding a leader adds its whole team, leader first)
  // your defence is kept as squads (leader first), so editing one squad never shifts another
  const sqSize = () => (S && S.oppHist && S.oppHist.fmt === '5v5' ? 5 : 3);
  const chunk = ids => { const out = []; for (let i = 0; i < ids.length; i += sqSize()) out.push(ids.slice(i, i + sqSize())); return out; };
  const syncLocked = () => { S.defSq = S.defSq.map(q => q.filter(u => S.me.units[u] && !S.me.units[u].ship)).filter(q => q.length); S.locked = new Set(S.defSq.flat()); };
  const myDefSquads = () => (S && S.defSq ? S.defSq.filter(q => q.length === sqSize()) : []);
  const sgLabel = () => `swgoh.gg squads${SG.season ? ` (season ${SG.season}, all leagues)` : ''}`; // swgoh.gg squads page (https://swgoh.gg/gac/squads/?sort=percent): season it was read for
  // the Insight figure that matches how the squad would really be set: with its datacron, or without when that datacron is
  // used elsewhere. null when Insight didn't rate it.
  const insWith = c => (c && c.meta && c.meta.src === 'ins' ? c.meta : null);
  const insWithout = c => (c && c.no && c.no.meta && c.no.meta.src === 'ins' ? c.no.meta : null);
  const insEff = c => (!c ? null : c.onDef ? insWith(c) : c.dc && c.useDc !== true ? insWithout(c) : insWith(c));
  // which datacrons that figure covers: null = all together, 0 = none, else the strength it was read at
  const insBand = c => (!c ? null : !c.onDef && c.dc && c.useDc !== true ? (c.no ? c.no.dBand : null) : c.dBand);
  const insBandTxt = c => (b => (b == null ? 'any' : b ? 'with' : 'without'))(insBand(c));
  // swgoh.gg squads-page hold % for this exact squad (leader first), and the same units under other leaders
  const sgFor = sq => (S && S.metaSG && S.metaSG[ldKey(sq)]) || null;
  const sgAlt = sq => (S && S.metaSG ? Object.values(S.metaSG).filter(m => m.u.length === sq.length && m.u[0] !== sq[0] && sqKey(m.u) === sqKey(sq)).sort((a, b) => b.h - a.h) : []);

  let EVSTART = 0; // when the current GAC event started (from the GAC calendar below), 0 if unknown
  // The GAC calendar: which season and event is running now. Worked out here, not read from swgoh.gg, to keep requests to
  // its GAC Insight service (/api/v1/gac/) to a minimum.
  // A season is three one-week events and a week off, every 28 days, starting Wednesday 2pm Los Angeles time, and the
  // formats take turns. Checked against the start times of seasons 84 to 86 in GAC history. If the game ever changes its
  // calendar, the Format box at the top still decides the format.
  const GAC_CAL = { season: 86, size: 5, day: Date.UTC(2026, 11, 2) }; // season 86 (5v5) started 2 Dec 2026
  // 2pm in Los Angeles on that UTC day (21:00 or 22:00 UTC, by daylight saving)
  const la2pm = d => {
    const h = +new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', hour: 'numeric', hourCycle: 'h23' }).format(d + 22 * 36e5);
    return d + (h === 15 ? 21 : 22) * 36e5;
  };
  function gacCalendar(now = Date.now()) {
    let k = Math.floor((now - GAC_CAL.day) / (28 * DAY));
    if (now < la2pm(GAC_CAL.day + k * 28 * DAY)) k--;
    const sn = GAC_CAL.season + k, at = i => new Date(la2pm(GAC_CAL.day + (k * 28 + i * 7) * DAY)).toISOString();
    const id = 'CHAMPIONSHIPS_GRAND_ARENA_GA2_EVENT_SEASON_' + sn;
    const events = [0, 1, 2].map(i => ({ id: id + '_E' + (i + 1), startTime: at(i), endTime: at(i + 1) }));
    const ev = events.find(e => now >= evTime(e.startTime) && now < evTime(e.endTime)) || events[2]; // week off: the event that just ended
    return { activeSeason: { id, squadSize: Math.abs(k) % 2 ? 8 - GAC_CAL.size : GAC_CAL.size, events }, activeEventId: ev.id };
  }
  let CFG = null;
  function gacConfig() {
    CFG = { data: gacCalendar() };
    EVSTART = evTime(CFG.data.activeSeason.events.find(e => e.id === CFG.data.activeEventId).startTime);
    return CFG.data;
  }
  const evTime = x => (x ? Date.parse(String(x).replace(' ', 'T')) || 0 : 0);
  // the format of the GAC event running now ('3v3' or '5v5'), or null when no event is running or it can't be told.
  // swgoh.gg's GAC history only lists an event once it's over, so in week 1 of a new season the opponent's last
  // finished event is often the other format: the live event decides (3 Dec 2026, season 86 5v5 was scouted as 3v3).
  function liveFormat(c, now = Date.now()) {
    if (!c || !c.activeSeason || !c.activeEventId) return null;
    const ev = (c.activeSeason.events || []).find(e => e.id === c.activeEventId);
    if (!ev) return null;
    const st = evTime(ev.startTime), en = evTime(ev.endTime);
    if (!st || now < st || now > (en || st + 9 * DAY)) return null;
    const sz = +(c.activeSeason.squadSize || ((c.seasons || []).find(x => x.id === c.activeSeason.id) || {}).squadSize || 0);
    return sz === 5 ? '5v5' : sz === 3 ? '3v3' : null;
  }
  // ---------- swgoh.gg GAC Insight: a few reads, with hard limits ----------
  // swgoh.gg shut off Sean's Insight access on 28 Dec 2026 because of heavy reads by this tool and Claude's studies, then
  // restored it and asked him to use it less. So these limits are fixed, and nothing here may go around them:
  //   - only for people who ticked it on (insOn; it uses their own swgoh.gg login, and their access is what's at stake),
  //     only when they press Scout, never in the background or on a schedule. On from the start for Sean, who asked for it
  //   - at most INS_CAP requests per opponent and INS_EVENT per event (a week), counted before each request and kept across
  //     page loads
  //   - one at a time, INS_GAP apart, never repeated: a failed read is simply left out
  //   - the first refusal of any kind stops Insight for INS_REST
  // Claude and tests never run this on swgoh.gg: set window.__gacScoutNoInsight = true before loading Scout+ there.
  const INS_ON = ['456752632'], INS_CAP = 100, INS_EVENT = 300, INS_GAP = 1500, INS_REST = DAY, INS_KEEP = 5 * DAY;
  const insOn = ally => (typeof store.insOn === 'boolean' ? store.insOn : INS_ON.includes(String(ally)));
  // which season to read: the running one once its first week is over (before that it has no numbers), else the last one of
  // this format. From the calendar, so no request is needed to find out.
  function insightInit(fmt, me, opp, now = Date.now()) {
    if (!insOn(me.ally) || (!TEST && window.__gacScoutNoInsight)) return null;
    if (store.insStop && now < store.insStop) return { off: true };
    const a = gacCalendar(now).activeSeason, sz = fmt === '5v5' ? 5 : 3, run = +a.id.match(/(\d+)$/)[1];
    const league = String(me.league || '').toUpperCase(), dn = me.division | 0;
    if (!/^[A-Z]{3,12}$/.test(league) || dn < 1 || dn > 5) return null;
    const sn = a.squadSize !== sz ? run - 1 : now < evTime(a.events[0].endTime) ? run - 2 : run;
    const ev = gacCalendar(now).activeEventId;
    if (!store.insUse || store.insUse.ev !== ev) store.insUse = { ev, n: 0, by: {} };
    return { season: 'CHAMPIONSHIPS_GRAND_ARENA_GA2_EVENT_SEASON_' + sn, sn, old: sn !== run, league, sz, dn, opp: String(opp), div: (6 - dn) * 5, next: 0, gap: INS_GAP };
  }
  // one squad, your division: one request. dBand = the defender's datacron strength (null = any, 0 = none). null = not read
  const DQ = b => (b == null ? '' : !b ? '&d_has_datacron=false' : b >= 6 ? '&d_datacron_tier=6:15' : '&d_datacron_tier=1:5');
  async function insightSquad(I, squad, dBand = null) {
    const key = ['ins5', I.season + (I.old ? 'x' : ''), I.league, I.div, ldKey(squad), ...(dBand == null ? [] : [bandKey(dBand)])].join('|'), c = gstore.leads[key];
    if (c && Date.now() - c.t < INS_KEEP) { c.used = Date.now(); return { ...c.v, dBand }; }
    const U = store.insUse;
    if (I.off || !alive() || U.n >= INS_EVENT || (U.by[I.opp] || 0) >= INS_CAP) return null;
    if (I.next > Date.now()) await sleep(I.next - Date.now());
    if (!alive()) return null;
    I.next = Date.now() + I.gap;
    U.n++; U.by[I.opp] = (U.by[I.opp] || 0) + 1;
    if (save() === false) { I.off = true; return null; } // the count couldn't be kept, so don't ask at all
    let d = null;
    try {
      const { r, j } = await timed(async o => {
        const r = await fetch(`/api/v1/gac/battle/battles/?g=1&show_cleanups=false${I.old ? '&exclude_expired_datacrons=true' : ''}&squad_size=${I.sz}&season_id=${I.season}&league=${I.league}&division=${I.div}&d_lead=${squad[0]}&d_member=${squad.slice(1).join(',')}${DQ(dBand)}`, { credentials: 'include', ...o });
        return { r, j: r.ok ? await r.json() : null };
      });
      if (!r.ok) { I.off = true; I.code = r.status; if (r.status !== 401) store.insStop = Date.now() + INS_REST; save(); return null; } // 401: just not signed in
      d = j.data || {};
    } catch (e) { I.off = true; I.slow = !!(e && e.slow); return null; }
    const want = sqKey(squad);
    const rows = (Array.isArray(d.battles) ? d.battles : [])
      .filter(b => b && sqKey([b.defenseLeadId, ...(b.defenseMemberIds || [])]) === want && b.count > 0 && b.percentage !== null && +b.percentage >= 0 && +b.percentage <= 1)
      .sort((x, y) => y.count - x.count).slice(0, 60)
      .map(b => [b.count | 0, +b.percentage, +b.avgBannersWinsOnly || 0, [b.attackLeadId, ...(b.attackMemberIds || [])]])
      .filter(r => r[3].every(x => /^[A-Z0-9_]{2,40}$/.test(String(x))));
    const n = rows.reduce((x, r) => x + r[0], 0), w = rows.reduce((x, r) => x + r[0] * r[1], 0);
    const v = { scope: 'div', b: { any: rows }, n, h: n ? 1 - w / n : null, dBand };
    gstore.leads[key] = { t: Date.now(), v }; gsave();
    return v;
  }
  const insTick = () => (EXPORTING ? '' : `<label class="confirm"><input type="checkbox" data-act="insok"${insOn(S.me.ally) ? ' checked' : ''}> Use GAC Insight: hold rates from your own division. Adds 2 to 3 minutes and uses your swgoh.gg login. swgoh.gg has cut off an account for heavy use, so Scout+ makes at most ${INS_CAP} requests per opponent and stops if it's refused.</label>`);
  // what's worth asking about, most useful first, defence and attack in turn: suggested additions and the squads they would
  // replace, your defences (lowest-rated first), the other suggestions; and their likely defences, least sure counter first
  const turns = (a, b) => { const out = []; for (let i = 0; i < Math.max(a.length, b.length); i++) { if (a[i]) out.push(a[i]); if (b[i]) out.push(b[i]); } return out; };
  function insightJobs() {
    const R = defReview(), def = [], ctr = [], put = (l, kind, sq) => { if (sq.length === sqSize() && !l.some(j => ldKey(j.sq) === ldKey(sq))) l.push({ kind, sq }); };
    (R.swaps || []).forEach(x => { put(def, 'cand', x.in.squad); put(def, 'cand', x.out.squad); });
    S.defCands.filter(c => c.onDef).sort((x, y) => effS(x) - effS(y)).forEach(c => put(def, 'cand', c.squad));
    (S.defPlan || []).forEach(c => put(def, 'cand', c.squad));
    (S.plan || []).filter(p => p.d && !p.d.ships && p.d.squad).sort((x, y) => (x.pick ? x.est : 0) - (y.pick ? y.est : 0)).forEach(p => put(ctr, 'ctr', p.d.squad));
    return turns(def, ctr);
  }
  async function readInsight(I) {
    if (!I) return;
    if (I.off) { S.insNote = 'GAC Insight is resting for a day because swgoh.gg refused a request, so this report has no division figures.'; return; }
    const redo = () => { analyse(S); S.defCands = defenceCandidates(S); plan(S); };
    S.defCands = defenceCandidates(S); plan(S);
    const INS = { league: I.league, dn: I.dn, sn: I.sn, old: I.old, ctr: {}, cand: {} };
    let k = 0, any = false;
    const ask = (sq, band) => { status(`Reading GAC Insight for your division: ${++k}…`); return insightSquad(I, sq, band); };
    // 1. every squad once, all datacrons together
    const read = async jobs => {
      for (const j of jobs) {
        const key = ldKey(j.sq), to = j.kind === 'ctr' ? INS.ctr : INS.cand;
        if (to[key]) continue;
        const v = await ask(j.sq, null);
        if (!v) continue;
        any = true;
        to[key] = j.kind === 'ctr' ? v : { dc: v, no: { ...v } };
      }
    };
    await read(insightJobs());
    if (any) {
      // the figures can change the plan, so read the squads it suggests now
      S.INS = INS; redo(); await read(insightJobs()); redo();
      // 2. the same squads split by datacron, where your division has enough battles: yours with the datacron you'd put on it
      // and without one, theirs with the datacron they'd bring. Under 50 battles, the figure for all datacrons stays.
      const two = insightJobs().filter(j => { const v = j.kind === 'ctr' ? INS.ctr[ldKey(j.sq)] : (INS.cand[ldKey(j.sq)] || {}).dc; return v && v.n >= 100; });
      const split = turns(two.filter(j => j.kind === 'cand'), two.filter(j => j.kind === 'ctr'));
      for (const j of split) {
        const key = ldKey(j.sq), ok = v => v && v.n >= 50;
        if (j.kind === 'ctr') {
          const x = S.oppDcDef && S.oppDcDef[j.sq[0]], v = await ask(j.sq, x ? x.band : 0);
          if (ok(v)) INS.ctr[key] = v;
          continue;
        }
        const c = S.defCands.find(y => ldKey(y.squad) === key), all = INS.cand[key].dc, b = c && c.dc ? c.dc.band : 0;
        const no = await ask(j.sq, 0), dc = b ? await ask(j.sq, b) : null;
        INS.cand[key] = { dcBand: b, dc: b ? (ok(dc) ? dc : all) : ok(no) ? no : all, no: ok(no) ? no : { ...all }, low: all, high: all };
      }
      analyse(S);
    }
    if (I.code === 401) S.insNote = `GAC Insight needs you to be signed in to swgoh.gg with access to Insight, so ${any ? 'the reads stopped early and some division figures are missing' : 'this report has no division figures'}.`;
    else if (I.off) S.insNote = I.slow ? "GAC Insight didn't answer, so some division figures may be missing." : `swgoh.gg refused a GAC Insight request${I.code ? ` (error ${I.code})` : ''}, so Scout+ stopped asking${I.code ? ' for a day' : ''}.`;
  }
  // rows for one attacker from a bucketed Insight result: the bucket you asked for if it has enough battles, else all buckets
  const insRowsFor = (v, k, test, min = 20) => {
    const pickRows = rows => (rows || []).filter(test);
    const cnt = rows => rows.reduce((a, r) => a + r[0], 0);
    const own = pickRows(v.b[k]);
    if (cnt(own) >= min) return { rows: own, split: true };
    return { rows: Object.values(v.b).flatMap(pickRows), split: false };
  };
  // export only: the squads still missing Insight numbers this scout
  const insMissList = () => {
    const by = { cand: new Map(), ctr: new Map() };
    Object.values((S && S.insMiss) || {}).forEach(m => by[m.kind] && by[m.kind].set(ldKey(m.sq), m.sq));
    const mine = new Set(myDefSquads().map(ldKey));
    const L = (m, f) => [...m.entries()].filter(([k]) => f(k)).map(([, sq]) => sq);
    return { defence: L(by.cand, k => mine.has(k)), candidates: L(by.cand, k => !mine.has(k)), counters: L(by.ctr, () => true) };
  };
  function insMissingW() {
    if (!S || !S.INS) return [];
    const m = insMissList(), nmL = l => l.map(sq => esc(sq.map(nm).join(' / '))).join('; ');
    const parts = [m.defence.length && `your defence: ${nmL(m.defence)}`, m.candidates.length && `defence options: ${nmL(m.candidates)}`, m.counters.length && `counters for their: ${nmL(m.counters)}`].filter(Boolean);
    return parts.length ? [`Still missing GAC Insight (swgoh.gg throttled or failed the reads, so these use HotUtils or swgoh.gg's all-league pages): ${parts.join(' · ')}. Press Scout again later to fill them in; everything already read is kept for a day.`] : [];
  }
  const insLabel = scope => (S && S.INS ? (scope === 'div' && S.INS.dn ? `swgoh.gg ${nice(S.INS.league)} Div ${S.INS.dn}` : `swgoh.gg ${nice(S.INS.league)}`) : 'swgoh.gg');

  // ---------- swgoh.gg GAC counters page ----------
  const seasonParam = {}; // fmt -> '' (default page) or '&season_id=...'
  function parseCounterRows(doc) {
    const rows = [], seen = new Set();
    doc.querySelectorAll('main [data-unit-def-tooltip-app]').forEach(t => {
      let row = t.parentElement;
      while (row && !/\bSeen\b/.test(row.textContent)) row = row.parentElement;
      if (!row || seen.has(row)) return;
      seen.add(row);
      const groups = [...row.children].filter(c => c.querySelector('[data-unit-def-tooltip-app]'));
      const m = row.textContent.replace(/\s+/g, ' ').match(/Seen ([\d.,]+)(K?) Win % (\d+)% Avg ([\d.]+)/);
      if (!m || groups.length < 2) return;
      const ids = g => [...g.querySelectorAll('[data-unit-def-tooltip-app]')].map(e => e.getAttribute('data-unit-def-tooltip-app'));
      rows.push([Math.round(parseFloat(m[1].replace(/,/g, '')) * (m[2] ? 1000 : 1)), +m[3] / 100, +m[4], ids(groups[0]), ids(groups[groups.length - 1])]);
    });
    return rows;
  }
  // one counters page, for the newest season of this format. null: not loaded
  async function counterDoc(base, fmt) {
    if (seasonParam[fmt] == null) {
      const doc = await getDoc(base, true);
      if (!doc) return null;
      const sm = doc.querySelector('main').textContent.replace(/\s+/g, ' ').match(/Season:\s*\d+\s*-\s*(\dv\d)/);
      if (!sm || sm[1] === fmt) seasonParam[fmt] = '';
      else {
        const a = [...doc.querySelectorAll('a[href*="season_id="]')].find(x => new RegExp(`-\\s*${fmt}`).test(x.textContent));
        seasonParam[fmt] = a ? '&season_id=' + (a.getAttribute('href').match(/season_id=([^&]+)/) || [])[1] : '';
      }
      if (!seasonParam[fmt]) return doc;
    }
    return getDoc(base + seasonParam[fmt], true);
  }
  async function counterRows(ck, base, fmt) {
    const c = gstore.leads[ck];
    if (c && Date.now() - c.t < G_TTL && c.t > EVSTART) return c.rows;
    const doc = await counterDoc(base, fmt);
    if (!doc) return null;
    const rows = parseCounterRows(doc);
    if (!rows.length && !noResults(doc)) { fails.odd++; return null; } // couldn't be read: say so, and don't keep it
    gstore.leads[ck] = { t: Date.now(), rows };
    return rows;
  }
  const globalFor = async (lead, fmt) => (await counterRows(lead + '|' + fmt, `/gac/counters/${lead}/?sort=seen`, fmt)) || [];
  // A counters page lists only its 50 most seen matchups, shared between every squad that leader has, so a less common
  // squad can have one counter on it and dozens missing (GL Rey / Ben Solo / Rey, 3v3 season 85: 1 there, 35 on its own page).
  // So their likely defences are also looked up as exact squads (3.22.0): teams ticked as seen in game first, then the most
  // likely, at most EXACT_MAX pages a scout, kept as long as the other counters pages. Not needed when the leader's page
  // isn't full, because then nothing was cut off, or when this squad already fills it.
  const EXACT_MAX = 20, PAGE_FULL = 45;
  const exactFor = (sq, fmt) => counterRows('sq|' + ldKey(sq) + '|' + fmt, `/gac/counters/${sq[0]}/?sort=seen&d_member=${sq.slice(1).join(',')}`, fmt);
  function exactJobs() {
    const ticked = seenSet(), on = d => ticked.has(d.lead);
    return [...S.defs.filter(d => !d.ships && (on(d) || d.likely >= 0.1 || d.recent)), ...S.unseen]
      .filter(d => d.squad.length === sqSize() && (!S.G[d.lead] || (S.G[d.lead].length >= PAGE_FULL && S.G[d.lead].filter(r => ldKey(r[4]) === ldKey(d.squad)).length < PAGE_FULL)))
      .sort((a, b) => on(b) - on(a) || (b.likely || 0) - (a.likely || 0)).slice(0, EXACT_MAX).map(d => d.squad);
  }

  // ---------- analysis ----------
  // ---------- how likely each of their defences is next round ----------
  // A logistic model with ONE set of weights for everyone, fitted on the 3v3 GAC histories of 45 Kyber players
  // (1,419 rounds; tools/gac-scout/likely-study) and tested by leaving each player out in turn, so no opponent's own
  // ~30 rounds tune their own weights. Only signals that improved the held-out predictions were kept:
  //   share   - share of their rounds it was on defence: each older round counts half as much as the one after it,
  //             rounds from an earlier season count half again, and it's pulled slightly toward the average (0.5
  //             pseudo-rounds). A round where few of their squads were attacked counts only partly as "not set",
  //             because histories only show defences that got attacked. Used both as log-odds and as a plain share.
  //   attack  - how often they used that leader to attack, same weighting (a team kept for attack isn't on defence)
  //   pop     - how popular it is in your league's HotUtils meta (log of battles, 0 to 1)
  //   season  - set last round x a new season starting (last round says less at the start of a season)
  // Tested and dropped (no gain): an extra "set last round" flag, how much their defence changes between rounds,
  // the datacron they ran on it last time, and meta hold %. The model's output then goes through a calibration
  // table from the same test, so "70%" came true about 70% of the time.
  // Teams never seen on their defence get no figure: there's no history to base one on.
  const LIKELY_FIT = {
    players: 45, rounds: 1419, tested: 937, w: 0.5, kappa: 0.5, qs: 0.5, base: 0.66,
    names: ['intercept', 'log-odds of recent share', 'recent share', 'used on attack recently', 'meta popularity', 'set last round x new season'],
    coef: [-5.311, -0.352, 8.326, -2.867, 1.621, -1.05],
    cal: [[0.026, 0.015], [0.076, 0.039], [0.14, 0.068], [0.246, 0.287], [0.351, 0.456], [0.451, 0.642], [0.552, 0.778], [0.653, 0.859], [0.755, 0.906], [0.854, 0.931], [0.933, 0.967], [0.954, 0.977]],
    loo: { topK: 15, recall: 0.98, recallK2: 0.99, brier: 0.060, recallOld: 0.879, brierOld: 0.196, recallRepeat: 0.979, brierRepeat: 0.189 }
  };
  const sigm = z => 1 / (1 + Math.exp(-z));
  const clip01 = p => Math.min(0.99, Math.max(0.01, p));
  const likelyCal = p => { const xs = [[0, 0], ...LIKELY_FIT.cal, [1, 1]]; for (let i = 1; i < xs.length; i++) if (p <= xs[i][0]) { const [x0, y0] = xs[i - 1], [x1, y1] = xs[i]; return y0 + (y1 - y0) * (p - x0) / ((x1 - x0) || 1); } return 1; };
  function likelyRounds(H) {
    const has = new Set(H.battles.map(b => b.r));
    const order = H.rounds.filter(r => has.has(r.h)).sort((a, b) => b.epoch - a.epoch || b.rn - a.rn);
    const by = {}; order.forEach(r => (by[r.h] = { h: r.h, season: r.season, rn: r.rn, set: new Set(), att: new Set() }));
    H.battles.forEach(b => {
      const r = by[b.r]; if (!r) return;
      if (b.side === 'DEF') { const L = b.def[0]; if (!SHIP[L]) r.set.add(L); }
      else if (!SHIP[b.att[0]]) r.att.add(b.att[0]);
    });
    const rs = order.map(r => by[r.h]);
    const K = Math.max(1, ...rs.map(r => r.set.size));
    rs.forEach(r => (r.cov = Math.min(1, r.set.size / K)));
    return { rs, K };
  }
  function likelyMeta(S) {
    const rows = Object.values((S.HU && S.HU.meta) || S.metaSG || {}), L = {};
    rows.forEach(m => { const k = m.u && m.u[0]; if (!k) return; L[k] = (L[k] || 0) + m.n; });
    const mx = Math.log1p(Math.max(1, ...Object.values(L)));
    const out = {}; Object.entries(L).forEach(([k, n]) => (out[k] = Math.log1p(n) / mx));
    return out;
  }
  // P: earlier rounds, newest first; season: the season being predicted
  function likelyFeats(L, P, season, pop, f = LIKELY_FIT) {
    let x = 0, n = 0, k = 1, aw = 0, an = 0;
    P.forEach(r => {
      const on = r.set.has(L), q = season != null && r.season !== season ? f.qs : 1;
      x += k * q * (on ? 1 : 0); n += k * q * (on ? 1 : r.cov);
      aw += k * (r.att.has(L) ? 1 : 0); an += k; k *= f.w;
    });
    const rec = (x + f.kappa * f.base) / (n + f.kappa), last = P[0] && P[0].set.has(L) ? 1 : 0;
    return [Math.log(clip01(rec) / (1 - clip01(rec))), rec, an ? aw / an : 0, pop[L] || 0, last * (P[0] && season != null && season !== P[0].season ? 1 : 0)];
  }
  const likelyP = fv => likelyCal(sigm([1, ...fv].reduce((s, v, i) => s + v * LIKELY_FIT.coef[i], 0)));
  // the season (number) of the next round: a season runs for several events, so round 3 is only the end of the season in
  // its last event. The GAC calendar says which season is running; without it, round 3 counts as the end (the rule
  // before 3.12.0). -1 = a season they have no rounds in yet.
  function nextSeasonOf(c, last, fmt, now = Date.now()) {
    const a = c && c.activeSeason, num = a && +((String(a.id || '').match(/SEASON_(\d+)$/) || [])[1] || 0);
    const sz = a && +(a.squadSize || ((c.seasons || []).find(x => x.id === a.id) || {}).squadSize || 0);
    if (!num || !sz) return last.rn >= 3 ? -1 : last.season;
    if (sz !== (fmt === '5v5' ? 5 : 3)) return -1; // the other format is running: this format's next round is in a later season
    const ends = (a.events || []).map(e => evTime(e.endTime));
    if (ends.length && ends.every(t => t && t < now)) return -1;
    return num;
  }
  function likelyModel(S) {
    const H = S.oppHist;
    if (!H || !H.rounds || !S.defs) return;
    const { rs, K } = likelyRounds(H);
    if (!rs.length) return;
    const pop = likelyMeta(S);
    const nextSeason = nextSeasonOf(CFG && CFG.data, rs[0], H.fmt);
    S.defs.forEach(d => {
      if (d.ships) { d.likely = d.share; return; }
      const fv = likelyFeats(d.lead, rs, nextSeason, pop);
      d.likely = likelyP(fv); d.lastRound = !!(rs[0].set.has(d.lead)); d.attackUse = fv[2];
      d.why = [d.lastRound ? 'set last round' : '', fv[2] >= 0.3 ? 'often used on attack' : ''].filter(Boolean);
    });
    (S.unseen || []).forEach(d => (d.likely = 0));
    // how this would have done on their own past rounds: each one predicted from the rounds before it
    let hit = 0, tot = 0, hitOld = 0;
    rs.forEach((t, i) => {
      const P = rs.slice(i + 1); if (P.length < 4 || t.cov < 0.5) return;
      const cands = [...new Set(P.flatMap(r => [...r.set]))];
      const top = new Set(cands.map(L => [L, likelyP(likelyFeats(L, P, t.season, pop))]).sort((a, b) => b[1] - a[1]).slice(0, K).map(x => x[0]));
      const ss = [...new Set(P.map(r => r.season))].slice(0, 2); let span = P.filter(r => ss.includes(r.season)); if (span.length < 6) span = P;
      const topOld = new Set(cands.map(L => [L, span.filter(r => r.set.has(L)).length]).sort((a, b) => b[1] - a[1]).slice(0, K).map(x => x[0]));
      t.set.forEach(L => { tot++; if (top.has(L)) hit++; if (topOld.has(L)) hitOld++; });
    });
    S.likelyFit = { top: K, rounds: rs.length, hit: tot ? hit / tot : null, hitOld: tot ? hitOld / tot : null };
    S.defs.sort((a, b) => b.likely - a.likely || b.n - a.n);
  }

  function analyse(S) {
    const { me, opp, myHist, oppHist, G } = S;
    // all battles from both histories, deduped
    const keys = new Set(), all = [];
    const add = (b, who) => {
      const k = b.date + '|' + b.att.join() + '|' + b.def.join();
      if (keys.has(k)) return;
      keys.add(k);
      all.push({ ...b, mine: who === 'me' && b.side === 'ATT', myDef: who === 'me' && b.side === 'DEF' });
    };
    myHist.battles.forEach(b => add(b, 'me'));
    oppHist.battles.forEach(b => add(b, 'opp'));
    // history record: defLead -> attLead -> stats
    const H = {};
    all.forEach(b => {
      const d = (H[b.def[0]] = H[b.def[0]] || {});
      const o = (d[b.att[0]] = d[b.att[0]] || { n: 0, w: 0, myN: 0, myW: 0, squads: {}, ban: 0, banN: 0 });
      o.n++; if (b.win) o.w++;
      if (b.mine) { o.myN++; if (b.win) o.myW++; }
      if (b.win && b.banners) { o.ban += b.banners; o.banN++; }
      inc(o.squads, b.att.join(','));
    });
    S.all = all; S.H = H;
    // squads change over time, so the latest season counts 4x and the one before 2x when picking a "usual" line-up
    const recency = hist => season => { const i = (hist.seasons || []).indexOf(season); return i === 0 ? 4 : i === 1 ? 2 : 1; };
    const wOpp = recency(oppHist), wMine = recency(myHist);
    // "how often they set it" is measured over their two most recent seasons (all of them if that is under 6 rounds)
    const recentSeasons = (oppHist.seasons || []).slice(0, 2);
    let span = new Set(oppHist.battles.filter(b => recentSeasons.includes(b.season)).map(b => b.r));
    if (span.size < 6) span = new Set(oppHist.battles.map(b => b.r));
    S.span = span.size;
    const lastSeason = oppHist.seasons && oppHist.seasons[0];
    // their defences
    const D = {}, setIn = {}; // setIn: lead|round -> the fullest line-up seen for that lead in that round
    oppHist.battles.filter(b => b.side === 'DEF').forEach(b => {
      const L = b.def[0];
      const o = (D[L] = D[L] || { lead: L, n: 0, held: 0, rounds: new Set(), recent: false, squads: {}, zones: {}, zn: 0, ships: !!SHIP[L] });
      o.n++; if (!b.win) o.held++;
      if (b.zone >= 0 && !o.rounds.has(b.r)) { inc(o.zones, b.zone); o.zn = b.zn || o.zn; }
      o.rounds.add(b.r);
      if (b.season === lastSeason) o.recent = true;
      const rk = L + '|' + b.r;
      if (!setIn[rk] || b.def.length > setIn[rk].n) setIn[rk] = { n: b.def.length, key: b.def.join(','), season: b.season };
    });
    Object.entries(setIn).forEach(([rk, v]) => inc(D[rk.slice(0, rk.indexOf('|'))].squads, v.key, wOpp(v.season)));
    S.defs = Object.values(D).map(o => {
      const squad = top(o.squads, 1)[0][0].split(',');
      const theirLv = mean(squad.map(u => opp.units[u]).filter(Boolean).map(u => u.score));
      const zt = top(o.zones, 1)[0], zn = Object.values(o.zones).reduce((a, b) => a + b, 0);
      const share = [...o.rounds].filter(r => span.has(r)).length / (span.size || 1);
      return { ...o, share, likely: share, holdRate: o.held / o.n, squad, theirLv, zone: zt ? { z: +zt[0], share: zt[1] / zn, n: zn, of: o.zn } : null };
    }).sort((a, b) => b.likely - a.likely || b.n - a.n);
    // strong teams in their roster never seen on their defence
    const seenLeads = new Set(Object.keys(D)), U = {};
    const consider = (sq, src) => {
      const L = sq[0];
      if (seenLeads.has(L) || SHIP[L] || !sq.every(u => opp.units[u])) return;
      const l = mean(sq.map(u => opp.units[u].score));
      if (l < 18 && !opp.units[L].gl) return;
      if (!U[L] || U[L].theirLv < l || (U[L].src === 'gl' && src !== 'gl')) U[L] = { lead: L, squad: sq, theirLv: l, src };
    };
    all.forEach(b => consider(b.def, 'pool'));
    all.forEach(b => consider(b.att, 'pool'));
    Object.values(opp.units).filter(u => u.gl && !u.ship).forEach(u => consider([u.id], 'gl'));
    S.unseen = Object.values(U).sort((a, b) => b.theirLv - a.theirLv).slice(0, 12)
      .map(o => ({ ...o, unseen: true, n: 0, held: 0, share: 0, likely: 0, holdRate: NaN, zone: null, ships: false }));
    likelyModel(S);
    // their attacks
    const A = {};
    oppHist.battles.filter(b => b.side === 'ATT').forEach(b => {
      const L = b.att[0];
      const o = (A[L] = A[L] || { lead: L, n: 0, w: 0, squads: {}, lostTo: {}, beat: {} });
      o.n++;
      if (b.win) { o.w++; inc(o.beat, b.def[0]); } else inc(o.lostTo, b.def.join(','));
      inc(o.squads, b.att.join(','), wOpp(b.season));
    });
    S.atts = Object.values(A).sort((a, b) => b.n - a.n);
    // timing per round
    S.byRound = {};
    oppHist.battles.filter(b => b.side === 'ATT' && b.date).forEach(b => {
      (S.byRound[b.r] = S.byRound[b.r] || { foe: b.foe, season: b.season, t: [] }).t.push(b.date);
    });
    Object.values(S.byRound).forEach(o => o.t.sort());
    // my usual defence squads and fleet
    const myByLead = {}, seenR = new Set(), fleetSq = {}, fleetSeen = (S.fleetSeen = {}), capRounds = {}, roundCaps = {};
    const fleetSeason = (myHist.battles.find(b => b.side === 'DEF' && SHIP[b.def[0]]) || {}).season;
    myHist.battles.filter(b => b.side === 'DEF').forEach(b => {
      const k = b.r + '|' + b.def.join(',');
      if (seenR.has(k)) return;
      seenR.add(k);
      const L = b.def[0];
      if (SHIP[L]) {
        b.def.forEach(u => (fleetSeen[L] = fleetSeen[L] || new Set()).add(u));
        inc((fleetSq[L] = fleetSq[L] || {}), b.def.join(','), wMine(b.season));
        if (b.season === fleetSeason) { (roundCaps[b.r] = roundCaps[b.r] || new Set()).add(L); (capRounds[L] = capRounds[L] || new Set()).add(b.r); }
      } else inc((myByLead[L] = myByLead[L] || {}), b.def.join(','), wMine(b.season));
    });
    S.myDefByLead = myByLead;
    // fleet defence: the capital ships you set most in your latest season (as many as you set in one round), with their usual line-ups
    S.myFleetByCap = {};
    Object.keys(fleetSq).forEach(c => (S.myFleetByCap[c] = top(fleetSq[c], 1)[0][0].split(',').filter(u => me.units[u])));
    const nFleets = Math.max(0, ...Object.values(roundCaps).map(x => x.size));
    S.fleetDetected = Object.keys(capRounds).sort((a, b) => capRounds[b].size - capRounds[a].size).slice(0, nFleets).flatMap(c => S.myFleetByCap[c]);
    S.myBattles = myHist.battles.filter(b => b.side === 'ATT').length;
    // the datacron they last ran on each defence, and with each attack team (sets rotate, so only the newest sighting counts)
    const epOf = b => +((b.r || '').match(/O(\d+)\//) || [0, 0])[1];
    S.maxEp = Math.max(0, ...oppHist.rounds.map(r => r.epoch));
    S.dcDef = {}; S.dcAtt = {};
    oppHist.battles.forEach(b => {
      const dc = b.side === 'DEF' ? b.ddc : b.adc;
      if (!dc) return;
      const map = b.side === 'DEF' ? S.dcDef : S.dcAtt, L = (b.side === 'DEF' ? b.def : b.att)[0], ep = epOf(b);
      if (!map[L] || ep > map[L].ep || (ep === map[L].ep && dc.t > map[L].dc.t)) map[L] = { ep, dc };
    });
    const wins = all.filter(b => b.win && b.banners).map(b => b.banners);
    S.defaultBan = wins.length ? mean(wins) : 60;
    // counters for every defence (seen and unseen)
    S.defs.forEach(d => (d.counters = counters(S, d.lead, d.squad)));
    S.unseen.forEach(d => (d.counters = counters(S, d.lead, d.squad)));
  }

  // blend their own history with swgoh.gg's counters page for one defence
  // With GAC Insight, each counter is read from battles where the attacker had a datacron like the one you'd bring
  // (none, level 1-5, or 6+ that works for that squad) against a defender with a datacron like theirs.
  // swgoh.gg win rates are higher than what one player really gets with one try (3.13.0). Checked on 924 first attacks from
  // the GAC histories of FireFight, one opponent and everyone they fought: rates averaging 97% were won 93% of the time,
  // 92% were won 83%, 84% were won 73%; under 70% they were about right. Fitted on log-odds, with a further cut when there
  // are under 100 battles or no figure for the exact squad (only its leader). Study: tools/gac-scout/win-study/RESULTS.md
  const WIN_FIT = { battles: 924, b: [0.177, 0.657, -0.23, -0.482] };
  const calWin = (p, n, exact) => { const q = Math.min(0.995, Math.max(0.005, p)), b = WIN_FIT.b; return sigm(b[0] + b[1] * Math.log(q / (1 - q)) + (n < 100 ? b[2] : 0) + (exact ? 0 : b[3])); };
  // ---------- relic levels (3.14.0) ----------
  // Measured on GAC Insight, Kyber, season 86 5v5: the 22 most used matchups split by relic level, both sides
  // (tools/gac-scout/relic-study). One average relic level moves the log-odds of a battle by 0.43, for attacker and
  // defender alike. A hold % is an average over everyone who set that squad, so what counts is how far your relics are from
  // the usual ones for that squad: usual level = 5.55 + 3.32 x the share of its battles where every unit was R7+.
  // att is smaller because the win % correction (calWin) shrinks differences between raw win rates by the same factor.
  const REL = { b: 0.427, att: 0.427 * WIN_FIT.b[1], p0: 5.55, p1: 3.32, def: 7.4, atk: 7.1 };
  // average relic of a squad. No difference was measured below R6, so R0 to R5 count as R6; a unit without relics counts as R4
  const relLv = (units, squad) => { const u = squad.map(x => units[x]).filter(x => x && !x.ship); return u.length ? mean(u.map(x => (x.relic == null ? 4 : Math.max(6, x.relic)))) : null; };
  const relGap = d => clamp(d, -3, 3);
  const relShift = (p, x) => { const q = clamp(p, 0.005, 0.995); return x ? sigm(Math.log(q / (1 - q)) + x) : p; };
  // a hold % for this squad as it would be at your relics
  const relHold = (c, h) => (c && c.rel ? relShift(h, c.rel.x) : h);
  function counters(S, defLead, defSquad) {
    const { me, H, G } = S;
    const hist = H[defLead] || {};
    const gRows = G[defLead] || [];
    const want = sqKey(defSquad);
    // the exact squad's own page when it was read, else whatever of it is on the leader's page
    const exact = ((S.GX && S.GX[ldKey(defSquad)]) || gRows).filter(r => r[4][0] === defLead && sqKey(r[4]) === want);
    const exN = exact.reduce((a, r) => a + r[0], 0);
    // GAC Insight (your league/division) and HotUtils counters are always for this exact defence squad
    const ins = S.INS && S.INS.ctr[ldKey(defSquad)];
    const insAll = ins ? Object.values(ins.b).flat() : [], insN = insAll.reduce((a, r) => a + r[0], 0);
    const src = insN >= 20 ? 'ins' : 'gg';
    const rows = src !== 'gg' ? insAll.map(r => [r[0], r[1], r[2], r[3], defSquad]) : defSquad.length > 1 && exN >= 20 ? exact : gRows.filter(r => r[4][0] === defLead);
    const byLead = rs => {
      const g = {};
      rs.forEach(([n, w, avg, att]) => {
        const o = (g[att[0]] = g[att[0]] || { n: 0, w: 0, ban: 0, banW: 0, squads: {}, rows: [] });
        o.n += n; o.w += n * w;
        if (avg) { o.ban += avg * n * w; o.banW += n * w; }
        inc(o.squads, att.join(','), n);
        o.rows.push([n, w, avg, sqKey(att)]);
      });
      return g;
    };
    const g = byLead(rows), fromGG = new Set();
    // Insight covers your division only: a counter it has no battles for is taken from swgoh.gg's all-league page for this
    // exact squad when that has 20+ battles, and labelled as swgoh.gg's
    if (src === 'ins') Object.entries(byLead(exact)).forEach(([a, o]) => { if (!g[a] && o.n >= 20) { g[a] = o; fromGG.add(a); } });
    const agg = rs => ({ n: rs.reduce((x, r) => x + r[0], 0), w: rs.reduce((x, r) => x + r[0] * r[1], 0), ban: rs.reduce((x, r) => x + (r[2] ? r[2] * r[0] * r[1] : 0), 0), banW: rs.reduce((x, r) => x + (r[2] ? r[0] * r[1] : 0), 0) });
    const theirDc = S.oppDcDef && S.oppDcDef[defLead];
    const leads = new Set([...Object.keys(hist), ...Object.keys(g)]);
    const out = [...leads].map(a => {
      const from = fromGG.has(a) ? 'gg' : src;
      const h = hist[a] || { n: 0, w: 0, myN: 0, myW: 0, squads: {}, ban: 0, banN: 0 };
      const gAll = g[a] || { n: 0, w: 0, ban: 0, banW: 0, squads: {}, rows: [] };
      const sq = {};
      Object.entries(h.squads).forEach(([k, v]) => inc(sq, k, v * 5));
      Object.entries(gAll.squads).forEach(([k, v]) => inc(sq, k, v));
      const variants = top(sq, 20).map(([k]) => k.split(','));
      const squad = variants.find(v => v.every(u => me.units[u])) || variants[0];
      const missing = squad.filter(u => !me.units[u]);
      const myLv = relLv(me.units, squad), theirLv = relLv(S.opp.units, defSquad);
      const sk = sqKey(squad);
      // your datacron for this squad (one not already on your defence)
      const myDc = from === 'ins' && !missing.length ? bestDc(me.dcs, squad, S.myDcRes) : null;
      // swgoh.gg numbers for this exact attacking squad when it has 20+ battles, otherwise for every squad with this leader
      const rate = key => {
        if (from !== 'ins') {
          const same = gAll.rows.filter(r => r[3] === sk), sameN = same.reduce((x, r) => x + r[0], 0);
          return sameN >= 20 ? { ...agg(same), gSquad: true, split: false } : { ...gAll, gSquad: false, split: false };
        }
        const bySq = insRowsFor(ins, key, r => ldKey(r[3]) === ldKey(squad));
        if (agg(bySq.rows).n >= 20) return { ...agg(bySq.rows), gSquad: true, split: bySq.split };
        const byLead = insRowsFor(ins, key, r => r[3][0] === a);
        return { ...agg(byLead.rows), gSquad: false, split: byLead.split };
      };
      const gg = rate(from === 'ins' ? bandKey(myDc ? myDc.band : 0) : null);
      const estOf = x => {
        const k = x.n ? Math.min(x.n, 30) : 2, raw = x.n ? (x.w + 1) / (x.n + 2) : 0.5;
        const prior = x.n && !SHIP[a] ? calWin(raw, x.n, x.gSquad) : raw;
        const base = clamp((h.w + k * prior) / (h.n + k), 0.005, 0.995);
        // relic gap, measured (see REL): about 7 points a level around 50%, less near the top
        return clamp(relShift(base, REL.att * delta), 0.02, 0.98);
      };
      const delta = !SHIP[a] && myLv && theirLv ? relGap(myLv - theirLv) : 0;
      const gRate = gg.n ? gg.w / gg.n : null;
      // the same counter without your datacron, used when the plan has already given that datacron to another battle
      const ggNo = myDc ? rate('none') : null;
      // a second-choice datacron, used when the plan has given the first one to another battle
      const myDc2 = myDc ? bestDc(me.dcs, squad, new Set([...(S.myDcRes || []), myDc.dc.id])) : null;
      const g2 = myDc2 ? rate(bandKey(myDc2.band)) : null, est2 = g2 ? estOf(g2) : null;
      const total = h.n + gg.n;
      return {
        lead: a, n: h.n, w: h.w, raw: h.n ? h.w / h.n : null, myN: h.myN, myW: h.myW, gN: gg.n, gRate, gSquad: gg.gSquad,
        squad, missing, own: !missing.length,
        ready: !missing.length && squad.every(u => { const x = me.units[u]; return x.ship ? x.stars >= 7 : x.relic != null && x.relic >= 5; }),
        myLv, delta, est: estOf(gg), estNo: ggNo ? estOf(ggNo) : null, gNoN: ggNo && (from !== 'ins' || ggNo.split) ? ggNo.n : 0, gNoRate: ggNo && ggNo.n ? ggNo.w / ggNo.n : null,
        myDc, myDc2, est2, n2: g2 && (from !== 'ins' || g2.split) ? g2.n : 0, rate2: g2 && g2.n ? g2.w / g2.n : null, theirDc, dcSplit: gg.split,
        conf: total >= 20 ? 'high' : total >= 6 ? 'med' : 'low', total,
        avgBan: h.banN ? h.ban / h.banN : gg.banW ? gg.ban / gg.banW : null,
        exact: src !== 'gg' || rows === exact, src: from, scope: from === 'ins' ? ins.scope : null, dFilt: from === 'ins' ? ins.dBand : undefined,
      };
    });
    return out.sort((x, y) => y.est - x.est || y.total - x.total);
  }

  // Insight readings for one squad: 'dc' (at the datacron strength it had when first read, cd.dcBand), 'no' (without a
  // datacron) and, when the datacrons were handed out differently afterwards, 'low' / 'high' (3.12.0).
  // insKey: which of them matches a squad carrying a datacron of this strength (0 = none)
  function insKey(cd, band) {
    if (cd.dcBand === undefined) return band || !cd.no ? 'dc' : 'no';
    const k = bandKey(band);
    return k === bandKey(cd.dcBand) ? 'dc' : k === 'none' ? 'no' : k;
  }
  // my defence candidates, scored against the attack teams they use
  // With GAC Insight, each squad is rated with the datacron you'd put on it (the best one of yours that works for it and
  // isn't already on your defence), and against each of their attack teams with or without the datacron they'd bring.
  // ---------- squads with too little 3v3 record to rate (3.20.0) ----------
  // A new leader (Embo & Keibu, season 87) has no 3v3 hold rate until a season has been played. Its 5v5 hold rate says
  // something about it: over leaders with both, log-odds of the 3v3 hold = a + b x log-odds of the 5v5 hold. Fitted per
  // league on HotUtils' daily copies; lo / hi are the 80% range of the misses. Tested by leaving each leader out: off by
  // 5.4 points in Kyber, against 7.2 for guessing the average (tools/gac-scout/untested-study). It is a rough guide, so
  // these squads are only shown as worth a test: they never enter the scores, the swaps or the attack plan.
  const UNTESTED = { KYBER: [-0.559, 0.676, -0.89, 0.54], AURODIUM: [-0.534, 0.65, -0.75, 0.52], CHROMIUM: [-0.357, 0.716, -0.74, 0.52], BRONZIUM: [-0.172, 0.844, -0.63, 0.46], CARBONITE: [0.01, 0.963, -0.65, 0.36] };
  function untestedHold(h, league) {
    const f = UNTESTED[league]; if (!f) return null;
    const q = clamp(h, 0.005, 0.995), z = f[0] + f[1] * Math.log(q / (1 - q));
    return { h: sigm(z), lo: sigm(z + f[2]), hi: sigm(z + f[3]) };
  }
  function untestedSquads(S) {
    if (!S.HU5 || !S.HU || !S.oppHist || S.oppHist.fmt !== '3v3') return [];
    const U = S.me.units, own = u => { const x = U[u]; return x && !x.ship && x.relic != null && x.relic >= 5 && !S.locked.has(u); };
    const known = new Set([...Object.values(S.HU.meta || {}), ...Object.values(S.metaSG || {})].map(m => m.u[0]));
    (S.all || []).forEach(b => known.add(b.def[0]));
    const L = {};
    Object.values(S.HU5.meta).forEach(m => { const k = m.u[0]; if (known.has(k) || !own(k)) return; const o = (L[k] = L[k] || { n: 0, w: 0, sq: [] }); o.n += m.n; o.w += m.n * m.h; o.sq.push(m); });
    return Object.entries(L).filter(([, o]) => o.n >= 1000).map(([lead, o]) => {
      // partners come from one squad that was really set in 5v5: first those your own live datacron for this leader names,
      // then those with an omicron, then the higher relic
      const dcs = (S.me.dcs || []).filter(dc => dcLive(dc) && dc.ab.some(t => t.type === 4 && t.id === lead)), named = new Set(dcs.flatMap(dc => dc.ab.filter(t => t.type === 4).map(t => t.id)));
      const sc = u => (named.has(u) ? 100 : 0) + (U[u].omis ? 20 : 0) + U[u].relic;
      const best = o.sq.map(m => m.u.slice(1).filter(own).sort((a, b) => sc(b) - sc(a) || (a < b ? -1 : 1))).filter(p => p.length >= 2)
        .sort((a, b) => sc(b[0]) + sc(b[1]) - sc(a[0]) - sc(a[1]))[0];
      const e = best && untestedHold(o.w / o.n, S.HU5.league);
      return e ? { squad: [lead, best[0], best[1]], others: best.slice(2), est: e.h, lo: e.lo, hi: e.hi, h5: o.w / o.n, n5: o.n, season5: S.HU5.season, dc: dcs.sort((a, b) => b.lv - a.lv)[0] || null } : null;
    }).filter(Boolean).sort((a, b) => b.est - a.est).slice(0, 3);
  }
  function defenceCandidates(S) {
    const { me, all, H, G, atts } = S;
    assignDcs(S);
    const ownR5 = u => { const x = me.units[u]; return x && !x.ship && x.relic != null && x.relic >= 5; };
    // history, by defence leader
    const C = {};
    all.forEach(b => {
      const L = b.def[0];
      const o = (C[L] = C[L] || { lead: L, n: 0, held: 0, squads: {}, myN: 0, myHeld: 0 });
      o.n++; if (!b.win) o.held++;
      inc(o.squads, b.def.join(','));
      if (b.myDef) { o.myN++; if (!b.win) o.myHeld++; }
    });
    const tot = Object.values(C).reduce((a, o) => [a[0] + o.held, a[1] + o.n], [0, 0]);
    const poolHold = tot[1] ? tot[0] / tot[1] : 0.25;
    const gAtts = atts.filter(a => !SHIP[a.lead]), attN = gAtts.reduce((a, o) => a + o.n, 0) || 1;
    // candidate squads: every meta defence you own at R5+, plus the squad you'd field for each leader in the histories
    // HotUtils' pasted league meta (whole league, live datacrons only) stands in for swgoh.gg's all-league squad meta,
    // and with GAC Insight on it is shown next to Insight's division hold % and used where Insight is thin
    const huMeta = S.HU ? S.HU.meta : null;
    const meta = huMeta || S.metaSG || {};
    const metaSrc = huMeta ? 'hu' : 'gg';
    // a squad missing from the meta list is rarely set or rarely holds: start it at the lower quartile of meta holds
    const mh = Object.values(meta).map(m => m.h).sort((a, b) => a - b);
    const floor = mh.length ? mh[Math.floor(mh.length / 4)] : poolHold;
    const cands = {};
    [...Object.values(meta), ...Object.values(S.metaSG || {})].forEach(m => { if (m.n >= 300 && m.u.every(ownR5)) cands[ldKey(m.u)] = m.u; });
    Object.values(C).forEach(o => {
      if (SHIP[o.lead]) return;
      const sq = top(o.squads, 10).map(([k]) => k.split(',')).find(x => x.every(u => me.units[u]));
      if (sq && !cands[ldKey(sq)]) cands[ldKey(sq)] = sq;
    });
    myDefSquads().forEach(sq => { cands[ldKey(sq)] = sq; });
    const myDefKeys = new Set(myDefSquads().map(ldKey));
    return Object.entries(cands).map(([key, squad]) => {
      const L = squad[0], o = C[L] || { n: 0, held: 0, myN: 0, myHeld: 0 };
      const cd = S.INS && S.INS.cand && S.INS.cand[key];
      // v = Insight battles for this squad with one datacron strength on it; without Insight, the older all-datacron sources
      const hu = huMeta ? huMeta[key] || null : null;
      // your relics against the usual ones for this squad
      const myLv = relLv(me.units, squad), popRead = S.relPop && S.relPop[key], pop = popRead != null ? popRead : REL.def;
      const rel = myLv == null ? null : { lv: myLv, usual: pop, read: popRead != null, x: REL.b * relGap(myLv - pop) };
      const mineAt = p => relShift(p, rel ? rel.x : 0);
      const variant = v => {
        // meta hold %: Insight for this exact squad when it has 50+ battles; HotUtils' league figure when Insight is thinner
        // than that (and says so); without Insight, the pasted HotUtils meta or swgoh.gg's squad meta
        const mt = v && v.n >= 50 ? { n: v.n, h: v.h, scope: v.scope, src: 'ins' }
          : hu ? { n: hu.n, h: hu.h, src: 'hu', insThin: v ? v.n : cd ? 0 : undefined }
          : !v && meta[key] ? { ...meta[key], src: metaSrc }
          : (S.metaSG || {})[key] ? { ...S.metaSG[key], src: 'gg', insThin: v ? v.n : cd ? 0 : undefined } : null;
        const mine = !v && S.HU && S.HU.mine[key];
        const oneAtt = lead => {
          if (v) {
            const k = S.oppDcAtt && S.oppDcAtt[lead] ? 'has' : 'none';
            return insRowsFor(v, k, r => r[3][0] === lead, 10).rows;
          }
          return (mine ? mine.map(r => [r[0], r[1], r[2], r[3], squad]) : (G[L] || []).filter(r => r[4][0] === L)).filter(r => r[3][0] === lead);
        };
        const gRows = v ? Object.values(v.b).flat() : mine ? mine.map(r => [r[0], r[1], r[2], r[3], squad]) : (G[L] || []).filter(r => r[4][0] === L);
        const gN = gRows.reduce((a, r) => a + r[0], 0), gW = gRows.reduce((a, r) => a + r[0] * r[1], 0);
        const gHold = gN ? 1 - gW / gN : null;
        // the starting point is the meta hold rate for this exact squad (up to 200 battles' weight); then leader-level data; then the pool
        const base = mt ? mineAt(mt.h) : gN ? mineAt((gN - gW + 10 * floor) / (gN + 10)) : floor;
        const K = mt ? Math.min(mt.n, 200) : gN ? Math.min(gN, 30) : 20;
        const prior = (o.held + K * base) / (o.n + K);
        const vs = gAtts.map(a => {
          const h = (H[L] || {})[a.lead], n = h ? h.n : 0, held = h ? h.n - h.w : 0;
          const ga = oneAtt(a.lead);
          const gaN = ga.reduce((x, r) => x + r[0], 0), gaW = ga.reduce((x, r) => x + r[0] * r[1], 0);
          const k = gaN ? Math.min(gaN, 30) : 2, 
            // this attack team's own relics against the usual attacker's: stronger relics on it lower your hold
            aLv = relLv(S.opp.units, (top(a.squads, 1)[0] || [''])[0].split(',')), aX = aLv == null ? 0 : -REL.b * relGap(aLv - REL.atk),
            p0 = relShift(gaN ? (mineAt((gaN - gaW) / gaN) * gaN + 2 * prior) / (gaN + 2) : prior, aX);
          return { lead: a.lead, n, held, gN: gaN, gHold: gaN ? 1 - gaW / gaN : null, p: (held + k * p0) / (n + k), weight: a.n / attN, theirDc: !!(S.oppDcAtt && S.oppDcAtt[a.lead]) };
        });
        // half the score is how it holds in general (meta), half how it holds against this opponent's attack teams
        const vsScore = gAtts.length ? vs.reduce((x, v) => x + v.p * v.weight, 0) : prior;
        return { mt, gN, gHold, prior, score: 0.5 * prior + 0.5 * vsScore, vs, exactVs: !!(v || mine) };
      };
      const onDef = myDefKeys.has(key), usesDef = !onDef && squad.some(u => S.locked && S.locked.has(u));
      const myX = onDef ? (S.myDefDc && S.myDefDc[key]) || null : bestDc(me.dcs, squad, S.myDcRes);
      // the reading for the datacron it has now; if that strength was never read, the squad falls back to HotUtils or the
      // swgoh.gg squads page rather than showing another strength's figure as its own
      const aKey = cd ? insKey(cd, myX ? myX.band : 0) : null;
      const aV = cd ? cd[aKey] || (aKey === 'dc' ? cd.no : null) || null : null;
      const A = variant(aV);
      // without-datacron rating: Insight's no-datacron battles; if that read failed, fall back to the non-Insight meta
      // (HotUtils or swgoh.gg squads page) so a "rated without it" line never shows the with-datacron figure
      const noV = myX && cd ? cd[cd.dcBand === undefined ? 'no' : insKey(cd, 0)] || null : null;
      const B = myX && cd ? (noV ? variant(noV) : Object.assign(variant(null), { fallback: true })) : null;
      const evidence = o.n + A.gN + (A.mt ? A.mt.n : 0);
      return {
        rel, lead: L, n: o.n, held: o.held, myN: o.myN, myHeld: o.myHeld, squad, prior: A.prior, gN: A.gN, gHold: A.gHold, score: A.score,
        meta: A.mt || null, metaSrc: A.mt ? A.mt.src : 'gg', hu, sg: (S.metaSG || {})[key] || null, sgAlt: sgAlt(squad), exactVs: A.exactVs,
        vs: A.vs.filter(v => v.n || v.gN).sort((a, b) => b.weight - a.weight), vsAll: A.vs,
        dc: myX, onDef, usesDef, dBand: cd ? (!aV ? null : aV === cd.no && !('dBand' in aV) ? 0 : aV.dBand) : undefined, no: B ? { dBand: noV ? noV.dBand : null, score: B.score, prior: B.prior, meta: B.mt, fallback: !!B.fallback, vsAll: B.vs, vs: B.vs.filter(v => v.n || v.gN).sort((a, b) => b.weight - a.weight) } : null,
        conf: evidence >= 20 ? 'high' : evidence >= 6 ? 'med' : 'low', hasGL: squad.some(u => me.units[u] && me.units[u].gl),
      };
    }).sort((a, b) => b.score - a.score);
  }

  // ---------- their actual defence, ticked in game ----------
  // Ticks are kept per opponent for the current event. Once any are ticked, the attack plan, their datacrons and the
  // defence package use only the ticked teams instead of guessing from their history.
  const seenEntry = () => { const e = S && S.opp && (store.theirSeen || {})[S.opp.ally]; return e && Date.now() - e.t < 7 * DAY && (!EVSTART || !e.ev || e.ev === EVSTART) && (!e.fmt || e.fmt === S.oppHist.fmt) ? e : null; };
  const seenSet = () => new Set((seenEntry() || {}).leads || []);
  // every squad they have ever set on defence (no cap), then unseen roster teams. Fleets aren't ticked: the plan adds their usual fleets itself
  const seenPool = () => [...(S.defs || []).filter(d => !d.ships), ...(S.unseen || [])];
  const usualFleets = () => (S.defs || []).filter(d => d.ships && (d.likely >= 0.1 || d.recent));
  function setSeen(leads) {
    const all = store.theirSeen = store.theirSeen || {};
    Object.keys(all).forEach(k => { if (Date.now() - all[k].t > 7 * DAY) delete all[k]; });
    if (leads.length) all[S.opp.ally] = { t: Date.now(), ev: EVSTART || 0, fmt: S.oppHist.fmt, leads }; else delete all[S.opp.ally];
    save();
  }

  // ticks change which datacrons their attack teams have left, and so how your squads rate against them: rate, then plan
  const replan = () => { S.defCands = defenceCandidates(S); plan(S); };

  // ---------- plans ----------
  // which datacrons are where: yours on your defence, and the best fit for each of their teams
  // what a datacron measurably adds to a squad's hold in your division (Insight with it minus without it), or null
  // when either figure is missing or under 50 battles
  function dcGain(sq) {
    const cd = S && S.INS && S.INS.cand && S.INS.cand[ldKey(sq)];
    if (!cd || !cd.dc || !cd.no || cd.dc.n < 50 || cd.no.n < 50 || !cd.dc.dBand || cd.no.dBand !== 0 || cd.dc.scope !== cd.no.scope) return null;
    return { gain: cd.dc.h - cd.no.h, with: cd.dc, without: cd.no };
  }
  function assignDcs(S) {
    const { me, opp } = S;
    S.myDcRes = new Set();
    // each squad on your defence gets one datacron, never shared: first those whose character tier names one of its
    // units, then the best of what's left. All of them are kept out of the attack plan.
    S.myDefDc = {};
    const taken = new Set(), sqs = myDefSquads();
    const named = sq => (me.dcs || []).filter(dc => dcLive(dc) && dc.ab.some(t => t.type === 4 && sq.includes(t.id))).length;
    const fits = sq => (me.dcs || []).filter(dc => dcLive(dc) && dcFit(dc, sq).band).length;
    // v3.11.0: squads a datacron measurably helps most (Insight hold with it minus without it) choose first; squads
    // without both figures count as the middle of those that have them
    const gains = {}; sqs.forEach(sq => { const g = dcGain(sq); if (g) gains[ldKey(sq)] = g.gain; });
    const gv = Object.values(gains).sort((a, b) => a - b), mid = gv.length ? gv[Math.floor(gv.length / 2)] : 0;
    const gainK = sq => (ldKey(sq) in gains ? gains[ldKey(sq)] : mid);
    [...sqs].sort((a, b) => gainK(b) - gainK(a) || named(a) - named(b)).forEach(sq => {
      const own = (me.dcs || []).filter(dc => dcLive(dc) && !taken.has(dc.id) && dc.ab.some(t => t.type === 4 && sq.includes(t.id)));
      const x = own.length ? bestDc(own, sq) : null;
      if (x) { S.myDefDc[ldKey(sq)] = x; taken.add(x.dc.id); }
    });
    sqs.filter(sq => !S.myDefDc[ldKey(sq)]).sort((a, b) => gainK(b) - gainK(a) || fits(a) - fits(b) || (bestDc(me.dcs, b, taken) || { band: 0 }).band - (bestDc(me.dcs, a, taken) || { band: 0 }).band).forEach(sq => {
      const x = bestDc(me.dcs, sq, taken);
      if (x) { S.myDefDc[ldKey(sq)] = x; taken.add(x.dc.id); }
    });
    taken.forEach(id => S.myDcRes.add(id));
    // theirs: the best fit for each of their likely defences in turn, then their attack teams from what's left
    const used = new Set();
    S.oppDcDef = {}; S.oppDcAtt = {};
    const defDc = d => { if (d.ships || S.oppDcDef[d.lead]) return; const x = bestDc(opp.dcs, d.squad, used); if (x) { used.add(x.dc.id); S.oppDcDef[d.lead] = x; } };
    const slots = Object.entries(slotCounts().zones).filter(([z]) => z !== 'Fleet').reduce((a, [, n]) => a + n, 0) || 99, busyU = new Set(), likely = [], seenL = seenSet();
    (seenL.size ? seenPool().filter(d => seenL.has(d.lead)) : (S.defs || []).filter(d => d.likely >= 0.1 || d.recent)).filter(d => !d.ships).forEach(d => { if (likely.length < slots && !d.squad.some(u => busyU.has(u))) { likely.push(d); d.squad.forEach(u => busyU.add(u)); } });
    likely.forEach(defDc);
    (S.atts || []).forEach(a => {
      const sq = top(a.squads, 1)[0][0].split(',');
      const x = bestDc(opp.dcs, sq, used);
      if (x) { used.add(x.dc.id); S.oppDcAtt[a.lead] = x; }
    });
    [...(S.defs || []), ...(S.unseen || [])].forEach(defDc);
  }

  // undefined: the pick doesn't lean on a datacron; null: it does, and no backup was found; else { c, est, n }
  function backupFor(p, taken, blocked) {
    const c0 = p.pick, needs = c0.estNo == null || c0.gNoN < 20 || c0.estNo <= p.est - 0.05;
    if (!needs) return undefined;
    const busy = new Set([...[...taken].filter(u => !c0.squad.includes(u)), ...blocked]);
    let best = null;
    (p.d.counters || []).forEach(c => {
      if (c === c0 || c.lead === c0.lead || !c.own || c.squad.some(u => busy.has(u))) return;
      const o = !c.myDc ? { c, est: c.est, n: c.total } : c.estNo != null && c.gNoN >= 20 ? { c, est: c.estNo, n: c.gNoN + c.n } : null;
      if (o && o.n && (!best || o.est > best.est)) best = o;
    });
    return best;
  }
  // the riskiest likely battles get a second team to hold back in case the first attack fails: units no other planned
  // attack, your defence or a suggested defence needs, and no two held-back teams share a unit. Rated without a datacron, against a fresh team.
  function holdBack(S, taken, blocked, max = 3) {
    let left = max;
    const busy = new Set([...taken, ...blocked]);
    S.plan.forEach(p => { p.cleanup = null; if (p.backup) p.backup.c.squad.forEach(u => busy.add(u)); });
    S.plan.filter(p => p.pick && !p.d.ships && !p.backup && p.est < 0.9).map(p => ({ p, r: (p.d.likely ?? 1) * (1 - p.est) })).sort((a, b) => b.r - a.r).forEach(({ p }) => {
      if (!left) return;
      let best = null;
      (p.d.counters || []).forEach(c => {
        if (c.lead === p.pick.lead || !c.own || c.squad.some(u => busy.has(u))) return;
        const o = !c.myDc ? { c, est: c.est, n: c.total } : c.estNo != null ? { c, est: c.estNo, n: c.gNoN + c.n } : null;
        if (o && o.n >= 20 && o.est >= 0.5 && (!best || o.est > best.est)) best = o;
      });
      if (best) { left--; p.cleanup = best; best.c.squad.forEach(u => busy.add(u)); }
    });
  }
  const cleanupH = p => (p.cleanup ? `<div class="sub">Hold back in case it fails: ${esc(p.cleanup.c.squad.map(nm).join(' / '))} (${pct(p.cleanup.est)} against a fresh team)</div>` : '');
  const backupH = p => p.backup === undefined ? '' : `<div class="sub">Backup without a datacron: ${p.backup ? `${esc(p.backup.c.squad.map(nm).join(' / '))} ${pct(p.backup.est)} (${kNum(p.backup.n)} battles)` : 'none found'}</div>`;
  // Branch and bound over counters AND their datacrons together (3.11.1: before this each counter always took its first
  // free datacron, so a datacron that barely helped one battle could be used up while another battle needed it far more).
  // opts[i]: counters to try for battle i; wts[i]: its weight; val(c, x): a counter's rating with datacron x (null = none);
  // dcAlts(c, busy): datacron choices to try. Starts from `start` (a valid plan) and stops after 2 million nodes.
  // A datacron no later battle could use is just taken, and one that doesn't raise the rating is never spent (3.12.0).
  function searchPicks(opts, wts, val, dcAlts, start, quick, cap = 2e6) {
    const N = opts.length, none = new Set();
    const alts = opts.map(o => new Map(o.map(c => [c, dcAlts(c, none).map(x => ({ x, v: val(c, x) })).sort((a, b) => b.v - a.v)])));
    const later = Array.from({ length: N + 1 }, () => new Set()); // datacrons that battles from i on could use
    for (let i = N - 1; i >= 0; i--) { later[i + 1].forEach(d => later[i].add(d)); alts[i].forEach(l => l.forEach(a => a.x && later[i].add(a.x.dc.id))); }
    const ub = opts.map((o, i) => Math.max(0, ...o.map(c => alts[i].get(c)[0].v)) * wts[i]);
    const tail = new Array(N + 1).fill(0);
    for (let i = N - 1; i >= 0; i--) tail[i] = tail[i + 1] + ub[i];
    let best = start || { score: -1, pick: new Array(N).fill(null), dc: new Array(N).fill(null) }, nodes = 0;
    const used = new Set(), usedDc = new Set(), cur = [], curDc = [];
    (function go(i, sc) {
      if (sc + tail[i] <= best.score + 1e-9 || ++nodes > cap) return;
      if (i === N) { best = { score: sc, pick: [...cur], dc: [...curDc] }; return; }
      for (const c of opts[i]) {
        if (c.squad.some(u => used.has(u))) continue;
        c.squad.forEach(u => used.add(u));
        for (const { x, v } of alts[i].get(c)) {
          if (x && usedDc.has(x.dc.id)) continue;
          if (x) usedDc.add(x.dc.id);
          cur.push(c); curDc.push(x);
          go(i + 1, sc + v * wts[i]);
          cur.pop(); curDc.pop();
          if (x) usedDc.delete(x.dc.id);
          // the options are best first: a lower one can only help by leaving this datacron to a later battle
          if (quick || !x || !later[i + 1].has(x.dc.id)) break;
        }
        c.squad.forEach(u => used.delete(u));
      }
      cur.push(null); curDc.push(null); go(i + 1, sc); cur.pop(); curDc.pop();
    })(0, 0);
    return { best, nodes };
  }
  // each squad swapped out frees its datacron for the squads coming in. Starts from a clean slate every time, so it can
  // be run again when a swap is dropped: before 3.12.0 a squad could keep a datacron borrowed from one that stayed.
  function loanFreed(S, swaps) {
    (S.defPlan || []).forEach(c => { if (c.pre) { Object.assign(c, c.pre); delete c.pre; } });
    const freed = new Set(swaps.map(x => (S.myDefDc || {})[ldKey(x.out.squad)]).filter(Boolean).map(x => x.dc.id));
    if (!freed.size) return;
    const busy = new Set([...(S.busyDc || [])].filter(id => !freed.has(id)));
    swaps.forEach(({ in: c }) => {
      if (!c.dc || c.useDc) return; // rated with a datacron only when Insight has battles at that strength
      const x = bestDc(S.me.dcs, c.squad, busy);
      // only when the with-datacron rating is at least as good as the one the swap was decided on
      if (x && x.band === c.dc.band && c.score >= (c.eff ?? 0)) { c.pre = { dc: c.dc, useDc: c.useDc, eff: c.eff }; c.dc = x; c.useDc = true; c.eff = c.score; busy.add(x.dc.id); }
    });
  }
  const AOD_MIN = 0.15;
  // skip: teams already tried on defence in this run and turned down by the swap or package check (see "attack or defence")
  function plan(S, skip = new Set()) {
    likelyModel(S); // again now the meta hold % has loaded
    assignDcs(S);
    S.defs.forEach(d => (d.counters = counters(S, d.lead, d.squad)));
    S.unseen.forEach(d => (d.counters = counters(S, d.lead, d.squad)));
    const blocked = new Set([...S.locked, ...S.fleet]);
    // a counter's datacron: its first choice if free, else its second choice, else none (and the matching estimate)
    const pickDc = (c, busy) => (c.myDc && !busy.has(c.myDc.dc.id) ? c.myDc : c.myDc2 && !busy.has(c.myDc2.dc.id) ? c.myDc2 : null);
    // every datacron choice for a counter in the joint search: its first choice, its second choice (each if free) or none
    const dcAlts = (c, busy) => [c.myDc, c.myDc2].filter(x => x && !busy.has(x.dc.id)).concat([null]);
    const estX = (c, x) => (!c.myDc || x === c.myDc ? c.est : x && x === c.myDc2 && c.est2 != null ? c.est2 : c.estNo != null ? c.estNo : c.est);
    const val = (c, x = c.myDc) => (S.rank === 'banners' ? estX(c, x) * (c.avgBan || S.defaultBan) : estX(c, x));
    const seen = seenSet();
    const defs = seen.size ? [...seenPool().filter(d => seen.has(d.lead)), ...usualFleets()] : S.defs.filter(d => d.likely >= 0.1 || d.recent || S.defs.length <= 12).slice(0, 18);
    const wt = d => (seen.size ? 1 : d.likely); // ticked in game: certain
    // the best attack plan that leaves the units in `off` alone. quick: first datacron choices only, to compare plans
    // (at most 20,000 steps each, starting from `from`, the plan it is compared with, minus the units now off limits)
    const solve = (off, quick, from) => {
      const free = defs.map(d => d.counters.filter(c => c.own && !c.squad.some(u => off.has(u))).sort((a, b) => val(b) - val(a)));
      // Choose counters for ALL their likely defences together (before 3.8.2 only the 9 most likely were searched and the
      // rest filled one at a time, so a 94% team could take the counter a 90% team needed far more: Pyxroy's Ahsoka took
      // Supreme Leader Kylo Ren at 89% and left Baylan with a 43% counter, when SLKR beats that Baylan 99%).
      // Branch and bound: each defence tries its best free counters (7 if it's likely or ticked, 4 if not) or none; a branch
      // stops as soon as even the best possible remaining picks can't beat the best plan found, which starts from a
      // one-at-a-time plan.
      const opts = free.map((f, i) => f.slice(0, wt(defs[i]) >= 0.5 ? 7 : 4));
      const N = defs.length;
      let best = { score: -1, pick: [], dc: [] };
      const used = new Set(), usedDc = new Set();
      // starting point: one at a time, most likely first
      (() => {
        let sc = 0; const pk = [], dx = [];
        const kept = from ? from.best.pick.map(c => (c && !c.squad.some(u => off.has(u)) ? c : null)) : [], keptU = new Set(kept.filter(Boolean).flatMap(c => c.squad));
        opts.forEach((o, i) => {
          const c = kept[i] || o.find(c => !c.squad.some(u => used.has(u) || keptU.has(u)));
          const x = c ? pickDc(c, usedDc) : null;
          if (c) { c.squad.forEach(u => used.add(u)); if (x) usedDc.add(x.dc.id); sc += val(c, x) * wt(defs[i]); }
          pk.push(c || null); dx.push(x);
        });
        best = { score: sc, pick: pk, dc: dx };
        used.clear(); usedDc.clear();
      })();
      // a quick search with each counter's first free datacron, then the full one starting from that plan
      best = searchPicks(opts, defs.map(wt), val, dcAlts, best, true, quick ? 2e4 : 2e6).best;
      const R = quick ? { best, nodes: 0 } : searchPicks(opts, defs.map(wt), val, dcAlts, best);
      best = R.best;
      const nodes = R.nodes;
      if (!quick) S.planSearch = { nodes, complete: nodes <= 2e6, defences: N, countersTried: opts.map(o => o.length) };
      const taken = new Set(best.pick.filter(Boolean).flatMap(c => c.squad));
      const takenDc = new Set(best.dc.filter(Boolean).map(x => x.dc.id));
      // then give every defence still without a counter the best one that only uses units nobody else needs
      for (let i = 0; i < defs.length; i++) {
        if (best.pick[i]) continue;
        const busyNow = new Set([...takenDc, ...S.myDcRes]);
        const c = free[i].filter(c => !c.squad.some(u => taken.has(u))).sort((a, b) => val(b, pickDc(b, busyNow)) - val(a, pickDc(a, busyNow)))[0];
        best.pick[i] = c || null;
        best.dc[i] = c ? pickDc(c, new Set([...takenDc, ...S.myDcRes])) : null;
        if (c) { c.squad.forEach(u => taken.add(u)); if (best.dc[i]) takenDc.add(best.dc[i].dc.id); }
      }
      const wins = best.pick.reduce((a, c, i) => a + (c ? estX(c, best.dc[i] || null) * wt(defs[i]) : 0), 0);
      return { free, best, taken, takenDc, wins };
    };
    // Attack or defence (3.15.0). Before this, attacks were picked first and defence got what was left: The Mandalorian and
    // Grogu (86% hold in 3v3) were kept for a 42% attack. Now a team the attack plan uses goes on defence instead when that
    // is worth more: the holds it adds over the squad it would replace, against the wins the best other attack plan loses.
    // Both are counted in battles won, and it must be clear (AOD_MIN), because a team on defence is also one spare fewer
    // when an attack fails. Not once their board is ticked: by then your
    // defence is locked in. "Keep Galactic Legends for attack" still wins if it's on.
    S.defCands.forEach(c => { delete c.useDc; delete c.eff; delete c.pre; if (c.dc0) c.dc = c.dc0; else c.dc0 = c.dc; });
    const slots = Object.entries(slotCounts().zones).filter(([z]) => z !== 'Fleet').reduce((a, [, n]) => a + n, 0) || 99;
    const full = myDefSquads().length >= slots || (slots === 99 && myDefSquads().length > 0);
    const reserve = [], offAtt = () => new Set([...blocked, ...reserve.flatMap(x => x.c.squad)]);
    const rate = (c, busy) => (c.dc && busy.has(c.dc.dc.id) && c.no ? c.no.score : c.score);
    if (!seen.size) {
      const no = swapNo(), mine = S.defCands.filter(c => c.onDef).sort((a, b) => effS(a) - effS(b)), gone = new Set();
      const open = c => !c.onDef && !(S.keepGL && c.hasGL) && !skip.has(ldKey(c.squad)) && !c.squad.some(u => offAtt().has(u)) && enough(c);
      let A = solve(blocked, true);
      while (reserve.length < 4) {
        const busyDc = new Set([...S.myDcRes, ...A.takenDc]), offA = offAtt();
        // what it would replace: the weakest placed squad a swap would be allowed for, or with room left the weakest squad
        // that would fill the last free place
        let last = 0.1;
        if (!full) {
          const u = new Set([...A.taken, ...offA]), v = [];
          for (const c of S.defCands.filter(c => !c.onDef && !(S.keepGL && c.hasGL)).sort((a, b) => b.score - a.score)) { if (c.squad.some(x => u.has(x))) continue; c.squad.forEach(x => u.add(x)); v.push(rate(c, busyDc)); }
          last = v[Math.max(0, slots - myDefSquads().length - reserve.length - 1)] ?? 0.1;
        }
        const tries = S.defCands.filter(c => open(c) && c.squad.some(u => A.taken.has(u))).map(c => {
          const v = rate(c, S.myDcRes), w = full ? mine.find(m => !gone.has(m) && v >= effS(m) + 0.03 && metaBeats(c, m) && !no.has(ldKey(m.squad) + '|' + ldKey(c.squad))) : null;
          return { c, w, v, gain: full ? (w ? v - effS(w) : 0) : v - last };
        }).filter(x => x.gain > AOD_MIN).sort((a, b) => b.gain - a.gain).slice(0, 5);
        let pick = null;
        for (const x of tries) {
          if (pick && x.gain <= pick.gain - pick.loss) break;
          const B = solve(new Set([...offA, ...x.c.squad]), true, A), loss = Math.max(0, A.wins - B.wins);
          if (x.gain - loss > AOD_MIN && (!pick || x.gain - loss > pick.gain - pick.loss)) pick = { ...x, loss, B };
        }
        if (!pick) break;
        // the attack it would otherwise have been used in, for the explanation
        const at = A.best.pick.findIndex(p => p && p.squad.some(u => pick.c.squad.includes(u)));
        reserve.push({ c: pick.c, gain: pick.gain, loss: pick.loss, hold: pick.v, was: at >= 0 ? { vs: defs[at].lead, est: estX(A.best.pick[at], A.best.dc[at] || null) } : null });
        if (pick.w) gone.add(pick.w);
        A = pick.B;
      }
    }
    S.reserve = reserve;
    const blockedAtt = offAtt();
    const { free, best, taken, takenDc } = solve(blockedAtt);
    S.plan = defs.map((d, i) => {
      const p = best.pick[i];
      const clash = !p && (free[i][0] || d.counters.find(c => c.own));
      return { d, pick: p, dcOn: !!best.dc[i], dcX: best.dc[i] || null, est: p ? estX(p, best.dc[i] || null) : null, clash, clashWith: clash ? clash.squad.filter(u => taken.has(u) || blockedAtt.has(u)) : [] };
    });
    // a pick whose estimate leans on your datacron (rated with it, and without it clearly lower or unknown) gets a backup:
    // the best other owned counter whose win % doesn't need a datacron, using no unit from another battle or your defence
    S.plan.forEach(p => { p.backup = undefined; if (p.pick && p.dcX) p.backup = backupFor(p, taken, blockedAtt); });
    // suggested defence, kept clear of the attack plan, my placed defence and each other; a datacron goes to one team only
    const busy = new Set([...taken, ...blocked]);
    const busyDc = new Set([...S.myDcRes, ...takenDc]);
    S.defPlan = [];
    const first = new Set(reserve.map(x => x.c)); // teams taken off attack for this come first
    const pool_ = S.defCands.filter(c => !c.onDef && !(S.keepGL && c.hasGL));
    while (S.defPlan.length < 8) {
      let pick = null;
      const due = pool_.filter(c => first.has(c) && !S.defPlan.includes(c));
      for (const c of due.length ? due : pool_) {
        if (S.defPlan.includes(c) || c.squad.some(u => busy.has(u))) continue;
        let dcOk = c.dc && !busyDc.has(c.dc.dc.id), alt = null;
        // first choice taken: a free datacron of the same strength gives the same Insight figure; without an Insight
        // figure the rating doesn't depend on strength, so the best free one will do
        if (c.dc && !dcOk) { alt = bestDc(S.me.dcs, c.squad, busyDc); if (alt && (c.dBand === undefined || alt.band === c.dc.band)) dcOk = true; else alt = null; }
        const eff = c.dc && !dcOk && c.no ? c.no.score : c.score;
        if (!pick || eff > pick.eff) pick = { c, eff, dcOk, alt };
      }
      if (!pick) break;
      pick.c.squad.forEach(u => busy.add(u));
      if (pick.alt) pick.c.dc = pick.alt;
      if (pick.dcOk) busyDc.add(pick.c.dc.dc.id);
      pick.c.useDc = !!pick.dcOk; pick.c.eff = pick.eff;
      S.defPlan.push(pick.c);
    }
    // the keep/remove/add decision is made once here, then a squad swapped out frees its datacron for the one coming in
    S.review = null;
    try {
      S.busyDc = busyDc;
      loanFreed(S, (S.review = defReview()).swaps);
    } catch (e) { console.warn('[GAC Scout+] freed datacrons', e); }
    try { packageSim(S); } catch (e) { S.pkg = null; console.warn('[GAC Scout+] package', e); }
    // a team taken off attack that the checks above then turned down goes back to attack
    if (full && S.review) {
      const lost = reserve.filter(x => !S.review.swaps.some(w => w.in === x.c));
      if (lost.length) { lost.forEach(x => skip.add(ldKey(x.c.squad))); return plan(S, skip); }
    }
    // last, so a team held back is never also one to put on defence: the squads being swapped in, or all the suggested ones
    // while your defence isn't full yet
    const wanted = myDefSquads().length < slots ? S.defPlan : ((S.review && S.review.swaps) || []).map(x => x.in);
    holdBack(S, [...taken, ...reserve.flatMap(x => x.c.squad), ...wanted.flatMap(c => c.squad)], blocked);
  }

  // ---------- guild only (3.21.0) ----------
  // Runs only for members of these swgoh.gg guilds, checked on every scout against the account signed in to swgoh.gg, not
  // the ally code typed in the box. The guild's id is used because its name can change. This stops casual sharing; it is
  // not a security barrier, since the source is public.
  const GUILDS = ['M09pPLnpTVCIOoYqwV6rNQ']; // ANZGC
  const ALLOW = ['456752632']; // always allowed: Sean, so a guild change can't lock him out
  // The signed-in ally code, from swgoh.gg's own account menu on the page (no request): the profile link next to "log out".
  // Only a few levels up, so another player's profile page can never be mistaken for it. null = not signed in, '' = no ally code linked.
  function signedAlly(doc) {
    const outs = [...doc.querySelectorAll('a[href*="/accounts/logout"]')];
    if (!outs.length) return null;
    for (const o of outs) {
      for (let e = o.parentElement, i = 0; e && i < 5; e = e.parentElement, i++) {
        const m = [...e.querySelectorAll('a[href^="/p/"]')].map(a => String(a.getAttribute('href')).match(/^\/p\/(\d{9})\/$/)).find(Boolean);
        if (m) return m[1];
      }
    }
    return '';
  }
  const inGuild = p => !!p && (ALLOW.includes(String(p.ally)) || GUILDS.includes(p.guildId));
  const GUILDMSG = {
    out: 'GAC Scout+ is for ANZGC members. Sign in to swgoh.gg with your own account, reload this page, then click the bookmark again.',
    link: 'GAC Scout+ is for ANZGC members. Your swgoh.gg account has no ally code linked, so it can\'t check your guild. Link yours in your swgoh.gg settings, reload this page, then click the bookmark again.',
    gone: a => `GAC Scout+ is for ANZGC members, and swgoh.gg has no profile for your linked ally code (${fmtAlly(a)}), so it can't check your guild. Sync your profile on swgoh.gg, then try again.`,
    no: p => `GAC Scout+ is for ANZGC members, and swgoh.gg shows ${esc(p.name)} in ${p.guild ? esc(p.guild) : 'no guild'}. Just joined? Update your profile on swgoh.gg, then try again.`,
  };

  // ---------- run ----------
  const loadNote = () => [
    fails.n && `${fails.n} swgoh.gg page${fails.n === 1 ? '' : 's'} didn't load (error ${esc(Object.keys(fails.codes).join(', '))}), so this report is missing some battles. Press Scout again in a minute to fill the gaps.`,
    fails.odd && `${fails.odd} swgoh.gg page${fails.odd === 1 ? '' : 's'} loaded but couldn't be read, so this report is incomplete. swgoh.gg may have changed its pages: tell FireFight.`,
  ].filter(Boolean).join(' ');
  let S = null, S0_sets = {};
  async function run(oppAlly) {
    const myAlly = digits($('#me').value);
    if (!/^\d{9}$/.test(myAlly)) return status('Enter your own 9-digit ally code first. It is remembered in this browser.', true);
    if (!/^\d{9}$/.test(oppAlly)) return status('Enter a 9-digit ally code for your opponent.', true);
    if (oppAlly === myAlly) return status("That's your own ally code. Enter your opponent's.", true);
    MY = myAlly; store.myAlly = myAlly; store.lastOpp = oppAlly; save();
    $('#go').disabled = true; $('#out').innerHTML = ''; $('#tabs').innerHTML = '';
    fails.n = 0; fails.codes = {}; fails.waited = 0; fails.slow = 0; fails.odd = 0;
    const blockedMsg = what => {
      const codes = Object.keys(fails.codes).join(', ');
      return `swgoh.gg wouldn't give me ${what}${codes ? ` (error ${esc(codes)})` : ''}. Reload this swgoh.gg page, complete any "checking your browser" step, sign in to swgoh.gg if it asks you to, then click the bookmark again.`;
    };
    try {
      status('Checking your guild…');
      // the account menu is filled in shortly after the page loads
      let signed = signedAlly(document);
      for (let i = 0; !signed && i < 6; i++) { await sleep(500); signed = signedAlly(document); }
      if (!signed) return status(signed === null ? GUILDMSG.out : GUILDMSG.link, true);
      const acct = await loadRoster(signed);
      if (!acct) return status(fails.n ? blockedMsg('your profile, so I can\'t check your guild') : GUILDMSG.gone(signed), true);
      if (!inGuild(acct)) return status(GUILDMSG.no(acct), true);
      status('Loading unit names and both rosters…');
      await loadUnits();
      S0_sets = await loadSets();
      const [me, opp] = await Promise.all([signed === myAlly ? acct : loadRoster(myAlly), loadRoster(oppAlly)]);
      if (!opp || !me) {
        if (fails.n) return status(blockedMsg('the rosters'), true);
        return status(!opp ? `Couldn't find a player with ally code ${fmtAlly(oppAlly)} on swgoh.gg. Check the code. A player who has never been synced to swgoh.gg can't be scouted.`
          : `Couldn't find your ally code (${fmtAlly(myAlly)}) on swgoh.gg. Check it in the "Your ally code" box.`, true);
      }
      // Format: what's picked at the top, else the GAC event running now, else (no event running) their last finished event
      const cfg = gacConfig(), pickFmt = $('#fmt').value || undefined, live = pickFmt ? null : liveFormat(cfg);
      const wantFmt = pickFmt || live || undefined;
      const oppHist = await loadHistory(oppAlly, wantFmt);
      if (oppHist.failed) return status(fails.odd && !fails.n ? loadNote() : blockedMsg(`${esc(opp.name)}'s GAC history`), true);
      const myHist = await loadHistory(myAlly, oppHist.fmt);
      S = { me, opp, myHist, oppHist, G: {}, HU: null, INS: null, metaSG: {}, filter: 'own', rank: store.rank || 'odds', keepGL: store.keepGL !== false, autoFmt: !wantFmt, liveFmt: !!live };
      const imp = takeImport(me, oppAlly, oppHist.fmt), md = myDefStore(oppHist.fmt) || {};
      S.importNote = imp && imp.error || '';
      S.defSq = Array.isArray(md.squads) ? md.squads.map(q => [...q]) : chunk(md.ids || []);
      syncLocked();
      analyse(S);
      S.fleet = new Set((store.myFleet && Array.isArray(store.myFleet.ids) ? store.myFleet.ids : S.fleetDetected).filter(u => me.units[u] && me.units[u].ship));
      // swgoh.gg counters pages: their likely + unseen defences, then my best defence candidates
      const theirLeads = [...S.defs.filter(d => d.likely >= 0.1 || d.recent).slice(0, 18), ...S.unseen].map(d => d.lead);
      const prelim = defenceCandidates(S).slice(0, 14).map(c => c.lead);
      const leads = [...new Set([...theirLeads, ...prelim])];
      let n = 0;
      const got = await pool(leads, 3, async L => { const r = await globalFor(L, oppHist.fmt); status(`Reading swgoh.gg counters: ${++n}/${leads.length}…`); return r; });
      leads.forEach((L, i) => (S.G[L] = got[i] || []));
      status('Reading swgoh.gg defence meta…');
      S.metaSG = metaMap(await loadMetaSG(oppHist.fmt));
      // HotUtils league meta: the daily copy on this site, or a copy pasted in the last 3 days if that's newer
      const hu = gstore.hu, lgU = String(me.league || '').toUpperCase();
      const pasted = hu && hu.fmt === oppHist.fmt && lgU === hu.league && Date.now() - hu.t < 3 * DAY ? hu : null;
      status('Loading HotUtils league meta…');
      const auto = await loadHotUtilsAuto(oppHist.fmt, lgU);
      if (auto && (!pasted || Date.parse(auto.asOf) >= pasted.t)) S.HU = auto;
      else if (pasted) { S.HU = pasted.data; S.HU.meta = rekey(S.HU.meta); }
      // 3v3 only: this site's 5v5 copy too, for squads with no 3v3 record yet
      S.HU5 = oppHist.fmt === '3v3' ? await loadHotUtilsAuto('5v5', lgU) : null;
      // squads first found on the meta pages need their counters pages too
      const extra = [...new Set(defenceCandidates(S).slice(0, 24).map(c => c.lead))].filter(L => !(L in S.G));
      if (extra.length) { n = 0; const g2 = await pool(extra, 3, async L => { const r = await globalFor(L, oppHist.fmt); status(`Reading swgoh.gg counters for meta squads: ${++n}/${extra.length}…`); return r; }); extra.forEach((L, i) => (S.G[L] = g2[i] || [])); }
      // their likely defences as exact squads: counters the leaders' pages cut off
      S.GX = {};
      const jobs = exactJobs(); n = 0;
      const one = async sq => { const r = await exactFor(sq, oppHist.fmt); if (r) S.GX[ldKey(sq)] = r; status(`Reading swgoh.gg counters for their exact squads: ${++n}/${jobs.length}…`); };
      if (jobs.length) { await one(jobs[0]); await pool(jobs.slice(1), 3, one); } // the first one finds the season
      gsave();
      analyse(S);
      S.INS = null; S.insNote = '';
      await readInsight(insightInit(oppHist.fmt, me, oppAlly));
      S.defCands = defenceCandidates(S);
      plan(S);
      try { resolveOutcomes(); logPredictions(); } catch (e) { console.warn('[GAC Scout+] track record', e); }
      S.note = loadNote(); S.odd = fails.odd; S.unloaded = fails.n;
      status('');
      show('brief');
    } catch (e) {
      console.error(e);
      status('Something went wrong: ' + esc(e.message) + '. Try again in a minute (swgoh.gg may be rate-limiting). If it keeps happening, swgoh.gg may have changed its pages: tell FireFight.', true);
    } finally {
      $('#go').disabled = false;
    }
  }

  // ---------- HotUtils league meta (optional, pasted) ----------
  // HotUtils' pages don't let bookmarks run on them and don't let other sites read their data, so this step is manual:
  // open HotUtils' public defence-meta feed for your league, copy it all, paste it here. It's cached for 3 days.
  const LEAGUES = ['KYBER', 'AURODIUM', 'CHROMIUM', 'BRONZIUM', 'CARBONITE'];
  const leagueName = () => { const l = String((S && S.me.league) || '').toUpperCase(); return LEAGUES.includes(l) ? l : 'KYBER'; };
  const nice = l => l[0] + l.slice(1).toLowerCase();
  const huUrl = () => `https://players.hotutils.com/api/gac/squad-meta?mode=${S.oppHist.fmt}&side=defense&battleType=character&league=${leagueName()}&division=ALL&hideExpired=1`;
  // the daily copy published on this site by .github/workflows/hotutils.yml (a script, because swgoh.gg pages may load
  // scripts from this site but can't read data from HotUtils directly)
  const HU_MAXAGE = 45 * DAY;
  const HUDATA = 'https://seanvintin-wwws.github.io/tb_empire/data/hotutils/';
  async function loadHotUtilsAuto(fmt, league) {
    if (TEST || !LEAGUES.includes(league)) return null;
    const k = fmt + '|' + league, W = (window.__gacScoutHU = window.__gacScoutHU || {});
    if (!W[k]) await new Promise(res => {
      const el = document.createElement('script'), t = setTimeout(res, 8000);
      el.src = `${HUDATA}${fmt}-${league}.js?d=${new Date().toISOString().slice(0, 10)}`;
      el.onload = el.onerror = () => { clearTimeout(t); res(); };
      document.head.appendChild(el);
    });
    return huCopy(W[k], fmt, league);
  }
  function huCopy(d, fmt, league, now = Date.now()) {
    // HotUtils keeps serving the last season of a format until it has numbers for the new one, so its figures can be weeks
    // old in week 1 of a season (3 Dec 2026: 5v5 still season 84, dated 27 Nov) and the daily copy doesn't change. Up to
    // 45 days old (the last season of that format) is used; the export says how old it is and which season.
    if (!d || d.mode !== fmt || !Array.isArray(d.rows) || !(now - Date.parse(d.asOf) < HU_MAXAGE)) return null;
    const rows = d.rows.filter(r => Array.isArray(r) && Number.isFinite(r[0]) && r[0] >= 100 && Number.isFinite(r[1]) && r[1] >= 0 && r[1] <= 1 && Array.isArray(r[3]) && r[3].length && r[3].every(x => /^[A-Z0-9_]{2,40}$/.test(String(x))));
    return rows.length ? { league, season: d.season | 0, ctr: {}, mine: {}, meta: metaMap(rows), auto: true, asOf: d.asOf } : null;
  }
  function takeHotUtils(text) {
    let j;
    try { j = JSON.parse(text); } catch (e) { return status("That isn't HotUtils' data. Open the link, press Ctrl+A then Ctrl+C on that page, and paste everything here.", true); }
    const ids = a => Array.isArray(a) && a.length && a.every(x => typeof x === 'string' && /^[A-Z0-9_]{2,40}$/.test(x));
    const rows = (j && Array.isArray(j.rows) ? j.rows : []).filter(r => r && ids(r.units) && Number.isFinite(r.battles) && r.battles > 0 && Number.isFinite(r.holdPct) && r.holdPct >= 0 && r.holdPct <= 100);
    if (!rows.length) return status("That paste has no defence squads in it. Make sure you copied the whole HotUtils page.", true);
    if (j.mode && j.mode !== S.oppHist.fmt) return status(`That's HotUtils' ${esc(j.mode)} data, but this scout is ${S.oppHist.fmt}. Use the link above, which asks for ${S.oppHist.fmt}.`, true);
    const league = LEAGUES.includes(j.league) ? j.league : leagueName();
    const data = { league, season: j.season | 0, ctr: {}, mine: {}, meta: metaMap(rows.filter(r => r.battles >= 100).map(r => [r.battles | 0, r.holdPct / 100, +(r.avgBanners || 0), r.units])) };
    S.HU = data;
    gstore.hu = { t: Date.now(), fmt: S.oppHist.fmt, league, data };
    gsave();
    S.defCands = defenceCandidates(S);
    plan(S);
    status(`Added HotUtils ${nice(league)} defence meta (season ${data.season}, live datacrons only): ${Object.keys(data.meta).length} squads.`);
    show('plan');
  }

  // ---------- rendering ----------
  const TABS = [['brief', 'Decision brief'], ['plan', 'Battle plan'], ['defs', 'Their defences & counters'], ['atts', 'Their attacks'], ['time', 'When they attack'], ['roster', 'Roster compare']];
  // on screen (3.13.1): the three tabs Sean uses, the rest behind More. TABS above is the export's list and order: every
  // tab stays in the export and saved report, whatever is showing here
  const MAIN_TABS = ['brief', 'time', 'roster'];
  const tabBar = tab => {
    const open = !MAIN_TABS.includes(tab) || uiGet('moreTabs');
    const btn = k => `<button data-t="${k}" class="${k === tab ? 'on' : ''}">${TABS.find(t => t[0] === k)[1]}</button>`;
    return MAIN_TABS.map(btn).join('') + `<button data-more class="more" aria-expanded="${open}">More ${open ? '▾' : '▸'}</button>` + (open ? TABS.map(t => t[0]).filter(k => !MAIN_TABS.includes(k)).map(btn).join('') : '');
  };
  const gpTxt = n => (n >= 1e6 ? (n / 1e6).toFixed(2) + 'M' : n.toLocaleString());
  const chipU = (id, who) => {
    const u = (who === 'me' ? S.me : S.opp).units[id];
    return `<span class="u ${u ? '' : 'miss'}" title="${esc(nm(id))}">${IMG[id] ? `<img src="${esc(IMG[id])}" alt="">` : ''}<span>${esc(nm(id))}</span><i class="${who}">${u ? lv(u) : 'missing'}</i></span>`;
  };
  const squadH = (ids, who) => `<div class="sq">${ids.map(id => chipU(id, who)).join('')}</div>`;
  const bar = (x, label) => `<span class="bar ${x >= 0.75 ? 'g' : x >= 0.5 ? 'y' : 'r'}"><span style="width:${Math.round(100 * x)}%"></span><b>${label ?? pct(x)}</b></span>`;
  const confH = c => `<span class="conf ${c.conf}" title="${c.total ?? c.n} battles behind this">${c.conf === 'high' ? 'solid data' : c.conf === 'med' ? 'some data' : 'thin data'}</span>`;
  const zoneTxt = d => (d.ships ? 'Fleet' : d.zone ? zoneName(d.zone.z, d.zone.of) : 'Zone unknown');
  const zoneLong = d => (d.zone ? `${zoneTxt(d)} <small>(${pct(d.zone.share)} of ${d.zone.n} rounds)</small>` : d.ships ? 'Fleet' : 'Zone unknown');
  const banTxt = c => (c.avgBan ? Math.round(c.avgBan) : '–');
  const dcLine = (map, lead) => {
    const e = map[lead];
    if (!e) return '';
    const d = e.dc;
    const big = d.t >= 12;
    const when = e.ep === S.maxEp ? 'latest round' : 'last seen ' + new Date(e.ep).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
    const si = S0_sets[d.s];
    const setNote = si && !si.active ? ' · <span class="warn">set expired, cron is gone</span>' : '';
    const tip = (d.a && d.a.length) ? ` title="${esc(d.a.join('\n'))}"` : '';
    return `<div class="sub"${tip}>Datacron: <span class="${big ? 'warn' : ''}">Lvl ${d.t}${big ? ' ⚠' : ''}</span> <span class="${tip ? 'dchint' : ''}">${esc(d.n)}</span>${d.f ? ' (focused)' : ''}${d.c.length ? ' → ' + esc(d.c.join(', ')) : ''} <small>(${when})</small>${setNote}</div>`;
  };
  const recTxt = c => `${c.n ? `${c.w}/${c.n} in these histories` : 'not in these histories'}${c.myN ? ` · you ${c.myW}/${c.myN}` : ''}${c.gN ? ` · ${c.src === 'ins' ? insLabel(c.scope) : c.src === 'hu' ? 'HotUtils ' + nice(S.HU.league) : 'swgoh.gg'} ${pct(c.gRate)} of ${kNum(c.gN)}${c.gSquad ? '' : ` (all ${esc(nm(c.lead))} teams)`}` : ''}`;
  // datacron lines. b is a strength band: null = not split (too few battles), 0 = none, 3 = level 1-5, 6/9 = level 6+
  const bandTxt = b => (b == null ? 'any datacron' : !b ? 'no datacron' : b >= 6 ? 'a level 6+ datacron' : 'a level 1-5 datacron');
  const theirDcLine = lead => {
    const x = S.oppDcDef && S.oppDcDef[lead];
    return x ? `<div class="sub">Their best datacron for it: <b class="opp">${dcTxt(x, '')}</b>${x.band < 9 ? ` <small>(only its ${x.band === 6 ? 'faction' : 'alignment'} tier works here)</small>` : ''}</div>`
      : S.opp.dcs && S.opp.dcs.length ? '<div class="sub">None of their datacrons work for this team.</div>' : '';
  };
  // GAC omicrons assumed on their defence (all of them: worst case for you), and whether the numbers could use that
  const omiNames = list => list.map(o => `${esc(nm(o.key.split(':')[0]))} "${esc(o.name)}"`).join(', ');
  const theirOmiLine = d => {
    const v = S.INS && S.INS.ctr[ldKey(d.squad)];
    if (!v || !v.om || !v.om.length) return '';
    return `<div class="sub">GAC omicrons assumed on: <span class="opp">${omiNames(v.om)}</span>${v.oq ? '' : ' <span class="warn">(too few battles with them, so the numbers include teams without)</span>'}</div>`;
  };
  // what the counter's number assumes, datacron-wise, on both sides
  const myDcLine = (c, dcOn, x = c.myDc) => {
    if (c.src !== 'ins') return S.INS ? '' : '<div class="sub">Not split by datacron.</div>';
    const them = c.dFilt == null ? 'any datacron on their side' : `their side with ${bandTxt(c.dFilt)}`;
    if (!c.dcSplit) return `<div class="sub">Datacrons: ${!c.myDc ? 'none of yours work for this team' : dcOn ? `with your <b class="me">${dcTxt(x, '')}</b>` : `your ${dcTxt(c.myDc, '')} is used in another battle`}; the win % counts attackers with and without a datacron · ${them}</div>`;
    const mine = !c.myDc ? 'none of your datacrons work for this team'
      : dcOn ? `with your <b class="me">${dcTxt(x, '')}</b>${x.band < 9 ? ` <small>(${x.band === 6 ? 'faction' : 'alignment'} tier only)</small>` : ''}${x !== c.myDc ? ` <small>(your ${dcTxt(c.myDc, '')} is used in another battle; this figure is from ${c.n2 ? `${pct(c.rate2)} of ${kNum(c.n2)} battles at this datacron's strength` : 'no battles at this strength'})</small>` : ''}`
      : `your ${dcTxt(c.myDc, '')} is used in another battle, so this is without it${c.gNoN ? ` (${pct(c.gNoRate)} of ${kNum(c.gNoN)})` : ''}`;
    return `<div class="sub">Datacrons: ${mine} · ${them}${c.dcSplit || !c.myDc || !dcOn ? '' : ' · <span class="warn">too few battles with your datacron strength, so all datacrons counted</span>'}</div>`;
  };
  const delayMs = r => { const t = S.byRound[r.h]; if (!t || !t.t.length) return null; return Date.parse(t.t[0]) - (r.epoch + DAY + (r.rn - 1) * 2 * DAY); };
  const hm = ms => { if (ms == null || isNaN(ms)) return '—'; const m = Math.max(0, Math.round(ms / 6e4)); return '+' + String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0'); };
  const when = iso => new Date(iso).toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

  function show(tab) {
    $('#tabs').innerHTML = tabBar(tab);
    $('#tabs').querySelectorAll('[data-t]').forEach(b => (b.onclick = () => show(b.dataset.t)));
    // closing More while one of its tabs is open goes back to the Decision brief
    $('#tabs').querySelectorAll('[data-more]').forEach(b => (b.onclick = () => { const open = b.getAttribute('aria-expanded') === 'true'; uiSet('moreTabs', !open); show(open && !MAIN_TABS.includes(tab) ? 'brief' : tab); }));
    const body = VIEWS[tab]();
    $('#out').innerHTML = headH() + body;
    wire(tab);
    $('#exp').hidden = false; $('#exp2').hidden = false;
    saveReportSoon();
  }

  // ---------- report export: every tab as one Markdown file ----------
  // Download it with "Export report", or read it straight from this browser: the latest report is also kept in
  // localStorage under gacScoutPlus:report (on swgoh.gg), so a helper running in another swgoh.gg tab can pick it up.
  let COMPACT = false; // set while building the short "for AI" export
  let EXPORTING = false; // set while building any export or the saved report: shows sections kept off the screen
  const VIEWS = { brief: () => viewBrief(), plan: () => viewPlan(), defs: () => viewDefs(), atts: () => viewAtts(), rounds: () => viewRounds(), time: () => viewTime(), roster: () => viewRoster() };
  function mdOf(html) {
    const d = document.createElement('div'); d.innerHTML = html;
    const T = s => String(s || '').replace(/\s+/g, ' ').trim();
    const SKIP = /^(INPUT|DATALIST|SELECT|OPTION|IMG|SCRIPT|STYLE|NAV|TEXTAREA)$/;
    const BLOCK = 'p,div:not(.sq),table,h1,h2,h3,h4,section,ul,ol,details,li';
    const unit = el => { const n = el.querySelector('span'), l = el.querySelector('i'); return T(`${n ? n.textContent : el.textContent} ${l ? l.textContent.replace('✕', '') : ''}`); };
    const tidy = s => T(s).replace(/( ·)+/g, ' ·').replace(/^· |\s·$/g, '').replace(/· ·/g, '·');
    const inline = el => {
      let o = '';
      el.childNodes.forEach(n => {
        if (n.nodeType === 3) { o += n.textContent; return; }
        if (n.nodeType !== 1) return;
        const t = n.tagName, c = n.classList;
        if (SKIP.test(t)) return;
        if (c.contains('u')) { o += ` ${unit(n)} `; return; }
        if (c.contains('sq')) { o += ` ${[...n.querySelectorAll('.u')].map(unit).join(' / ')} `; return; }
        if (c.contains('bar')) { o += ` ${T(n.textContent)} `; return; }
        if (t === 'BUTTON') return; // filters and actions
        if (t === 'BR') { o += ' · '; return; }
        const blk = /^(P|DIV|LI|H\d|SECTION|DETAILS|SUMMARY|TABLE|TR)$/.test(t);
        o += (blk ? ' · ' : ' ') + inline(n) + (blk ? ' · ' : ' ');
      });
      return o;
    };
    const lines = [];
    const table = tb => {
      const rows = [...tb.querySelectorAll('tr')].map(tr => [...tr.children].map(td => tidy(inline(td)).replace(/\|/g, '/') || '–'));
      if (!rows.length) return;
      const w = Math.max(...rows.map(r => r.length));
      const fix = r => '| ' + [...r, ...Array(w - r.length).fill('')].join(' | ') + ' |';
      lines.push('', fix(rows[0]), '|' + ' --- |'.repeat(w), ...rows.slice(1).map(fix), '');
    };
    const block = el => {
      el.childNodes.forEach(n => {
        if (n.nodeType === 3) { const t = T(n.textContent); if (t) lines.push(t); return; }
        if (n.nodeType !== 1) return;
        const t = n.tagName, c = n.classList;
        if (SKIP.test(t) || (t === 'BUTTON' && !c.contains('u'))) return;
        if (/^H[1-6]$/.test(t)) { lines.push('', '#'.repeat(+t[1] + 1) + ' ' + T(n.textContent), ''); return; }
        if (t === 'TABLE') return table(n);
        if (t === 'SECTION') { lines.push('', '---'); block(n); return; }
        if (t === 'UL' || t === 'OL') { [...n.children].forEach(li => lines.push('- ' + tidy(inline(li)))); return; }
        if (t === 'SUMMARY') { lines.push(tidy(inline(n))); return; }
        if (c.contains('hrs')) { lines.push('First attack by hour (local): ' + ([...n.children].map(x => x.getAttribute('title') || '').filter(x => !/×0$/.test(x)).join(', ') || 'none')); return; }
        if (c.contains('sq') || c.contains('u')) { const v = tidy(inline({ childNodes: [n] })); if (v) lines.push(v); return; }
        if (n.querySelector(BLOCK)) { block(n); return; }
        const v = tidy(inline(n)); if (v) lines.push(v);
      });
    };
    block(d);
    return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  }
  function reportData() {
    const ids = a => [...a];
    return {
      app: 'gac-scout-plus', version: VERSION, generated: new Date().toISOString(), format: S.oppHist.fmt,
      me: { ally: S.me.ally, name: S.me.name, gp: S.me.gp, league: S.me.league, division: S.me.division },
      opp: { ally: S.opp.ally, name: S.opp.name, gp: S.opp.gp, guild: S.opp.guild, league: S.opp.league, division: S.opp.division },
      insight: S.INS ? { league: S.INS.league, division: S.INS.dn || null, season: S.INS.sn || null, earlierSeason: !!S.INS.old, stillMissing: (m => ({ yourDefence: m.defence, defenceOptions: m.candidates, countersForTheirDefences: m.counters }))(insMissList()) } : null, hotutils: S.HU ? { league: S.HU.league, season: S.HU.season, loaded: S.HU.auto ? 'automatically (daily copy)' : 'pasted', asOf: S.HU.asOf || null } : null,
      settings: { rank: S.rank, keepGL: S.keepGL, defenceSaved: (myDefStore() || {}).saved || null, defenceConfirmedThisRound: defConfirmed(), eventStart: EVSTART ? new Date(EVSTART).toISOString() : null },
      historyCheck: (() => { try { const c = historyCheck(); return c ? { round: c.round, onDefenceThenNotInSavedList: c.missing, level9PlannedButRanLower: c.dcLow.map(d => ({ squad: d.sq, planned: dcNo(d.x.dc) + ' Lvl ' + d.x.dc.lv, ranLevel: d.ran, date: d.date })) } : null; } catch (e) { return null; } })(),
      newTeamChance: (() => { try { return novelty(); } catch (e) { return null; } })(),
      trackRecord: (() => { try { return trackRecord(); } catch (e) { return null; } })(),
      rosterSpeed: { plus25Mods: { me: S.me.modSpd ? S.me.modSpd.m25 : null, them: S.opp.modSpd ? S.opp.modSpd.m25 : null }, plus20Mods: { me: S.me.modSpd ? S.me.modSpd.m20 : null, them: S.opp.modSpd ? S.opp.modSpd.m20 : null },
        galacticLegends: [...new Set([...Object.values(S.me.units), ...Object.values(S.opp.units)].filter(u => u.gl).map(u => u.id))].map(id => ({ unit: nm(id), me: (S.me.units[id] || {}).spd || null, them: (S.opp.units[id] || {}).spd || null })) },
      rosterDatacrons: (() => { try { const d = dcStats(), f = x => ({ liveSets: x.live, level15: x.l15, level9plus: x.l9, level6plus: x.l6, level3plus: x.l3, level9plusFitLikelyTeams: x.fit9 }); return { note: "swgoh.gg doesn't show which datacron is placed on which team: level9plusFitLikelyTeams counts level 9+ datacrons whose character or faction tier matches a unit in a likely team (could be used); alignment tiers don't count", me: f(d.me), opp: f(d.opp) }; } catch (e) { return null; } })(),
      myDefence: ids(S.locked), myFleet: ids(S.fleet), theirDefenceTickedInGame: [...seenSet()],
      planSearch: S.planSearch ? { result: S.planSearch.complete ? 'best plan among the counters tried' : 'search limit reached: best plan found so far', nodes: S.planSearch.nodes, countersTriedPerDefence: S.planSearch.countersTried } : null,
      attackPlan: (S.plan || []).map(p => ({ their: p.d.squad, likely: p.d.likely, setShare: p.d.share, setLastRound: !!p.d.lastRound, attackUse: p.d.attackUse != null ? +p.d.attackUse.toFixed(2) : null, held: p.d.held, attacks: p.d.n, zone: zoneTxt(p.d), counter: p.pick ? p.pick.squad : null, datacron: p.dcX ? dcNo(p.dcX.dc) + ' ' + T0(dcTxt(p.dcX, '')) : null, est: p.est ?? null, holdBack: p.cleanup ? { squad: p.cleanup.c.squad, est: +p.cleanup.est.toFixed(3), battles: p.cleanup.n } : null, speedModGap: p.pick && !p.d.ships ? modGap(p.pick.squad, p.d.squad) : null, clash: p.clash ? p.clash.squad : null, backupWithoutDatacron: p.backup === undefined ? undefined : p.backup ? { squad: p.backup.c.squad, est: +p.backup.est.toFixed(3), battles: p.backup.n } : 'none found' })),
      suggestedDefence: (S.defPlan || []).map(c => ({ squad: c.squad, holdEst: c.eff ?? c.score, relics: relX(c, !c.useDc && c.dc && c.no ? c.no.meta : c.meta), keptFromAttack: (x => (x ? { why: reserveTxt(c), holdsAdded: +x.gain.toFixed(2), attackWinsLost: +x.loss.toFixed(2) } : null))((S.reserve || []).find(y => y.c === c)), conf: c.conf, datacron: c.useDc && c.dc ? T0(dcTxt(c.dc, '')) : null,
        insight: insEff(c) ? { hold: insEff(c).h, battles: insEff(c).n, datacron: insBandTxt(c) } : null, hotutils: c.hu ? { hold: c.hu.h, battles: c.hu.n } : null,
        swgohggSquads: c.sg ? { hold: c.sg.h, battles: c.sg.n } : null, betterLeadOrder: (c.sgAlt || [])[0] && (!c.sg || c.sgAlt[0].h - c.sg.h >= 0.02) ? { squad: c.sgAlt[0].u, hold: c.sgAlt[0].h, battles: c.sgAlt[0].n } : null })),
      swgohggSquadsSeason: SG.season,
      untestedSquads: (() => { try { return untestedSquads(S).map(x => ({ squad: x.squad, alsoFit: x.others, estimatedHold: +x.est.toFixed(3), range80: [+x.lo.toFixed(3), +x.hi.toFixed(3)], hold5v5: +x.h5.toFixed(3), battles5v5: x.n5, note: 'estimate from 5v5: too few 3v3 battles for the meta lists to rate it; not used in scores or swaps' })); } catch (e) { return []; } })(),
      likelyModel: S.likelyFit ? { globalFit: { players: LIKELY_FIT.players, rounds: LIKELY_FIT.rounds, decayPerRound: LIKELY_FIT.w, olderSeasonWeight: LIKELY_FIT.qs, shrinkRounds: LIKELY_FIT.kappa, coefficients: Object.fromEntries(LIKELY_FIT.names.map((n, k) => [n, LIKELY_FIT.coef[k]])), leaveOnePlayerOut: LIKELY_FIT.loo }, backtestTopN: S.likelyFit.top, backtestHitRate: S.likelyFit.hit, oldShareHitRate: S.likelyFit.hitOld } : null,
      decisionBrief: (() => { try { const sl = slotCounts(), R = S.review || defReview(); const sum = c => ({ squad: c.squad, score: +effS(c).toFixed(3), relics: relX(c, c.meta), swgohggSquads: c.sg ? { hold: c.sg.h, battles: c.sg.n } : null, hotutils: c.hu ? { hold: c.hu.h, battles: c.hu.n } : null, insight: insEff(c) ? { hold: insEff(c).h, battles: insEff(c).n } : null });
        const P = S.pkg, pk = x => x && { expectedHolds: +x.exp.toFixed(2), matchups: x.rows.map(r => ({ squad: r.c.squad, attackedBy: r.att ? r.att.squad : 'other teams', hold: +r.hold.toFixed(3), battlesHere: r.n, leagueBattles: r.gN })) };
        const zs = myZones();
        return { slots: sl.zones, slotsAreMinimums: true, zones: Object.fromEntries(R.mine.map(c => { const e = zs['@' + ldKey(c.squad)] || zs[c.squad[0]]; return [c.squad.join('/'), e ? (e.saved ? e.zone : e.zone + ' (from history)') : null]; })),
          datacrons: (S.me.dcs || []).filter(dcLive).map(dc => ({ no: dcNo(dc), level: dc.lv, set: setName(dc.s), characters: dc.ab.filter(t => t.type === 4).map(t => t.name), finalUse: (() => { const k = Object.keys(S.myDefDc || {}).find(k => S.myDefDc[k].dc.id === dc.id), sw = R.swaps.find(x => x.in.useDc && x.in.dc && x.in.dc.dc.id === dc.id), out = k && R.swaps.some(x => ldKey(x.out.squad) === k), p = (S.plan || []).find(p => p.dcX && p.dcX.dc.id === dc.id); return sw ? 'defence (added): ' + sw.in.squad.join('/') : k && !out ? 'defence: ' + k : p ? 'attack: ' + p.pick.squad.join('/') : 'spare'; })() })).filter(x => !COMPACT || x.finalUse !== 'spare'), package: P ? { current: pk(P.cur), withSwaps: pk(P.rec) } : null, keep: R.mine.filter(c => !R.outSet.has(c)).map(sum), swaps: R.swaps.map(x => ({ remove: x.out.squad, add: sum(x.in) })), swapsDropped: (R.dropped || []).map(x => ({ remove: x.out.squad, add: x.in.squad, reason: 'lowers expected holds', expectedHolds: +x.cur.toFixed(2), withSwap: +x.with.toFixed(2) })) }; } catch (e) { return null; } })(),
      myDefenceSquads: myDefSquads().map(sq => { const c = (S.defCands || []).find(x => ldKey(x.squad) === ldKey(sq)) || {}, g = dcGain(sq); return { squad: sq, datacron: c.dc ? T0(dcTxt(c.dc, '')) : null, insight: insWith(c) ? { hold: insWith(c).h, battles: insWith(c).n } : null, datacronAddsInsight: g ? { holdWith: g.with.h, battlesWith: g.with.n, holdWithout: g.without.h, battlesWithout: g.without.n, gain: +g.gain.toFixed(3) } : null, hotutils: c.hu ? { hold: c.hu.h, battles: c.hu.n } : null, swgohggSquads: c.sg ? { hold: c.sg.h, battles: c.sg.n } : null }; }),
      ownedSquadHolds: (S.defCands || []).filter(c => c.sg || c.hu || c.onDef).map(c => ({ squad: c.squad, onDefence: !!c.onDef, usesDefenceUnits: !!c.usesDef, swgohggSquads: c.sg ? { hold: c.sg.h, battles: c.sg.n } : null, hotutils: c.hu ? { hold: c.hu.h, battles: c.hu.n } : null,
        insightWithDatacron: c.dc && c.dBand && insWith(c) ? { hold: insWith(c).h, battles: insWith(c).n } : null, insightAnyDatacron: (m => (m ? { hold: m.h, battles: m.n } : null))(c.dBand === null && insWith(c) ? insWith(c) : c.dc && c.no && c.no.dBand == null ? insWithout(c) : null), insightWithoutDatacron: c.dc ? (insWithout(c) && c.no.dBand === 0 ? { hold: insWithout(c).h, battles: insWithout(c).n } : null) : c.dBand === 0 && insWith(c) ? { hold: insWith(c).h, battles: insWith(c).n } : null })),
    };
  }
  const T0 = h => String(h || '').replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").trim();
  function aiGuide(compact) {
    const me = S.me.name, opp = S.opp.name, lg = S.INS ? insLabel('div') : null;
    return ['## Read this first (instructions for an AI assistant)', '',
      `This is a GAC Scout+ report for Star Wars: Galaxy of Heroes Grand Arena (${S.oppHist.fmt}). It was made for ${me}, who is about to play ${opp}. Help ${me} choose a defence and plan attacks using ONLY the data in this report; say so when the report doesn't cover something.${compact ? ' This is the short version: fewer counters per defence and no full unit list.' : ''}`, '',
      'Where the numbers come from:',
      S.INS ? `- ${lg ? `"${lg}"` : '"swgoh.gg Kyber Div N"'} = swgoh.gg GAC Insight: ${S.INS && S.INS.sn ? `season ${S.INS.sn}` : 'this season'}'s battles${S.INS && S.INS.old ? ' (an earlier season: the running one has none yet for this format; expired datacrons left out)' : ''} in ${me}'s own league and division, for that exact squad, split by datacron where that leaves 50+ battles, all omicrons together. Only up to ${INS_CAP} requests are made per opponent (a limit kept because swgoh.gg shuts off heavy use), so a squad without this figure simply wasn\'t asked about. Best source when it has 50+ battles. Don\'t read Insight with a tool or browser automation to fill gaps.`
        : '- No swgoh.gg GAC Insight figures (the player\'s own league and division) in this scout. Don\'t read Insight with a tool or browser automation to fill the gap: swgoh.gg shuts off accounts that make many requests. The player can look at it by hand.',
      '- "HotUtils <league>" = HotUtils defence hold %, whole league, this season, expired datacrons left out (loaded automatically from a daily copy, or pasted).',
      `- "${sgLabel()}" = the swgoh.gg squads page (https://swgoh.gg/gac/squads/?sort=percent), all leagues, this season.`,
      '- "in these histories" = battles from the two players\' own GAC histories; "you N/M" = ' + me + '\'s own record.',
      '- "held X%" / "Holds" = how often a defence held (attacker did not win). "Est. win for you" / "Est. for you" = estimated chance that ' + me + '\'s counter wins. "solid / some / thin data" = 20+ / 6-19 / 5 or fewer battles.', '',
      'Start with the "Decision brief" tab: it has a keep/remove/add review of the current defence on all three sources, the final line-up, where each datacron goes, a short attack plan and the known gaps. Use the other tabs to check or explain it.', '',
      'Rules to follow:',
      '1. Defence: recommend teams by hold % on ALL THREE sources above, for the exact squad in the exact lead order (leader listed first). The same units under a different leader hold differently; a ⚠ line says when another order holds better.',
      '2. Then check the opponent: the "Their attacks" tab shows the attack teams ' + opp + ' uses and what they beat or lost to. Prefer defences their main attackers struggle against.',
      '3. Datacrons: a hold % can depend on a datacron. Only count it if the report says the player has a fitting one ("Put your ... datacron on it"); "rated without it" means the number assumes no datacron. Expired datacron sets are already excluded.',
      '4. Do not put on defence a team the attack plan needs, and never reuse a unit.',
      '5. Flag any number based on fewer than about 20 battles. "95% range A–B%" covers sample size only (Wilson interval), not differences in meta, rosters or mods.',
      '6. Counters: use only the counters listed for each defence. Do not invent counters or work out kill/target orders from unit abilities; say if there is no data.',
      `7. "Your defence" is what ${me} has already set${S.locked.size ? '' : ' (empty: nothing set yet)'}. Units on it are kept out of the attack plan and the suggested defence.`, '',
      '8. Give the same number of defence squads and fleets per zone as the brief\'s line-up, and keep each squad in the zone it gives (zones marked "from history" are a guess: tell the player to check them). Datacrons are numbered #N so same-named copies can be told apart.',
      '9. For every defence you recommend, show how it does against the opponent\'s main attackers (brief, section 1), and use "Defence as a package" (section 2) to check the whole set, not just each squad.',
      ...(compact ? ['10. This short version leaves out: the "When they attack" tab, counters past the top 4 per defence, spare datacrons and the full list of owned squads. Say so if a question needs them.'] : []), '',
      'Good questions to answer: "Which defence teams should I set, and in what lead order?", "Is any of my current defence weak against this opponent, and what should replace it?", "For each of their likely defences, what should I attack with?"', ''].join('\n');
  }
  function reportMd(compact = false) {
    const keep = { filter: S.filter, ships: store.showShips, c: COMPACT, short: store.briefShort };
    S.filter = 'own'; store.showShips = true; COMPACT = compact; EXPORTING = true; store.briefShort = false; // counters you own, fleets included, full brief
    const parts = [`# GAC Scout+ report${compact ? ' (short, for AI)' : ''}: ${S.me.name} vs ${S.opp.name}`, '', aiGuide(compact), '',
      `Generated ${new Date().toLocaleString()} by GAC Scout+ v${VERSION} on swgoh.gg. Format ${S.oppHist.fmt}. Your ally code ${fmtAlly(S.me.ally)}, opponent ${fmtAlly(S.opp.ally)}.`,
      `Counters shown: teams you own. Attack plan ranked by: ${S.rank === 'banners' ? 'most banners' : 'best win %'}. Keep GLs for attack: ${S.keepGL ? 'yes' : 'no'}.`, '',
      (() => { try { return mdOf(atGlance()); } catch (e) { return ''; } })(), '',
      '## Summary', '', mdOf(headH())];
    try {
      [...TABS, ['rounds', 'Round by round']].filter(([k]) => !(compact && k === 'time')).forEach(([k, l]) => { let b; try { b = mdOf(VIEWS[k]()); } catch (e) { b = `(this tab could not be exported: ${e.message})`; } parts.push('', `# Tab: ${l}`, '', b); });
    } finally { S.filter = keep.filter; store.showShips = keep.ships; COMPACT = keep.c; EXPORTING = false; store.briefShort = keep.short; }
    COMPACT = compact; const data = reportData(); COMPACT = keep.c; if (compact) delete data.ownedSquadHolds;
    parts.push('', '# Data (machine-readable)', '', '```json', JSON.stringify(data, null, compact ? 0 : 1), '```', '');
    return parts.join('\n');
  }
  let repTimer = 0;
  function saveReportSoon() {
    clearTimeout(repTimer);
    repTimer = setTimeout(() => {
      if (!alive()) return;
      try {
        const v = JSON.stringify({ t: Date.now(), version: VERSION, me: S.me.ally, opp: S.opp.ally, oppName: S.opp.name, md: reportMd() });
        try { localStorage.setItem(REPKEY, v); } catch (e) { localStorage.removeItem(REPKEY); try { localStorage.setItem(REPKEY, v); } catch (e2) {} }
      } catch (e) { console.warn('[GAC Scout+] report not saved', e); }
    }, 1200);
  }
  const exportReport = async compact => {
    if (!S || !S.me) return;
    const md = reportMd(compact);
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([md], { type: 'text/markdown' }));
    a.download = `gac-scout-${String(S.opp.name).replace(/[^\w-]+/g, '_')}-${new Date().toISOString().slice(0, 10)}${compact ? '-short' : ''}.md`;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    let copied = false;
    try { await navigator.clipboard.writeText(md); copied = true; } catch (e) {}
    status(`Report saved as ${esc(a.download)} (${Math.round(md.length / 1024)} KB${compact ? ', short version' : ', every tab'})${copied ? ' and copied to the clipboard' : ''}. Upload the file to Claude, ChatGPT or similar (uploading works better than pasting), then ask e.g. "Which defence should I set?"`);
  };
  $('#exp').onclick = () => exportReport(false);
  $('#exp2').onclick = () => exportReport(true);

  function headH() {
    return `<div class="vs"><div><b>${esc(S.me.name)}</b><small>${gpTxt(S.me.gp)} GP</small></div><div class="v">vs</div><div><b>${esc(S.opp.name)}</b><small>${gpTxt(S.opp.gp)} GP${S.opp.guild ? ' · ' + esc(S.opp.guild) : ''}</small></div></div>
      <p class="sub">${S.oppHist.battles.length} battles from ${S.oppHist.rounds.length} of their ${S.oppHist.fmt} rounds (seasons ${(S.oppHist.seasons || []).join(', ') || '–'}), plus ${S.myBattles} of your own attacks, blended with swgoh.gg's GAC counters page. <a href="${HOWURL}" target="_blank" rel="noopener">How it works</a></p>
      ${S.liveFmt ? `<p class="sub">Format: ${S.oppHist.fmt}, the GAC event running now.</p>` : S.autoFmt ? `<p class="sub">Format: ${S.oppHist.fmt}, from their latest finished event (no event is running now, or swgoh.gg didn't say which). Pick the format yourself at the top if that's wrong.</p>` : ''}
      ${S.note ? `<p class="warn">${S.note}</p>` : ''}${S.importNote ? `<p class="warn">${S.importNote}</p>` : ''}
      ${S.INS ? `<p class="sub"><b class="me">Using swgoh.gg GAC Insight for ${nice(S.INS.league)}${S.INS.dn ? ' Division ' + S.INS.dn : ''}</b> (${S.INS.sn ? `season ${S.INS.sn}` : 'this season'}${S.INS.old ? ', the latest of this format with battles; expired datacrons left out' : ''}, exact squads) for counters and defence holds. Up to ${INS_CAP} requests per opponent, split by datacron where there are enough battles; the rest use HotUtils and swgoh.gg.</p>${S.insNote ? `<p class="sub">${S.insNote}</p>` : ''}` : S.insNote ? `<p class="sub">${S.insNote}</p>` : ''}${insTick()}
      ${S.HU ? `<p class="sub"><b class="me">${S.INS ? `HotUtils ${nice(S.HU.league)} hold % shown beside Insight's` : `Suggested defence uses HotUtils ${nice(S.HU.league)} hold %`}</b> (season ${S.HU.season}, whole league, live datacrons only${S.HU.auto ? `, loaded automatically, updated ${esc(new Date(S.HU.asOf).toLocaleDateString(undefined, { day: 'numeric', month: 'short' }))}` : ''})${S.INS ? ', and used for squads where Insight has under 50 battles' : ''}.${S.HU.auto ? '' : ' <a href="#" data-act="hureset">Drop it</a>'}</p>`
        : `<details class="sub"><summary>HotUtils couldn't be loaded automatically. Optional: paste HotUtils' ${nice(leagueName())} defence meta (whole league, live datacrons only${S.INS ? '; shown beside Insight and used where Insight is thin' : ''})</summary>
        <p>1. <a class="lnk" href="${esc(huUrl())}" target="_blank" rel="noopener">Open HotUtils' ${nice(leagueName())} ${S.oppHist.fmt} defence data</a> (a page of raw text).<br>2. On that page press <b>Ctrl+A</b> then <b>Ctrl+C</b> (on a Mac, Cmd).<br>3. Paste it here: <input id="hupaste" placeholder="Paste here" autocomplete="off"></p>
        <p>It's remembered for 3 days, so you only do this once per event.</p></details>`}`;
  }

  function persistAndReplan(tab = 'plan') {
    syncLocked();
    (store.myDefenceByFmt = store.myDefenceByFmt || {})[S.oppHist.fmt] = { ids: [...S.locked], squads: S.defSq, saved: new Date().toISOString() };
    S.defCands = defenceCandidates(S); // squads on your defence changed: rebuild which candidates are on it
    store.rank = S.rank; store.keepGL = S.keepGL; save();
    plan(S); show(tab);
  }

  function wire(tab) {
    const out = $('#out');
    out.querySelectorAll('[data-dctog]').forEach(tr => (tr.onclick = () => {
      const open = !uiGet('rosterDc'); uiSet('rosterDc', open);
      out.querySelectorAll('.dcx').forEach(e => e.classList.toggle('hide', !open));
      const a = tr.querySelector('.arr'); if (a) a.textContent = open ? '▾' : '▸';
    }));
    out.querySelectorAll('[data-t]').forEach(a => (a.onclick = e => { e.preventDefault(); show(a.dataset.t); }));
    out.querySelectorAll('[data-filter]').forEach(b => (b.onclick = () => { S.filter = b.dataset.filter; show(tab); }));
    out.querySelectorAll('details.fold').forEach(d => (d.ontoggle = () => { (S.folds = S.folds || {})[d.dataset.fold] = d.open; const sm = d.querySelector('summary small'); if (sm) sm.textContent = d.open ? 'tap to hide' : 'tap to show'; }));
    const sb = $('#seenbox'); if (sb) sb.ontoggle = () => { S.seenOpen = sb.open; };
    out.querySelectorAll('[data-seen]').forEach(cb => (cb.onchange = () => {
      const leads = [...out.querySelectorAll('[data-seen]')].filter(x => x.checked).map(x => x.dataset.seen);
      setSeen([...new Set(leads)]); S.seenOpen = true; replan(); show(tab);
    }));
    out.querySelectorAll('[data-act="defok"]').forEach(cb => (cb.onchange = () => { setDefConfirmed(cb.checked); saveReportSoon(); status(cb.checked ? 'Noted: your saved defence matches the game for this round.' : 'Tick removed: swap advice is marked unverified in the export.'); }));
    out.querySelectorAll('[data-act="insok"]').forEach(cb => (cb.onchange = () => { store.insOn = cb.checked; save(); status(cb.checked ? 'GAC Insight is on. Press Scout to add it to this report.' : 'GAC Insight is off from the next scout.'); }));
    out.querySelectorAll('[data-act="seenclear"]').forEach(b => (b.onclick = () => { setSeen([]); replan(); show(tab); }));
    out.querySelectorAll('[data-swap]').forEach(b => (b.onclick = () => {
      const R = S.review || defReview(), x = R.swaps[+b.dataset.swap];
      if (!x) return;
      const kOut = ldKey(x.out.squad), kIn = ldKey(x.in.squad);
      if (b.dataset.do === 'no') {
        const e = swapNoEntry() || { pairs: [] };
        store.swapNo = { t: Date.now(), ev: EVSTART || 0, pairs: [...new Set([...e.pairs, kOut + '|' + kIn])] };
        save(); plan(S); show(tab);
        return status(`OK, not swapping ${esc(x.out.squad.map(nm).join(' / '))}. ${S.review && S.review.swaps.length ? 'The brief now shows the next best option if there is one.' : ''}`);
      }
      const prev = { defSq: S.defSq.map(q => [...q]), zones: { ...(store.defZones || {}) } };
      const e = applySwap(x);
      if (e === false) return;
      persistAndReplan(tab);
      status(`Saved: ${esc(x.in.squad.map(nm).join(' / '))} is on your defence${e ? ' in ' + esc(e.zone) : ''} instead of ${esc(x.out.squad.map(nm).join(' / '))}. Everything has been updated. <a href="#" id="undoswap">Undo</a>`);
      const u = $('#undoswap'); if (u) u.onclick = ev => { ev.preventDefault(); S.defSq = prev.defSq; store.defZones = prev.zones; persistAndReplan(tab); status('Swap undone.'); };
    }));
    out.querySelectorAll('[data-act="swapreset"]').forEach(a => (a.onclick = ev => { ev.preventDefault(); delete store.swapNo; save(); plan(S); show(tab); }));
    out.querySelectorAll('[data-brief]').forEach(b => (b.onclick = () => { store.briefShort = b.dataset.brief === 'short'; save(); show(tab); }));
    out.querySelectorAll('[data-rank]').forEach(b => (b.onclick = () => { S.rank = b.dataset.rank; persistAndReplan(tab); }));
    out.querySelectorAll('[data-unlock]').forEach(b => (b.onclick = () => { S.defSq = S.defSq.map(q => q.filter(u => u !== b.dataset.unlock)); persistAndReplan(tab); }));
    out.querySelectorAll('[data-lock]').forEach(b => (b.onclick = () => { const q = b.dataset.lock.split(',').filter(u => !S.locked.has(u)); if (q.length) S.defSq.push(q); persistAndReplan(tab); }));
    const fb = $('#fleetbox'); if (fb) fb.ontoggle = () => { S.fleetOpen = fb.open; };
    const mb = $('#metabox'); if (mb) mb.ontoggle = () => { S.metaOpen = mb.open; };
    const db = $('#defbox'); if (db) db.ontoggle = () => { S.defOpen = db.open; };
    const fleetEdited = () => { store.myFleet = { ids: [...S.fleet] }; S.fleetOpen = true; };
    out.querySelectorAll('[data-unfleet]').forEach(b => (b.onclick = () => { S.fleet.delete(b.dataset.unfleet); fleetEdited(); persistAndReplan(tab); }));
    const fleetReset = () => { delete store.myFleet; S.fleet = new Set(S.fleetDetected); };
    out.querySelectorAll('[data-act="fleetreset"]').forEach(b => (b.onclick = () => { fleetReset(); persistAndReplan(tab); }));
    const hp = $('#hupaste'); if (hp) hp.onpaste = e => { const t = (e.clipboardData || window.clipboardData).getData('text'); e.preventDefault(); takeHotUtils(t); };
    out.querySelectorAll('[data-act="hureset"]').forEach(b => (b.onclick = e => { e.preventDefault(); S.HU = null; delete gstore.hu; gsave(); S.defCands = defenceCandidates(S); plan(S); show(tab); }));
    out.querySelectorAll('[data-act="filllast"]').forEach(b => (b.onclick = e => {
      e.preventDefault();
      const L = lastRoundDefence();
      if (!L || !L.squads.length) return status("Couldn't find a defence in your GAC history on swgoh.gg for this format, so nothing was changed.", true);
      S.defSq = L.squads;
      store.defZones = Object.assign({}, store.defZones || {}, L.zones);
      if (L.ships.length) { S.fleet = new Set(L.ships); fleetEdited(); }
      S.defOpen = true;
      persistAndReplan(tab);
      const r = L.round;
      status(`Loaded ${L.squads.length} squad${L.squads.length === 1 ? '' : 's'}${L.ships.length ? ` and ${L.ships.length} ships` : ''} from your defence in ${r.season ? `season ${r.season} round ${r.rn}` : 'a recent round'}${r.foe ? ` vs ${esc(r.foe)}` : ''} (your most recent round on swgoh.gg where most of your defence was attacked). swgoh.gg only records defences that were attacked: add any squad that's missing, and tap ✕ on anything you've changed since.`);
    }));
    out.querySelectorAll('[data-act="clear"]').forEach(b => (b.onclick = () => { S.defSq = []; fleetReset(); persistAndReplan(tab); }));
    out.querySelectorAll('[data-zone]').forEach(sel => (sel.onchange = () => { const z = (store.defZones = store.defZones || {}); if (sel.value) z[sel.dataset.zone] = sel.value; else delete z[sel.dataset.zone]; save(); S.defOpen = true; try { packageSim(S); } catch (e) {} show(tab); }));
    const gl = $('#keepgl'); if (gl) gl.onchange = () => { S.keepGL = gl.checked; persistAndReplan(tab); };
    const sh = $('#ships'); if (sh) sh.onchange = () => { store.showShips = sh.checked; save(); show(tab); };
    out.querySelectorAll('[data-act="export"]').forEach(b => (b.onclick = () => {
      const data = { app: 'gac-scout-plus', ally: MY, saved: new Date().toISOString(), defence: [...S.locked].map(id => ({ id, name: nm(id) })), squads: S.defSq, fleet: [...S.fleet].map(id => ({ id, name: nm(id) })), zones: store.defZones || {} };
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
      a.download = `gac-defence-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    }));
    const file = $('#impfile');
    out.querySelectorAll('[data-act="import"]').forEach(b => (b.onclick = () => file && file.click()));
    if (file) file.onchange = async () => {
      const f = file.files[0]; if (!f) return;
      try {
        const j = JSON.parse(await f.text());
        const pick = (list, ship) => (Array.isArray(list) ? list : []).map(x => (typeof x === 'string' ? x : x && x.id)).filter(id => S.me.units[id] && !!S.me.units[id].ship === ship);
        const ids = pick(j.defence, false), ships = pick(j.fleet, true);
        if (new Set(ids).size !== ids.length) throw new Error('a unit is listed twice, which would shift the squads');
        if (j.app !== 'gac-scout-plus' || !(ids.length + ships.length)) throw new Error('not a GAC Scout+ defence file');
        S.defSq = Array.isArray(j.squads) && j.squads.every(Array.isArray) ? j.squads.map(q => q.filter(u => ids.includes(u))) : chunk(ids);
        if (j.zones && typeof j.zones === 'object') store.defZones = j.zones;
        if (Array.isArray(j.fleet)) { S.fleet = new Set(ships); fleetEdited(); }
        persistAndReplan(tab);
        status(`Loaded ${ids.length} units${ships.length ? ` and ${ships.length} ships` : ''} from ${esc(f.name)}.`);
      } catch (e) { status(`Couldn't load that file: ${esc(e.message)}.`, true); }
    };
    const add = $('#addu');
    if (add) add.onchange = () => {
      const v = add.value.trim().toLowerCase();
      const u = Object.values(S.me.units).find(x => nm(x.id).toLowerCase() === v);
      if (!u) return;
      if (S.locked.has(u.id) || S.fleet.has(u.id)) {
        add.value = '';
        const chipEl = out.querySelector(`[data-unlock="${CSS.escape(u.id)}"],[data-unfleet="${CSS.escape(u.id)}"]`);
        if (chipEl) { chipEl.scrollIntoView({ block: 'center' }); chipEl.style.outline = '2px solid #ffd166'; setTimeout(() => (chipEl.style.outline = ''), 2500); }
        return status(`${esc(nm(u.id))} is already on your defence. Tap ✕ on it to take it off.`);
      }
      const ids = usualSquad(u.id);
      const ch = ids.filter(id => !SHIP[id] && !S.locked.has(id));
      ids.filter(id => SHIP[id]).forEach(id => S.fleet.add(id));
      if (ch.length > 1) S.defSq.push(ch); // a usual team: its own squad
      else if (ch.length) { const part = S.defSq.find(q => q.length < sqSize()); part ? part.push(ch[0]) : S.defSq.push(ch); } // one unit: fills a part squad first
      if (ids.some(id => SHIP[id])) fleetEdited();
      S.defOpen = true;
      persistAndReplan(tab);
      setTimeout(() => $('#addu') && $('#addu').focus(), 0);
    };
    const q = $('#q');
    if (q) {
      q.oninput = () => {
        const t = q.value.toLowerCase();
        root.querySelectorAll('.rt tr[data-n]').forEach(r => (r.style.display = r.dataset.n.includes(t) ? '' : 'none'));
        root.querySelectorAll('details.units').forEach(d => { if (t) d.open = !!d.querySelector('tr[data-n]:not([style*="none"])'); });
      };
      q.focus();
    }
  }

  function usualSquad(lead) {
    if (SHIP[lead] && !CAP[lead]) return [lead];
    if (CAP[lead] && S.myFleetByCap[lead] && S.myFleetByCap[lead].length) return S.myFleetByCap[lead];
    const mine = S.myDefByLead[lead] && top(S.myDefByLead[lead], 1)[0];
    if (mine) return mine[0].split(',').filter(u => S.me.units[u]);
    const c = {};
    S.all.filter(b => b.def[0] === lead).forEach(b => inc(c, b.def.join(',')));
    const s = top(c, 20).map(([k]) => k.split(',')).find(s => s.every(u => S.me.units[u]));
    return s || [lead];
  }

  const ZONES3 = ['North', 'South', 'Trap'];
  // your defence from your recent rounds on swgoh.gg: squads (leader first), their zones, and your fleet. swgoh.gg lists a
  // round once its event is over, and only records defences that were attacked (an opponent who barely attacked leaves
  // almost nothing), so it takes the round from your last two events where the most of your defence was recorded.
  function lastRoundDefence() {
    const defB = S.myHist.battles.filter(b => b.side === 'DEF');
    if (!defB.length) return null;
    const rp = r => { const m = String(r || '').match(/O(\d+)\/(\d)\//); return m ? [+m[1], +m[2]] : [0, 0]; };
    const evs = [...new Set(defB.map(b => rp(b.r)[0]))].sort((a, b) => b - a).slice(0, 2);
    const cnt = {};
    defB.filter(b => evs.includes(rp(b.r)[0]) && !SHIP[b.def[0]]).forEach(b => (cnt[b.r] = cnt[b.r] || new Set()).add(b.def[0]));
    const order = r => rp(r)[0] + rp(r)[1];
    const last = Object.keys(cnt).sort((a, b) => cnt[b].size - cnt[a].size || order(b) - order(a))[0];
    if (!last) return null;
    const byLead = {}, ships = new Set();
    defB.filter(b => b.r === last).forEach(b => {
      const L = b.def[0];
      if (SHIP[L]) { b.def.forEach(u => S.me.units[u] && S.me.units[u].ship && ships.add(u)); return; }
      const sq = b.def.filter(u => S.me.units[u] && !S.me.units[u].ship);
      if (sq[0] !== L) return;
      if (!byLead[L] || sq.length > byLead[L].sq.length) byLead[L] = { sq, zone: b.zone >= 0 ? zoneName(b.zone, b.zn) : '' };
    });
    const used = new Set(), squads = [], zones = {};
    Object.values(byLead).forEach(({ sq, zone }) => {
      if (sq.some(u => used.has(u))) return;
      sq.forEach(u => used.add(u)); squads.push(sq);
      if (ZONES3.includes(zone)) zones[ldKey(sq)] = zone;
    });
    const r = S.myHist.rounds.find(x => x.h === last) || {};
    return { squads, zones, ships: [...ships], round: r };
  }
  // reasons the saved defence list looks left over from an earlier event (empty when it looks current)
  function staleDefence() {
    const size = sqSize(), maxSq = size === 5 ? 12 : 16;
    const chars = [...S.locked].filter(id => S.me.units[id] && !S.me.units[id].ship).length;
    const savedT = (myDefStore() || {}).saved ? Date.parse(myDefStore().saved) : 0;
    const out = [];
    if (chars > maxSq * size) out.push(`It has ${chars} characters, about ${Math.round(chars / size)} squads of ${size}: more than a GAC defence holds.`);
    if (S.locked.size && EVSTART && savedT && savedT < EVSTART) out.push('It was last changed before this GAC event started.');
    return out;
  }
  // ---------- v3.11.0: checks on the saved defence, the track record, and the chance of a new team ----------
  const rpOf = r => { const m = String(r || '').match(/O(\d+)\/(\d)\//); return m ? [+m[1], +m[2]] : [0, 0]; };
  // What your own swgoh.gg history says about the saved defence. swgoh.gg lists a round once its event is over and only
  // records defences that were attacked, so this only ever adds "check this" notes; it never changes the list.
  //  missing: squads on your defence in your latest recorded round that aren't in the saved list, when the list was last
  //           changed before that round ended (so the round is newer than the list)
  //  dcLow:   squads this plan gives a level 9+ datacron that ran a lower one (or none) the last time they were attacked
  //           in your latest recorded event (swgoh.gg doesn't show where datacrons are placed, so this is the only clue)
  function historyCheck() {
    const defB = ((S.myHist || {}).battles || []).filter(b => b.side === 'DEF' && b.def && b.def.length && !SHIP[b.def[0]]);
    if (!defB.length) return null;
    const newer = (a, b) => rpOf(b)[0] - rpOf(a)[0] || rpOf(b)[1] - rpOf(a)[1];
    const last = defB.map(b => b.r).sort(newer)[0], [ep, rn] = rpOf(last), ended = ep + 2 * rn * DAY;
    const round = (S.myHist.rounds || []).find(x => x.h === last) || {};
    const md = myDefStore() || {}, savedT = md.saved ? Date.parse(md.saved) : 0;
    const out = { round: { h: last, foe: round.foe || '', ended: ended ? new Date(ended).toISOString() : null, rn }, missing: [], dcLow: [] };
    if (S.locked && S.locked.size && savedT && savedT < ended) {
      const mineL = new Set(myDefSquads().map(q => q[0])), seen = new Set();
      defB.filter(b => b.r === last).forEach(b => {
        const L = b.def[0];
        if (seen.has(L) || mineL.has(L)) return;
        seen.add(L);
        const sq = b.def.filter(u => S.me.units[u] && !S.me.units[u].ship);
        if (sq[0] === L && !sq.every(u => S.locked.has(u))) out.missing.push(sq);
      });
    }
    const lastEv = defB.filter(b => rpOf(b.r)[0] === ep);
    myDefSquads().forEach(sq => {
      const x = (S.myDefDc || {})[ldKey(sq)];
      if (!x || x.dc.lv < 9) return;
      const b = lastEv.filter(b => b.def[0] === sq[0]).sort((a, c) => newer(a.r, c.r) || String(c.date).localeCompare(String(a.date)))[0];
      if (!b) return;
      const ran = b.ddc ? b.ddc.t || 0 : 0;
      // a datacron from a set that has since expired says nothing about where datacrons are now
      if (b.ddc && b.ddc.s && S0_sets[b.ddc.s] && !S0_sets[b.ddc.s].active) return;
      if (ran < 9) out.dcLow.push({ sq, x, ran, date: b.date || '' });
    });
    return out;
  }
  const histCheckLines = () => {
    let hc = null; try { hc = historyCheck(); } catch (e) { console.warn('[GAC Scout+] history check', e); }
    if (!hc) return [];
    const W = [], sq = l => esc(l.map(nm).join(' / ')), rd = hc.round.foe ? `your round vs ${esc(hc.round.foe)}` : 'your latest recorded round';
    if (hc.missing.length) W.push(`On your defence in ${rd} but not in your saved list: ${hc.missing.map(sq).join('; ')}. Your list was last changed before that round ended. If any of these are still set in game, add them under Your defence (More ▸ Battle plan), or the plan may use their units in attack.`);
    hc.dcLow.forEach(d => W.push(`${sq(d.sq)} ran ${d.ran ? `a Lvl ${d.ran} datacron` : 'no datacron'} the last time it was attacked (${rd}). This plan gives it your ${dcNo(d.x.dc)} Lvl ${d.x.dc.lv} ${esc(setName(d.x.dc.s))}. If it's still on the lower one in game, the hold % here may be too high: move the datacron, or check the without-datacron figure.`));
    return W;
  };

  // "My saved defence matches the game for this round": one tick per opponent in the current event. Swap advice is
  // marked unverified in the export until it's ticked. Editing the list in Scout+ keeps the tick (those are your changes).
  const defConfirmed = () => {
    const e = store.defConfirm;
    return !!(e && S && S.opp && e.opp === S.opp.ally && e.fmt === S.oppHist.fmt && (EVSTART ? e.ev === EVSTART : Date.now() - e.t < 3 * DAY));
  };
  function setDefConfirmed(on) {
    if (on) store.defConfirm = { opp: S.opp.ally, fmt: S.oppHist.fmt, ev: EVSTART || 0, t: Date.now() };
    else delete store.defConfirm;
    save();
  }
  const confirmH = () => (EXPORTING || !S.locked.size ? '' : `<label class="confirm"><input type="checkbox" data-act="defok"${defConfirmed() ? ' checked' : ''}> My saved defence matches what's set in game for this round</label>`);

  // ---------- track record: predictions saved at the first scout, checked once swgoh.gg lists the round ----------
  // store.outLog[ev|opp] = { ev, opp, name, fmt, t, likely: [[lead, p]] (first scout, before any ticks), def: [[lead, hold]],
  // att: [[theirLead, myLead, est, relic levels you're ahead, speed you're ahead (fastest unit; null if unknown)]] (latest scout), res: the outcome once found }. The 40 newest are kept.
  // your fastest unit's speed minus theirs, saved with each prediction so the effect of speed can be measured later
  const spdDiff = (mine, theirs) => { const f = (us, sq) => Math.max(0, ...sq.map(u => (us[u] && us[u].spd) || 0)), a = f(S.me.units, mine), b = f(S.opp.units, theirs); return a && b ? Math.round(a - b) : null; };
  function logPredictions() {
    if (!S || !S.opp || !S.oppHist) return;
    const k = (EVSTART || 0) + '|' + S.opp.ally, L = (store.outLog = store.outLog || {}), e = L[k] || { ev: EVSTART || 0, opp: S.opp.ally, name: S.opp.name, fmt: S.oppHist.fmt, t: Date.now() };
    if (e.res) return;
    if (!e.likely && !seenSet().size) e.likely = (S.defs || []).filter(d => !d.ships && d.likely != null).slice(0, 30).map(d => [d.lead, +d.likely.toFixed(3)]);
    const P = S.pkg && (S.pkg.rec || S.pkg.cur);
    if (P) e.def = P.rows.map(r => [r.c.squad[0], +r.hold.toFixed(3)]);
    e.att = (S.plan || []).filter(p => p.pick && !p.d.ships).map(p => [p.d.lead, p.pick.lead || p.pick.squad[0], +(p.est || 0).toFixed(3), +(p.pick.delta || 0).toFixed(1), spdDiff(p.pick.squad, p.d.squad)]);
    e.u = Date.now(); e.v = VERSION;
    L[k] = e;
    const ks = Object.keys(L).sort((a, b) => (L[b].u || L[b].t) - (L[a].u || L[a].t));
    ks.slice(40).forEach(x => delete L[x]);
    save();
  }
  // find each logged round in your history and record what happened. A defence nobody attacked has no result (it isn't
  // a hold); a team of theirs you never attacked counts as not set (you usually attack every team).
  function resolveOutcomes() {
    const L = store.outLog || {}, H = S.myHist || {};
    let changed = false;
    Object.values(L).forEach(e => {
      if (e.res || !e.name) return;
      const r = (H.rounds || []).find(r => Math.abs(r.epoch - e.ev) < 3 * DAY && String(r.foe || '').trim().toLowerCase() === String(e.name).trim().toLowerCase());
      if (!r) return;
      const bs = (H.battles || []).filter(b => b.r === r.h).sort((a, b) => String(a.date).localeCompare(String(b.date)));
      if (!bs.length) return;
      const def = {}, att = {}, theirSet = new Set();
      bs.forEach(b => {
        if (b.side === 'DEF') { const o = (def[b.def[0]] = def[b.def[0]] || { n: 0, held: 0, ban: 0 }); o.n++; if (!b.win) o.held++; o.ban += b.win && b.banners ? b.banners : 0; }
        else { theirSet.add(b.def[0]); const k = b.def[0] + '|' + b.att[0]; if (!att[k]) att[k] = { first: b.win, n: 0 }; att[k].n++; }
      });
      e.res = { round: r.h, def, att, theirSet: [...theirSet], my: r.my, them: r.them };
      changed = true;
    });
    if (changed) save();
  }
  const brier = l => (l.length ? l.reduce((a, [p, y]) => a + (p - y) * (p - y), 0) / l.length : null);
  function trackRecord() {
    const done = Object.values(store.outLog || {}).filter(e => e.res && (!S || !S.oppHist || e.fmt === S.oppHist.fmt));
    if (!done.length) return { rounds: 0 };
    const lk = [], dh = [], at = [];
    let ban = 0, banN = 0;
    done.forEach(e => {
      const set = new Set(e.res.theirSet);
      (e.likely || []).forEach(([L, p]) => lk.push([p, set.has(L) ? 1 : 0]));
      (e.def || []).forEach(([L, p]) => { const o = e.res.def[L]; if (!o) return; for (let i = 0; i < o.n; i++) dh.push([p, i < o.held ? 1 : 0]); ban += o.ban; banN += o.n - o.held; });
      (e.att || []).forEach(([T, M, p]) => { const o = e.res.att[T + '|' + M]; if (o) at.push([p, o.first ? 1 : 0]); });
    });
    const mean_ = l => (l.length ? l.reduce((a, x) => a + x, 0) / l.length : null);
    const band = (l, lo, hi) => { const x = l.filter(([p]) => p >= lo && p < hi); return { n: x.length, predicted: mean_(x.map(v => v[0])), actual: mean_(x.map(v => v[1])) }; };
    const sum = l => ({ n: l.length, predicted: mean_(l.map(v => v[0])), actual: mean_(l.map(v => v[1])), brier: brier(l) });
    return { rounds: done.length, likely: { ...sum(lk), bands: [[0.8, 1.01], [0.5, 0.8], [0.2, 0.5], [0, 0.2]].map(([a, b]) => ({ from: a, to: Math.min(b, 1), ...band(lk, a, b) })) }, defenceBattles: sum(dh), attackFirstTries: sum(at), bannersConcededPerLoss: banN ? ban / banN : null };
  }
  function trackH() {
    const t = trackRecord(), f = x => (x == null ? '–' : pct(x));
    if (!t.rounds) return `<h3>7. Track record</h3><p class="sub">No finished rounds logged yet. Scout+ saves its predictions at each scout and checks them once swgoh.gg lists the round (after the event ends).</p>`;
    const row = (l, s) => `<tr><td>${l}</td><td>${s.n}</td><td>${f(s.predicted)}</td><td>${f(s.actual)}</td><td>${s.brier == null ? '–' : s.brier.toFixed(3)}</td></tr>`;
    return `<h3>7. Track record</h3><p class="sub">${t.rounds} finished round${t.rounds === 1 ? '' : 's'} in ${esc(S.oppHist.fmt)} where Scout+ saved its predictions. Lower Brier is better. A defence nobody attacked has no result; a team of theirs you didn't attack counts as not set.${t.rounds < 5 ? ' ⚠ Too few rounds to judge yet.' : ''}</p>
      <table class="stack"><tr><th>What</th><th>Cases</th><th>Predicted</th><th>Actual</th><th>Brier</th></tr>${row('Their likely defences (set)', t.likely)}${row('Your defence (held, per battle)', t.defenceBattles)}${row('Your attack picks (won first try)', t.attackFirstTries)}</table>
      <table class="stack"><tr><th>Likely</th><th>Cases</th><th>Predicted</th><th>Actually set</th></tr>${t.likely.bands.map(b => `<tr><td>${Math.round(b.from * 100)}–${Math.round(b.to * 100)}%</td><td>${b.n}</td><td>${f(b.predicted)}</td><td>${f(b.actual)}</td></tr>`).join('')}</table>
      ${t.bannersConcededPerLoss != null ? `<p class="sub">Banners conceded per defence lost: ${t.bannersConcededPerLoss.toFixed(1)}.</p>` : ''}`;
  }

  // ---------- chance they set a team not in their recorded history ----------
  // Their well-recorded rounds in this format, oldest first: a round counts as "new" when it has a defence leader not
  // seen in any earlier round. The first 4 rounds only build up what's been seen. Estimate = share of the last 20 counted
  // rounds, with a 95% range (Wilson). It doesn't say which team: see the never-seen strong teams.
  function novelty() {
    const H = S.oppHist;
    if (!H || !H.rounds) return null;
    const rs = likelyRounds(H).rs.slice().reverse().filter(r => r.cov >= 0.5 && r.set.size);
    if (rs.length < 8) return { rounds: rs.length, p: null };
    const seen = new Set(), flags = [];
    rs.forEach((r, i) => {
      const fresh = [...r.set].filter(L => !seen.has(L));
      if (i >= 4) flags.push(fresh.length);
      r.set.forEach(L => seen.add(L));
    });
    const use = flags.slice(-20), k = use.filter(x => x > 0).length, n = use.length, w = wilson(k / n, n);
    return { rounds: n, k, p: k / n, lo: w[0], hi: w[1], perRound: use.reduce((a, x) => a + x, 0) / n };
  }
  const noveltyLine = () => {
    let v = null; try { v = novelty(); } catch (e) { return ''; }
    if (!v) return '';
    if (v.p == null) return `Too few well-recorded rounds (${v.rounds}) to estimate how often ${esc(S.opp.name)} sets a team they haven't set before.`;
    return `Chance ${esc(S.opp.name)} sets at least one defence not in their recorded history: about ${pct(v.p)} (95% range ${Math.round(v.lo * 100)}–${Math.round(v.hi * 100)}%; it happened in ${v.k} of their last ${v.rounds} well-recorded rounds, ${v.perRound.toFixed(1)} new team${v.perRound === 1 ? '' : 's'} a round on average).${v.rounds < 12 ? ' ⚠ few rounds' : ''}`;
  };

  function viewMyDefence() {
    const isLead = u => !!(S.myDefByLead[u.id] || (CAP[u.id] && S.myFleetByCap[u.id]));
    const placed = u => S.locked.has(u.id) || S.fleet.has(u.id);
    const mine = Object.values(S.me.units).sort((a, b) => placed(a) - placed(b) || isLead(b) - isLead(a) || b.power - a.power);
    const saved = (myDefStore() || {}).saved && S.locked.size ? ` Last changed ${esc(when(myDefStore().saved))}.` : '';
    const chip = (id, attr) => `<button class="u lk" ${attr}="${esc(id)}" title="Remove">${IMG[id] ? `<img src="${esc(IMG[id])}" alt="">` : ''}<span>${esc(nm(id))}</span><i class="me">${lv(S.me.units[id])}</i> ✕</button>`;
    const any = S.locked.size || S.fleet.size;
    const size = sqSize();
    const chars = [...S.locked].filter(id => S.me.units[id] && !S.me.units[id].ship).length;
    const stale = staleDefence();
    const part = (S.defSq || []).filter(q => q.length !== size);
    const staleH = stale.length ? `<p class="warn">⚠ This list looks left over from an earlier event. ${stale.join(' ')} Everything on it is kept out of the attack plan and the suggested defence, so the plan will be wrong until it's fixed: press <b>Fill from my last round</b> (or <b>Clear all</b>), then fix anything you've changed.</p>` : '';
    const chunks = S.defSq || [];
    const nSq = myDefSquads().length;
    const open = S.defOpen ?? (!S.locked.size || stale.length > 0);
    return `<h2>Your defence</h2>${staleH}${part.length ? `<p class="warn">⚠ ${part.map(q => esc(q.map(nm).join(' / '))).join('; ')}: not a full squad of ${size}, so not counted as a defence team (no datacron, not in the brief). Add a unit to it, or remove it.</p>` : ''}<details id="defbox"${open ? ' open' : ''}><summary><b>${S.locked.size ? `${nSq} squad${nSq === 1 ? '' : 's'} (${chars} characters)` : 'Nothing set yet'}</b> · fleet: ${[...S.fleet].filter(id => CAP[id]).map(nm).map(esc).join(', ') || 'none'} <span class="sub">(tap to ${open ? 'hide' : 'show and edit'})</span></summary><p class="sub"><b>Fill from my last round</b> loads your defence from your most recent round on swgoh.gg where most of it was attacked (squads, zones and fleet); then tap ✕ on anything you've changed. Or pick a leader and the team you usually set with it is added. Tap ✕ on any unit to correct it, or add single units. The attack plan won't use them.</p>
      <p class="sub">Saved in this browser (one list per format, not per opponent), so it carries over to rounds 2 and 3. Use <b>Save to file</b> to move it to another device, and <b>Clear all</b> when a new GAC event starts.${saved}</p>
      <div class="picker"><input id="addu" list="myunits" placeholder="Add a unit or ship…" autocomplete="off"><datalist id="myunits">${mine.map(u => `<option value="${esc(nm(u.id))}">${lv(u)}${placed(u) ? ' · already on your defence' : u.ship ? (CAP[u.id] ? ' · adds your usual fleet' : ' · ship') : S.myDefByLead[u.id] ? ' · adds your usual team' : ''}</option>`).join('')}</datalist>
      <button class="chip" data-act="filllast" title="Replace this list with your defence from your most recent round on swgoh.gg where most of it was recorded">Fill from my last round</button>${any ? '<button class="chip" data-act="export">Save to file</button>' : ''}<button class="chip" data-act="import">Load from file</button><input type="file" id="impfile" accept=".json,application/json" hidden>${S.locked.size || store.myFleet ? '<button class="chip" data-act="clear">Clear all</button>' : ''}</div>
      ${chunks.length ? `<p class="sub">Set each squad's zone so the Decision brief knows where it is (otherwise it guesses from the last round it was attacked).</p><div class="dgrid">${chunks.map(c => { const k = ldKey(c), z = (store.defZones || {})[k] || ''; return `<div class="dsq">${c.map(id => chip(id, 'data-unlock')).join('')}${c.length === size ? `<select data-zone="${esc(k)}"><option value="">Zone…</option>${ZONES3.map(x => `<option${x === z ? ' selected' : ''}>${x}</option>`).join('')}</select>` : ''}</div>`; }).join('')}</div>` : '<p class="sub">No squads added yet.</p>'}
      <details id="fleetbox" ${S.fleetOpen ? 'open' : ''}><summary><b>Fleet defence:</b> ${[...S.fleet].filter(id => CAP[id]).map(nm).map(esc).join(', ') || (S.fleet.size ? S.fleet.size + ' ships' : 'none')} <span class="sub">(${store.myFleet ? 'edited by you' : 'from your latest season'}; tap to change)</span></summary>
      <p class="sub">Tap ✕ to remove a ship, or add a capital ship in the box above to add its usual fleet. These ships are kept out of the attack plan.${store.myFleet ? ' <button class="chip" data-act="fleetreset">Reset from my history</button>' : ''}</p>
      <div class="sq locked">${[...S.fleet].map(id => chip(id, 'data-unfleet')).join('') || '<span class="sub">No ships.</span>'}</div></details></details>`;
  }


  // ---------- decision brief: one page with the defence decision, built from the other tabs ----------
  // 95% Wilson interval for a hold rate h over n battles: the range the true figure most likely sits in
  const wilson = (h, n) => {
    if (!n) return null;
    const z = 1.96, d = 1 + z * z / n, c = (h + z * z / (2 * n)) / d, w = (z * Math.sqrt(h * (1 - h) / n + z * z / (4 * n * n))) / d;
    return [Math.max(0, c - w), Math.min(1, c + w)];
  };
  const rng = m => { const w = m && wilson(m.h, m.n); return w ? ` <small>(95% range ${Math.round(100 * w[0])}–${Math.round(100 * w[1])}%)</small>` : ''; };
  const srcF = m => (m ? `${pct(m.h)} <small>of ${kNum(m.n)}</small>${m.src === 'ins' && m.scope && m.scope !== 'div' ? ' <small>(whole league: too few in your division)</small>' : ''}${rng(m)}${m.n < 20 ? ' <span class="warn">⚠ under 20 battles</span>' : ''}` : '–');
  // a squad's score, meta figures and per-attacker odds as it would really be set (with or without its datacron)
  const effS = c => (c.eff != null ? c.eff : !c.onDef && c.dc && c.useDc !== true && c.no ? c.no.score : c.score);
  const effVs = c => (!c.onDef && c.dc && c.useDc !== true && c.no ? c.no.vsAll : c.vsAll) || [];
  const metaList = c => [c.sg, c.hu, insEff(c)].filter(Boolean);
  const metaMean = c => { const l = metaList(c); return l.length ? mean(l.map(m => m.h)) : null; };
  const enough = c => { const m = !c.onDef && c.dc && c.useDc !== true && c.no ? c.no.meta : c.meta; return !!m && m.n >= 20 && c.conf !== 'low'; };
  const dcNo = dc => '#' + ((S.me.dcs || []).indexOf(dc) + 1);
  const epOfR = r => { const m = (r || '').match(/O(\d+)\/(\d)?/); return m ? +m[1] + (+m[2] || 0) / 10 : 0; }; // newer events, then later rounds, sort higher
  // how many defence squads (and fleets) each zone takes: the most distinct defences seen in a zone in one round this
  // season, across both histories. Only attacked defences are recorded, so these are minimums.
  function slotCounts() {
    const out = {}, note = { rounds: 0 };
    [S.myHist, S.oppHist].forEach(h => {
      const cur = (h.seasons || [])[0];
      const per = {};
      h.battles.filter(b => b.side === 'DEF' && b.zone >= 0 && (!cur || b.season === cur)).forEach(b => {
        const z = SHIP[b.def[0]] ? 'Fleet' : zoneName(b.zone, b.zn);
        ((per[b.r] = per[b.r] || {})[z] = per[b.r][z] || new Set()).add(b.def[0]);
      });
      note.rounds += Object.keys(per).length;
      Object.values(per).forEach(zs => Object.entries(zs).forEach(([z, set]) => (out[z] = Math.max(out[z] || 0, set.size))));
    });
    return { zones: out, rounds: note.rounds };
  }
  // the zone each of your defence leaders was in, the last round it was attacked
  function myZones() {
    const z = {}, set = store.defZones || {};
    myDefSquads().forEach(sq => { if (set[ldKey(sq)]) z['@' + ldKey(sq)] = { zone: set[ldKey(sq)], saved: true }; });
    S.myHist.battles.filter(b => b.side === 'DEF' && b.zone >= 0).forEach(b => {
      const L = b.def[0], ep = epOfR(b.r);
      if (!z[L] || ep > z[L].ep) z[L] = { ep, zone: SHIP[L] ? 'Fleet' : zoneName(b.zone, b.zn) };
    });
    return z;
  }
  // keep / remove / add: a placed squad is swapped only for a clearly better suggestion with enough data
  // swaps the player said they're not doing, kept for the current event: "<out squad key>|<in squad key>"
  const swapNoEntry = () => { const e = store.swapNo; return e && Date.now() - e.t < 7 * DAY && (!EVSTART || !e.ev || e.ev === EVSTART) ? e : null; };
  const swapNo = () => new Set((swapNoEntry() || {}).pairs || []);
  // the swap sentence, with a ✓ (I made it) and ✕ (not doing it) on screen
  const swapLine = (x, i, withPct) => `<p class="swapline">Swap <b>${esc(x.out.squad.map(nm).join(' / '))}</b> for <b>${esc(x.in.squad.map(nm).join(' / '))}</b>${withPct ? ` (${pct(effS(x.out))} → ${pct(effS(x.in))})` : ''}${reserveTxt(x.in) ? ` (${reserveTxt(x.in)})` : ''}.${EXPORTING ? '' : ` <button class="sw ok" data-swap="${i}" data-do="yes" title="I made this swap: update my saved defence">✓ Done</button><button class="sw no" data-swap="${i}" data-do="no" title="I'm not doing this swap: stop suggesting it this event">✕ Not doing</button>`}</p>`;
  const swapNoNote = () => { const n = swapNo().size; return n && !EXPORTING ? `<p class="sub">${n} suggested swap${n === 1 ? '' : 's'} hidden because you said you're not doing ${n === 1 ? 'it' : 'them'}. <a href="#" data-act="swapreset">Show again</a></p>` : ''; };
  // ✓ Done: the squad coming in takes the place (and zone) of the one going out on your saved defence
  function applySwap(x) {
    const kOut = ldKey(x.out.squad), kIn = ldKey(x.in.squad);
    const zs = myZones(), e = zs['@' + kOut] || zs[x.out.squad[0]];
    const at = S.defSq.findIndex(q => ldKey(q) === kOut);
    if (at < 0) return false;
    S.defSq[at] = [...x.in.squad];
    store.defZones = store.defZones || {};
    if (e && ZONES3.includes(e.zone)) store.defZones[kIn] = e.zone;
    delete store.defZones[kOut];
    syncLocked();
    return e || null;
  }
  // a replacement must hold at least as well on EVERY source the placed squad has (swgoh.gg squads, HotUtils, Insight).
  // A source the replacement has no figure for counts as a fail, and so does Insight from a different pool
  // (e.g. whole league because there were too few battles in your division, against the placed squad's division figure).
  // Averaging the sources (before v3.7.8) let one high Insight number outvote a lower HotUtils one and a missing one.
  const metaBeats = (x, w) => [['sg', c => c.sg], ['hu', c => c.hu], ['ins', insEff]].every(([k, f]) => {
    const a = f(w); if (!a) return true;
    const b = f(x); if (!b) return false;
    return (k !== 'ins' || (b.scope || 'div') === (a.scope || 'div')) && relHold(x, b.h) >= relHold(w, a.h);
  });
  // the hold % at your relics, shown only when it moves by 3 points or more
  const relH = (c, m) => (m && c.rel && Math.abs(relHold(c, m.h) - m.h) >= 0.03 ? `<b class="me">At your relics (average R${c.rel.lv.toFixed(1)}): about ${pct(relHold(c, m.h))}</b><br>` : '');
  const relX = (c, m) => (c.rel ? { yours: +c.rel.lv.toFixed(1), usual: +c.rel.usual.toFixed(1), usualMeasured: c.rel.read, holdAtYourRelics: m ? +relHold(c, m.h).toFixed(3) : null } : null);
  // why a team is on defence rather than in the attack plan
  const reserveTxt = c => {
    const x = (S.reserve || []).find(y => y.c === c); if (!x) return '';
    const now = x.was && (S.plan || []).find(p => p.d.lead === x.was.vs);
    return `best used on defence: holds about ${pct(x.hold)}${x.was ? `. Attack on ${esc(nm(x.was.vs))}: ${pct(x.was.est)} with it, ${now && now.pick ? pct(now.est) + ' without' : 'no team without it'}` : ''}`;
  };
  function defReview() {
    const mine = myDefSquads().map(sq => (S.defCands || []).find(c => c.onDef && ldKey(c.squad) === ldKey(sq))).filter(Boolean);
    const asc = [...mine].sort((a, b) => effS(a) - effS(b));
    const pool = (S.defPlan || []).filter(enough).sort((a, b) => effS(b) - effS(a)), used = new Set(), swaps = [];
    for (const weak of asc) {
      const no = swapNo();
      const c = pool.find(x => !used.has(x) && !no.has(ldKey(weak.squad) + '|' + ldKey(x.squad)) && effS(x) >= effS(weak) + 0.03 && metaBeats(x, weak));
      if (!c) continue;
      used.add(c); swaps.push({ out: weak, in: c });
    }
    return { mine, swaps, outSet: new Set(swaps.map(x => x.out)) };
  }

  // ---------- defence as a package ----------
  // Their attack teams (not using units they need for their own usual defence, each unit once) are matched to your
  // defence squads the way that wins them the most battles: an assignment problem, solved with the Hungarian method.
  // Squads none of their known attackers reach are hit by "other teams" at the squad's meta hold %.
  function hungarian(a) { // square cost matrix, minimised; returns the column for each row
    const n = a.length, u = Array(n + 1).fill(0), v = Array(n + 1).fill(0), p = Array(n + 1).fill(0), way = Array(n + 1).fill(0);
    for (let i = 1; i <= n; i++) {
      p[0] = i; let j0 = 0; const minv = Array(n + 1).fill(Infinity), used = Array(n + 1).fill(false);
      do {
        used[j0] = true; const i0 = p[j0]; let d = Infinity, j1 = 0;
        for (let j = 1; j <= n; j++) if (!used[j]) { const c = a[i0 - 1][j - 1] - u[i0] - v[j]; if (c < minv[j]) { minv[j] = c; way[j] = j0; } if (minv[j] < d) { d = minv[j]; j1 = j; } }
        for (let j = 0; j <= n; j++) if (used[j]) { u[p[j]] += d; v[j] -= d; } else minv[j] -= d;
        j0 = j1;
      } while (p[j0] !== 0);
      do { const j1 = way[j0]; p[j0] = p[j1]; j0 = j1; } while (j0);
    }
    const r = Array(n); for (let j = 1; j <= n; j++) if (p[j]) r[p[j] - 1] = j - 1; return r;
  }
  function packageSim(S) {
    const seenK = seenSet();
    const keep = new Set((seenK.size ? seenPool().filter(d => seenK.has(d.lead)) : (S.defs || []).filter(d => d.likely >= 0.5)).filter(d => !d.ships).flatMap(d => d.squad)), usedU = new Set();
    const atts = (S.atts || []).filter(a => !SHIP[a.lead]).map(a => ({ lead: a.lead, squad: top(a.squads, 1)[0][0].split(',') }))
      .filter(a => !a.squad.some(u => keep.has(u) || usedU.has(u)) && (a.squad.forEach(u => usedU.add(u)), true)).slice(0, 12);
    const holdP = (c, lead) => { const v = lead && effVs(c).find(x => x.lead === lead); return v ? v.p : !c.onDef && c.dc && c.useDc !== true && c.no && c.no.prior != null ? c.no.prior : c.prior; };
    const run = list => {
      if (!list.length) return null;
      const n = Math.max(list.length, atts.length);
      const cost = Array.from({ length: n }, (_, i) => Array.from({ length: n }, (_, j) => (j >= list.length ? 0 : -(1 - holdP(list[j], i < atts.length ? atts[i].lead : null)))));
      const asg = hungarian(cost), rows = list.map(c => ({ c, att: null }));
      asg.forEach((j, i) => { if (j < list.length && i < atts.length) rows[j].att = atts[i]; });
      rows.forEach(r => { r.hold = holdP(r.c, r.att && r.att.lead); const v = r.att && effVs(r.c).find(x => x.lead === r.att.lead); r.n = v ? v.n : 0; r.gN = v ? v.gN || 0 : 0; });
      return { exp: rows.reduce((a, r) => a + r.hold, 0), base: rows.filter(r => !r.att).reduce((a, r) => a + r.hold, 0), rows };
    };
    const R = S.review || defReview();
    const listFor = sw => R.mine.map(c => (sw.find(x => x.out === c) || { in: c }).in);
    const cur = R.mine.length ? run(R.mine) : null;
    // the package has the last word: a swap is only suggested if, with their attackers matched up, it doesn't lower
    // the expected holds, on its own and together with the other swaps (before v3.7.8 it only printed a warning)
    if (cur && R.swaps.length) {
      const gone = [];
      // dropping a swap takes back the datacron its squad would have freed, which can change the others: check again
      // until nothing more is dropped
      for (;;) {
        let keep = R.swaps.filter(x => run(listFor([x])).exp >= cur.exp - 0.005);
        if (keep.length && run(listFor(keep)).exp < cur.exp - 0.005) keep = [];
        if (keep.length === R.swaps.length) break;
        gone.push(...R.swaps.filter(x => !keep.includes(x)).map(x => ({ ...x, cur: cur.exp, with: run(listFor([x])).exp })));
        R.swaps = keep;
        loanFreed(S, keep);
      }
      if (gone.length) { R.dropped = [...(R.dropped || []), ...gone]; R.outSet = new Set(R.swaps.map(x => x.out)); }
    }
    S.pkg = cur ? { atts, cur, rec: R.swaps.length ? run(listFor(R.swaps)) : null } : null;
  }
  function pkgH() {
    const P = S.pkg;
    if (!P || !P.cur) return '';
    const ev = r => !r.att ? '<div class="sub">squad\'s overall estimate</div>' : r.n + r.gN ? `<div class="sub">from ${[r.n ? `${r.n} battle${r.n === 1 ? '' : 's'} here` : '', r.gN ? `${kNum(r.gN)} league battles` : ''].filter(Boolean).join(' + ')}${r.n + r.gN < 20 ? ' <span class="warn">⚠ thin</span>' : ''}</div>` : '<div class="sub warn">no battles between these teams: estimated from the meta</div>';
    const tbl = x => `<table class="stack"><tr><th>Your squad</th><th>Likely attacked by</th><th>Holds</th></tr>${x.rows.map(r => `<tr><td>${squadH(r.c.squad, 'me')}</td><td>${r.att ? squadH(r.att.squad, 'opp') : '<span class="sub">other teams</span>'}</td><td>${r.hold < 0.01 ? 'under 1%' : pct(r.hold)}${r.hold < 0.15 ? ' <span class="warn">weak spot</span>' : ''}${ev(r)}</td></tr>`).join('')}</table>`;
    const worse = P.rec && P.rec.exp < P.cur.exp - 0.05, gain = P.rec ? P.rec.exp - P.cur.exp : 0;
    return `<h3>2. Defence as a package</h3><p class="sub">${esc(S.opp.name)}'s ${P.atts.length} known attack teams (leaving out units they need for their usual defence), each sent at the squad of yours it does best against. One attack per squad; second attempts and teams they haven't shown aren't modelled.</p>
      <p>Expected holds: <b>${P.cur.exp.toFixed(1)}</b> with your current defence${P.rec ? `, <b>${P.rec.exp.toFixed(1)}</b> with the swaps above` : ''} (out of ${P.cur.rows.length}). ${P.cur.base ? `<small>${P.cur.base.toFixed(1)} of that is squads none of their known attack teams reach, at their overall meta hold %.</small>` : ''}</p>
      ${worse ? '<p class="warn">The swaps look worse once their attackers are matched up: consider keeping your current defence.</p>' : P.rec && gain < 0.5 ? `<p class="sub"><b>Small gain</b> (+${gain.toFixed(1)} expected holds, under the 0.5 this tool treats as meaningful), so keeping your current defence is just as reasonable.</p>` : ''}
      ${tbl(P.rec && !worse ? P.rec : P.cur)}`;
  }
  function viewBrief() {
    const me = S.me.name, opp = S.opp.name, sl = slotCounts(), zs = myZones(), R = S.review || defReview();
    const top2 = S.atts.filter(a => !SHIP[a.lead]).slice(0, 2), zOrder = ['North', 'South', 'Trap', 'Fleet'];
    const zSort = (a, b) => (zOrder.indexOf(a) + 1 || 9) - (zOrder.indexOf(b) + 1 || 9);
    let h = `<h2>Decision brief</h2>`;
    const st = staleDefence();
    if (st.length) h += `<p class="warn">⚠ Your saved defence looks out of date. ${st.join(' ')} Everything below depends on it. <button class="chip" data-act="filllast">Fill from my last round</button> then check it under More ▸ Battle plan.</p>`;
    h += confirmH();
    const short = store.briefShort !== false; // Short is the default; Full once chosen (exports always use Full)
    if (!EXPORTING) h += `<div class="filters">View: <button class="chip ${short ? 'on' : ''}" data-brief="short">Short</button><button class="chip ${short ? '' : 'on'}" data-brief="full">Full</button></div>`;
    if (short && !EXPORTING) return h + briefShort(R, top2, zs);
    h += `<p class="sub">Everything needed for the defence decision on one page. The other tabs have the detail.</p>`;
    // 2. review
    const oppCheck = c => top2.map(a => {
      const v = effVs(c).find(x => x.lead === a.lead);
      if (!v) return '';
      const ev = (v.n ? v.n : 0) + (v.gN || 0);
      return `<div class="sub">vs their ${esc(nm(a.lead))}: holds about ${pct(v.p)}${ev ? ` <small>(${v.n ? `${v.held}/${v.n} here` : ''}${v.n && v.gN ? ', ' : ''}${v.gN ? `${kNum(v.gN)} league battles` : ''})</small>` : ' <small>(no direct battles, from the meta)</small>'}${ev && ev < 20 ? ' <span class="warn">⚠ thin</span>' : ''}</div>`;
    }).join('');
    const dcNote = c => (c.onDef ? (c.dc ? `<div class="sub">suggested: your ${dcNo(c.dc.dc)} ${dcTxt(c.dc, '')}</div>` : '<div class="sub">no datacron</div>') : c.useDc && c.dc ? `<div class="sub">put your ${dcNo(c.dc.dc)} ${dcTxt(c.dc, '')} on it</div>` : c.dc ? '<div class="sub">rated without a datacron (yours is used elsewhere)</div>' : '<div class="sub">no datacron</div>');
    const row = (c, verdict, cls) => `<tr><td><b class="${cls}">${verdict}</b></td><td>${squadH(c.squad, 'me')}${dcNote(c)}${verdict === 'ADD' && c.hasGL ? '<div class="sub warn">puts a Galactic Legend on defence</div>' : ''}</td><td>${bar(effS(c))}</td><td>${srcF(c.sg)}</td><td>${srcF(c.hu)}</td><td>${srcF(insEff(c))}</td><td>${oppCheck(c) || '–'}</td></tr>`;
    h += `<h3>1. Your defence: keep, remove, add</h3>`;
    if (!R.mine.length) h += `<p class="sub">No defence saved yet. Add your placed defence at the top of More ▸ Battle plan to get a keep/remove review. Best squads to set are under Suggested defence.</p>`;
    else {
      h += `<p class="sub">Score = a ranking guide, roughly an estimated hold against ${esc(opp)}: half the meta hold % (${S.INS ? insLabel('div') : S.HU ? 'HotUtils' : 'swgoh.gg'}), half how it does against the attack teams ${esc(opp)} uses, both adjusted for your relics and theirs. A squad is only swapped when the replacement scores at least 3 points higher, holds at least as well on every meta source the placed squad has (swgoh.gg squads, HotUtils, Insight from the same pool), the hold % driving its score has 20+ battles, and it doesn't lower the expected holds once their attackers are matched up (section 2). Keep Galactic Legends for attack: <b>${S.keepGL ? 'on' : 'off'}</b>.</p>
      <table class="stack"><tr><th></th><th>Squad</th><th>Score</th><th>${sgLabel()}</th><th>HotUtils</th><th>${S.INS ? insLabel('div') : 'Insight'}</th><th>Their main attackers${top2.length ? ` (${top2.map(a => esc(nm(a.lead))).join(', ')})` : ''}</th></tr>
      ${byZoneOrder(R.mine, zs).map(c => (R.outSet.has(c) ? row(c, 'REMOVE', 'warn') : row(c, 'KEEP', 'me'))).join('')}${addDivider(R.swaps.length, 7)}${R.swaps.map(x => row(x.in, 'ADD', 'me')).join('')}</table>
      ${swapNoNote()}${EXPORTING && !defConfirmed() ? '<p class="warn">⚠ Unverified: the saved defence wasn\'t confirmed as matching the game for this round, so the keep/remove/add review may be based on an old list.</p>' : ''}${R.swaps.length ? R.swaps.map((x, i) => swapLine(x, i, true)).join('') : '<p><b class="me">No swaps: nothing free scores clearly better than what you have set.</b></p>'}`;
    }
    h += untestedH(R);
    h += pkgH();
    // 3. lineup
    if (R.mine.length) {
      const by = {};
      R.mine.forEach(c => {
        const sw = R.swaps.find(x => x.out === c), sq = sw ? sw.in : c, e = zs['@' + ldKey(c.squad)] || zs[c.squad[0]], z = e ? e.zone : 'Zone not set';
        (by[z] = by[z] || []).push({ c: sq, src: !e ? '' : e.saved ? '' : 'from history: check', sw: !!sw });
      });
      const caps = [...S.fleet].filter(u => CAP[u]), inF = new Set();
      const fleets = caps.map(cp => { const base = (S.myFleetByCap[cp] || [cp]).filter(u => S.fleet.has(u) && !inF.has(u)); base.forEach(u => inF.add(u)); return base; });
      caps.forEach((cp, i) => [...S.fleet].filter(u => !inF.has(u) && !CAP[u] && S.fleetSeen && S.fleetSeen[cp] && S.fleetSeen[cp].has(u)).forEach(u => { inF.add(u); fleets[i].push(u); }));
      const rest = [...S.fleet].filter(u => !inF.has(u));
      const unset = R.mine.filter(c => !zs['@' + ldKey(c.squad)]).length;
      h += foldH('lineup', '3. Final line-up', `<p class="sub">Zones are the ones you set under Your defence; where none is set, the zone it was in the last time it was attacked. An added squad takes the zone of the one it replaces.</p>
        ${unset ? `<p class="warn">${unset} squad${unset === 1 ? "'s" : "s'"} zone${unset === 1 ? ' is' : 's are'} guessed from history or unknown. Set the zone under Your defence (More ▸ Battle plan) so this is exact.</p>` : ''}
        <table class="stack"><tr><th>Zone</th><th>Squads</th></tr>${Object.entries(by).sort((a, b) => zSort(a[0], b[0])).map(([z, l]) => `<tr><td>${esc(z)}${sl.zones[z] ? ` <small>(${l.length} of at least ${sl.zones[z]})</small>` : ''}</td><td>${l.map(x => squadH(x.c.squad, 'me') + (x.src || x.sw ? `<div class="sub">${[x.sw ? 'added, takes the replaced squad\'s zone' : '', x.src].filter(Boolean).join(' · ')}</div>` : '')).join('')}</td></tr>`).join('')}
        ${fleets.map((f, i) => `<tr><td>Fleet ${i + 1}</td><td>${squadH(f, 'me')}<div class="sub">${esc(nm(f[0]))} with every saved ship that has flown with it on your defence. Which are starters and which are reinforcements isn't recorded: check in game.</div></td></tr>`).join('') || '<tr><td>Fleet</td><td><span class="sub">No fleet saved.</span></td></tr>'}
        ${rest.length ? `<tr><td>Fleet ?</td><td>${squadH(rest, 'me')}<div class="sub warn">Never seen with any of your capital ships on defence: place these yourself.</div></td></tr>` : ''}</table>`);
    }
    // 4. datacrons
    const live = (S.me.dcs || []).filter(dcLive), checks = [];
    {
      const seen = {}, add = (u, w) => (seen[u] = seen[u] || []).push(w);
      R.mine.forEach(c => (R.swaps.find(x => x.out === c) || { in: c }).in.squad.forEach(u => add(u, 'defence')));
      S.fleet.forEach(u => add(u, 'fleet'));
      (S.plan || []).forEach(p => p.pick && p.pick.squad.forEach(u => add(u, 'attack')));
      const dup = Object.keys(seen).filter(u => seen[u].length > 1);
      checks.push(dup.length ? `<span class="warn">Units used twice: ${dup.map(u => `${esc(nm(u))} (${seen[u].join(', ')})`).join('; ')}.</span>` : `Final line-up check: no unit or ship is used twice across the line-up, fleets and attack plan (${Object.keys(seen).length} units).`);
    }
    if (live.length) {
      const defOf = id => Object.values(S.myDefDc || {}).find(x => x.dc.id === id);
      const defSq = id => { const k = Object.keys(S.myDefDc || {}).find(k => S.myDefDc[k].dc.id === id); return k ? myDefSquads().find(sq => ldKey(sq) === k) : null; };
      const dcUse = {};
      R.mine.filter(c => !R.outSet.has(c)).forEach(c => { const x = (S.myDefDc || {})[ldKey(c.squad)]; if (x) dcUse[x.dc.id] = (dcUse[x.dc.id] || 0) + 1; });
      (S.plan || []).forEach(p => { if (p.dcX) dcUse[p.dcX.dc.id] = (dcUse[p.dcX.dc.id] || 0) + 1; });
      R.swaps.forEach(x => { if (x.in.useDc && x.in.dc) dcUse[x.in.dc.dc.id] = (dcUse[x.in.dc.dc.id] || 0) + 1; });
      const twice = live.filter(dc => dcUse[dc.id] > 1);
      checks.push(twice.length ? `<span class="warn">Datacron used twice: ${twice.map(dcNo).join(', ')}.</span>` : `Datacron check: no datacron is on more than one team (${Object.keys(dcUse).length} in use).`);
      const rows = live.map(dc => {
        const ds = defSq(dc.id), p = (S.plan || []).find(p => p.dcX && p.dcX.dc.id === dc.id);
        const sw = R.swaps.find(x => x.in.useDc && x.in.dc && x.in.dc.dc.id === dc.id);
        const out = ds && R.outSet.has((S.defCands || []).find(c => c.onDef && ldKey(c.squad) === ldKey(ds)));
        const where = sw ? `Defence (added): ${esc(sw.in.squad.map(nm).join(' / '))}` : ds && !out ? `Defence: ${esc(ds.map(nm).join(' / '))}` : p ? `Attack: ${esc(p.pick.squad.map(nm).join(' / '))} vs their ${esc(nm(p.d.lead))}` : 'Spare';
        const chars = dc.ab.filter(t => t.type === 4).map(t => t.name);
        return { used: where !== 'Spare', lv: dc.lv, h: `<tr><td>${dcNo(dc)} Lvl ${dc.lv} ${esc(setName(dc.s))}${dc.f ? ' (focused)' : ''}${chars.length ? `<div class="sub">${esc(chars.join(', '))}</div>` : ''}</td><td>${where}</td></tr>` };
      }).sort((a, b) => b.used - a.used || b.lv - a.lv);
      const show_ = COMPACT ? rows.filter(r => r.used) : rows;
      h += foldH('dcs', '4. Datacrons', `<p class="sub">#N is a number for each of your datacrons in this report, so two with the same name can be told apart. Swgoh.gg doesn't show which datacron is on which defence team, so these are suggestions: one per team, character matches first, recalculated from your saved defence each time. If the game differs, go by the game.</p><table class="stack"><tr><th>Datacron</th><th>Used on</th></tr>${show_.map(r => r.h).join('')}</table>${COMPACT && rows.length > show_.length ? `<p class="sub">${rows.length - show_.length} more live datacrons are spare.</p>` : ''}`);
    }
    h += `<p>${checks.join('<br>')}</p>`;
    // 5. attack plan
    h += attackShortH('5. ');
    if (EXPORTING) h += dcEdgeH();
    // 6. warnings
    const W = [];
    const thin = [...R.mine.filter(c => !R.outSet.has(c)), ...R.swaps.map(x => x.in)].filter(c => !metaList(c).some(m => m.n >= 20));
    if (thin.length) W.push(`Under 20 battles on every source for: ${thin.map(c => esc(c.squad.map(nm).join(' / '))).join('; ')}.`);
    (R.dropped || []).forEach(x => W.push(`Swap not suggested: ${esc(x.in.squad.map(nm).join(' / '))} for ${esc(x.out.squad.map(nm).join(' / '))} scored higher but lowers the expected holds against ${esc(opp)}'s attackers (${x.cur.toFixed(1)} → ${x.with.toFixed(1)}).`));
    if (R.mine.length && !defConfirmed()) W.push('The saved defence wasn\'t ticked as matching the game for this round (top of the Decision brief), so the review and swaps are unverified.');
    histCheckLines().forEach(w => W.push(w));
    { const nv = noveltyLine(); if (nv) W.push(nv); }
    if (S.unseen.length) W.push(`${S.unseen.length} strong teams in ${esc(opp)}'s roster have never been seen on their defence (${S.unseen.slice(0, 4).map(d => esc(nm(d.lead))).join(', ')}${S.unseen.length > 4 ? '…' : ''}). Check the Their defences tab.`);
    if (!S.HU) W.push('No HotUtils data (the daily copy couldn\'t be loaded and none was pasted), so its column is empty.');
    else if (S.HU.auto && SG.season && S.HU.season && S.HU.season < SG.season) W.push(`The HotUtils data is from season ${S.HU.season} (dated ${esc(new Date(S.HU.asOf).toLocaleDateString(undefined, { day: 'numeric', month: 'short' }))}): HotUtils hasn't published season ${SG.season} ${S.oppHist.fmt} numbers yet.`);
    else if (S.HU.auto && Date.now() - Date.parse(S.HU.asOf) > 2 * DAY) W.push(`The HotUtils data is ${Math.round((Date.now() - Date.parse(S.HU.asOf)) / DAY)} days old (season ${S.HU.season}).`);
    else if (!S.HU.auto && gstore.hu && Date.now() - gstore.hu.t > 2 * DAY) W.push(`The HotUtils data was pasted ${Math.round((Date.now() - gstore.hu.t) / DAY)} days ago.`);
    if (!S.INS) W.push('No GAC Insight in this scout, so there are no division figures and datacrons aren\'t split out.');
    insMissingW().forEach(w => W.push(w));
    const oF = S.oppHist.fmt === '5v5' ? '3v3' : '5v5', oth = myDefStore(oF);
    if (!S.locked.size && oth && Array.isArray(oth.squads) && oth.squads.length) W.push(`No ${S.oppHist.fmt} defence saved yet. The saved defence is kept per format: the ${oF} list (${oth.squads.length} squads) is only used in ${oF} scouts, so it blocks nothing here.`);
    W.push('Mods, speed and zone feats are not in the win % (a much faster opposing team is flagged with ⚡).');
    W.push('swgoh.gg only records defences that were attacked, so slot counts and their usual defences are minimums.');
    if (EXPORTING) h += `<h3>6. Warnings and gaps</h3><ul>${W.map(w => `<li>${w}</li>`).join('')}</ul>`;
    if (EXPORTING) { try { h += trackH(); } catch (e) { console.warn('[GAC Scout+] track record', e); } }
    return h;
  }

  // why a defence is as likely as it is, in a few words
  const likelyWhy = d => (d.why || []).join(', ');
  const seenTxt = d => (seenSet().has(d.lead) ? '<b class="opp">seen in game</b>' : d.unseen ? 'never seen on their defence' : `likely ${pct(d.likely)}${d.lastRound ? ' · set last round' : ''}`);
  function theirDefBox() {
    const seen = seenSet(), pool = seenPool();
    if (!pool.length) return '';
    if (EXPORTING) return seen.size ? `<p>Their defence as ticked in game (the attack plan uses only these): ${pool.filter(d => seen.has(d.lead)).map(d => esc(d.squad.map(nm).join(' / '))).join('; ')}.</p>` : '';
    const open = S.seenOpen ?? false;
    return `<details id="seenbox" class="sub"${open ? ' open' : ''}><summary><b>Their actual defence:</b> ${seen.size ? `<b class="opp">${seen.size} ticked</b>, the plan uses those plus their usual fleets` : 'tick what you see in game (optional)'}</summary>
      <p class="sub">Once their defence is up, tick the squads you can see. The attack plan then plans against exactly those (and their usual fleets) instead of guessing from their history.${seen.size ? ' <button class="chip" data-act="seenclear">Clear ticks</button>' : ''}</p>
      <div class="dgrid">${pool.map(d => `<label class="dsq seen"><input type="checkbox" data-seen="${esc(d.lead)}"${seen.has(d.lead) ? ' checked' : ''}>${squadH(d.squad, 'opp')}<small>${d.ships ? 'Fleet' : d.unseen ? 'never seen' : pct(d.likely)}</small></label>`).join('')}</div></details>`;
  }
  // a flag when their team is clearly faster than your counter (speed isn't in the odds)
  // average speed from mods per unit: theirs minus yours (null when either side's mods aren't on swgoh.gg)
  function modGap(mine, their) {
    const avg = (sq, who) => { const v = sq.map(u => who.units[u] && who.units[u].ms).filter(x => x > 0); return v.length === sq.length ? mean(v) : null; };
    const a = avg(mine, S.me), b = avg(their, S.opp);
    return a == null || b == null ? null : Math.round(b - a);
  }
  function speedH(c, d) {
    const fast = (sq, who) => Math.max(0, ...sq.map(u => (who.units[u] && who.units[u].spd) || 0));
    if (!c || !d || d.ships || c.squad.some(u => SHIP[u])) return '';
    const th = fast(d.squad, S.opp), mi = fast(c.squad, S.me);
    return th && mi && th - mi >= 30 ? `<div class="sub warn">⚡ Their team is faster: fastest ${th} speed vs your ${mi} (+${th - mi}). Speed isn't in the win %.</div>` : modGap(c.squad, d.squad) >= 20 ? `<div class="sub warn">Their team has better speed mods: +${modGap(c.squad, d.squad)} per unit on average. Not in the win %.</div>` : '';
  }
  // your placed squads in zone order (North, South, Trap, zone unknown last), keeping your order within a zone
  const ZORDER = ['North', 'South', 'Trap'];
  const byZoneOrder = (list, zs) => {
    const zr = c => { const e = zs['@' + ldKey(c.squad)] || zs[c.squad[0]]; const i = e ? ZORDER.indexOf(e.zone) : -1; return i < 0 ? 9 : i; };
    return list.map((c, i) => [c, i]).sort((a, b) => zr(a[0]) - zr(b[0]) || a[1] - b[1]).map(x => x[0]);
  };
  const addDivider = (n, cols) => (n ? `<tr class="divider"><td colspan="${cols}">▼ Suggested addition${n === 1 ? '' : 's'}: not on your defence yet</td></tr>` : '');
  // a section that starts folded; on screen only (exports show it open as a normal heading). Open/closed is remembered.
  function foldH(id, title, body, tag = 'h3') {
    if (EXPORTING) return `<${tag}>${esc(title)}</${tag}>${body}`;
    const open = S.folds && S.folds[id];
    return `<details class="fold" data-fold="${id}"${open ? ' open' : ''}><summary><${tag}><span class="arr">▶</span>${esc(title)} <small>${open ? 'tap to hide' : 'tap to show'}</small></${tag}></summary>${body}</details>`;
  }
  // the short attack plan (brief section 5, and the short brief)
  function attackShortH(no = '') {
    if (!(S.plan || []).length) return theirDefBox();
    return `<h3>${no}Attack plan (short)</h3>${theirDefBox()}<table class="stack"><tr><th>Their defence</th><th>Your counter</th><th>Est. win</th></tr>${S.plan.map(p => `<tr><td>${squadH(p.d.squad, 'opp')}<div class="sub">${esc(zoneTxt(p.d))} · ${seenTxt(p.d)}</div></td><td>${p.pick ? squadH(p.pick.squad, 'me') + (p.dcX ? `<div class="sub">with your ${dcNo(p.dcX.dc)} ${dcTxt(p.dcX, '')}</div>` : '') + backupH(p) + cleanupH(p) + speedH(p.pick, p.d) : '<span class="warn">No free counter</span>'}</td><td>${p.pick ? pct(p.est) + (p.pick.conf === 'low' ? ' <span class="warn">⚠ thin</span>' : '') : '–'}</td></tr>`).join('')}</table>`;
  }
  // squads with no 3v3 record: on screen only when the estimate matches your weakest placed squad, in the export always
  function untestedH(R) {
    let l = []; try { l = untestedSquads(S); } catch (e) { console.warn('[GAC Scout+] untested squads', e); }
    const holds = ((R && R.mine) || []).map(c => c.meta && c.meta.h).filter(x => x != null), low = holds.length ? Math.min(...holds) : 0;
    if (!EXPORTING) l = l.filter(x => x.est >= low).slice(0, 1);
    if (!l.length) return '';
    const att = u => (S.plan || []).find(p => p.pick && p.pick.squad.includes(u));
    return l.map(x => { const a = x.squad.map(att).find(Boolean);
      return `<div class="untested"><b class="me">Worth a test, too little 3v3 data to rate:</b> ${squadH(x.squad, 'me')}<div class="sub">Estimated hold about ${pct(x.est)} (likely ${Math.round(x.lo * 100)}–${Math.round(x.hi * 100)}%), worked out from its 5v5 hold of ${pct(x.h5)} (HotUtils, season ${x.season5}, ${kNum(x.n5)} battles).${x.dc ? ` Your ${dcNo(x.dc)} Lvl ${x.dc.lv} datacron is made for it.` : ''} The two partners are a guess${x.others.length ? `; ${x.others.map(u => esc(nm(u))).join(', ')} also fit` : ''}.${a ? ` ⚠ The attack plan uses one of these units against ${esc(nm(a.d.lead))}.` : ''} Not part of the swaps or scores.</div></div>`; }).join('');
  }
  // the short Decision brief: one line per defence squad, the swaps, expected holds and the short attack plan
  function briefShort(R, top2, zs) {
    if (!R.mine.length) return `<p class="warn">No ${S.oppHist.fmt} defence saved, so the attack plan below may use teams you've already set. Press <b>Fill from my last round</b> under Your defence (More ▸ Battle plan).</p>` + attackShortH();
    const decM = c => (!c.onDef && c.dc && c.useDc !== true && c.no ? c.no.meta : c.meta);
    const srcName = m => (m.src === 'ins' ? insLabel(m.scope) : m.src === 'hu' ? 'HotUtils' : 'swgoh.gg');
    // the three hold % side by side (swgoh.gg's all-league page usually sits a few points lower than your league, so
    // only a 10-point gap between Insight and HotUtils, the two league-level sources, is flagged)
    const agree = c => {
      const i = insEff(c), hu = c.hu, f = m => (m ? pct(m.h) : '–');
      const gap = i && hu && Math.abs(i.h - hu.h) >= 0.1;
      return `${f(i)} · ${f(hu)} · ${f(c.sg)}${gap ? ' <span class="warn">⚠ league sources differ</span>' : ''}`;
    };
    const zoneOf = c => { const e = zs['@' + ldKey(c.squad)] || zs[c.squad[0]]; return e ? esc(e.zone) + (e.saved ? '' : ' <small>(guess)</small>') : '–'; };
    const dcOf = c => (c.onDef ? (c.dc ? dcNo(c.dc.dc) : '–') : c.useDc && c.dc ? dcNo(c.dc.dc) : '–');
    const line = (c, v, cls, zFrom = c) => { const m = decM(c); return `<tr><td><b class="${cls}">${v}</b></td><td>${squadH(c.squad, 'me')}</td><td>${zoneOf(zFrom)}</td><td>${dcOf(c)}</td><td>${m ? `${pct(m.h)} <small>${esc(srcName(m))}, ${kNum(m.n)} battles</small>${m.n < 20 ? ' <span class="warn">⚠ thin</span>' : ''}` : '–'}</td><td>${agree(c)}</td></tr>`; };
    let h = `<table class="stack"><tr><th></th><th>Squad</th><th>Zone</th><th>Datacron</th><th>Deciding hold %</th><th>${S.INS ? esc(insLabel('div')).replace('swgoh.gg ', '') : 'Insight'} · HotUtils · all leagues</th></tr>
      ${byZoneOrder(R.mine, zs).map(c => (R.outSet.has(c) ? line(c, 'REMOVE', 'warn') : line(c, 'KEEP', 'me'))).join('')}${addDivider(R.swaps.length, 6)}${R.swaps.map(x => line(x.in, 'ADD', 'me', x.out)).join('')}</table>`;
    h += (R.swaps.length ? R.swaps.map((x, i) => swapLine(x, i, false)).join('') : '<p><b class="me">No swaps.</b></p>') + swapNoNote();
    h += untestedH(R);
    const P = S.pkg;
    if (P && P.cur) h += `<p class="sub">Expected holds against ${esc(S.opp.name)}'s attack teams: <b>${P.cur.exp.toFixed(1)}</b> now${P.rec ? `, <b>${P.rec.exp.toFixed(1)}</b> with the swaps` : ''} (out of ${P.cur.rows.length}).</p>`;
    return h + attackShortH();
  }

  function viewPlan() {
    const chip = (k, l) => `<button class="chip ${S.rank === k ? 'on' : ''}" data-rank="${k}">${l}</button>`;
    let h = viewMyDefence();
    if (!S.defs.length) {
      const why = S.odd && (S.oppHist.odd || S.oppHist.rounds.length) ? `${esc(S.opp.name)}'s rounds couldn't be read. swgoh.gg may have changed its pages: tell FireFight.`
        : S.note ? `None of ${esc(S.opp.name)}'s rounds could be read, so there's nothing to plan from yet. Press Scout again in a minute.`
        : !S.oppHist.rounds.length ? `swgoh.gg has no ${S.oppHist.fmt} GAC rounds for ${esc(S.opp.name)}${S.oppHist.listed ? ` (it lists ${S.oppHist.listed} rounds in the other format: change Format at the top)` : ' (their GAC history is empty)'}.`
        : `swgoh.gg lists ${S.oppHist.rounds.length} rounds for ${esc(S.opp.name)} but no battles could be read from them. swgoh.gg may have changed its pages: tell FireFight.`;
      return h + `<p class="warn">${why} The Roster compare tab still works.</p>` + viewDefPlan();
    }
    h += `<h2>Suggested attack plan</h2><p class="sub">The combination of your counters with the best overall result against the defences they usually set, never reusing a unit or anything on your defence.</p>
      ${theirDefBox()}<div class="filters">Rank by: ${chip('odds', 'Best win %')}${chip('banners', 'Most banners')}</div>
      <table class="stack"><tr><th>Their likely defence</th><th>Your counter</th><th>Est. win for you</th><th>Avg banners</th></tr>${S.plan.map(pl => { const { d, pick, dcOn, dcX, est, clash, clashWith } = pl; return `<tr>
      <td>${squadH(d.squad, 'opp')}<div class="sub">${zoneLong(d)} · ${d.unseen ? 'never seen on their defence before' : `likely next round ${pct(d.likely)} (set in ${pct(d.share)} of their last ${S.span} rounds${likelyWhy(d) ? '; ' + likelyWhy(d) : ''})${d.recent ? '' : ' · not used last season'} · held ${pct(d.holdRate)} of ${d.n} attacks`}${seenSet().has(d.lead) ? ' · <b class="opp">seen in game</b>' : ''}</div>${theirDcLine(d.lead)}${theirOmiLine(d)}${dcLine(S.dcDef, d.lead)}</td>
      <td>${pick ? squadH(pick.squad, 'me') + `<div class="sub">${recTxt(pick)}</div>` + myDcLine(pick, dcOn, dcX || pick.myDc) + backupH(pl) + cleanupH(pl) + speedH(pick, d) : clash ? `<span class="warn">Best owned counter (${esc(nm(clash.lead))}, ${pct(clash.est)}) needs ${clashWith.map(nm).map(esc).join(', ')}, already on your defence or used above.</span>` : '<span class="warn">No recorded counter you own. Check the counters tab with "All recorded".</span>'}</td>
      <td>${pick ? bar(est) + confH(pick) + (pick.delta ? `<div class="sub">${pick.delta > 0 ? '+' : ''}${pick.delta.toFixed(1)} relic vs their team</div>` : '') : ''}</td>
      <td>${pick ? `<b class="ban">${banTxt(pick)}</b>${pick.avgBan ? '<div class="sub">banners per win</div>' : ''}` : ''}</td></tr>`; }).join('')}</table>`;
    const seenNow = seenSet();
    if (S.unseen.some(d => !seenNow.has(d.lead))) h += foldH('unseen', 'Other teams they could set', `<p class="sub">Strong teams in their roster that haven't shown up on their defence (swgoh.gg only records defences that got attacked). Your best free counter, not counted in the plan above.</p>
      <table class="stack"><tr><th>Their team</th><th>Your best counter</th><th>Est. win</th></tr>${S.unseen.filter(d => !seenNow.has(d.lead)).map(d => {
        const c = d.counters.find(c => c.own && !c.squad.some(u => S.locked.has(u) || S.fleet.has(u)));
        return `<tr><td>${squadH(d.squad, 'opp')}</td><td>${c ? squadH(c.squad, 'me') + `<div class="sub">${recTxt(c)}</div>` : '<span class="sub">No recorded counter you own</span>'}</td><td>${c ? bar(c.est) + confH(c) : ''}</td></tr>`;
      }).join('')}</table>`, 'h2');
    const byZone = {};
    S.plan.forEach(p => (byZone[zoneTxt(p.d)] = byZone[zoneTxt(p.d)] || []).push(p.d));
    const order = ['North', 'South', 'Trap', 'Fleet'];
    h += `<h2>Where they put their teams</h2><p class="sub">Most common zone for each of their defences, counted once per round.</p>
      <div class="zones">${Object.entries(byZone).sort((a, b) => (order.indexOf(a[0]) + 1 || 9) - (order.indexOf(b[0]) + 1 || 9)).map(([z, ds]) => `<div class="zone"><b>${esc(z)}</b>${ds.map(d => `<div>${esc(nm(d.lead))} <small>${d.zone ? pct(d.zone.share) : ''}</small></div>`).join('')}</div>`).join('')}</div>`;
    return h + viewDefPlan();
  }

  function viewDefPlan() {
    const users = S.atts.slice(0, 3).map(a => esc(nm(a.lead))).join(', ');
    const huLabel = S.HU ? `HotUtils ${nice(S.HU.league)}` : '';
    const src = S.INS ? insLabel('div') : S.HU ? huLabel : 'swgoh.gg';
    const srcTxt = S.INS && S.HU ? `${src} hold %, with ${huLabel}'s whole-league figure beside it and used where Insight has under 50 battles` : `${src} hold %`;
    const metaLabel = m => (m.src === 'ins' ? insLabel(m.scope) : m.src === 'hu' ? huLabel : 'swgoh.gg');
    // the meta line: the source that drives the score, then HotUtils' league figure next to it when both are available
    const metaH = c => {
      const m = !c.useDc && c.dc && c.no ? c.no.meta : c.meta;
      if (!m && !c.hu) return '';
      if (!m) return `<b>Meta: holds ${pct(c.hu.h)} of ${kNum(c.hu.n)}</b> (${huLabel}, not in the score)<br>`;
      let h = `<b>Meta: holds ${pct(m.h)} of ${kNum(m.n)}</b> (${metaLabel(m)})`;
      // insThin: Insight's battle count when it was checked and found thin (0 = none); undefined when Insight never checked this squad
      if (m.src !== 'ins' && S.INS && m.insThin !== undefined) h += ` <span class="warn">· ${insLabel('div')} had ${m.insThin ? `only ${m.insThin}` : 'no'} battles for this squad, so ${m.src === 'hu' ? 'HotUtils' : 'the swgoh.gg squads page'} is used</span>`;
      h += '<br>' + relH(c, m);
      // HotUtils on its own line under Insight's, and a flag when the two disagree by 5 points or more:
      // a big gap usually means a small, lucky (or unlucky) Insight sample, or a datacron/omicron effect
      if (m.src === 'ins' && c.hu) {
        h += `<span class="hu">${huLabel}: holds ${pct(c.hu.h)} of ${kNum(c.hu.n)}</span><br>`;
        const gap = Math.round(100 * (m.h - c.hu.h));
        if (Math.abs(gap) >= 5) h += `<span class="warn">⚠ ${esc(metaLabel(m))} is ${Math.abs(gap)} points ${gap > 0 ? 'higher' : 'lower'} than all of ${esc(nice(S.HU.league))}${m.n < c.hu.n / 4 ? `, on far fewer battles (${kNum(m.n)} vs ${kNum(c.hu.n)})` : ''}. ${gap > 0 ? 'Check it isn\'t a lucky run before relying on it.' : 'It may hold worse than its reputation in your division.'}</span><br>`;
      }
      return h;
    };
    // swgoh.gg squads page (https://swgoh.gg/gac/squads/?sort=percent) for this exact squad, leader first,
    // and a flag when the same units under another leader hold better there
    const sgH = c => {
      const g = c.sg, alt = (c.sgAlt || [])[0];
      let h = g ? `<span class="sg">${sgLabel()}: holds ${pct(g.h)} of ${kNum(g.n)}</span><br>` : `<span class="sg">${sgLabel()}: not listed with ${esc(nm(c.squad[0]))} leading</span><br>`;
      if (alt && (!g || alt.h - g.h >= 0.02)) h += `<span class="warn">⚠ Same units led by ${esc(nm(alt.u[0]))} hold ${pct(alt.h)} of ${kNum(alt.n)} on swgoh.gg${g ? ` (${Math.round(100 * (alt.h - g.h))} points more)` : ''}. Consider setting that order.</span><br>`;
      return h;
    };
    // a suggestion that shares units with a team the attack plan says to hold back
    const heldH = c => { const p = (S.plan || []).find(x => x.cleanup && x.cleanup.c.squad.some(u => c.squad.includes(u))); return p ? `<span class="warn">Shares units with your hold-back team for their ${esc(nm(p.d.lead))}: use it in one place only.</span><br>` : ''; };
    // the datacron line for a suggested defence: which of yours to put on it, or why it's rated without one
    const dcAdvice = c => c.dBand === undefined && !(c.useDc && c.dc) ? (S.INS ? '<span class="warn">Not among the squads checked in Insight.</span><br>' : '')
      : c.useDc ? `<b class="me">Put your ${dcTxt(c.dc, '')} on it.</b>${c.dc.band < 9 ? ` <small>(${c.dc.band === 6 ? 'faction' : 'alignment'} tier only)</small>` : ''}${c.dBand == null ? ' <small>(figure covers all datacrons)</small>' : ''}<br>`
      : c.dc ? `<span class="warn">Your ${dcTxt(c.dc, '')} is needed in your attack plan or on another defence, so this is rated ${c.no && !c.no.fallback && c.no.dBand == null ? 'on battles with any datacron' : 'without it'}${c.no && c.no.fallback ? ` (Insight's no-datacron battles couldn't be read, so the hold % below is HotUtils' or swgoh.gg's, not split by datacron)` : ''}.</span><br>`
      : insWith(c) && c.dBand == null ? 'None of your datacrons work for this team; the figure covers all datacrons.<br>' : 'None of your datacrons work for this team, so it is rated without one.<br>';
    const omiAdvice = c => {
      const cd = S.INS && S.INS.cand && S.INS.cand[ldKey(c.squad)];
      if (!cd || !cd.have) return '';
      const k = insKey(cd, c.dc && (c.onDef || c.useDc) ? c.dc.band : 0), v = cd[k] || cd.dc || cd.no;
      return (cd.have.length ? `Your GAC omicrons counted: ${omiNames(cd.have)}${v && !v.oq ? ' <span class="warn">(too few battles with them, so not filtered)</span>' : ''}.<br>` : '')
        + (cd.lack.length ? `<span class="warn">You don't have ${omiNames(cd.lack)}${(cd.lackDone || {})[cd[k] ? k : cd.dc ? 'dc' : 'no'] ? ', so battles where the defender had it are left out' : ', and there were too few battles to leave those out, so this may be optimistic'}.</span><br>` : '');
    };
    return `<h2>Suggested defence</h2><p class="sub">Squads you own, ranked half on how often they hold in the current meta (${srcTxt}) and half on how they do against the attack teams ${esc(S.opp.name)} uses${users ? ` (mostly ${users})` : ''}${S.INS ? ', each with the datacron you can actually put on it and the datacron they would bring' : ''}. Kept clear of your attack plan and each other. Tap "I've set this" once it's placed.</p>
      <div class="filters"><label class="tog"><input type="checkbox" id="keepgl" ${S.keepGL ? 'checked' : ''}> Keep Galactic Legends for attack: <b>${S.keepGL ? 'on' : 'off'}</b>${S.keepGL ? '' : ' (GL teams can be suggested for defence)'}</label></div>
      ${S.defPlan.length ? `<table class="stack"><tr><th>Your defence</th><th>Score <small>(ranking, ~hold vs this opponent)</small></th><th>Evidence</th><th></th></tr>${S.defPlan.map(c => { const m = !c.useDc && c.dc && c.no ? c.no.meta : c.meta, vs = !c.useDc && c.dc && c.no ? c.no.vs : c.vs; return `<tr>
      <td>${squadH(c.squad, 'me')}</td><td>${bar(c.eff ?? c.score)}${confH({ conf: c.conf, total: c.n + c.gN + (m ? m.n : 0) })}</td>
      <td class="sub">${heldH(c)}${dcAdvice(c)}${omiAdvice(c)}${m && m.src !== 'hu' ? expiredH(c) : ''}${metaH(c)}${sgH(c)}${c.n ? `Held ${c.held}/${c.n} in these histories` : 'Not in these histories'}${c.myN ? ` · on your defence ${c.myHeld}/${c.myN}` : ''}${vs.slice(0, 3).map(v => `<br>vs ${esc(nm(v.lead))}${S.INS && c.dBand !== undefined ? (v.theirDc ? ' (with their datacron)' : ' (no datacron of theirs fits)') : ''}: ${v.n ? `held ${v.held}/${v.n}` : ''}${v.n && v.gN ? ' · ' : ''}${v.gN ? `${c.exactVs ? src : 'swgoh.gg, any ' + esc(nm(c.lead)) + ' team,'} ${pct(v.gHold)} of ${kNum(v.gN)}` : ''}`).join('')}</td>
      <td><button class="chip" data-lock="${esc(c.squad.join(','))}">I've set this</button></td></tr>`; }).join('')}</table>`
        : '<p class="sub">No recorded defence squads you own are free. Remove some units from your defence list, or untick "Keep Galactic Legends for attack".</p>'}
      ${viewMetaOwned()}`;
  }

  // every squad you own, side by side on the three hold-% sources (Insight for your division where checked, HotUtils, swgoh.gg squads page)
  function viewMetaOwned() {
    const byHold = (a, b) => ((b.sg ? b.sg.h : 0) - (a.sg ? a.sg.h : 0)) || ((b.hu ? b.hu.h : 0) - (a.hu ? a.hu.h : 0));
    const all = (S.defCands || []).filter(c => c.onDef || c.sg || c.hu || insWith(c));
    const mine = all.filter(c => c.onDef).sort(byHold);
    const rows = [...mine, ...all.filter(c => !c.onDef).sort(byHold).slice(0, Math.max(0, (COMPACT ? 25 : 60) - mine.length))];
    if (!rows.length) return '';
    const onDef = c => c.onDef;
    const f = m => (m ? `${pct(m.h)} <small>of ${kNum(m.n)}</small>${m.n < 20 ? ' <span class="warn">⚠ under 20 battles</span>' : ''}` : '–');
    const insCell = c => c.onDef ? (insWith(c) ? f(insWith(c)) + (c.dBand == null ? '<div class="sub">all datacrons together</div>' : c.dc ? `<div class="sub">with your ${dcTxt(c.dc, '')}</div>` : '<div class="sub">no datacron of yours fits</div>') : '–')
      : c.dc ? `${insWith(c) ? f(insWith(c)) + `<div class="sub">${c.dBand == null ? 'all datacrons together' : `with your ${dcTxt(c.dc, '')}`}</div>` : ''}${insWithout(c) ? f(insWithout(c)) + `<div class="sub">${c.no.dBand == null ? 'all datacrons together' : 'without a datacron'}</div>` : ''}` || '–'
      : insWith(c) ? f(insWith(c)) + `<div class="sub">${c.dBand == null ? 'all datacrons together' : 'no datacron of yours fits'}</div>` : '–';
    return `<details${S.metaOpen ? ' open' : ''} id="metabox"><summary><b>Hold % for squads you own: all three sources</b> <span class="sub">(${rows.length} squads: your defence first, then the rest by ${sgLabel()})</span></summary>
      <p class="sub">Exact squads, leader first. ${S.INS ? insLabel('div') + ' only for squads Insight checked this scout; ' : ''}HotUtils is the pasted league meta${S.HU ? ` (${nice(S.HU.league)}, season ${S.HU.season})` : ' (not pasted)'}; ${sgLabel()} is https://swgoh.gg/gac/squads/?sort=percent. ⚠ marks a better lead order for the same units.</p>
      <table class="stack"><tr><th>Squad</th><th>${sgLabel()}</th><th>HotUtils</th><th>${S.INS ? insLabel('div') : 'Insight'}</th><th>Better order on swgoh.gg</th></tr>${rows.map(c => {
        const alt = (c.sgAlt || [])[0], better = alt && (!c.sg || alt.h - c.sg.h >= 0.02);
        return `<tr><td>${squadH(c.squad, 'me')}${onDef(c) ? '<div class="sub"><b class="me">on your defence</b></div>' : c.usesDef ? '<div class="sub">uses units already on your defence</div>' : ''}${expiredH(c)}</td><td>${f(c.sg)}</td><td>${f(c.hu)}</td><td>${insCell(c)}</td><td>${better ? `<span class="warn">⚠ ${esc(nm(alt.u[0]))} leading: ${pct(alt.h)} of ${kNum(alt.n)}</span>` : ''}</td></tr>`;
      }).join('')}</table></details>`;
  }

  function counterTable(list) {
    return `<table class="ct stack"><tr><th>Counter</th><th>Record</th><th>Est. for you</th><th>Avg banners</th></tr>${list.map(c => `<tr class="${c.own ? '' : 'dim'}">
      <td>${squadH(c.squad, 'me')}${c.missing.length ? `<div class="sub warn">Missing: ${c.missing.map(nm).map(esc).join(', ')}</div>` : ''}${c.squad.some(u => S.locked.has(u) || S.fleet.has(u)) ? `<div class="sub warn">Uses ${c.squad.filter(u => S.locked.has(u) || S.fleet.has(u)).map(nm).map(esc).join(', ')} from your defence</div>` : ''}${c.own ? myDcLine(c, true) : ''}</td>
      <td>${c.n ? `${c.w}/${c.n}` : '–'}${c.myN ? `<div class="sub">you ${c.myW}/${c.myN}</div>` : ''}${c.gN ? `<div class="gstat">${c.src === 'ins' ? insLabel(c.scope) : c.src === 'hu' ? 'HotUtils ' + nice(S.HU.league) : 'swgoh.gg'} ${pct(c.gRate)} of ${kNum(c.gN)}${c.gSquad ? '' : ' (all teams with this leader)'}</div>` : ''}</td>
      <td>${bar(c.est)}${confH(c)}</td><td>${banTxt(c)}</td></tr>`).join('')}</table>`;
  }

  function viewDefs() {
    const f = S.filter, chip = (k, l) => `<button class="chip ${f === k ? 'on' : ''}" data-filter="${k}">${l}</button>`;
    const pick = d => d.counters.filter(c => f === 'all' || (f === 'own' ? c.own : c.ready)).slice(0, COMPACT ? 4 : 8);
    let h = `<h2>Their defences and what beats them</h2>
      <div class="filters">Show counters: ${chip('all', 'All recorded')}${chip('own', 'Teams I own')}${chip('ready', 'Teams I own at R5+')}<label class="tog"><input type="checkbox" id="ships" ${store.showShips ? 'checked' : ''}> Show fleets</label></div>
      ${S.defs.filter(d => store.showShips || !d.ships).map(d => {
        const list = pick(d), exact = d.counters.some(c => c.exact && c.gN);
        return `<section class="card"><div class="dh">${squadH(d.squad, 'opp')}<div class="stats"><div><b>${pct(d.likely)}</b><small>likely next round${likelyWhy(d) ? ': ' + likelyWhy(d) : ''}</small></div><div><b>${pct(d.share)}</b><small>of last ${S.span} rounds</small></div><div><b>${pct(d.holdRate)}</b><small>held (${d.held}/${d.n})</small></div><div><b>${esc(zoneTxt(d))}</b><small>${d.zone ? pct(d.zone.share) + ' of rounds' : 'zone'}</small></div></div></div>${theirDcLine(d.lead)}${theirOmiLine(d)}${dcLine(S.dcDef, d.lead)}
        ${d.counters.some(c => c.gN) ? `<p class="sub">swgoh.gg data: ${exact ? 'this exact squad' : `any ${esc(nm(d.lead))} team`}.</p>` : ''}
        ${list.length ? counterTable(list) : `<p class="sub">No recorded counters${f !== 'all' ? ' that match this filter' : ''}.</p>`}</section>`;
      }).join('')}`;
    if (S.unseen.length) h += `<h2>Teams they own but haven't been seen setting</h2><p class="sub">swgoh.gg only records defences that someone attacked, so these strong roster teams may still turn up.</p>
      ${S.unseen.map(d => { const list = pick(d).slice(0, 5); return `<section class="card"><div class="dh">${squadH(d.squad, 'opp')}<div class="stats"><div><b>${d.src === 'gl' ? 'GL' : 'Roster'}</b><small>not seen on defence</small></div></div></div>${list.length ? counterTable(list) : '<p class="sub">No recorded counters.</p>'}</section>`; }).join('')}`;
    return h;
  }

  const attTable = list => `<table class="stack"><tr><th>Their attack team</th><th>Wins</th><th>Lost to (set these)</th><th>Beat</th></tr>${list.map(a => `<tr>
      <td>${squadH(top(a.squads, 1)[0][0].split(','), 'opp')}${dcLine(S.dcAtt, a.lead)}</td><td>${bar(a.w / a.n, `${a.w}/${a.n}`)}</td>
      <td>${top(a.lostTo).map(([k, n]) => squadH(k.split(','), 'me') + ` <small>×${n}</small>`).join('') || '–'}</td>
      <td>${top(a.beat).map(([id, n]) => `${esc(nm(id))} <small>×${n}</small>`).join('<br>') || '–'}</td></tr>`).join('')}</table>`;
  // on screen their 8 most used attack teams, the rest in a drop-down; the export always has them all in one table
  function viewAtts() {
    if (!S.atts.length) return '<p class="warn">No attack history found.</p>';
    return `<h2>Their attacks: what to put on defence</h2><p class="sub">Defences that beat their main attackers are the ones to set. Your levels are shown in green. The Suggested defence on the Battle plan tab turns this into a list.</p>
      ${EXPORTING ? attTable(S.atts) : attTable(S.atts.slice(0, 8)) + (S.atts.length > 8 ? foldH('attsRest', `${S.atts.length - 8} more attack teams`, attTable(S.atts.slice(8))) : '')}`;
  }

  // round-by-round report
  // how well "likely next round" would have predicted their past rounds (export only: the Round by round tab isn't on screen)
  // how well "likely next round" would have predicted their past rounds (export only: the Round by round tab isn't on screen)
  // how well "likely next round" would have predicted their past rounds (export only: the Round by round tab isn't on screen)
  const likelyFitH = () => { const f = S.likelyFit; if (!f || f.hit == null) return ''; const g = LIKELY_FIT.loo;
    return `<p class="sub">Likely next round: one set of weights fitted on ${LIKELY_FIT.players} Kyber players' 3v3 histories and tested leaving each player out: their top ${g.topK} predicted defences included ${pct(g.recall)} of the defences they were seen setting, vs ${pct(g.recallOld)} counting rounds equally (the old way); its percentages came true about as often as they said (Brier ${g.brier} vs ${g.brierOld} the old way). On ${esc(S.opp.name || 'them')}'s own past rounds its top ${f.top} included ${pct(f.hit)} (old way ${pct(f.hitOld)}).</p>`; };
  function viewRounds() {
    const rs = [...S.oppHist.rounds].sort((a, b) => b.epoch - a.epoch || b.rn - a.rn);
    if (!rs.length) return '<p class="warn">No rounds found.</p>';
    const done = rs.filter(r => r.result);
    const w = done.filter(r => r.result === 'W').length;
    const ds = rs.map(delayMs).filter(x => x != null);
    const holds = {}, drops = {};
    S.oppHist.battles.forEach(b => {
      if (b.win) return;
      if (b.side === 'DEF') inc(holds, b.def[0]); else inc(drops, b.def[0]);
    });
    const name = S.opp.name;
    let h = `<h2>${esc(name)}, round by round</h2><div class="kpis">
      <div class="kpi"><b>${w}W ${done.length - w}L</b><small>record (${S.oppHist.fmt}, last ${S.oppHist.seasons.length} seasons)</small></div>
      <div class="kpi"><b>${done.length ? Math.round(mean(done.map(r => r.my))) : '–'}</b><small>average score for</small></div>
      <div class="kpi"><b>${done.length ? Math.round(mean(done.map(r => r.them))) : '–'}</b><small>average score against</small></div>
      <div class="kpi"><b>${hm(ds.length ? mean(ds) : null)}</b><small>average delay to first attack</small></div></div>
      <div class="zones" style="margin-top:10px"><div class="zone"><b>Their defences that held most</b>${top(holds, 5).map(([id, n]) => `<div>${esc(nm(id))} <small>×${n}</small></div>`).join('') || '<small>None recorded</small>'}</div>
      <div class="zone"><b>Defences they dropped battles to</b>${top(drops, 5).map(([id, n]) => `<div>${esc(nm(id))} <small>×${n}</small></div>`).join('') || '<small>None recorded</small>'}</div></div>
      <p class="sub">Delay is the time from attacks opening to their first attack. A hold is an attack on their defence that wasn't a win (loss, draw or retreat).</p>${likelyFitH()}`;
    const att = b => `<li><span class="${/draw/i.test(b.out) ? 'draw' : 'lose'}">${esc(b.out || 'Loss')}:</span> ${esc(nm(b.att[0]))} <span class="sub">${esc(b.att.slice(1).map(nm).join(', '))}</span></li>`;
    const group = (bs, key) => {
      const g = {};
      bs.forEach(b => (g[b[key].join(',')] = g[b[key].join(',')] || []).push(b));
      return Object.entries(g).map(([k, list]) => { const ids = k.split(','); return `<div style="margin-bottom:8px">🛡️ <b>${esc(nm(ids[0]))}</b> <span class="sub">${esc(ids.slice(1).map(nm).join(', '))}</span><ul class="att">${list.map(att).join('')}</ul></div>`; }).join('');
    };
    let lastSeason = null;
    h += `<table class="stack"><tr><th>Round</th><th>Their defence: holds</th><th>Their attacks: drops</th></tr>`;
    rs.forEach(r => {
      if (r.season !== lastSeason) { lastSeason = r.season; h += `<tr><td colspan="3"><h3>Season ${r.season}</h3></td></tr>`; }
      const bs = S.oppHist.battles.filter(b => b.r === r.h && !b.win);
      const first = S.byRound[r.h] && S.byRound[r.h].t[0];
      h += `<tr><td class="${r.result === 'W' ? 'w' : r.result === 'L' ? 'l' : ''}"><b>Round ${r.rn}</b> vs <a class="lnk" href="${esc(r.h)}" target="_blank">${esc(r.foe || 'opponent')}</a><div>${r.my != null ? `${r.result} ${r.my} to ${r.them}` : ''}</div>
        <div class="sub">${first ? `First attack ${esc(when(first))} (delay ${hm(delayMs(r))})` : 'No attacks recorded'}</div></td>
        <td>${group(bs.filter(b => b.side === 'DEF'), 'def') || '<span class="sub">No holds</span>'}</td>
        <td>${group(bs.filter(b => b.side === 'ATT'), 'def') || '<span class="sub">No dropped battles</span>'}</td></tr>`;
    });
    return h + '</table>';
  }

  function viewTime() {
    const rs = S.oppHist.rounds.filter(r => S.byRound[r.h]);
    if (!rs.length) return '<p class="warn">No attack times found.</p>';
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone, hrs = {};
    rs.forEach(r => inc(hrs, new Date(S.byRound[r.h].t[0]).getHours()));
    const mx = Math.max(...Object.values(hrs));
    const ds = rs.map(delayMs).filter(x => x != null);
    return `<h2>When they attack (${esc(tz)})</h2><p class="sub">Hour of their first attack each round. Average delay from attacks opening: <b>${hm(ds.length ? mean(ds) : null)}</b>.</p>
      <div class="hrs">${Array.from({ length: 24 }, (_, i) => `<div title="${i}:00 ×${hrs[i] || 0}"><span style="height:${((hrs[i] || 0) / mx) * 100}%"></span><small>${i}</small></div>`).join('')}</div>
      <table><tr><th>Round</th><th>First attack</th><th>Delay</th><th>Last attack</th><th>Attacks</th></tr>${rs.map(r => { const t = S.byRound[r.h].t; return `<tr><td>S${r.season} R${r.rn} vs ${esc(r.foe)}</td><td>${esc(when(t[0]))}</td><td>${hm(delayMs(r))}</td><td>${esc(when(t[t.length - 1]))}</td><td>${t.length}</td></tr>`; }).join('')}</table>`;
  }

  // datacron counts for Roster compare: live sets only (as in the summary's "Datacrons counted"), cumulative by level, and
  // how many level 9+ ones fit (character or faction tier matches a unit, dcFitsTeam) a team that player is likely
  // to use. Yours: your defence, the suggested defence and the attack plan. Theirs: their likely defences (ticked as seen
  // in game, else likely 50%+ or set recently) and their main attack teams. "Could be used": swgoh.gg doesn't say which
  // datacron is placed on which team.
  // a datacron "fits" a team only when its character tier or faction tier matches a unit in it. Alignment tiers (Light
  // Side / Dark Side) match almost any team, so counting them made every level 9 "fit" (FireFight 18 of 18, 3 Dec 2026,
  // while the Decision brief had nine of them spare).
  const dcFitsTeam = (dc, sq) => dc.ab.some(t => (t.type === 4 && sq.includes(t.id)) || (t.type === 3 && sq.some(u => CATS[u] && CATS[u].has(t.name))));
  function dcStats() {
    const sq1 = a => top(a.squads, 1)[0][0].split(',');
    const seenL = seenSet();
    const mine = [...myDefSquads(), ...(S.defPlan || []).map(c => c.squad), ...(S.plan || []).filter(p => p.pick).map(p => p.pick.squad)];
    const theirs = [...(seenL.size ? seenPool().filter(d => seenL.has(d.lead)) : (S.defs || []).filter(d => d.likely >= 0.5 || d.recent)).filter(d => !d.ships).map(d => d.squad),
      ...(S.atts || []).filter(a => !SHIP[a.lead] && a.squads && Object.keys(a.squads).length).slice(0, 12).map(sq1)];
    const one = (dcs, teams) => {
      const live = (dcs || []).filter(dcLive), at = n => live.filter(dc => dc.lv >= n).length;
      const fit = live.filter(dc => dc.lv >= 9 && teams.some(sq => !sq.some(u => SHIP[u]) && dcFitsTeam(dc, sq))).length;
      return { live: live.length, l15: at(15), l9: at(9), l6: at(6), l3: at(3), fit9: fit };
    };
    return { me: one(S.me.dcs, mine), opp: one(S.opp.dcs, theirs) };
  }
  // ---------- datacron edge (export only): for each squad that matters, their best datacron against yours ----------
  const dcStr = x => (x ? x.band * 100 + x.dc.lv : 0);
  const tierTxt = x => (x.band >= 9 ? 'character tier' : x.band >= 6 ? 'faction tier' : 'alignment tier') + (x.hit.length ? ': ' + x.hit.slice(-1)[0] : '');
  const theirDcTxt = x => (x ? `Lvl ${x.dc.lv} ${setName(x.dc.s)}${x.dc.f ? ' (focused)' : ''}, ${tierTxt(x)}` : 'none');
  const myDcCell = x => (x ? `${dcNo(x.dc)} Lvl ${x.dc.lv} ${setName(x.dc.s)}, ${tierTxt(x)}` : 'none');
  const edgeOf = (mine, theirs) => (!mine && !theirs ? 'none' : dcStr(mine) > dcStr(theirs) ? 'yours' : dcStr(mine) < dcStr(theirs) ? 'theirs' : 'even');
  function dcEdgeRows() {
    const rows = [], R = S.review || defReview();
    // your attack plan against their likely defences: their datacron on that defence vs yours on the counter
    (S.plan || []).filter(p => !p.d.ships).forEach(p => {
      const th = S.oppDcDef && S.oppDcDef[p.d.lead] || null, mi = p.pick ? p.dcX : null;
      rows.push({ kind: 'their defence / your attack', theirs: p.d.squad, mine: p.pick ? p.pick.squad : null, th, mi, edge: edgeOf(mi, th) });
    });
    // your defence (kept squads, swaps in, then the suggested defence): yours on it vs their datacron on the attacker most
    // likely to hit it (the package match-up, else their top attacker against it)
    const seen = new Set(), defs = [...R.mine.filter(c => !R.outSet.has(c)), ...R.swaps.map(x => x.in), ...(S.defPlan || [])].filter(c => !seen.has(ldKey(c.squad)) && seen.add(ldKey(c.squad)));
    const pkgAtt = c => { const r = S.pkg && [S.pkg.rec, S.pkg.cur].filter(Boolean).flatMap(x => x.rows).find(r => r.c === c && r.att); return r ? r.att.lead : null; };
    defs.forEach(c => {
      const lead = pkgAtt(c) || ([...effVs(c)].filter(v => v.n || v.gN).sort((a, b) => (b.weight || 0) - (a.weight || 0))[0] || {}).lead || ((S.atts || []).find(a => !SHIP[a.lead]) || {}).lead;
      const th = lead && S.oppDcAtt ? S.oppDcAtt[lead] || null : null, mi = c.onDef || c.useDc ? c.dc || null : null;
      const a = lead && (S.atts || []).find(x => x.lead === lead);
      rows.push({ kind: 'your defence / their attack', mine: c.squad, theirs: a ? top(a.squads, 1)[0][0].split(',') : lead ? [lead] : null, th, mi, edge: edgeOf(mi, th) });
    });
    return rows;
  }
  function dcEdgeH() {
    const rows = dcEdgeRows();
    if (!rows.length) return '';
    const sq = l => (l ? esc(l.map(nm).join(' / ')) : '–');
    return `<h3>Datacron edge</h3><p class="sub">Their best datacron that fits (from their datacrons, one per team, likely defences first) against yours (as placed in this plan). Edge compares the working tier (character, faction, alignment), then the level.</p>
      <table class="stack"><tr><th>Squad</th><th>Their best datacron</th><th>Your datacron</th><th>Edge</th></tr>${rows.map(r => `<tr><td>${r.kind === 'their defence / your attack' ? `Their ${sq(r.theirs)} vs your ${sq(r.mine)}` : `Your ${sq(r.mine)} vs their ${sq(r.theirs)}`}</td><td>${esc(theirDcTxt(r.th))}</td><td>${esc(myDcCell(r.mi))}</td><td>${r.edge}</td></tr>`).join('')}</table>`;
  }

  // ---------- hold % that may be inflated by a datacron set that has since expired ----------
  // From the datacrons seen in both players' GAC battles (swgoh.gg's battle cards give each datacron's set, level,
  // focus and boosted characters) and swgoh.gg's datacron list (which sets are expired, and when). A set counts when it
  // ended after the season the hold % comes from started. HotUtils' figures leave expired datacrons out, so only
  // Insight and the swgoh.gg squads page are flagged. Only datacrons seen in these two histories can be found.
  function expiredIdx() {
    if (S._expIdx) return S._expIdx;
    const byName = {}; Object.entries(NAME || {}).forEach(([id, n]) => (byName[n] = id));
    const idx = {};
    [S.oppHist, S.myHist].forEach(h => (h && h.battles || []).forEach(b => [b.adc, b.ddc].forEach(d => {
      if (!d || !d.s) return;
      const si = S0_sets[d.s];
      if (!si || si.active || !si.exp) return;
      const kind = d.f ? 'focused' : d.t >= 9 ? 'level 9' : '';
      if (!kind) return;
      (d.c || []).forEach(n => { const id = byName[n]; if (!id) return; const k = id + '|' + d.s; if (!idx[k] || (kind === 'focused' && idx[k].kind !== 'focused')) idx[k] = { id, s: d.s, kind, exp: si.exp }; });
    })));
    return (S._expIdx = Object.values(idx));
  }
  // when the season of the hold % started: the earliest round of that season in either history, else this event's start
  function seasonStartOf(season) {
    const eps = [S.oppHist, S.myHist].flatMap(h => (h && h.rounds || []).filter(r => r.season === season).map(r => r.epoch)).filter(Boolean);
    return eps.length ? Math.min(...eps) : EVSTART || Date.now() - 35 * DAY;
  }
  function expiredWarn(c) {
    const srcs = [insEff(c) ? 'ins' : null, c.sg ? 'sg' : null].filter(Boolean);
    if (!srcs.length) return [];
    // Insight is this season: the latest season in the histories if it started in the last 40 days, else this event
    const latest = Math.max(0, ...[S.oppHist, S.myHist].flatMap(h => (h && h.rounds || []).map(r => r.season))), ls = seasonStartOf(latest);
    const insStart = EVSTART && Date.now() - ls > 40 * DAY ? EVSTART : Math.min(ls, EVSTART || ls);
    const start = Math.min(...srcs.map(x => (x === 'sg' && SG.season ? seasonStartOf(SG.season) : insStart)));
    return expiredIdx().filter(e => c.squad.includes(e.id) && e.exp > start)
      .map(e => `hold % may be inflated: ${setName(e.s)} had a ${e.kind} datacron for ${nm(e.id)}, ended ${new Date(e.exp).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })}`);
  }
  const expiredH = c => expiredWarn(c).map(w => `<div class="sub warn">⚠ ${esc(w)}</div>`).join('');

  // ---------- At a glance (export only): top risks and opportunities from the data already in the report ----------
  function atGlance() {
    const sq = l => esc(l.map(nm).join(' / '));
    const risks = [], opps = [];
    // their attackers with strong records against your defence (package match-up)
    const P = S.pkg && (S.pkg.rec || S.pkg.cur);
    (P ? P.rows : []).filter(r => r.att && r.hold <= 0.35 && r.n + r.gN >= 20).forEach(r => risks.push({ w: 1 - r.hold, t: `Their ${sq(r.att.squad)} beats your ${sq(r.c.squad)} about ${pct(1 - r.hold)} of the time (${kNum(r.n + r.gN)} battles).` }));
    (S.plan || []).forEach(p => {
      const wt = p.d.likely ?? 1;
      if (!p.pick && !p.d.ships && wt >= 0.5) risks.push({ w: 0.9 * wt, t: `No free counter of yours for their ${sq(p.d.squad)} (likely ${pct(p.d.likely)}).` });
      else if (p.pick && p.est < 0.6 && wt >= 0.5) risks.push({ w: (1 - p.est) * wt, t: `Their ${sq(p.d.squad)}: your best free counter ${sq(p.pick.squad)} is only ${pct(p.est)}.` });
      if (p.pick && !p.d.ships) {
        const fast = (l, who) => Math.max(0, ...l.map(u => (who.units[u] && who.units[u].spd) || 0)), gap = fast(p.d.squad, S.opp) - fast(p.pick.squad, S.me);
        if (fast(p.pick.squad, S.me) && gap >= 30) risks.push({ w: 0.5 + gap / 200, t: `Their ${sq(p.d.squad)} is faster than your ${sq(p.pick.squad)} by ${gap} speed (not in the win %).` });
        else if (modGap(p.pick.squad, p.d.squad) >= 20) risks.push({ w: 0.4 + modGap(p.pick.squad, p.d.squad) / 200, t: `Their ${sq(p.d.squad)} has better speed mods than your ${sq(p.pick.squad)}: +${modGap(p.pick.squad, p.d.squad)} per unit (not in the win %).` });
        if (p.est >= 0.9 && p.pick.conf !== 'low') opps.push({ w: p.est * wt, t: `You beat their ${sq(p.d.squad)} with ${sq(p.pick.squad)} at ${pct(p.est)} (${kNum(p.pick.total)} battles).` });
        if (p.backup === null) risks.push({ w: 0.4 * wt, t: `Your counter for their ${sq(p.d.squad)} leans on your datacron and there's no backup without one.` });
      }
    });
    try { dcEdgeRows().filter(r => r.edge === 'yours' && r.mi && r.mi.band >= 9).slice(0, 2).forEach(r => opps.push({ w: 0.5, t: `Datacron edge: your ${esc(myDcCell(r.mi))} on ${sq(r.mine)}${r.theirs ? ` vs their ${sq(r.theirs)}` : ''}.` })); } catch (e) {}
    let R = S.review; try { R = R || defReview(); } catch (e) {}
    (R && R.swaps || []).forEach(x => opps.push({ w: 0.6, t: `Suggested swap: ${sq(x.in.squad)} for ${sq(x.out.squad)}.` }));
    // confidence: what the numbers are missing
    const low = [];
    if (S.HU && SG.season && S.HU.season && S.HU.season < SG.season) low.push(`HotUtils is still on season ${S.HU.season}`);
    if (EVSTART && Date.now() - EVSTART < 8 * DAY && S.liveFmt) low.push('week 1 of the event, so this season\'s numbers are thin');
    if (S.INS && S.INS.old) low.push(`GAC Insight is from season ${S.INS.sn}`);
    if (!S.INS) low.push('no division figures');
    else if (insMissingW().length) low.push('some squads are missing GAC Insight');
    if (!S.HU) low.push('no HotUtils data');
    if (S.locked && S.locked.size && !defConfirmed()) low.push('your saved defence isn\'t ticked as matching the game this round');
    if (S.locked && !S.locked.size) low.push('no defence saved, so the attack plan may use teams you\'ve set');
    if (S.unloaded) low.push('some swgoh.gg pages didn\'t load');
    if (S.odd) low.push('some swgoh.gg pages couldn\'t be read');
    const by = l => l.sort((a, b) => b.w - a.w).slice(0, 3).map(x => `<li>${x.t}</li>`).join('');
    return `<h2>At a glance</h2><p><b>Top risks</b></p><ul>${by(risks) || '<li>None stood out.</li>'}</ul><p><b>Top opportunities</b></p><ul>${by(opps) || '<li>None stood out.</li>'}</ul>
      <p>Confidence: <b>${low.length >= 2 ? 'low' : low.length ? 'medium' : 'normal'}</b>${low.length ? ` (${low.join('; ')})` : ''}. No overall win chance is given: the data doesn't support one.</p>`;
  }

  function viewRoster() {
    const me = S.me, op = S.opp;
    const stats = p => { const us = Object.values(p.units), ch = us.filter(u => !u.ship); return { gls: us.filter(u => u.gl).length, r10: ch.filter(u => u.relic >= 10).length, r9: ch.filter(u => u.relic >= 9).length, r7: ch.filter(u => u.relic >= 7).length, r5: ch.filter(u => u.relic >= 5).length, zetas: ch.reduce((a, u) => a + u.zetas, 0), omis: ch.reduce((a, u) => a + u.omis, 0), ships7: us.filter(u => u.ship && u.stars >= 7).length }; };
    const a = stats(me), b = stats(op);
    const row = (l, x, y) => `<tr><td>${l}</td><td class="me">${x.toLocaleString()}</td><td class="opp">${y.toLocaleString()}</td><td class="${x >= y ? 'pos' : 'neg'}">${x - y >= 0 ? '+' : ''}${(x - y).toLocaleString()}</td></tr>`;
    const ids = [...new Set([...Object.keys(me.units), ...Object.keys(op.units)])].map(id => ({ id, a: me.units[id], b: op.units[id] }))
      .sort((x, y) => Math.max(y.a?.power || 0, y.b?.power || 0) - Math.max(x.a?.power || 0, x.b?.power || 0));
    const gls = ids.filter(x => x.a?.gl || x.b?.gl);
    const lvSpd = u => lv(u) + (u && u.spd ? ' · ' + u.spd : '');
    const behind = ids.filter(x => x.b && !x.b.ship && (!x.a || x.b.score - (x.a.score || 0) >= 3) && x.b.relic >= 5).slice(0, 15);
    return `<h2>Roster compare</h2><table class="cmp"><tr><th></th><th class="me">${esc(me.name)}</th><th class="opp">${esc(op.name)}</th><th>Diff</th></tr>
      ${row('Galactic power', me.gp, op.gp)}${row('Character GP', me.cgp, op.cgp)}${row('Ship GP', me.sgp, op.sgp)}${row('Galactic Legends', a.gls, b.gls)}${row('Relic 10', a.r10, b.r10)}${row('Relic 9+', a.r9, b.r9)}${row('Relic 7+', a.r7, b.r7)}${row('Relic 5+', a.r5, b.r5)}${row('Zetas', a.zetas, b.zetas)}${row('Omicrons', a.omis, b.omis)}${row('7★ ships', a.ships7, b.ships7)}${me.modSpd && op.modSpd ? row('Mods with +25 speed or more', me.modSpd.m25, op.modSpd.m25) + row('Mods with +20 speed or more', me.modSpd.m20, op.modSpd.m20) : ''}${(() => {
        // its own section: a gap, a "Datacrons" subheading row (on the page it opens and closes the section, closed by
        // default and remembered in this browser), the total, then the level rows indented under it
        const d = dcStats(), x = d.me, y = d.opp;
        const sub = l => (EXPORTING ? '↳ ' + l : `<span class="dcind">${l}</span>`);
        const rows = row('Datacrons (live sets)', x.live, y.live) + [['Level 15', 'l15'], ['Level 9+', 'l9'], ['Level 6+', 'l6'], ['Level 3+', 'l3'], ['Level 9s that fit their likely teams', 'fit9']]
          .map(([l, k]) => row(sub(l), x[k], y[k]).replace('<tr>', '<tr class="dcsub">')).join('');
        if (EXPORTING) return `<tr><td colspan="4"><b>Datacrons</b></td></tr>` + rows;
        const hide = uiGet('rosterDc') ? '' : ' hide';
        return `<tr class="dcgap"><td colspan="4"></td></tr><tr class="dcsec" data-dctog><td colspan="4">Datacrons <span class="arr">${hide ? '▸' : '▾'}</span></td></tr>`
          + rows.replace(/<tr( class="dcsub")?>/g, (m, c) => `<tr class="dcx${c ? ' dcsub' : ''}${hide}">`);
      })()}</table>
      <p class="sub dcx${EXPORTING || uiGet('rosterDc') ? '' : ' hide'}">swgoh.gg doesn't show which datacron is placed on which team, so the last row is "could be used": level 9+ datacrons whose character tier or faction tier matches a unit in a team that player is likely to use (yours: your defence, suggested defence and attack plan; theirs: their likely defences and main attack teams). Alignment tiers (Light Side / Dark Side) don't count, since they fit almost any team.</p>
      <h2>Galactic Legends <small>(relic · speed)</small></h2><div class="gl">${gls.map(x => `<div>${esc(nm(x.id))}<span class="me">${lvSpd(x.a)}</span><span class="opp">${lvSpd(x.b)}</span></div>`).join('') || '<p class="sub">None.</p>'}</div>
      <h2>Their key units you're behind on</h2><div class="gl">${behind.map(x => `<div>${esc(nm(x.id))}<span class="me">${lv(x.a)}</span><span class="opp">${lv(x.b)}</span></div>`).join('') || '<p class="sub">Nothing major.</p>'}</div>
      ${COMPACT ? '' : (() => {
        // every unit, A to Z, characters and ships in their own drop-downs
        const az = list => [...list].sort((x, y) => nm(x.id).localeCompare(nm(y.id)));
        const isShip = x => !!(SHIP[x.id] || x.a?.ship || x.b?.ship);
        const tbl = list => `<table class="cmp rt"><tr><th>Unit</th><th class="me">You</th><th class="opp">Them</th><th>Power diff</th></tr>
          ${az(list).map(x => `<tr data-n="${esc(nm(x.id).toLowerCase())}"><td>${esc(nm(x.id))}</td><td class="me">${lv(x.a)}</td><td class="opp">${lv(x.b)}</td><td class="${(x.a?.power || 0) >= (x.b?.power || 0) ? 'pos' : 'neg'}">${((x.a?.power || 0) - (x.b?.power || 0)).toLocaleString()}</td></tr>`).join('')}</table>`;
        const ch = ids.filter(x => !isShip(x)), sh = ids.filter(isShip);
        return `<h2>Every unit</h2><input id="q" placeholder="Search a unit…">
      <details class="units"><summary><b>Characters</b> <span class="sub">(${ch.length}, A–Z)</span></summary>${tbl(ch)}</details>
      <details class="units"><summary><b>Ships</b> <span class="sub">(${sh.length}, A–Z)</span></summary>${tbl(sh)}</details>`;
      })()}`;
  }

  if (TEST) { // internals for the tests in tools/gac-scout/test
    Object.assign(TEST, {
      VERSION, store, gstore, SHIP, CAP, ALIGN, CATS, OMI, IMG,
      setS: x => (S = x), getS: () => S, setNames: x => (NAME = x), setSets: x => (S0_sets = x), setEvStart: x => (EVSTART = x),
      liveFormat, splitDefByFmt, myDefStore, huCopy, insMissingW, insMissList, setInsMiss: x => (S.insMiss = x),
      ldKey, sqKey, metaMap, dcFit, bestDc, assignDcs, loadRoster, get, globalFor, exactFor, exactJobs, counters, EXACT_MAX, loadHistory, loadMetaSG, loadSets, fails, loadNote, setReqMs: x => (REQ_MS = x), defenceCandidates, untestedSquads, untestedHold, untestedH, spdDiff, signedAlly, inGuild, GUILDMSG, parseRound, relLv, relShift, relHold, REL, plan, searchPicks, defReview, packageSim, lastRoundDefence, staleDefence,
      speedH, seenSet, setSeen, historyCheck, histCheckLines, defConfirmed, setDefConfirmed, logPredictions, resolveOutcomes, trackRecord, novelty, noveltyLine, dcGain, dcElsewhere, insKey, nextSeasonOf, loanFreed, myZones, gacCalendar, insightInit, insightSquad, insightJobs, readInsight, INS_CAP, insBandTxt, insOn, setInsOn: v => (store.insOn = v), bestDc, takeImport, calWin, holdBack, modGap, setShip: id => (SHIP[id] = 1), save, setCfg: x => (CFG = x), applySwap, effS, insEff, viewBrief, viewRoster, viewAtts, tabBar, swapLine, TABS, setExporting: x => (EXPORTING = x), dcStats, uiSet, dcFitsTeam, reportData, backupFor, dcEdgeRows, expiredWarn, atGlance, viewDefPlan, viewPlan, likelyModel, setExporting: v => (EXPORTING = v),
    });
    return;
  }
  if (pageAlly && MY && pageAlly !== MY) run(pageAlly);
})();
