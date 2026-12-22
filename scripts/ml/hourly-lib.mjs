// Turns GGG's hourly exchange digests (ml-cache/hourly.json.gz, see fetch-hourly.mjs) into the same
// per-item pair prices the page gets from poe.ninja, one set per hour, so models can be trained on weeks
// of history. poe.ninja builds its prices from these same digests.
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';

const C = 'Metadata/Items/Currency/';
export const CORE = { [C + 'CurrencyModValues']: 'divine', [C + 'CurrencyAddModToRare']: 'exalted', [C + 'CurrencyRerollRare']: 'chaos' };
const CORE_NAME = { divine: 'Divine Orb', exalted: 'Exalted Orb', chaos: 'Chaos Orb' };
const H = 3600;

// Game id -> item name: PoB's CurrencyNames table, RePoE's base items, then the item's icon file name.
export function nameMapper(current, repoe = {}) {
  const names = JSON.parse(readFileSync(new URL('../currency-names.json', import.meta.url), 'utf8'));
  const tracked = new Set(current.i.map(r => r[0]));
  const byIcon = new Map(current.i.filter(r => r[6]).map(r => [r[6].split('/').pop().replace(/\.\w+$/, '').toLowerCase(), r[0]]));
  return id => {
    if (CORE[id]) return CORE_NAME[CORE[id]];
    for (const n of [names[id], repoe[id]?.name]) if (n && tracked.has(n)) return n;
    return byIcon.get(id.split('/').pop().toLowerCase()) || null;
  };
}

// Returns {hours:[ts...], at: ts -> Map(name -> Map(cur -> {vi, vc}))}, cur in divine|exalted|chaos,
// vi = items traded, vc = currency traded in that hour.
export const loadHourly = (file, nameOf) => hourlyFrom(JSON.parse(gunzipSync(readFileSync(file)).toString()), nameOf);
export function hourlyFrom(cache, nameOf) {
  const ids = cache.ids, at = new Map();
  for (const [ts, markets] of Object.entries(cache.h)) {
    const m = new Map();
    const add = (item, cur, vi, vc) => {
      if (!(vi > 0) || !(vc > 0)) return;
      if (!m.has(item)) m.set(item, new Map());
      const g = m.get(item), o = g.get(cur) || { vi: 0, vc: 0 };
      o.vi += vi; o.vc += vc; g.set(cur, o);
    };
    for (const [a, b, va, vb] of markets) {
      const ia = ids[a], ib = ids[b];
      if (CORE[ib]) { const n = nameOf(ia); if (n && n !== CORE_NAME[CORE[ib]]) add(n, CORE[ib], va, vb); }
      if (CORE[ia]) { const n = nameOf(ib); if (n && n !== CORE_NAME[CORE[ia]]) add(n, CORE[ia], vb, va); }
    }
    at.set(+ts, m);
  }
  return { hours: [...at.keys()].sort((x, y) => x - y), at, league: cache.league };
}

// Divine value of one Exalted and one Chaos in a given hour (from the core markets).
function coreInDiv(m) {
  const r = (item, cur) => { const o = m?.get(item)?.get(cur); return o ? o.vc / o.vi : null; };
  const ex = r('Exalted Orb', 'divine') ?? (r('Divine Orb', 'exalted') ? 1 / r('Divine Orb', 'exalted') : null);
  const ch = r('Chaos Orb', 'divine') ?? (r('Divine Orb', 'chaos') ? 1 / r('Divine Orb', 'chaos') : null);
  return { divine: 1, exalted: ex, chaos: ch };
}

// What poe.ninja would have shown at the end of hour ts: for each item and pair, the rate over the last
// `win` hours (currency traded / items traded) and the Divine value traded per hour over those hours, times
// `volScale`. (Checked against real updates: poe.ninja shows a 6-hour average for both, one hour behind.)
export function snapshotAt(H_, ts, cats, { win = 1, volScale = 1 } = {}) {
  const acc = new Map();
  for (let k = 0; k < win; k++) {
    const t = ts - k * H, m = H_.at.get(t);
    if (!m) continue;
    const inDiv = coreInDiv(m);
    for (const [name, g] of m) for (const [cur, { vi, vc }] of g) {
      const key = name + '|' + cur;
      const o = acc.get(key) || { name, cur, vi: 0, vc: 0, vol: 0 };
      o.vi += vi; o.vc += vc;
      if (inDiv[cur]) o.vol += vc * inDiv[cur] / win;
      acc.set(key, o);
    }
  }
  const items = new Map();
  for (const o of acc.values()) {
    if (!(o.vi > 0) || !cats.has(o.name)) continue;
    if (!items.has(o.name)) items.set(o.name, { name: o.name, cat: cats.get(o.name), pairs: [] });
    items.get(o.name).pairs.push({ id: o.cur, rate: o.vc / o.vi, vol: o.vol * volScale });
  }
  const list = [...items.values()];
  // Div/Ex and Div/Chaos over the same window, like poe.ninja's core rates (data.json "r")
  const rate = (item, cur) => { const o = acc.get(item + '|' + cur); return o?.vi > 0 ? o.vc / o.vi : null; };
  const ex = rate('Divine Orb', 'exalted') ?? (rate('Exalted Orb', 'divine') ? 1 / rate('Exalted Orb', 'divine') : null);
  const ch = rate('Divine Orb', 'chaos') ?? (rate('Chaos Orb', 'divine') ? 1 / rate('Chaos Orb', 'divine') : null);
  return { ts, items: list, R: { divine: 1, exalted: ex, chaos: ch } };
}
