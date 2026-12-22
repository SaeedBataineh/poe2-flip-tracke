import { readFileSync } from 'node:fs';
const D = JSON.parse(readFileSync('data.json')); const real = Date.now; Date.now = () => Date.parse(D.t);
const { loadGGG, reprice, spreads } = await import('./ggg.mjs');
const g = await loadGGG(D.i, D.league), p = reprice(D.i, D.r, g), s = spreads(g);
console.log('hour', g.ts === D.s[0], 'rates', D.r, p.rates, 'spreads equal', JSON.stringify(s) === JSON.stringify(D.s), s[1].length);
const e = { rate: [], vol: [], value: [], ivol: [] }; let miss = 0, extra = 0; const bad = [];
D.i.forEach((o, i) => { const n = p.rows[i]; for (const q of o[5]) { const m = n[5].find(x => x[0] === q[0]); if (!m) { miss++; continue; } e.rate.push(Math.abs(m[1] / q[1] - 1)); if (q[2] >= 3) e.vol.push(Math.abs(m[2] / q[2] - 1)); if (Math.abs(m[1] / q[1] - 1) > .02) bad.push([o[0], q, m]); } extra += n[5].filter(x => !o[5].some(q => q[0] === x[0])).length; e.value.push(Math.abs(n[2] / o[2] - 1)); e.ivol.push(Math.abs(n[3] / o[3] - 1)); });
for (const [k, a] of Object.entries(e)) { a.sort((x, y) => x - y); console.log(k, 'median', a[a.length >> 1].toFixed(5), 'p95', a[Math.floor(a.length * .95)].toFixed(4), 'max', a.at(-1).toFixed(3), a.length); }
console.log('missing', miss, 'extra', extra, 'unpriced', p.rows.filter((r, i) => r === D.i[i]).map(r => r[0]), JSON.stringify(bad.slice(0, 8)));
