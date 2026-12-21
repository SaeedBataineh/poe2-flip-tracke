// Running "held" streaks: how many poe.ninja updates in a row each flip route has been profitable.
// A route is item|buyCurrency|sellCurrency. Each update adds 1 to routes still profitable and drops the rest,
// so the count has no upper limit and streaks.json stays small.
// The order rules and profit test mirror index.html (divLot, unitLot, lot, implied, edge > 0): keep them in sync.
const KEY = { d: 'divine', e: 'exalted', c: 'chaos' };
const UNIT = new Set(['Lineage Support Gems', 'Uncut Gems']);
const CORE = new Set(['Divine Orb', 'Chaos Orb', 'Exalted Orb']);
const median = a => { a = [...a].sort((x, y) => x - y); return a.length ? a[Math.floor(a.length / 2)] : null; };

function divLot(r, side) {
  const c = [];
  if (r >= 1) { const x = side === 'buy' ? Math.ceil(r - 1e-9) : Math.floor(r + 1e-9); if (x >= 1) c.push({ x, y: 1 }); }
  const y = side === 'buy' ? Math.floor(1 / r + 1e-9) : Math.ceil(1 / r - 1e-9); if (y >= 1 && y <= 5000) c.push({ x: 1, y });
  let best = null;
  for (const { x, y } of c) { const eff = x / y, loss = side === 'buy' ? eff / r - 1 : 1 - eff / r; if (!best || loss < best.loss) best = { x, y, eff, loss }; }
  return best;
}
function unitLot(r, side) {
  const x = side === 'buy' ? Math.ceil(r - 1e-9) : Math.floor(r + 1e-9);
  return x < 1 ? null : { x, y: 1, eff: x };
}
function lot(r, side) {
  let best = null;
  for (let y = 1; y <= 200; y++) {
    const x = side === 'buy' ? Math.max(1, Math.ceil(r * y - 1e-9)) : Math.floor(r * y + 1e-9);
    if (x < 1 || (y > 1 && x > 2000)) continue;
    const eff = x / y, loss = side === 'buy' ? eff / r - 1 : 1 - eff / r;
    if (!best || loss < best.loss - 1e-9) best = { x, y, eff, loss };
    if (loss <= 0.01) break;
  }
  return best;
}
function implied(items) {
  const out = { divine: 1 };
  for (const k of ['exalted', 'chaos']) {
    const xs = [];
    for (const it of items) {
      const g = it.g;
      if (g.divine && g[k] && Math.min(g.divine.vol, g[k].vol) >= 20) xs.push(g[k].rate / g.divine.rate);
    }
    out[k] = median(xs);
  }
  return out;
}

// rows: data.json "i" rows or snapshot rows ([name, pairs] with pairs [[k, rate, vol], ...]); cats: name -> category
export function profitableRoutes(rows, cats) {
  const items = rows.map(r => {
    const ps = (r.length > 2 ? r[5] : r[1]) || [];
    return { name: r[0], cat: r.length > 2 ? r[1] : cats[r[0]], g: Object.fromEntries(ps.map(([k, rate, vol]) => [KEY[k], { rate, vol }])) };
  });
  const M = implied(items), out = [];
  if (!M.exalted || !M.chaos) return out;
  for (const it of items) {
    if (CORE.has(it.name)) continue;
    const unit = UNIT.has(it.cat), L = id => (unit ? unitLot : id === 'exalted' ? lot : divLot);
    for (const b of Object.keys(it.g)) for (const s of Object.keys(it.g)) {
      if (b === s || !(it.g[b].rate > 0) || !(it.g[s].rate > 0)) continue;
      const bl = L(b)(it.g[b].rate, 'buy'), sl = L(s)(it.g[s].rate, 'sell');
      if (bl && sl && (sl.eff / M[s]) / (bl.eff / M[b]) - 1 > 0) out.push(`${it.name}|${b}|${s}`);
    }
  }
  return out;
}

export function nextStreaks(prev, t, rows, cats) {
  const old = prev?.r || {}, r = {};
  for (const k of profitableRoutes(rows, cats)) r[k] = (old[k] || 0) + 1;
  return { t, r };
}
