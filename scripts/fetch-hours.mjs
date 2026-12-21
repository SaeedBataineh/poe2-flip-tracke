// Works out when in the day each Currency Exchange item is usually cheapest and dearest, and writes hours.json
// for the "Best time of day" section of index.html.
// Source: GGG's public Currency Exchange history (web.poecdn.com/api/currency-exchange/poe2/<hour>), one digest per hour
// with how much of each side every market traded. An item's price in an hour = currency traded / items traded.
// Each hour's Divine price is compared with that item's average over the 24 hours around it, so the league-long
// trend cancels out and only the time-of-day effect is left. Results are kept by UTC hour; the page shows local time.
// Run with Node 20+: node scripts/fetch-hours.mjs
import { readFile, writeFile } from 'node:fs/promises';

const LEAGUE = process.env.LEAGUE || 'Conquerors of Wraeclast';
const DAYS = Number(process.env.DAYS || 14);
const API = 'https://web.poecdn.com/api/currency-exchange/poe2/';
const UA = { 'User-Agent': 'poe2-flip-tracker (daily time-of-day check)', Accept: 'application/json' };
const C = 'Metadata/Items/Currency/';
const DIV = C + 'CurrencyModValues', EX = C + 'CurrencyAddModToRare', CHAOS = C + 'CurrencyRerollRare';
const H = 36e5;
const OUT = new URL('../hours.json', import.meta.url);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const r3 = x => (x == null || !isFinite(x) ? null : +(+x).toPrecision(3));
const median = a => { a = a.filter(x => x != null).sort((x, y) => x - y); if (!a.length) return null; const m = a.length >> 1; return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2; };

async function get(url, json = true) {
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(url, { headers: UA });
      if (res.ok) return json ? res.json() : res.text();
      if (res.status === 404) return null;
      if (attempt >= 4) throw new Error(`${res.status} for ${url}`);
    } catch (e) { if (attempt >= 4) throw e; }
    await sleep(2000 * attempt);
  }
}

// Names: the exchange uses game metadata ids. RePoE's export maps them to names; icon file names are the fallback.
const current = JSON.parse(await readFile(new URL('../data.json', import.meta.url), 'utf8'));
const byName = new Map(current.i.map(r => [r[0], r]));
const byIcon = new Map(current.i.filter(r => r[6]).map(r => [r[6].split('/').pop().replace(/\.\w+$/, '').toLowerCase(), r[0]]));
let repoe = {};
try { repoe = (await get('https://repoe-fork.github.io/poe2/base_items.json')) || {}; } catch (e) { console.log(`RePoE names unavailable (${e.message}); using icon names only`); }
const nameOf = id => {
  const n = repoe[id]?.name;
  if (n && byName.has(n)) return n;
  return byIcon.get(id.split('/').pop().toLowerCase()) || null;
};

// One digest per hour for the last DAYS days. Each id names the hour the digest starts from.
const end = Math.floor(Date.now() / H) * H - H;
const hours = [];
for (let t = end - DAYS * 24 * H; t < end; t += H) hours.push(t);
const digests = new Map();
let k = 0;
async function worker() {
  while (k < hours.length) {
    const t = hours[k++];
    const d = await get(API + t / 1000);
    digests.set(t, (d?.markets || []).filter(m => m.league === LEAGUE)); // digest for the hour starting at t
  }
}
await Promise.all([worker(), worker(), worker(), worker()]);
console.log(`Fetched ${digests.size} hourly digests`);

// Per hour: Exalted and Chaos in Divine, then every item's Divine price and the Divine value traded.
const series = new Map(); // name -> Map(hour -> [price, divTraded])
const activity = new Map(); // hour -> Divine value traded across all items
for (const [t, markets] of digests) {
  const pair = (a, b) => markets.find(m => m.market_pair.includes(a) && m.market_pair.includes(b));
  const rate = (m, item, cur) => { const v = m?.volume_traded; return v && v[item] > 0 && v[cur] > 0 ? v[cur] / v[item] : null; };
  const exDiv = rate(pair(EX, DIV), EX, DIV), chDiv = rate(pair(CHAOS, DIV), CHAOS, DIV);
  const inDiv = { [DIV]: 1, [EX]: exDiv, [CHAOS]: chDiv };
  const acc = new Map();
  // Exalted and Chaos themselves, priced in Divine on their Divine markets.
  for (const [cur, name] of [[EX, 'Exalted Orb'], [CHAOS, 'Chaos Orb']]) {
    const m = pair(cur, DIV);
    if (inDiv[cur] && m) acc.set(name, { pv: inDiv[cur] * m.volume_traded[DIV], w: m.volume_traded[DIV] });
  }
  for (const m of markets) {
    const [a, b] = m.market_pair;
    const cur = inDiv[b] != null && !(a in inDiv) ? b : inDiv[a] != null && !(b in inDiv) ? a : null;
    if (!cur || !inDiv[cur]) continue;
    const item = cur === a ? b : a, p = rate(m, item, cur);
    if (!p) continue;
    const name = nameOf(item);
    if (!name) continue;
    const divTraded = m.volume_traded[cur] * inDiv[cur];
    const s = acc.get(name) || { pv: 0, w: 0 };
    s.pv += p * inDiv[cur] * divTraded; s.w += divTraded;
    acc.set(name, s);
  }
  let total = 0;
  for (const [name, s] of acc) {
    if (!(s.w > 0)) continue;
    if (!series.has(name)) series.set(name, new Map());
    series.get(name).set(t, [s.pv / s.w, s.w]);
    total += s.w;
  }
  if (total > 0) activity.set(t, total);   // hours before launch or with no digest would drag the averages down
}

// For each item: how far each hour's price sits from its 24-hour average, then the median of that by UTC hour.
const rows = [];
for (const [name, s] of series) {
  const dev = Array.from({ length: 24 }, () => []);
  let traded = 0;
  for (const [t, [p, w]] of s) {
    traded += w;
    const around = [];
    for (let u = t - 12 * H; u < t + 12 * H; u += H) if (s.has(u)) around.push(s.get(u)[0]);
    if (around.length < 12) continue; // need most of the day around it to know the average
    const avg = around.reduce((x, y) => x + y, 0) / around.length;
    dev[new Date(t).getUTCHours()].push(p / avg - 1);
  }
  const n = dev.map(d => d.length);
  if (Math.min(...n) < 4) continue; // every hour needs at least 4 days of data
  rows.push([name, dev.map(d => r3(median(d))), n, r3(traded / Math.max(1, s.size / 24))]);
}
const act = Array.from({ length: 24 }, () => []);
for (const [t, v] of activity) act[new Date(t).getUTCHours()].push(v);
const actAvg = act.map(a => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0));
const actSum = actAvg.reduce((x, y) => x + y, 0) || 1;
if (rows.length < 20) throw new Error(`Only ${rows.length} items with enough hourly data; keeping the old hours.json`);

rows.sort((a, b) => b[3] - a[3]);
await writeFile(OUT, `{"t":${JSON.stringify(new Date().toISOString())},"league":${JSON.stringify(LEAGUE)},"from":${JSON.stringify(new Date(hours[0]).toISOString())},"to":${JSON.stringify(new Date(end).toISOString())},"days":${r3([...activity.values()].filter(v => v > 0).length / 24)},"act":${JSON.stringify(actAvg.map(v => r3(v / actSum)))},"i":[\n${rows.map(r => JSON.stringify(r)).join(',\n')}\n]}\n`);
console.log(`Wrote ${rows.length} items (${series.size} seen) over ${DAYS} days`);
