import { readFileSync } from 'node:fs';
import { loadHourly, nameMapper, snapshotAt } from './hourly-lib.mjs';
import { CORE, MINLEG, lotFor, median } from './pagelogic.mjs';
const H = 3600, root = new URL('../../', import.meta.url);
const html = readFileSync(new URL('index.html', root), 'utf8');
const GOLD = new Function(html.match(/const GOLD=\{[^;]+;/)[0] + 'return GOLD')();
const current = JSON.parse(readFileSync(new URL('data.json', root), 'utf8'));
let repoe = {}; try { repoe = JSON.parse(readFileSync(new URL('ml-cache/repoe-base-items.json', root), 'utf8')); } catch {}
const HR = loadHourly(new URL('ml-cache/hourly.json.gz', root), nameMapper(current, repoe));
const cats = new Map(current.i.map(r => [r[0], r[1]]));
const mean = a => a.reduce((s, x) => s + x, 0) / (a.length || 1);
const CN = { divine: 'Divine Orb', exalted: 'Exalted Orb', chaos: 'Chaos Orb' };
const memo = new Map(), snap = (ts, win) => { const k = ts + '|' + win; if (!memo.has(k)) memo.set(k, snapshotAt(HR, ts, cats, { win })); return memo.get(k); };
const by = s => s.by ??= new Map(s.items.map(it => [it.name, Object.fromEntries(it.pairs.map(p => [p.id, p.rate]))]));
const price = (ts, item, cur) => { const o = HR.at.get(ts)?.get(item)?.get(cur); return o ? o.vc / o.vi : null; };
// [window for prices, window for Divine rates, take the worse of price and last hour]
const V = { 'now: 6h, worse of 6h/1h, R6': [6, 6, 1], '6h worse, R1': [6, 1, 1], '3h worse, R3': [3, 3, 1], '3h worse, R1': [3, 1, 1], '2h worse, R1': [2, 1, 1], '2h worse, R2': [2, 2, 1],
  '3h plain, R3': [3, 3, 0], '2h plain, R2': [2, 2, 0], '1h plain, R1': [1, 1, 0], '1h plain, R3': [1, 3, 0], '6h plain, R6': [6, 6, 0] };
const all = Object.fromEntries(Object.keys(V).map(k => [k, new Map()]));
for (const ts of HR.hours) {
  if (![1, 2, 3, 4, 5].every(k => HR.at.has(ts - k * H)) || !HR.at.has(ts + 2 * H) || !HR.at.has(ts + 3 * H)) continue;
  const s6 = snap(ts, 6), RB = snap(ts + 2 * H, 1).R, RS = snap(ts + 3 * H, 1).R;
  if (![1, 2, 3, 6].every(w => snap(ts, w).R.exalted && snap(ts, w).R.chaos) || ![RB, RS].every(r => r.exalted && r.chaos)) continue;
  for (const [vn, [w, rw, worse]] of Object.entries(V)) {
    const R = snap(ts, rw).R, P = by(snap(ts, w)), rows = [];
    for (const it of s6.items) {
      if (CORE.has(it.name)) continue;
      const g = HR.at.get(ts).get(it.name), pr = P.get(it.name), ps = it.pairs.filter(p => p.rate > 0 && p.vol >= MINLEG);
      for (const b of ps) for (const s of ps) {
        const gb = g?.get(b.id), gs = g?.get(s.id);
        if (b === s || !gb || !gs || !pr[b.id] || !pr[s.id]) continue;
        const br = worse ? Math.max(pr[b.id], gb.vc / gb.vi) : pr[b.id], sr = worse ? Math.min(pr[s.id], gs.vc / gs.vi) : pr[s.id];
        const bl = lotFor(it.cat, b.id)(br, 'buy'), sl = lotFor(it.cat, s.id)(sr, 'sell');
        if (!bl || !sl || !(gb.vi >= 5 * bl.y && gs.vi >= 5 * sl.y && gb.vc / R[b.id] >= 1 && gs.vc / R[s.id] >= 1)) continue;
        const profit = (sl.eff / R[s.id]) / (bl.eff / R[b.id]) - 1;
        if (!(profit > 0)) continue;
        const B = price(ts + 2 * H, it.name, b.id), S = price(ts + 3 * H, it.name, s.id), f = GOLD[it.name];
        const n = R[b.id] / bl.eff;   // items per Divine
        const gold = f == null ? null : n * f + n * sl.eff * GOLD[CN[s.id]] + (b.id === 'divine' ? 0 : R[b.id] * GOLD[CN[b.id]]) + (s.id === 'divine' ? 0 : (1 + profit) * 800);
        rows.push({ name: it.name, liq: Math.min(b.vol, s.vol), profit, lot: bl.x / R[b.id], cap: Math.min(gb.vi, gs.vi) * bl.eff / R[b.id], gold, eff: gold ? profit / gold * 1e5 : -1,
          real: B && S ? (S / RS[s.id]) / (B / RB[b.id]) - 1 : null });
      }
    }
    all[vn].set(ts, rows);
  }
}
const names = Object.keys(V), base = names[0], span = [...all[base].keys()], cut = span[span.length >> 1];
console.log(span.length, 'hours');
const bestPer = (rows, key) => { const m = new Map(); for (const r of rows) if (!m.has(r.name) || key(r) > key(m.get(r.name))) m.set(r.name, r); return [...m.values()].sort((a, b) => key(b) - key(a)); };
const pc = x => (100 * x).toFixed(1).padStart(6);
// paired bootstrap over 12-hour blocks
let seed = 7; const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
function ci(d) { const B = []; for (let i = 0; i < d.length; i += 12) B.push(d.slice(i, i + 12)); const ms = []; for (let k = 0; k < 2000; k++) { let s = 0, n = 0; for (let j = 0; j < B.length; j++) { const b = B[Math.floor(rnd() * B.length)]; for (const x of b) { s += x; n++; } } ms.push(s / n); } ms.sort((a, b) => a - b); return [ms[50], ms[1949]]; }
const base0 = {};
for (const vol of [20, 50]) {
  console.log(`\nTop 10, >=${vol} div/h: median 1st | median 2nd | mean of hourly medians | diff vs now [95%] | paid | shown median | unfilled`);
  for (const n of names) {
    const T = span.map(t => bestPer(all[n].get(t).filter(r => r.liq >= vol), r => r.profit).slice(0, 10));
    const v = (a) => median(a.flat().filter(r => r.real != null).map(r => r.real));
    const h = T.map(l => median(l.map(r => r.real ?? 0)) ?? 0); base0[vol] ??= h; const d = h.map((x, i) => x - base0[vol][i]);
    const A = T.flat(), F = A.filter(r => r.real != null);
    console.log(n.padEnd(30), pc(v(T.filter((_, i) => span[i] < cut))), pc(v(T.filter((_, i) => span[i] >= cut))), pc(mean(h)), pc(mean(d)), `[${ci(d).map(pc)}]`, pc(mean(F.map(r => +(r.real > 0)))), pc(median(A.map(r => r.profit))), pc(1 - F.length / A.length));
  }
}
function list(rows, budget, pick, order, maxG = Infinity) {
  const size = r => Math.min(0.1 * r.cap, 0.4 * budget);
  const K = { pct: r => r.profit, profit: r => size(r) * r.profit, eff: r => r.eff };
  let left = budget, G = 0; const out = [], seen = bestPer(rows.filter(r => r.liq >= 10 && size(r) >= r.lot && (r.gold != null || maxG === Infinity)), K[pick]).sort((a, b) => K[order](b) - K[order](a));
  for (const r of seen) { if (out.length >= 10 || left < 0.5) break;
    const used = Math.floor(Math.min(size(r), left, (maxG - G) / (r.gold || 1e-9)) / r.lot) * r.lot;
    if (used > 0) { left -= used; G += used * (r.gold || 0); out.push([r, used]); } }
  return out;
}
const tot = (l, f) => l.reduce((s, [r, u]) => s + u * f(r), 0), exp = l => tot(l, r => r.profit), real = l => tot(l, r => r.real ?? 0), gold = l => tot(l, r => r.gold || 0);
const KS = ['pct', 'profit', 'eff'], best9 = (rows, b, g) => KS.flatMap(p => KS.map(o => list(rows, b, p, o, g))).reduce((a, l) => exp(l) > exp(a) ? l : a);
console.log('\nShopping list (page rule): earned 1st half | 2nd half | diff vs now [95%] | expected');
for (const budget of [5, 20, 100, 500]) { let b0; for (const n of names) {
  const L = span.map(t => best9(all[n].get(t), budget)), e = L.map(real); b0 ??= e; const d = e.map((x, i) => x - b0[i]);
  console.log(String(budget).padStart(4), n.padEnd(30), ...[mean(e.filter((_, i) => span[i] < cut)), mean(e.filter((_, i) => span[i] >= cut)), mean(d), ...ci(d), mean(L.map(exp))].map(x => x.toFixed(2).padStart(8))); } }
console.log('\nGold, current pricing: list rule | earned | gold | earned per 100k');
for (const budget of [5, 20, 100, 500]) for (const maxG of [Infinity, 2e5, 1e6]) {
  const R = { best9: r => best9(r, budget, maxG), 'eff/eff': r => list(r, budget, 'eff', 'eff', maxG), 'profit/eff': r => list(r, budget, 'profit', 'eff', maxG), 'eff/profit': r => list(r, budget, 'eff', 'profit', maxG) };
  for (const [n, f] of Object.entries(R)) { const L = span.map(t => f(all[base].get(t))), e = mean(L.map(real)), g = mean(L.map(gold)); console.log(String(budget).padStart(4), String(maxG).padStart(9), n.padEnd(12), e.toFixed(2).padStart(8), Math.round(g).toString().padStart(9), (e / g * 1e5).toFixed(2).padStart(7)); } }
console.log('\nTop 10 by profit vs by profit per gold: median real return, gold per div, median earned/100k');
for (const vol of [20, 50]) for (const [n, k] of [['profit', r => r.profit], ['eff', r => r.eff]]) { const A = span.flatMap(t => bestPer(all[base].get(t).filter(r => r.liq >= vol), k).slice(0, 10)).filter(r => r.real != null && r.gold); console.log(vol, n.padEnd(7), pc(median(A.map(r => r.real))), Math.round(median(A.map(r => r.gold))), median(A.map(r => r.real / r.gold * 1e5)).toFixed(2), 'lot div', median(A.map(r => r.lot)).toFixed(2)); }
const now = Math.floor(Date.now() / 36e5) * 3600;
for (const k of [0, 1, 2, 3, 6]) { const r = await fetch(`https://web.poecdn.com/api/currency-exchange/poe2/${now - k * H}`, { headers: { 'User-Agent': 'poe2-flip-tracker' } }); const j = r.ok ? await r.json() : {}; console.log(new Date().toISOString(), 'hour', new Date((now - k * H) * 1e3).toISOString(), r.status, j.markets?.length, 'last-modified', r.headers.get('last-modified'), 'age', r.headers.get('age'), r.headers.get('cache-control')); }
