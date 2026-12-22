// Writes data.json, the prices index.html reads. The list of items, icons and 7-day changes come from poe.ninja;
// the prices come from GGG's hourly exchange digests (ggg.mjs), or from poe.ninja if those can't be read.
//   node scripts/fetch-data.mjs           everything (several minutes)
//   node scripts/fetch-data.mjs --quick   only reprice the current items when GGG has a new hour (seconds)
// Format:
// {t, league, r:{exalted,chaos}, i:[[name, category, valueInDivine, volumeDivPerDay, change7d%, [[d|e|c, rate, pairVolume, yesterdayRate], ...], iconPath], ...]}
// Run with Node 20+.
import { writeFile, readFile } from 'node:fs/promises';
import { nextStreaks } from './streaks.mjs';
import { loadGGG, reprice, spreads } from './ggg.mjs';

const BASE = 'https://poe.ninja/poe2/api/economy';
const LEAGUE = process.env.LEAGUE || 'Conquerors of Wraeclast';
const MIN_VOLUME = Number(process.env.MIN_VOLUME || 5); // div/day; items below this are skipped
const TYPES = ['Currency', 'Fragments', 'Abyss', 'UncutGems', 'LineageSupportGems', 'Essences', 'SoulCores',
  'Idols', 'Runes', 'Ritual', 'Expedition', 'Delirium', 'Breach', 'Verisium', 'Forgemarks'];
const KEY = { divine: 'd', exalted: 'e', chaos: 'c' };
const QUICK = process.argv.includes('--quick');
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
let old = null;
try { old = JSON.parse(await readFile(OUT, 'utf8')); } catch {}

let rates = null, rows = [], hash = process.env.SRC_HASH, ggg = null;
if (QUICK) {
  // Just a new hour from GGG: reprice the items we already have.
  if (!old?.i?.length) throw new Error('No data.json to reprice');
  ({ r: rates, i: rows, h: hash } = old);
  ggg = await loadGGG(rows, LEAGUE, 1);
  if (!ggg || ggg.ts <= (old.s?.[0] || 0)) { console.log('GGG has no newer hour yet'); process.exit(0); }
} else {
  await fromNinja();
  try { ggg = await loadGGG(rows, LEAGUE); } catch (e) { console.log(`No GGG hours: ${e.message}`); }
}
const priced = ggg && reprice(rows, rates, ggg);
if (priced) ({ rows, rates } = priced);
else if (QUICK) throw new Error("Not enough of GGG's hours to price from");
else console.log("Using poe.ninja's own prices");
const spread = ggg ? spreads(ggg) : [];
console.log(`${spread[1]?.length || 0} spreads from GGG`);

// The same hour's prices again (poe.ninja catching up, or a forced rebuild) are not a new update.
const sameUpdate = !!old && (ggg && old.s?.[0] ? old.s[0] === ggg.ts : old.h === hash);

async function fromNinja() {
  const leagues = await get('/leagues');
  if (!leagues?.some(l => l.id === LEAGUE)) throw new Error(`League "${LEAGUE}" not on poe.ninja. Available: ${leagues?.map(l => l.id).join(', ')}`);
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
}

// Keep the last 12 earlier updates (rates and volumes only) so the page can tell whether a flip held up.
const SNAP = new URL('../snapshots.json', import.meta.url);
try {
  let snaps = [];
  try { snaps = JSON.parse(await readFile(SNAP, 'utf8')); } catch {}
  if (old?.t && !sameUpdate && !snaps.some(x => x.t === old.t)) {
    snaps = [{ t: old.t, i: old.i.map(r => [r[0], r[5].map(p => [p[0], p[1], p[2]])]) }, ...snaps].slice(0, 12);
    await writeFile(SNAP, JSON.stringify(snaps));
  }
} catch (e) { console.log(`No snapshot kept: ${e.message}`); }

const body = rows.map(r => JSON.stringify(r)).join(',\n');
const NOW = new Date().toISOString();
try {   // running held-streak counts per flip route (no upper limit)
  const SF = new URL('../streaks.json', import.meta.url);
  let prev = null; try { prev = JSON.parse(await readFile(SF, 'utf8')); } catch {}
  await writeFile(SF, JSON.stringify(sameUpdate && prev ? { t: NOW, r: prev.r } : nextStreaks(prev, NOW, rows, {})));
} catch (e) { console.log(`Streaks not updated: ${e.message}`); }
await writeFile(OUT, `{"t":${JSON.stringify(NOW)},${hash ? `"h":${JSON.stringify(hash)},` : ''}"league":${JSON.stringify(LEAGUE)},"r":${JSON.stringify({ exalted: rates.exalted, chaos: rates.chaos })},"s":${JSON.stringify(spread)},"i":[\n${body}\n]}\n`);
console.log(`Wrote ${rows.length} items for ${LEAGUE}`);

