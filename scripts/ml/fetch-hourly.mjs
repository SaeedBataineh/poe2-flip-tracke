// Downloads GGG's public hourly Currency Exchange digests for the current league and keeps them, trimmed to
// what the models need, in ml-cache/hourly.json.gz. Hours already in the cache are not downloaded again.
// Source: web.poecdn.com/api/currency-exchange/poe2/<hour start, unix seconds>, one digest per finished hour.
// Cache format: {league, from, ids:[gameId...], h:{"<ts>":[[aIdx,bIdx,volA,volB,loBperA,hiBperA],...]}}
// Run with Node 20+: node scripts/ml/fetch-hourly.mjs
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { gzipSync, gunzipSync } from 'node:zlib';

const LEAGUE = process.env.LEAGUE || 'Conquerors of Wraeclast';
const START = process.env.LEAGUE_START || '2026-12-11';
const MAX_DAYS = Number(process.env.HOURLY_DAYS || 28);
const API = 'https://web.poecdn.com/api/currency-exchange/poe2/';
const UA = { 'User-Agent': 'poe2-flip-tracker (daily model training)', Accept: 'application/json' };
const H = 36e5;
const DIR = new URL('../../ml-cache/', import.meta.url);
const FILE = new URL('hourly.json.gz', DIR);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const r4 = x => (x == null || !isFinite(x) ? null : +(+x).toPrecision(4));

async function get(url) {
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(url, { headers: UA, signal: AbortSignal.timeout(90e3) });
      if (res.ok) return res.json();
      if (res.status === 404) return null;
      if (attempt >= 4) throw new Error(`${res.status} for ${url}`);
    } catch (e) { if (attempt >= 4) throw e; }
    await sleep(3000 * attempt);
  }
}

let cache = { league: LEAGUE, ids: [], h: {} };
try {
  const c = JSON.parse(gunzipSync(await readFile(FILE)).toString());
  if (c.league === LEAGUE) cache = c;
} catch {}
const idx = new Map(cache.ids.map((id, k) => [id, k]));
const idOf = id => { if (!idx.has(id)) { idx.set(id, cache.ids.length); cache.ids.push(id); } return idx.get(id); };

const end = Math.floor(Date.now() / H) * H - H; // newest finished hour
const first = Math.max(Date.parse(START + 'T00:00:00Z'), end - MAX_DAYS * 24 * H);
for (const t of Object.keys(cache.h)) if (+t * 1e3 < first) delete cache.h[t];
const todo = [];
// The newest hours are fetched again in case a digest was published before the hour's trades were all in.
for (let t = first; t <= end; t += H) if (!cache.h[t / 1e3] || t > end - 3 * H) todo.push(t);
console.log(`${Object.keys(cache.h).length} hours cached, fetching ${todo.length}`);

let k = 0, got = 0;
async function worker() {
  while (k < todo.length) {
    const t = todo[k++];
    const d = await get(API + t / 1e3).catch(e => { console.log(e.message); return null; });
    const mk = (d?.markets || []).filter(m => m.league === LEAGUE);
    if (!mk.length) continue;
    cache.h[t / 1e3] = mk.map(m => {
      const [a, b] = m.market_pair;
      const ratio = key => (m[key]?.[a] > 0 && m[key]?.[b] > 0 ? m[key][b] / m[key][a] : null);
      return [idOf(a), idOf(b), r4(m.volume_traded?.[a] || 0), r4(m.volume_traded?.[b] || 0), r4(ratio('lowest_ratio')), r4(ratio('highest_ratio'))];
    });
    got++;
  }
}
await Promise.all([worker(), worker(), worker(), worker()]);
cache.from = new Date(first).toISOString();
await mkdir(DIR, { recursive: true });
await writeFile(FILE, gzipSync(JSON.stringify(cache)));
console.log(`Fetched ${got} digests; cache has ${Object.keys(cache.h).length} hours, ${cache.ids.length} item ids`);
