// Watches poe.ninja for new PoE2 prices and publishes them as soon as they appear.
// Every CHECK_EVERY seconds it asks for one small overview (Currency). When those prices differ
// from the ones data.json was built from, it runs fetch-data.mjs and pushes the new data.json.
// Runs for RUN_FOR minutes, then exits; the workflow starts a new watcher every half hour.
import { readFile } from 'node:fs/promises';
import { execSync } from 'node:child_process';
import { createHash } from 'node:crypto';

const LEAGUE = process.env.LEAGUE || 'Conquerors of Wraeclast';
const CHECK_EVERY = Number(process.env.CHECK_EVERY || 90) * 1e3;
const RUN_FOR = Number(process.env.RUN_FOR || 50) * 60e3;
const URL_ = `https://poe.ninja/poe2/api/economy/exchange/current/overview?league=${encodeURIComponent(LEAGUE)}&type=Currency`;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const sh = cmd => execSync(cmd, { stdio: 'inherit' });

async function sourceHash() {
  const res = await fetch(URL_, { headers: { 'User-Agent': 'poe2-flip-tracker (GitHub Action)', Accept: 'application/json' } });
  if (!res.ok) throw new Error(`poe.ninja answered ${res.status}`);
  const ov = await res.json();
  const sig = JSON.stringify([ov.core?.rates, ov.lines.map(l => [l.id, l.primaryValue, l.volumePrimaryValue])]);
  return createHash('sha1').update(sig).digest('hex').slice(0, 12);
}
async function publishedHash() {
  try { return JSON.parse(await readFile(new URL('../data.json', import.meta.url), 'utf8')).h || null; } catch { return null; }
}

sh('git config user.name "github-actions[bot]"');
sh('git config user.email "41898+github-actions[bot]@users.noreply.github.com"');
const stop = Date.now() + RUN_FOR;
while (Date.now() < stop) {
  try {
    const h = await sourceHash(), had = await publishedHash();
    const when = new Date().toISOString().slice(11, 19);
    if (h === had) console.log(`${when} no change (${h})`);
    else {
      console.log(`${when} new prices on poe.ninja (${had} -> ${h}), publishing`);
      execSync('node scripts/fetch-data.mjs', { stdio: 'inherit', env: { ...process.env, SRC_HASH: h } });
      sh('git add data.json');
      sh('git commit -q -m "Refresh prices"');
      sh('git pull -q --rebase origin main && git push -q origin HEAD:main');
    }
  } catch (e) { console.log(`check failed: ${e.message}`); }
  await sleep(CHECK_EVERY);
}
