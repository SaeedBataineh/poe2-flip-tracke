// Pulls Path of Exile 2 currency exchange prices from poe.ninja and writes data.json
// in the compact format index.html reads:
// {t, league, r:{exalted,chaos}, i:[[name, category, valueInDivine, volumeDivPerDay, change7d%, [[d|e|c, rate, pairVolume, yesterdayRate], ...], iconPath], ...]}
// Run with Node 20+: node scripts/fetch-data.mjs
import { writeFile } from 'node:fs/promises';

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

const body = rows.map(r => JSON.stringify(r)).join(',\n');
await writeFile(OUT, `{"t":${JSON.stringify(new Date().toISOString())},${process.env.SRC_HASH ? `"h":${JSON.stringify(process.env.SRC_HASH)},` : ''}"league":${JSON.stringify(LEAGUE)},"r":${JSON.stringify({ exalted: rates.exalted, chaos: rates.chaos })},"i":[\n${body}\n]}\n`);
console.log(`Wrote ${rows.length} items for ${LEAGUE}`);
