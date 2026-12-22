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
  'return {MINLEG,UNIT,divLot,unitLot,lot};'
].join('\n');
export const { MINLEG, UNIT, divLot, unitLot, lot } = new Function(src)();

export const median = a => { a = [...a].sort((x, y) => x - y); return a.length ? a[Math.floor(a.length / 2)] : null; };

// items: [{name, cat, pairs:[{id:'divine'|'exalted'|'chaos', rate, vol}]}]
// What 1 Divine is worth inside item trades (same as implied() in index.html).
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

// The best route for one item, as build() in index.html picks it. Returns null when nothing is profitable.
export const CORE = new Set(['Divine Orb', 'Exalted Orb', 'Chaos Orb']); // the page has no flips for these (see Currency Loops)
export function bestFlip(it, M, R) {
  if (CORE.has(it.name)) return null;
  const L = p => lotFor(it.cat, p.id);
  const ps = it.pairs.filter(p => p.rate > 0 && p.vol >= MINLEG).map(p => ({ ...p, buy: L(p)(p.rate, 'buy'), sell: L(p)(p.rate, 'sell') }));
  if (ps.length < 2) return null;
  let best = null;
  for (const b of ps) for (const s of ps) {
    if (b === s || !b.buy || !s.sell) continue;
    const edge = (s.sell.eff / M[s.id]) / (b.buy.eff / M[b.id]) - 1;
    const raw = (s.sell.eff / R[s.id]) / (b.buy.eff / R[b.id]) - 1;
    if (!(edge > 0) || !isFinite(edge)) continue;
    if (!best || edge > best.edge) best = { b, s, edge, raw };
  }
  return best && best.edge > 0 ? best : null;
}

// Profit of a given route (buy in bId, sell in sId) at other prices; null when a leg is missing.
export function routeEdge(cat, rates, M, bId, sId) {
  if (!rates?.[bId] || !rates?.[sId] || !M.exalted || !M.chaos) return null;
  const bl = lotFor(cat, bId)(rates[bId], 'buy'), sl = lotFor(cat, sId)(rates[sId], 'sell');
  if (!bl || !sl) return null;
  return (sl.eff / M[sId]) / (bl.eff / M[bId]) - 1;
}
