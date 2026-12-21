// Pulls Path of Exile 2 currency exchange prices from poe.ninja and writes data.json
// in the compact format index.html reads:
// {t, league, r:{exalted,chaos}, i:[[name, category, valueInDivine, volumeDivPerDay, change7d%, [[d|e|c, rate, pairVolume, yesterdayRate], ...], iconPath], ...]}
// Run with Node 20+: node scripts/fetch-data.mjs
import { writeFile, readFile } from 'node:fs/promises';
import { nextStreaks } from './streaks.mjs';

const BASE = 'https://poe.ninja/poe2/api/economy';
const LEAGUE = process.env.LEAGUE || 'Conquerors of Wraeclast';
const MIN_VOLUME = Number(process.env.MIN_VOLUME || 5); // div/day; items below this are skipped
const TYPES = ['Currency', 'Fragments', 'Abyss', 'UncutGems', 'LineageSupportGems', 'Essences', 'SoulCores',
  'Idols', 'Runes', 'Ritual', 'Expedition', 'Delirium', 'Breach', 'Verisium', 'Forgemarks'];
const KEY = { divine: 'd', exalted: 'e', chaos: 'c' };
const OUT = new URL('../data.json', import.meta.url);

const sleep = ms => new Promise(r => setTimeout(r, ms));
const r4 = x => (x == null || !isFinite(x) ? null : +(+x).toPrecision(4));

async function get(path) {
  for (let attempt = 1; ; attempt++) {
    const res = await fetch(BASE + path, { headers: { 'User-Agent': 'poe2-flip-tracker (hourly GitHub Action)', Accept: 'application/json' }, signal: AbortSignal.timeout(30e3) }).catch(e => ({ ok: false, status: e.name }));
    if (res.ok) return res.json();
    if (res.status === 404) return null;
    if (attempt >= 3) throw new Error(`${res.status} for ${path}`);
    await sleep(2000 * attempt);
  }
}

const q = s => encodeURIComponent(s);
const leagues = await get('/leagues');
if (!leagues?.some(l => l.id === LEAGUE)) throw new Error(`League "${LEAGUE}" not on poe.ninja. Available: ${leagues?.map(l => l.id).join(', ')}`);

let rates = null;
const rows = [];
for (const type of TYPES) {
  const ov = await get(`/exchange/current/overview?league=${q(LEAGUE)}&type=${type}`);
  await sleep(400);
  if (!ov) continue;
  if (type === 'Currency') rates = ov.core.rates;
  const info = Object.fromEntries(ov.items.map(i => [i.id, i]));
  const cat = type === 'Currency' ? null : type.replace(/([a-z])([A-Z])/g, '$1 $2');
  for (const line of ov.lines) {
    const item = info[line.id];
    if (!item || line.volumePrimaryValue < MIN_VOLUME) continue;
    const det = await get(`/exchange/current/details?league=${q(LEAGUE)}&type=${type}&id=${q(item.detailsId)}`);
    await sleep(400);
    const pairs = (det?.pairs || [])
      .filter(p => KEY[p.id] && p.rate > 0)
      .map(p => [KEY[p.id], r4(p.rate), r4(p.volumePrimaryValue), r4(p.history?.[1]?.rate)]);
    if (!pairs.length) continue;
    rows.push([item.name, cat || item.category || 'Currency', r4(line.primaryValue), r4(line.volumePrimaryValue),
      line.sparkline?.totalChange == null ? null : Math.round(line.sparkline.totalChange), pairs,
      (item.image || '').replace('https://assets.poe.ninja/poe2/items/', '') || null]);
  }
}
if (!rates || rows.length < 50) throw new Error(`Only ${rows.length} items fetched; keeping the old data.json`);

// Keep the last 12 earlier updates (rates and volumes only) so the page can tell whether a flip held up.
const SNAP = new URL('../snapshots.json', import.meta.url);
try {
  const old = JSON.parse(await readFile(OUT, 'utf8'));
  let snaps = [];
  try { snaps = JSON.parse(await readFile(SNAP, 'utf8')); } catch {}
  if (old.t && old.h !== process.env.SRC_HASH && !snaps.some(x => x.t === old.t)) {
    snaps = [{ t: old.t, i: old.i.map(r => [r[0], r[5].map(p => [p[0], p[1], p[2]])]) }, ...snaps].slice(0, 12);
    await writeFile(SNAP, JSON.stringify(snaps));
  }
} catch (e) { console.log(`No snapshot kept: ${e.message}`); }

// Hourly low/high ratios per pair from GGG's public exchange history (one digest per finished hour).
// Item ids are game paths; names come from Path of Building's CurrencyNames table or RePoE's base items, or failing that
// from the item's icon file name, which usually matches the end of its game path.
let spreads = [];
try { spreads = await gggSpreads(rows); console.log(`${spreads[1]?.length || 0} spreads from GGG`); }
catch (e) { console.log(`No GGG spreads: ${e.message}`); }

const body = rows.map(r => JSON.stringify(r)).join(',\n');
const NOW = new Date().toISOString();
try {   // running held-streak counts per flip route (no upper limit)
  const SF = new URL('../streaks.json', import.meta.url);
  let prev = null; try { prev = JSON.parse(await readFile(SF, 'utf8')); } catch {}
  let same = false; try { same = JSON.parse(await readFile(OUT, 'utf8')).h === process.env.SRC_HASH; } catch {}
  // A forced rebuild of the same poe.ninja prices is not a new update: keep the counts, just restamp them.
  await writeFile(SF, JSON.stringify(same && prev ? { t: NOW, r: prev.r } : nextStreaks(prev, NOW, rows, {})));
} catch (e) { console.log(`Streaks not updated: ${e.message}`); }
await writeFile(OUT, `{"t":${JSON.stringify(NOW)},${process.env.SRC_HASH ? `"h":${JSON.stringify(process.env.SRC_HASH)},` : ''}"league":${JSON.stringify(LEAGUE)},"r":${JSON.stringify({ exalted: rates.exalted, chaos: rates.chaos })},"s":${JSON.stringify(spreads)},"i":[\n${body}\n]}\n`);
console.log(`Wrote ${rows.length} items for ${LEAGUE}`);

async function gggSpreads(rows) {
  const names = JSON.parse(await readFile(new URL('./currency-names.json', import.meta.url), 'utf8'));
  const tracked = new Set(rows.map(r => r[0]));
  const byIcon = {};
  for (const r of rows) if (r[6]) byIcon[r[6].split('/').pop().replace(/\.\w+$/, '').toLowerCase()] = r[0];
  let repoe = {};   // RePoE's export of the game's base items names nearly everything the exchange trades
  try {
    const r = await fetch('https://repoe-fork.github.io/poe2/base_items.json', { headers: { 'User-Agent': 'poe2-flip-tracker/1.0 (GitHub Action)' }, signal: AbortSignal.timeout(60e3) });
    if (r.ok) repoe = await r.json();
  } catch (e) { console.log(`RePoE names unavailable: ${e.message}`); }
  const nameOf = id => [names[id], repoe[id]?.name].find(n => n && tracked.has(n)) || byIcon[id.split('/').pop().toLowerCase()] || null;
  const CORE = { 'Divine Orb': 'd', 'Exalted Orb': 'e', 'Chaos Orb': 'c' };
  const hour = Math.floor(Date.now() / 3600e3) * 3600;
  for (let back = 1; back <= 3; back++) {
    const ts = hour - back * 3600;
    const res = await fetch(`https://web.poecdn.com/api/currency-exchange/poe2/${ts}`, {
      headers: { 'User-Agent': 'poe2-flip-tracker/1.0 (GitHub Action)' }, signal: AbortSignal.timeout(60e3) });
    if (!res.ok) continue;
    const mk = (await res.json()).markets.filter(m => m.league === LEAGUE);
    if (!mk.length) continue;
    const out = [];
    for (const m of mk) {
      const [a, b] = m.market_pair, na = nameOf(a), nb = nameOf(b);
      if (!na || !nb) continue;
      // Keep pairs of an item against Divine, Exalted or Chaos, priced as currency per item.
      // Between two of those, the more valuable one is the item (Divine in Chaos, Chaos in Exalted).
      const RANK = { e: 1, c: 2, d: 3 };
      let item, cur, ia, ic;
      if (CORE[na] && CORE[nb]) [item, cur, ia, ic] = RANK[CORE[na]] > RANK[CORE[nb]] ? [na, CORE[nb], a, b] : [nb, CORE[na], b, a];
      else if (CORE[nb]) [item, cur, ia, ic] = [na, CORE[nb], a, b];
      else if (CORE[na]) [item, cur, ia, ic] = [nb, CORE[na], b, a];
      else continue;
      const p = k => (m[k][ia] > 0 && m[k][ic] > 0 ? m[k][ic] / m[k][ia] : null);
      const xs = [p('lowest_ratio'), p('highest_ratio')].filter(x => x);
      const vi = m.volume_traded[ia], vc = m.volume_traded[ic];
      if (xs.length < 2 || !vi || !vc) continue;
      out.push([item, cur, r4(Math.min(...xs)), r4(Math.max(...xs)), vi, vc]);
    }
    return [ts, out];
  }
  return [];
}
