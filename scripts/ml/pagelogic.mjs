// The page's own flip rules (whole-number lots, which pairs count as legs), taken straight from index.html
// so the models learn from flips built exactly the way the page builds them. If index.html changes these
// functions, training picks up the change; if they can't be found, it stops instead of guessing.
import { readFileSync } from 'node:fs';

const html = readFileSync(new URL('../../index.html', import.meta.url), 'utf8');
function grab(re, what) {
  const m = html.match(re);
  if (!m) throw new Error(`Couldn't find ${what} in index.html`);
  return m[0];
}
// A function's source runs from "function name(" to the first line that is just "}".
const fn = name => grab(new RegExp(`function ${name}\\([^)]*\\)\\{[\\s\\S]*?\\n\\}`), name);
const src = [
  grab(/const MINLEG=[^;]+;/, 'MINLEG'),
  grab(/const UNIT=new Set\([^;]+;/, 'UNIT'),
  fn('divLot'), fn('unitLot'), fn('lot'),
  grab(/const GOLD=\{[^;]+;/, 'GOLD'),
  'return {MINLEG,UNIT,divLot,unitLot,lot,GOLD};'
].join('\n');
export const { MINLEG, UNIT, divLot, unitLot, lot, GOLD } = new Function(src)();

export const median = a => { a = [...a].sort((x, y) => x - y); return a.length ? a[Math.floor(a.length / 2)] : null; };

// items: [{name, cat, pairs:[{id:'divine'|'exalted'|'chaos', rate, vol}]}]
// What 1 Divine is worth inside item trades. The page ranked flips by this until December 2026; backtest.mjs
// still compares against it.
export function implied(items) {
  const out = { divine: 1 };
  for (const k of ['exalted', 'chaos']) {
    const xs = [];
    for (const it of items) {
      const g = Object.fromEntries(it.pairs.map(p => [p.id, p]));
      if (g.divine && g[k] && Math.min(g.divine.vol, g[k].vol) >= 20 && g.divine.rate && g[k].rate) xs.push(g[k].rate / g.divine.rate);
    }
    out[k] = median(xs);
  }
  return out;
}

export const lotFor = (cat, id) => (UNIT.has(cat) ? unitLot : id === 'exalted' ? lot : divLot);

// The best route for one item, as build() in index.html picks it: priced at the worse of poe.ninja's rate and
// the last hour's average, valued at the Divine rates R, routes with enough trades first. last: the last hour's
// trades for this item, Map(cur -> {vi, vc}). Returns null when nothing is profitable.
export const CORE = new Set(['Divine Orb', 'Exalted Orb', 'Chaos Orb']); // the page has no flips for these (see Currency Loops)
export function bestFlip(it, R, last) {
  if (CORE.has(it.name)) return null;
  const L = p => lotFor(it.cat, p.id);
  const ps = it.pairs.filter(p => p.rate > 0 && p.vol >= MINLEG).map(p => ({ ...p, buy: L(p)(p.rate, 'buy'), sell: L(p)(p.rate, 'sell') }));
  const profit = (b, s) => (s.sell.eff / R[s.id]) / (b.buy.eff / R[b.id]) - 1;
  let best = null;
  for (const b0 of ps) for (const s0 of ps) {
    if (b0 === s0 || !b0.buy || !s0.sell || !(profit(b0, s0) > 0)) continue;
    let b = b0, s = s0, ok = false;
    const gb = last?.get(b.id), gs = last?.get(s.id);
    if (gb && gs) {
      const br = Math.max(b.rate, gb.vc / gb.vi), sr = Math.min(s.rate, gs.vc / gs.vi);
      b = { ...b, rate: br, buy: L(b)(br, 'buy') }; s = { ...s, rate: sr, sell: L(s)(sr, 'sell') };
      if (!b.buy || !s.sell) continue;
      ok = gb.vi >= 5 * b.buy.y && gs.vi >= 5 * s.sell.y && gb.vc / R[b.id] >= 1 && gs.vc / R[s.id] >= 1;
    }
    const edge = profit(b, s);
    if (!(edge > 0) || !isFinite(edge)) continue;
    if (!best || ok - best.ok > 0 || (ok === best.ok && edge > best.edge)) best = { b, s, gb, gs, edge, ok };
  }
  return best;
}

// Profit of a given route (buy in bId, sell in sId) at other prices; null when a leg is missing.
export function routeEdge(cat, rates, M, bId, sId) {
  if (!rates?.[bId] || !rates?.[sId] || !M.exalted || !M.chaos) return null;
  const bl = lotFor(cat, bId)(rates[bId], 'buy'), sl = lotFor(cat, sId)(rates[sId], 'sell');
  if (!bl || !sl) return null;
  return (sl.eff / M[sId]) / (bl.eff / M[bId]) - 1;
}
