// GGG's public hourly Currency Exchange digests, turned into the prices data.json holds.
// Each digest covers one finished hour and is out seconds after that hour ends. poe.ninja's exchange prices are
// 6-hour averages of these same digests, published about half an hour later, so working them out here shows
// the same numbers sooner. (scripts/ml/backtest.mjs shows what that half hour is worth.)
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { hourlyFrom, nameMapper, snapshotAt } from './ml/hourly-lib.mjs';

const H = 3600, WINDOW = 6;                  // hours averaged, like poe.ninja
const MIN_HOURS = 5;                         // digests needed out of those 6
const UA = { 'User-Agent': 'poe2-flip-tracker/1.0 (GitHub Action)' };
const DIR = join(tmpdir(), 'poe2-digests');  // finished hours never change, so each is downloaded once per run
const KEY = { d: 'divine', e: 'exalted', c: 'chaos' }, SHORT = { divine: 'd', exalted: 'e', chaos: 'c' };
const r4 = x => (x == null || !isFinite(x) ? null : +(+x).toPrecision(4));

export const lastFinishedHour = (now = Date.now()) => Math.floor(now / 3600e3) * H - H;

async function cached(name, load) {
  const file = join(DIR, name);
  try { return JSON.parse(await readFile(file, 'utf8')); } catch {}
  const v = await load();
  if (v) { await mkdir(DIR, { recursive: true }); await writeFile(file, JSON.stringify(v)); }
  return v;
}

// One hour's markets for the league, or null when GGG has none for it (yet).
const digest = (ts, league) => cached(`${ts}.json`, async () => {
  const get = () => fetch(`https://web.poecdn.com/api/currency-exchange/poe2/${ts}`, { headers: UA, signal: AbortSignal.timeout(60e3) });
  let res = await get().catch(() => null);
  if (!res || res.status >= 500) { await new Promise(r => setTimeout(r, 3000)); res = await get(); }
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`GGG answered ${res.status}`);
  const mk = (await res.json()).markets.filter(m => m.league === league);
  return mk.length ? mk : null;
});

const baseItems = () => cached('repoe.json', async () => {   // names nearly everything the exchange trades
  try {
    const res = await fetch('https://repoe-fork.github.io/poe2/base_items.json', { headers: UA, signal: AbortSignal.timeout(60e3) });
    if (res.ok) return res.json();
  } catch (e) { console.log(`RePoE names unavailable: ${e.message}`); }
  return null;
});

// The newest hour GGG has (at most `back` hours old) and the hours before it: {ts, digests: Map(ts -> markets), nameOf},
// or null. rows: data.json "i" rows, for the item names.
export async function loadGGG(rows, league, back = 3) {
  const newest = lastFinishedHour();
  let ts = null;
  const digests = new Map();
  for (let k = 0; k < back && ts == null; k++) {
    const mk = await digest(newest - k * H, league);
    if (mk) { ts = newest - k * H; digests.set(ts, mk); }
  }
  if (ts == null) return null;
  await Promise.all(Array.from({ length: WINDOW - 1 }, async (_, k) => {
    const t = ts - (k + 1) * H;
    const mk = await digest(t, league).catch(e => { console.log(`Hour ${t}: ${e.message}`); return null; });
    if (mk) digests.set(t, mk);
  }));
  return { ts, digests, nameOf: nameMapper({ i: rows }, await baseItems() || {}) };
}

// Hourly low/high ratios and trades per pair, for data.json "s": [ts, [[name, d|e|c, lo, hi, itemVol, curVol], ...]]
export function spreads({ ts, digests, nameOf }) {
  const CORE = { 'Divine Orb': 'd', 'Exalted Orb': 'e', 'Chaos Orb': 'c' };
  // Keep pairs of an item against Divine, Exalted or Chaos, priced as currency per item.
  // Between two of those, the more valuable one is the item (Divine in Chaos, Chaos in Exalted).
  const RANK = { e: 1, c: 2, d: 3 }, out = [];
  for (const m of digests.get(ts)) {
    const [a, b] = m.market_pair, na = nameOf(a), nb = nameOf(b);
    if (!na || !nb) continue;
    let item, cur, ia, ic;
    if (CORE[na] && CORE[nb]) [item, cur, ia, ic] = RANK[CORE[na]] > RANK[CORE[nb]] ? [na, CORE[nb], a, b] : [nb, CORE[na], b, a];
    else if (CORE[nb]) [item, cur, ia, ic] = [na, CORE[nb], a, b];
    else if (CORE[na]) [item, cur, ia, ic] = [nb, CORE[na], b, a];
    else continue;
    const p = k => (m[k]?.[ia] > 0 && m[k]?.[ic] > 0 ? m[k][ic] / m[k][ia] : null);
    const xs = [p('lowest_ratio'), p('highest_ratio')].filter(x => x);
    const vi = m.volume_traded[ia], vc = m.volume_traded[ic];
    if (xs.length < 2 || !vi || !vc) continue;
    out.push([item, cur, r4(Math.min(...xs)), r4(Math.max(...xs)), vi, vc]);
  }
  return [ts, out];
}

// Reprices data.json rows from the digests: pair prices and volumes over the last 6 hours, and each item's Divine
// value and volume moved by as much as its busiest pair moved. Items GGG can't name keep the prices they had.
// rates: the Divine rates the rows were priced at ({exalted, chaos}). Returns {rows, rates}, or null when too many
// hours are missing.
export function reprice(rows, rates, { ts, digests, nameOf }) {
  if (digests.size < MIN_HOURS) return null;
  const ids = [], idx = new Map(), h = {};
  const idOf = id => { if (!idx.has(id)) { idx.set(id, ids.length); ids.push(id); } return idx.get(id); };
  for (const [t, mk] of digests) h[t] = mk.map(m => {
    const [a, b] = m.market_pair;
    return [idOf(a), idOf(b), m.volume_traded?.[a] || 0, m.volume_traded?.[b] || 0];
  });
  const snap = snapshotAt(hourlyFrom({ ids, h }, nameOf), ts, new Map(rows.map(r => [r[0], r[1]])), { win: WINDOW });
  if (!snap.R.exalted || !snap.R.chaos) return null;
  const now = new Map(snap.items.map(it => [it.name, it.pairs]));
  const R0 = { divine: 1, ...rates }, busiest = ps => ps.reduce((a, p) => ((p[2] || 0) > (a[2] || 0) ? p : a));
  let moved = 0;
  const out = rows.map(row => {
    const [name, cat, value, vol, chg, was, img] = row, g = now.get(name);
    if (!g) return row;
    const pairs = g.map(p => [SHORT[p.id], r4(p.rate), r4(p.vol), was.find(w => w[0] === SHORT[p.id])?.[3] ?? null]);
    const main = busiest(was), same = pairs.find(p => p[0] === main[0]);
    const k = same ? (same[1] / snap.R[KEY[main[0]]]) / (main[1] / R0[KEY[main[0]]]) : 1;
    const kv = main[2] > 0 ? busiest(pairs)[2] / main[2] : 1;
    moved++;
    return [name, cat, r4(value * k), r4(vol * kv), chg, pairs, img];
  });
  console.log(`Priced ${moved} of ${rows.length} items from GGG's hours up to ${new Date(ts * 1e3).toISOString()}`);
  return { rows: out, rates: { exalted: r4(snap.R.exalted), chaos: r4(snap.R.chaos) } };
}
