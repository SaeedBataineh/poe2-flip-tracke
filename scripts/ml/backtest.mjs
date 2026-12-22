// Checks the page's flip ranking against what really traded afterwards, over the whole league.
// For every past hour it rebuilds the flips the page would have shown, then prices each one with GGG's
// trades from later hours: the item bought at the average price of the next hour (the page gets each hour's trades
// right after it ends), sold at the average price the hour after that, and the proceeds valued at that hour's own
// Divine/Exalted/Chaos rates. Those hours share no trades with the prices the flip was picked from.
// It ends with what older prices would have earned in the same trading hours, and what ranking by gold does.
// Needs ml-cache/hourly.json.gz (fetch-hourly.mjs). Run with Node 20+: node scripts/ml/backtest.mjs
import { readFileSync } from 'node:fs';
import { loadHourly, nameMapper, snapshotAt } from './hourly-lib.mjs';
import { CORE, GOLD, MINLEG, implied, lotFor, median } from './pagelogic.mjs';
import '../../growth.js';

const H = 3600, root = new URL('../../', import.meta.url);
const current = JSON.parse(readFileSync(new URL('data.json', root), 'utf8'));
let repoe = {};
try { repoe = JSON.parse(readFileSync(new URL('ml-cache/repoe-base-items.json', root), 'utf8')); } catch {}
const HR = loadHourly(new URL('ml-cache/hourly.json.gz', root), nameMapper(current, repoe));
const cats = new Map(current.i.map(r => [r[0], r[1]]));
const mean = a => a.reduce((s, x) => s + x, 0) / (a.length || 1);
const pc = x => (100 * x).toFixed(1).padStart(6) + '%';

const price = (ts, item, cur) => { const o = HR.at.get(ts)?.get(item)?.get(cur); return o ? o.vc / o.vi : null; };
const hourRates = ts => snapshotAt(HR, ts, cats, { win: 1 }).R;

const goldFor = cur => GOLD[{ divine: 'Divine Orb', exalted: 'Exalted Orb', chaos: 'Chaos Orb' }[cur]];
// Every trading hour, with the flips picked from prices that end `lag` hours before it.
function replay(lag) {
  const byHour = new Map();
  for (const T of HR.hours) {
    const ts = T - lag * H;
    if (![1, 2, 3, 4, 5, 6, 7].every(k => HR.at.has(T - k * H)) || !HR.at.has(T + H)) continue;
    const sn = snapshotAt(HR, ts, cats, { win: 6 }), R = sn.R, M = implied(sn.items);
    const RB = hourRates(T), RS = hourRates(T + H);
    if (![R, M, RB, RS].every(r => r.exalted && r.chaos)) continue;
    const rows = [];
    for (const it of sn.items) {
      if (CORE.has(it.name)) continue;
      const g = HR.at.get(ts).get(it.name), ps = it.pairs.filter(p => p.rate > 0 && p.vol >= MINLEG);
      for (const b of ps) for (const s of ps) {
        const gb = g?.get(b.id), gs = g?.get(s.id);
        if (b === s || !gb || !gs) continue;
        const bl = lotFor(it.cat, b.id)(Math.max(b.rate, gb.vc / gb.vi), 'buy'), sl = lotFor(it.cat, s.id)(Math.min(s.rate, gs.vc / gs.vi), 'sell');
        if (!bl || !sl || !(gb.vi >= 5 * bl.y && gs.vi >= 5 * sl.y && gb.vc / R[b.id] >= 1 && gs.vc / R[s.id] >= 1)) continue;
        const profit = (sl.eff / R[s.id]) / (bl.eff / R[b.id]) - 1, itemRate = (sl.eff / M[s.id]) / (bl.eff / M[b.id]) - 1;
        if (!(profit > 0) && !(itemRate > 0)) continue;
        const B = price(T, it.name, b.id), S = price(T + H, it.name, s.id);
        const fee = GOLD[it.name], n = R[b.id] / bl.eff; // items bought with 1 Divine
        rows.push({
          name: it.name, liq: Math.min(b.vol, s.vol), profit, itemRate, lot: bl.x / R[b.id],
          loopLot: Math.ceil(sl.y / bl.y) * bl.x / R[b.id], // enough for one sell order too
          cap: Math.min(gb.vi, gs.vi) * bl.eff / R[b.id],            // Divine's worth traded last hour on the thinner side
          vb: gb.vi * bl.eff / R[b.id], vs: gs.vi * bl.eff / R[b.id], // the same for each side
          // gold for 1 Divine through the whole loop, like loopGold() in index.html; null: the item's fee is unknown
          gold: fee == null ? null : (b.id === 'divine' ? 0 : R[b.id] * goldFor(b.id)) + n * fee + n * sl.eff * goldFor(s.id) + (s.id === 'divine' ? 0 : (1 + profit) * goldFor('divine')),
          real: B && S ? (S / RS[s.id]) / (B / RB[b.id]) - 1 : null, // null: one side stopped trading
        });
      }
    }
    byHour.set(T, rows);
  }
  return byHour;
}
const byHour = replay(1);
const all = [...byHour.values()].flat(), hours = byHour.size;
console.log(`${hours} hours, ${all.length} routes`);
const show = (label, rs) => {
  const v = rs.filter(r => r.real != null).map(r => r.real);
  if (v.length) console.log(`${label.padEnd(44)} n ${String(v.length).padStart(6)}  median ${pc(median(v))}  mean ${pc(mean(v))}  paid ${pc(mean(v.map(x => +(x > 0))))}  no trades ${pc(1 - v.length / rs.length)}`);
};
const bestPer = (rows, key) => {
  const m = new Map();
  for (const r of rows) if (!m.has(r.name) || key(r) > key(m.get(r.name))) m.set(r.name, r);
  return [...m.values()].sort((a, b) => key(b) - key(a));
};

console.log('\nRoutes by what the two profit numbers say');
show('item-rate profit only (Divine rate says loss)', all.filter(r => r.itemRate > 0 && r.profit <= 0));
show('both', all.filter(r => r.itemRate > 0 && r.profit > 0));
show('Divine-rate profit only', all.filter(r => r.itemRate <= 0 && r.profit > 0));
for (const [lo, hi] of [[0, 0.05], [0.05, 0.1], [0.1, 0.2], [0.2, 0.6], [0.6, 1], [1, 99]]) show(`shown profit ${lo * 100}-${hi * 100}%`, all.filter(r => r.profit > lo && r.profit <= hi));

const rules = {
  'item rate, 60% cap (old page)': [r => r.itemRate > 0 && r.itemRate <= 0.6, r => r.itemRate],
  'Divine rate, 60% cap': [r => r.profit > 0 && r.profit <= 0.6, r => r.profit],
  'Divine rate, no cap': [r => r.profit > 0, r => r.profit],
};
const span = [...byHour.keys()], cut = span[Math.floor(span.length / 2)];
for (const vol of [20, 50]) {
  console.log(`\nTop 10 every hour, at least ${vol} div/hour`);
  for (const [n, [keep, key]] of Object.entries(rules)) for (const [part, inPart] of [['first half', t => t < cut], ['second half', t => t >= cut]])
    show(`${n}, ${part}`, span.filter(inPart).flatMap(t => bestPer(byHour.get(t).filter(r => r.liq >= vol && keep(r)), key).slice(0, 10)));
}

// Shopping list: up to 10 flips, at most 40% of the budget and 10% of the last hour's trades in each.
console.log('\nShopping list, Divine earned per round');
function list(rows, budget, keep, key) {
  const size = r => Math.min(0.1 * r.cap, 0.4 * budget);
  let left = budget; const out = [];
  for (const r of bestPer(rows.filter(r => r.liq >= 10 && keep(r) && size(r) >= r.lot), r => key(r, size(r)))) {
    if (out.length >= 10 || left < 0.5) break;
    const used = Math.floor(Math.min(size(r), left) / r.lot) * r.lot;
    if (used > 0) { left -= used; out.push([r, used]); }
  }
  return out;
}
const total = (l, k) => l.reduce((s, [r, u]) => s + u * (r[k] ?? 0), 0);
const uncapped = r => r.profit > 0;
const orders = { 'most profit first': (r, u) => u * r.profit, 'highest % first': r => r.profit };
for (const budget of [5, 20, 50, 100, 500]) {
  const res = { 'old page (item-rate filter, 60% cap, by profit)': [], ...Object.fromEntries(Object.keys(orders).map(k => [k, []])), 'better of the two': [] };
  for (const rows of byHour.values()) {
    res['old page (item-rate filter, 60% cap, by profit)'].push(list(rows, budget, r => r.itemRate > 0 && r.itemRate <= 0.6 && r.profit > 0, (r, u) => u * r.profit));
    const two = Object.entries(orders).map(([n, k]) => { const l = list(rows, budget, uncapped, k); res[n].push(l); return l; });
    res['better of the two'].push(two.sort((a, b) => total(b, 'profit') - total(a, 'profit'))[0]);
  }
  for (const [n, ls] of Object.entries(res)) console.log(`${String(budget).padStart(4)} div  ${n.padEnd(50)} earned ${mean(ls.map(l => total(l, 'real'))).toFixed(2).padStart(7)}  expected ${mean(ls.map(l => total(l, 'profit'))).toFixed(2).padStart(7)}`);
}

// The same trading hours, picked from prices one hour older. Publishing at the top of the hour instead of about
// half past means the page shows the newer prices for that half hour.
console.log('\nFresh prices against ones an hour older');
const older = replay(2), both = span.filter(t => older.has(t));
for (const vol of [20, 50]) for (const [n, m] of [['fresh', byHour], ['1h older', older]])
  show(`top 10 by profit, ${vol}+ div/h, ${n}`, both.flatMap(t => bestPer(m.get(t).filter(r => r.liq >= vol && r.profit > 0), r => r.profit).slice(0, 10)));
const bestList = (rows, budget) => Object.values(orders).map(k => list(rows, budget, uncapped, k)).reduce((a, l) => (total(l, 'profit') > total(a, 'profit') ? l : a));
for (const budget of [5, 20, 100, 500]) console.log(`${String(budget).padStart(4)} div list  ` + [['fresh', byHour], ['1h older', older]].map(([n, m]) => `${n} earned ${mean(both.map(t => total(bestList(m.get(t), budget), 'real'))).toFixed(2)}`).join('   '));

console.log('\nRanking by profit per gold');
const eff = r => r.profit / r.gold, known = r => r.profit > 0 && r.gold != null;
const goldOf = l => l.reduce((s, [r, u]) => s + u * (r.gold || 0), 0);
for (const vol of [20, 50]) for (const [n, k] of [['profit %', r => r.profit], ['profit per gold', eff]]) {
  const v = span.flatMap(t => bestPer(byHour.get(t).filter(r => r.liq >= vol && known(r)), k).slice(0, 10)).filter(r => r.real != null);
  console.log(`top 10 by ${n.padEnd(16)} ${vol}+ div/h  median return ${pc(median(v.map(r => r.real)))}  median earned per 100k gold ${median(v.map(r => r.real / r.gold * 1e5)).toFixed(2)} div`);
}
for (const budget of [5, 20, 100, 500]) for (const [n, f] of [['most profit', rows => bestList(rows, budget)], ['best for the gold', rows => list(rows, budget, known, eff)]]) {
  const ls = span.map(t => f(byHour.get(t))), e = mean(ls.map(l => total(l, 'real'))), g = mean(ls.map(goldOf));
  console.log(`${String(budget).padStart(4)} div list  ${n.padEnd(18)} earned ${e.toFixed(2).padStart(6)} div  gold ${Math.round(g / 1e3)}k  per 100k ${(e / g * 1e5).toFixed(2)} div`);
}

// The growth plan (growth.js), started at every third hour and run for 12 rounds of 2 hours: buy in one hour, sell in
// the next, reinvest. Each round picks from the flips shown then, and earns what they really traded at minus the
// plan's own estimate of the price push. "planned" is what the page would have promised at the start.
console.log('\nGrowth plan, 12 rounds, 10% of the last hour');
const { grow, ceiling } = globalThis.poe2Growth;
const ROUNDS = 12, SHARE = 0.1;
const routesFor = new Map(span.map(t => [t, byHour.get(t).filter(r => r.liq >= 10 && r.profit > 0 && r.gold != null).map(r => ({ ...r, edge: r.profit, lot: r.loopLot }))]));
const starts = span.filter((t, i) => i % 3 === 0 && Array.from({ length: ROUNDS }, (_, k) => routesFor.has(t + 2 * k * H)).every(Boolean));
const paid = extra => p => p.used * ((p.r.real ?? 0) - extra * p.push);
const q = (a, p) => [...a].sort((x, y) => x - y)[Math.floor(p * (a.length - 1))];
const endOf = (l, budget) => l.length ? l.at(-1).end : budget;
for (const budget of [5, 20, 100, 500]) for (const gold of [5e5, 2e6, 1e7]) {
  const run = o => starts.map(t => endOf(grow({ routesAt: i => routesFor.get(t + 2 * i * H), budget, gold, rounds: ROUNDS, share: SHARE, settle: paid(1), ...o }), budget));
  const plan = starts.map(t => endOf(grow({ routesAt: () => routesFor.get(t), budget, gold, rounds: ROUNDS, share: SHARE }), budget));
  const real = run({}), f = a => median(a).toFixed(0).padStart(5);
  console.log(`${String(budget).padStart(4)} div ${String(gold / 1e6).padStart(4)}M gold  planned ${f(plan)}  ended ${f(real)} (${q(real, 0.1).toFixed(0)} to ${q(real, 0.9).toFixed(0)})  gain vs planned ${median(real.map((x, i) => (x - budget) / (plan[i] - budget))).toFixed(2)}  push x3 ${f(run({ settle: paid(3) }))}  half filled ${f(run({ settle: p => paid(1)(p) / 2 }))}  gold 2x faster ${f(run({ pace: 2 }))}  all gold at once ${f(run({ pace: 99 }))}`);
}
for (const share of [0.05, 0.1, 0.25]) for (const gold of [2e5, 1e6, Infinity]) {
  const c = starts.map(t => ceiling(routesFor.get(t), gold, share)).filter(Boolean);
  console.log(`budget that earns 90% of the most possible, share ${share}, ${gold / 1e6}M gold a round: median ${median(c.map(x => x.budget)).toFixed(0)} div (${q(c.map(x => x.budget), 0.1).toFixed(0)} to ${q(c.map(x => x.budget), 0.9).toFixed(0)}), most ${median(c.map(x => x.profit)).toFixed(1)} div a round`);
}
