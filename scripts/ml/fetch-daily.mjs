// Daily Divine price and traded volume for every item, for the past PoE2 trade leagues and the current one,
// from poe.ninja's exchange history. Lined up by league day for the price forecast model.
// Past leagues don't change, so they are kept in ml-cache/daily.json.gz and only fetched when missing;
// the current league is fetched again on every run.
// Cache format: {leagues:[{name,start,days,current}], i:{name:{cat, s:[[[price,vol]|null by day] per league]}}}
// Run with Node 20+: node scripts/ml/fetch-daily.mjs
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { gzipSync, gunzipSync } from 'node:zlib';

const BASE = 'https://poe.ninja/poe2/api';
const LEAGUE = process.env.LEAGUE || 'Conquerors of Wraeclast';
const START = process.env.LEAGUE_START || '2026-12-11';
const PAST = (process.env.PAST_LEAGUES || 'Forbidden Rites,Runes of Aldur,Fate of the Vaal,Rise of the Abyssal').split(',').map(s => s.trim());
const MAX_DAYS = 120;
// Launch days where poe.ninja's history starts late (same as scripts/fetch-past-leagues.mjs); day 1 is launch day.
const LAUNCH = { 'Rise of the Abyssal': '2025-08-29' };
const TYPES = ['Currency', 'Fragments', 'Abyss', 'UncutGems', 'LineageSupportGems', 'Essences', 'SoulCores',
  'Idols', 'Runes', 'Ritual', 'Expedition', 'Delirium', 'Breach', 'Verisium', 'Forgemarks'];
const DIR = new URL('../../ml-cache/', import.meta.url);
const FILE = new URL('daily.json.gz', DIR);
const DAY = 864e5;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const r4 = x => (x == null || !isFinite(x) ? null : +(+x).toPrecision(4));
const q = s => encodeURIComponent(s);

async function get(path) {
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(BASE + path, { headers: { 'User-Agent': 'poe2-flip-tracker (daily model training)', Accept: 'application/json' }, signal: AbortSignal.timeout(30e3) });
      if (res.ok) return res.json();
      if (res.status === 404 || res.status === 400) return null;
      if (attempt >= 3) throw new Error(`${res.status} for ${path}`);
    } catch (e) { if (attempt >= 3) throw e; }
    await sleep(3000 * attempt);
  }
}

let cache = { leagues: [], raw: {} };
try { cache = JSON.parse(gunzipSync(await readFile(FILE)).toString()); } catch {}
cache.raw ||= {};

// Raw history per league: {name: {cat, pairs:{divine|exalted|chaos: [[dateMs, rate, volDiv]]}}}
async function pull(league, current) {
  const out = {};
  const base = '/economy/exchange/history';
  for (const type of TYPES) {
    const ov = await get(`${base}/overview?league=${q(league)}&type=${type}`);
    await sleep(400);
    for (const item of ov?.items || []) {
      if (!item.detailsId) continue;
      const det = await get(`${base}/details?league=${q(league)}&type=${type}&id=${q(item.detailsId)}`);
      await sleep(400);
      const pairs = {};
      for (const p of det?.pairs || []) {
        if (!['divine', 'exalted', 'chaos'].includes(p.id)) continue;
        pairs[p.id] = (p.history || []).filter(h => h.rate > 0).map(h => [Date.parse(h.timestamp.slice(0, 10)), r4(h.rate), r4(h.volumePrimaryValue || 0)]);
      }
      if (Object.keys(pairs).length) out[item.name] = { cat: type === 'Currency' ? (item.category || 'Currency') : type.replace(/([a-z])([A-Z])/g, '$1 $2'), pairs };
    }
  }
  return out;
}

const OFFLINE = process.env.OFFLINE === '1'; // rebuild from the cache only (development)
for (const name of OFFLINE ? [] : PAST) {
  if (cache.raw[name] && Object.keys(cache.raw[name]).length >= 20) continue;
  const r = await pull(name, false);
  console.log(`${name}: ${Object.keys(r).length} items`);
  if (Object.keys(r).length >= 20) cache.raw[name] = r;
}
const cur = OFFLINE ? cache.raw[LEAGUE] : await pull(LEAGUE, true);
console.log(`${LEAGUE}: ${Object.keys(cur).length} items`);
if (Object.keys(cur).length < 20) throw new Error('No history for the current league; keeping the old cache');
cache.raw[LEAGUE] = cur;

// League days: each league's day 1 is the first day poe.ninja has data, and it lasts until the next one starts.
const firstDay = raw => { let f = Infinity; for (const it of Object.values(raw)) for (const s of Object.values(it.pairs)) for (const h of s) f = Math.min(f, h[0]); return f; };
const names = [...PAST.filter(n => cache.raw[n]), LEAGUE];
const lg = names.map(name => ({ name, current: name === LEAGUE,
  first: name === LEAGUE ? Date.parse(START + 'T00:00:00Z') : LAUNCH[name] ? Date.parse(LAUNCH[name] + 'T00:00:00Z') : firstDay(cache.raw[name]) }));
const order = [...lg].sort((a, b) => a.first - b.first);
order.forEach((l, k) => {
  const end = k + 1 < order.length ? order[k + 1].first : Date.now();
  // past leagues: whole days until the next launch; this league: days so far, today (partial) included
  l.days = Math.max(1, Math.min(MAX_DAYS, l.current ? Math.floor((end - l.first) / DAY) + 1 : Math.round((end - l.first) / DAY)));
});

// Price in Divine per day: volume-weighted across the item's Divine, Exalted and Chaos pairs.
const items = {};
lg.forEach((l, li) => {
  const raw = cache.raw[l.name];
  const day = ms => Math.round((ms - l.first) / DAY);
  const coreSeries = (name, id) => { const o = Array(l.days).fill(null); for (const [d, r] of raw[name]?.pairs[id] || []) { const k = day(d); if (k >= 0 && k < l.days) o[k] = r; } return o; };
  const inDiv = { divine: Array(l.days).fill(1), exalted: coreSeries('Exalted Orb', 'divine'), chaos: coreSeries('Chaos Orb', 'divine') };
  for (const [name, it] of Object.entries(raw)) {
    if (name === 'Divine Orb') continue;
    const acc = Array.from({ length: l.days }, () => ({ pv: 0, w: 0, v: 0 }));
    for (const [cid, hist] of Object.entries(it.pairs)) for (const [d, rate, vol] of hist) {
      const k = day(d), c = inDiv[cid]?.[k];
      if (k < 0 || k >= l.days || !c) continue;
      const w = vol + 1e-6; acc[k].pv += rate * c * w; acc[k].w += w; acc[k].v += vol;
    }
    const s = acc.map(a => (a.w > 0 ? [r4(a.pv / a.w), r4(a.v)] : null));
    if (s.filter(Boolean).length < 3) continue;
    items[name] ||= { cat: it.cat, s: Array(lg.length).fill(null) };
    items[name].s[li] = s;
  }
});
cache.leagues = lg.map(l => ({ name: l.name, start: new Date(l.first).toISOString().slice(0, 10), days: l.days, current: l.current }));
cache.i = items;
await mkdir(DIR, { recursive: true });
await writeFile(FILE, gzipSync(JSON.stringify(cache)));
console.log(`Wrote ${Object.keys(items).length} items: ${cache.leagues.map(l => `${l.name} ${l.start} (${l.days}d)`).join(', ')}`);
