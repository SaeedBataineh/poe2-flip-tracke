// Watches poe.ninja for new PoE2 prices and publishes them as soon as they appear.
// Every CHECK_EVERY seconds it asks for one small overview (Currency). When those prices differ
// from the ones data.json was built from, it runs fetch-data.mjs and pushes the new data.json.
// Runs for RUN_FOR minutes, then exits; the workflow then starts the next watcher itself.
import { readFile } from 'node:fs/promises';
import { execSync } from 'node:child_process';
import { createHash } from 'node:crypto';

const LEAGUE = process.env.LEAGUE || 'Conquerors of Wraeclast';
const CHECK_EVERY = Number(process.env.CHECK_EVERY || 90) * 1e3;
const RUN_FOR = Number(process.env.RUN_FOR || 110) * 60e3;
const URL_ = `https://poe.ninja/poe2/api/economy/exchange/current/overview?league=${encodeURIComponent(LEAGUE)}&type=Currency`;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const sh = cmd => execSync(cmd, { stdio: 'inherit' });

async function sourceHash() {
  const res = await fetch(URL_, { headers: { 'User-Agent': 'poe2-flip-tracker (GitHub Action)', Accept: 'application/json' }, signal: AbortSignal.timeout(30e3) });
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
let forced = false;
let failedHash = null, failedAt = 0;
while (Date.now() < stop) {
  try {
    const h = await sourceHash(), had = await publishedHash();
    const when = new Date().toISOString().slice(11, 19);
    const force = process.env.FORCE === 'true' && !forced; // a manual run can ask to rebuild once even if prices haven't changed
    if (h === had && !force) console.log(`${when} no change (${h})`);
    else if (h === failedHash && Date.now() - failedAt < 15 * 60e3) console.log(`${when} publishing ${h} failed recently, waiting before retrying`);
    else if (stop - Date.now() < 12 * 60e3) { console.log(`${when} new prices, leaving them to the next watcher`); break; }
    else {
      console.log(`${when} new prices on poe.ninja (${had} -> ${h}), publishing`);
      try { execSync('node scripts/fetch-data.mjs', { stdio: 'inherit', timeout: 10 * 60e3, env: { ...process.env, SRC_HASH: h } }); }
      catch (e) { failedHash = h; failedAt = Date.now(); throw e; }   // don't refetch everything every 90 s while poe.ninja struggles
      for (const f of ['data.json', 'snapshots.json', 'streaks.json']) try { execSync(`git add ${f}`); } catch {}
      sh('git commit -q -m "Refresh prices"');
      let pushed = false;
      for (let i = 0; i < 4 && !pushed; i++) {
        try { sh('git pull -q --rebase origin main && git push -q origin HEAD:main'); pushed = true; }
        catch { await sleep(15e3); }
      }
      // If it still won't push, drop the local commit so the next check tries again from scratch.
      if (!pushed) { sh('git rebase --abort || true'); sh('git fetch -q origin main && git reset -q --hard origin/main'); }
    }
  } catch (e) { console.log(`check failed: ${e.message}`); }
  if (Date.now() + CHECK_EVERY >= stop) break;
  await sleep(CHECK_EVERY);
}
