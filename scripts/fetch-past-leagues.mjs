// Pulls every past PoE2 trade league's daily exchange prices from poe.ninja, lined up by league day,
// and writes past-leagues.json for the Investments section of index.html.
// Past leagues don't change, so this runs by hand, weekly (to pick up items new this league) or when this script changes.
// Format: {t, league, start, leagues:[{name, start, days}], i:[[name, category, iconPath, [[divPriceByDay] per league]], ...]}
// Price arrays are indexed by league day - 1 (day 1 = first day poe.ninja has data); null where there's no data
// or the item barely traded that day.
import { readFile, writeFile } from 'node:fs/promises';

const BASE = 'https://poe.ninja/poe2/api';
const LEAGUE = process.env.LEAGUE || 'Conquerors of Wraeclast';
const START = process.env.LEAGUE_START || '2026-12-11';   // launch day of LEAGUE (UTC date)
const LAUNCH = { 'Rise of the Abyssal': '2025-08-29' };    // launch days where poe.ninja's history starts late
// poe.ninja's PoE2 exchange history starts with 0.3. index-state only lists the two newest retired leagues,
// so older ones are named here. Leagues poe.ninja has no data for are skipped.
const EXTRA = (process.env.EXTRA_LEAGUES || 'Fate of the Vaal,Rise of the Abyssal,The Third Edict,Dawn of the Hunt').split(',');
const MAX_DAYS = Number(process.env.MAX_DAYS || 120);
const MIN_DAY_VOLUME = 0.2; // div/day; a price from less trade than this is too noisy to use
const TYPES = ['Currency', 'Fragments', 'Abyss', 'UncutGems', 'LineageSupportGems', 'Essences', 'SoulCores',
  'Idols', 'Runes', 'Ritual', 'Expedition', 'Delirium', 'Breach', 'Verisium', 'Forgemarks'];
const OUT = new URL('../past-leagues.json', import.meta.url);
const DAY = 864e5;

const sleep = ms => new Promise(r => setTimeout(r, ms));
const r3 = x => (x == null || !isFinite(x) ? null : +(+x).toPrecision(3));
const q = s => encodeURIComponent(s);

async function get(path) {
  for (let attempt = 1; ; attempt++) {
    const res = await fetch(BASE + path, { headers: { 'User-Agent': 'poe2-flip-tracker (past-league history)', Accept: 'application/json' } });
    if (res.ok) return res.json();
    if (res.status === 404 || res.status === 400) return null;
    if (attempt >= 3) throw new Error(`${res.status} for ${path}`);
    await sleep(3000 * attempt);
  }
}

// Only items that trade this league are useful, so keep the file small.
const current = JSON.parse(await readFile(new URL('../data.json', import.meta.url), 'utf8'));
const wanted = new Map(current.i.map(r => [r[0], { cat: r[1], img: r[6] }]));

const state = await get('/data/index-state');
const names = [...new Set([
  ...(state?.oldEconomyLeagues || []).filter(l => !l.hardcore && !l.isPrivate && !/ssf|standard/i.test(l.name)).map(l => l.name),
  ...EXTRA.map(s => s.trim()).filter(Boolean)])];

const leagues = [];
for (const name of names) {
  const raw = [];
  for (const type of TYPES) {
    const ov = await get(`/economy/exchange/history/overview?league=${q(name)}&type=${type}`);
    await sleep(500);
    for (const item of ov?.items || []) {
      if (!item.detailsId || !wanted.has(item.name) && item.name !== 'Exalted Orb' && item.name !== 'Chaos Orb') continue;
      if (item.name === 'Divine Orb') continue;
      const det = await get(`/economy/exchange/history/details?league=${q(name)}&type=${type}&id=${q(item.detailsId)}`);
      await sleep(500);
      if (det?.pairs?.length) raw.push({ name: item.name, pairs: det.pairs });
    }
  }
  if (raw.length < 20) { console.log(`${name}: no data (${raw.length} items), skipped`); continue; }
  let first = Infinity;
  for (const r of raw) for (const p of r.pairs) for (const h of p.history || []) first = Math.min(first, Date.parse(h.timestamp.slice(0, 10)));
  // poe.ninja's history for some leagues starts days after launch (Rise of the Abyssal: Sep 9, launch Aug 29).
  // Day 1 must be launch day or every day number for that league is shifted.
  if (LAUNCH[name]) first = Date.parse(LAUNCH[name] + 'T00:00:00Z');
  else if (new Date(first).getUTCDay() !== 5) console.log(`warning: ${name} data starts on ${new Date(first).toISOString().slice(0, 10)}, not a Friday; add its launch day to LAUNCH`);
  leagues.push({ name, first, raw });
  console.log(`${name}: ${raw.length} items from ${new Date(first).toISOString().slice(0, 10)}`);
}
if (!leagues.length) throw new Error('No past league data');

// Each league runs until the next one starts (poe.ninja keeps tracking a league after it's replaced).
leagues.sort((a, b) => a.first - b.first);
const startNow = Date.parse(START + 'T00:00:00Z');
leagues.forEach((l, k) => {
  const end = k + 1 < leagues.length ? leagues[k + 1].first : startNow;
  l.days = Math.min(MAX_DAYS, Math.round((end - l.first) / DAY));
});
leagues.reverse(); // newest first

function prices(l) {
  const idx = ts => Math.round((Date.parse(ts.slice(0, 10)) - l.first) / DAY);
  const divSeries = name => {
    const out = Array(l.days).fill(null);
    for (const h of l.raw.find(r => r.name === name)?.pairs.find(p => p.id === 'divine')?.history || []) {
      const d = idx(h.timestamp); if (d >= 0 && d < l.days && h.rate > 0) out[d] = h.rate;
    }
    return out;
  };
  const inDiv = { divine: Array(l.days).fill(1), exalted: divSeries('Exalted Orb'), chaos: divSeries('Chaos Orb') };
  const out = new Map();
  for (const r of l.raw) {
    if (!wanted.has(r.name)) continue;
    const sum = Array.from({ length: l.days }, () => ({ pv: 0, w: 0, v: 0 }));
    for (const p of r.pairs) {
      const conv = inDiv[p.id];
      if (!conv) continue;
      for (const h of p.history || []) {
        const d = idx(h.timestamp), c = conv[d], v = h.volumePrimaryValue || 0;
        if (d < 0 || d >= l.days || !(h.rate > 0) || !c) continue;
        const w = v + 1e-6; // weight each pair's Divine price by its volume
        sum[d].pv += h.rate * c * w; sum[d].w += w; sum[d].v += v;
      }
    }
    const arr = sum.map(s => (s.w > 0 && s.v >= MIN_DAY_VOLUME ? r3(s.pv / s.w) : null));
    if (arr.filter(Boolean).length >= 7) out.set(r.name, arr);
  }
  return out;
}

const per = leagues.map(prices);
const rows = [];
for (const [name, { cat, img }] of wanted) {
  const series = per.map(m => m.get(name) || null);
  if (series.some(Boolean)) rows.push([name, cat, img, series]);
}
if (rows.length < 50) throw new Error(`Only ${rows.length} items with history; not writing past-leagues.json`);

const meta = leagues.map(l => ({ name: l.name, start: new Date(l.first).toISOString().slice(0, 10), days: l.days }));
await writeFile(OUT, `{"t":${JSON.stringify(new Date().toISOString())},"league":${JSON.stringify(LEAGUE)},"start":${JSON.stringify(START)},"leagues":${JSON.stringify(meta)},"i":[\n${rows.map(r => JSON.stringify(r)).join(',\n')}\n]}\n`);
console.log(`Wrote ${rows.length} items across ${meta.map(m => `${m.name} (${m.days}d)`).join(', ')}`);
