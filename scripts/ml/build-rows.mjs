// Builds the training data for the flip survival model and the hourly price-move baselines for alerts,
// from GGG's hourly digests (ml-cache/hourly.json.gz).
// 1. Calibrates how poe.ninja's numbers relate to the raw digests (which hour, how many hours averaged,
//    volume scale) by comparing against the real poe.ninja updates in data.json and snapshots.json.
// 2. Replays every hour of the league: finds each item's best flip the way the page does, records the
//    features the page can compute too, and whether that same route still paid on the trades of a later hour.
//    The page is about 1.5 hours behind, so that is the hour 2 after the last one it knows. Its trades on
//    their own, not poe.ninja's 6-hour average: that average mostly repeats the hours the flip was picked from.
// Writes ml-cache/flips.csv, ml-cache/hourly-stats.json and ml-cache/calibration.json.
// Run with Node 20+: node scripts/ml/build-rows.mjs
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { loadHourly, nameMapper, snapshotAt } from './hourly-lib.mjs';
import { bestFlip, routeEdge, UNIT, median } from './pagelogic.mjs';
import '../../ml-features.js';
const { flipFeatures, FEATURES } = globalThis.poe2MLFeatures;

const H = 3600;
const root = new URL('../../', import.meta.url);
const CACHE = new URL('ml-cache/', root);
mkdirSync(CACHE, { recursive: true });
const current = JSON.parse(readFileSync(new URL('data.json', root), 'utf8'));
let snaps = [];
try { snaps = JSON.parse(readFileSync(new URL('snapshots.json', root), 'utf8')); } catch {}
let repoe = {};
try { repoe = JSON.parse(readFileSync(new URL('repoe-base-items.json', CACHE), 'utf8')); } catch {}
const nameOf = nameMapper(current, repoe);
const HR = loadHourly(new URL('hourly.json.gz', CACHE), nameOf);
const cats = new Map(current.i.map(r => [r[0], r[1]]));
{ // Item names come from three sources; if too few match, the model would learn from a different market than the page shows.
  const seen = new Set(); for (const m of HR.at.values()) for (const n of m.keys()) seen.add(n);
  const liquid = current.i.filter(r => r[3] >= 20), hit = liquid.filter(r => seen.has(r[0])).length;
  console.log(`Names matched for ${hit} of ${liquid.length} items trading 20+ div`);
  const MIN = Number(process.env.MIN_COVERAGE ?? 0.8);
  if (hit < MIN * liquid.length) throw new Error(`Only ${hit}/${liquid.length} items matched GGG ids; not training on a partial market`);
}
const KEY = { d: 'divine', e: 'exalted', c: 'chaos' };
console.log(`${HR.hours.length} hours from ${new Date(HR.hours[0] * 1e3).toISOString()} to ${new Date(HR.hours.at(-1) * 1e3).toISOString()}`);

// ---- 1. Calibration against real poe.ninja updates ----
const ninja = [{ t: current.t, i: current.i.map(r => [r[0], r[5]]) }, ...snaps];
const logs = (a, b) => Math.abs(Math.log(a / b));
let best = null;
for (const lag of [0, 1, 2]) for (const win of [1, 2, 3, 6, 12, 24]) {
  const errs = [], vr = [];
  for (const n of ninja) {
    const ts = Math.floor(Date.parse(n.t) / 1e3 / H) * H - (lag + 1) * H;
    if (!HR.at.has(ts)) continue;
    const snap = snapshotAt(HR, ts, cats, { win });
    const by = new Map(snap.items.map(it => [it.name, Object.fromEntries(it.pairs.map(p => [p.id, p]))]));
    for (const [name, ps] of n.i) for (const [k, rate, vol] of ps) {
      const e = by.get(name)?.[KEY[k]];
      if (!e || !(rate > 0) || !(vol >= 20) || !(e.vol > 0)) continue;
      errs.push(logs(e.rate, rate)); vr.push(vol / e.vol);
    }
  }
  if (errs.length < 50) continue;
  const err = median(errs);
  if (!best || err < best.err) best = { lag, win, err, n: errs.length, volScale: median(vr) };
}
if (!best) throw new Error('Could not line up the hourly digests with poe.ninja updates');
console.log(`Calibration: poe.ninja ~ last ${best.win}h, ${best.lag}h behind, volume x${best.volScale.toFixed(3)}, median rate error ${(best.err * 100).toFixed(1)}% over ${best.n} pairs`);
writeFileSync(new URL('calibration.json', CACHE), JSON.stringify(best));
const opts = { win: best.win, volScale: best.volScale };

// ---- 2. Replay every hour ----
const snapsBy = new Map();
const snapOf = ts => {
  if (!snapsBy.has(ts)) {
    if (!HR.at.has(ts)) snapsBy.set(ts, null);
    else {
      const s = snapshotAt(HR, ts, cats, opts);
      s.M = s.R; // value everything at the Divine rates, like the page
      s.by = Object.fromEntries(s.items.map(it => [it.name, Object.fromEntries(it.pairs.map(p => [p.id, p.rate]))]));
      s.vols = Object.fromEntries(s.items.map(it => [it.name, Object.fromEntries(it.pairs.map(p => [p.id, p.vol]))]));
      snapsBy.set(ts, s);
    }
  }
  return snapsBy.get(ts);
};

// What really traded in one hour, on its own
const hourBy = new Map();
const hourOf = ts => {
  if (!hourBy.has(ts)) {
    const s = HR.at.has(ts) ? snapshotAt(HR, ts, cats, { win: 1 }) : null;
    hourBy.set(ts, s && { M: s.R, by: Object.fromEntries(s.items.map(it => [it.name, Object.fromEntries(it.pairs.map(p => [p.id, p.rate]))])) });
  }
  return hourBy.get(ts);
};

const lines = [['ts', 'item', ...FEATURES, 'edge_next', 'y'].join(',')];
let nRows = 0;
const first = HR.hours[0] + (opts.win + 3) * H; // enough hours before the first row for its averages and streak
for (const ts of HR.hours) {
  if (ts < first) continue;
  const now = snapOf(ts), next = hourOf(ts + 2 * H);
  if (!now || !next || !now.M.exalted || !now.M.chaos || !next.M.exalted || !next.M.chaos) continue;
  const past = [1, 2, 3].map(k => snapOf(ts - k * H)).filter(Boolean)
    .map(s => ({ M: s.M, by: s.by }));
  for (const it of now.items) {
    const f = bestFlip(it, now.M, HR.at.get(ts).get(it.name));
    if (!f) continue;
    const x = flipFeatures(f, it, past, { routeEdge, M: now.M, unit: UNIT.has(it.cat) });
    const en = routeEdge(it.cat, next.by[it.name], next.M, f.b.id, f.s.id);
    if (en == null) continue; // a leg stopped trading: unknown, not a failure
    lines.push([ts, JSON.stringify(it.name), ...FEATURES.map(k => +(+x[k]).toPrecision(5)), +en.toPrecision(5), en > 0 ? 1 : 0].join(','));
    nRows++;
  }
}
writeFileSync(new URL('flips.csv', CACHE), lines.join('\n') + '\n');
console.log(`${nRows} flip rows`);

// ---- 3. Hourly price-move baselines for alerts ----
// For each item: how much its main pair price usually moves between poe.ninja updates (median absolute
// hourly log change, last 7 days), and its usual daily volume.
const last = HR.hours.at(-1), stats = [];
for (const [name, cat] of cats) {
  const moves = [], vols = [];
  for (let ts = last - 7 * 24 * H; ts <= last; ts += H) {
    const a = snapOf(ts - H), b = snapOf(ts);
    const pa = a?.by[name], pb = b?.by[name];
    if (!pa || !pb) continue;
    // Divine price through the pair with the most volume
    const v = b.vols[name] || {};
    const id = Object.keys(pb).filter(k => pa[k]).sort((x, y) => (v[y] || 0) - (v[x] || 0))[0];
    if (!id) continue;
    moves.push(Math.abs(Math.log(pb[id] / pa[id])));
    vols.push(Object.values(v).reduce((s, x) => s + x, 0));
  }
  if (moves.length < 48) continue;
  stats.push([name, +median(moves).toPrecision(3), +median(vols).toPrecision(3), moves.length]);
}
writeFileSync(new URL('hourly-stats.json', CACHE), JSON.stringify(stats));
console.log(`${stats.length} items with hourly baselines`);
