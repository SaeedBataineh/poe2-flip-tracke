// Watches for new PoE2 prices and publishes them as soon as they appear, from two places:
// 1. GGG publishes each hour's trades seconds after the hour ends. A minute past every hour this reprices all items
//    from them (fetch-data.mjs --quick), which takes seconds.
// 2. Every CHECK_EVERY seconds it asks poe.ninja for one small overview (Currency). When that differs from the one
//    data.json was built from, it runs the full fetch-data.mjs, which also picks up new items and 7-day changes.
// Runs for RUN_FOR minutes, then exits; the workflow then starts the next watcher itself.
import { readFile } from 'node:fs/promises';
import { execSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lastFinishedHour } from './ggg.mjs';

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
async function published() {
  try { return JSON.parse(await readFile(new URL('../data.json', import.meta.url), 'utf8')); } catch { return {}; }
}
async function publish() {
  for (const f of ['data.json', 'snapshots.json', 'streaks.json']) try { execSync(`git add ${f}`); } catch {}
  try { execSync('git diff --cached --quiet'); return; } catch {}   // nothing new to publish
  sh('git commit -q -m "Refresh prices"');
  let pushed = false;
  for (let i = 0; i < 4 && !pushed; i++) {
    try { sh('git pull -q --rebase origin main && git push -q origin HEAD:main'); pushed = true; }
    catch { await sleep(15e3); }
  }
  // If it still won't push, drop the local commit so the next check tries again from scratch.
  if (!pushed) { sh('git rebase --abort || true'); sh('git fetch -q origin main && git reset -q --hard origin/main'); }
}
// Waits until a minute past the hour, so GGG is never asked for an hour that isn't out yet.
async function newHour() {
  if (Date.now() % 3600e3 < 60e3 || (await published()).s?.[0] >= lastFinishedHour()) return;
  console.log(`${new Date().toISOString().slice(11, 19)} pricing from GGG's last hour`);
  execSync('node scripts/fetch-data.mjs --quick', { stdio: 'inherit', timeout: 4 * 60e3 });
  await publish();
}

sh('git config user.name "github-actions[bot]"');
sh('git config user.email "41898+github-actions[bot]@users.noreply.github.com"');
const stop = Date.now() + RUN_FOR;
let forced = false;
let failedHash = null, failedAt = 0;
while (Date.now() < stop) {
  try { await newHour(); } catch (e) { console.log(`GGG check failed: ${e.message}`); }
  try {
    const h = await sourceHash(), had = (await published()).h || null;
    const when = new Date().toISOString().slice(11, 19);
    const force = process.env.FORCE === 'true' && !forced; // a manual run can ask to rebuild once even if prices haven't changed
    if (h === had && !force) console.log(`${when} no change (${h})`);
    else if (h === failedHash && Date.now() - failedAt < 15 * 60e3) console.log(`${when} publishing ${h} failed recently, waiting before retrying`);
    else if (stop - Date.now() < 12 * 60e3) { console.log(`${when} new prices, leaving them to the next watcher`); break; }
    else {
      console.log(`${when} new prices on poe.ninja (${had} -> ${h}), publishing`);
      try { execSync('node scripts/fetch-data.mjs', { stdio: 'inherit', timeout: 10 * 60e3, env: { ...process.env, SRC_HASH: h } }); }
      catch (e) { failedHash = h; failedAt = Date.now(); throw e; }   // don't refetch everything every 90 s while poe.ninja struggles
      await publish();
    }
  } catch (e) { console.log(`check failed: ${e.message}`); }
  if (Date.now() + CHECK_EVERY >= stop) break;
  await sleep(CHECK_EVERY);
}
