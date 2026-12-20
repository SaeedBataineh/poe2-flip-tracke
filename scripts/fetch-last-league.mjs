// Pulls the previous PoE2 trade league's daily exchange prices from poe.ninja, indexed by league day,
// and writes last-league.json for the Investments section of index.html.
// Last league's history never changes, so this runs by hand (or when this script changes), not hourly.
// Format: {t, prev, prevStart, league, start, i:[[name, category, iconPath, [divPriceByDay], [volumeDivByDay]], ...]}
// Arrays are indexed by league day - 1 (day 1 = launch day); null where poe.ninja has no data.
// Run with Node 20+: node scripts/fetch-last-league.mjs
import { writeFile } from 'node:fs/promises';

const BASE = 'https://poe.ninja/poe2/api';
const LEAGUE = process.env.LEAGUE || 'Conquerors of Wraeclast';
const START = process.env.LEAGUE_START || '2026-12-11';   // launch day of LEAGUE (UTC date)
const MIN_PEAK_VOLUME = Number(process.env.MIN_PEAK_VOLUME || 2); // div/day; items that never traded this much are skipped
const TYPES = ['Currency', 'Fragments', 'Abyss', 'UncutGems', 'LineageSupportGems', 'Essences', 'SoulCores',
  'Idols', 'Runes', 'Ritual', 'Expedition', 'Delirium', 'Breach', 'Verisium', 'Forgemarks'];
const OUT = new URL('../last-league.json', import.meta.url);
const DAY = 864e5;

const sleep = ms => new Promise(r => setTimeout(r, ms));
const r4 = x => (x == null || !isFinite(x) ? null : +(+x).toPrecision(4));
const q = s => encodeURIComponent(s);

async function get(path) {
  for (let attempt = 1; ; attempt++) {
    const res = await fetch(BASE + path, { headers: { 'User-Agent': 'poe2-flip-tracker (last-league history, run by hand)', Accept: 'application/json' } });
    if (res.ok) return res.json();
    if (res.status === 404 || res.status === 400) return null;
    if (attempt >= 3) throw new Error(`${res.status} for ${path}`);
    await sleep(3000 * attempt);
  }
}

// The previous softcore trade league: the newest non-hardcore, non-SSF, non-private league poe.ninja has retired.
const state = await get('/data/index-state');
const prev = process.env.PREV_LEAGUE || state?.oldEconomyLeagues?.find(l => !l.hardcore && !l.isPrivate && !/ssf|standard/i.test(l.name))?.name;
if (!prev) throw new Error('Could not find the previous league on poe.ninja');
console.log(`Previous league: ${prev}`);

// Pull every item's daily history once. pairs[].history is newest first: {timestamp, rate, volumePrimaryValue}.
const raw = [];
for (const type of TYPES) {
  const ov = await get(`/economy/exchange/history/overview?league=${q(prev)}&type=${type}`);
  await sleep(500);
  if (!ov?.items) { console.log(`${type}: none`); continue; }
  const cat = type === 'Currency' ? null : type.replace(/([a-z])([A-Z])/g, '$1 $2');
  let n = 0;
  for (const item of ov.items) {
    if (!item.detailsId || item.name === 'Divine Orb') continue;
    const det = await get(`/economy/exchange/history/details?league=${q(prev)}&type=${type}&id=${q(item.detailsId)}`);
    await sleep(500);
    if (!det?.pairs?.length) continue;
    raw.push({ name: item.name, cat: cat || item.category || 'Currency', img: (item.image || '').replace(/^.*\/poe2\/items\//, '') || null, pairs: det.pairs });
    n++;
  }
  console.log(`${type}: ${n} items`);
}

// League day of a timestamp. Day 1 is the first day poe.ninja has any data for.
const dayOf = ts => Date.parse(ts.slice(0, 10));
const first = Math.min(...raw.flatMap(r => r.pairs.flatMap(p => (p.history || []).map(h => dayOf(h.timestamp)))));
const last = Math.max(...raw.flatMap(r => r.pairs.flatMap(p => (p.history || []).map(h => dayOf(h.timestamp)))));
const days = Math.round((last - first) / DAY) + 1;
const idx = ts => Math.round((dayOf(ts) - first) / DAY);

// Divine value of Exalted and Chaos on each day, to turn their pairs into Divine prices.
const divSeries = name => {
  const out = Array(days).fill(null);
  const p = raw.find(r => r.name === name)?.pairs.find(p => p.id === 'divine');
  for (const h of p?.history || []) if (h.rate > 0) out[idx(h.timestamp)] = h.rate;
  return out;
};
const inDiv = { divine: Array(days).fill(1), exalted: divSeries('Exalted Orb'), chaos: divSeries('Chaos Orb') };

const rows = [];
for (const r of raw) {
  const price = Array(days).fill(null), vol = Array(days).fill(null);
  const sum = Array.from({ length: days }, () => ({ pv: 0, v: 0 }));
  for (const p of r.pairs) {
    const conv = inDiv[p.id];
    if (!conv) continue;
    for (const h of p.history || []) {
      const d = idx(h.timestamp), c = conv[d], v = h.volumePrimaryValue || 0;
      if (!(h.rate > 0) || !c) continue;
      // Divine price from this pair, weighted by its volume (tiny weight so a zero-volume day still counts).
      const w = v + 1e-6;
      sum[d].pv += h.rate * c * w; sum[d].v += w;
      vol[d] = (vol[d] || 0) + v;
    }
  }
  for (let d = 0; d < days; d++) if (sum[d].v > 0) price[d] = r4(sum[d].pv / sum[d].v);
  const peak = Math.max(0, ...vol.map(v => v || 0));
  if (peak < MIN_PEAK_VOLUME || price.filter(Boolean).length < 7) continue;
  rows.push([r.name, r.cat, r.img, price, vol.map(v => (v == null ? null : r4(v)))]);
}
if (rows.length < 50) throw new Error(`Only ${rows.length} items with history; not writing last-league.json`);

const body = rows.map(r => JSON.stringify(r)).join(',\n');
await writeFile(OUT, `{"t":${JSON.stringify(new Date().toISOString())},"prev":${JSON.stringify(prev)},"prevStart":${JSON.stringify(new Date(first).toISOString().slice(0, 10))},"days":${days},"league":${JSON.stringify(LEAGUE)},"start":${JSON.stringify(START)},"i":[\n${body}\n]}\n`);
console.log(`Wrote ${rows.length} items, ${days} days of ${prev} (from ${new Date(first).toISOString().slice(0, 10)})`);
