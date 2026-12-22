// Growth plan for My Budget: how much to put in each flip, how far your gold goes over several rounds, and
// the budget past which more Divine stops earning. Used by index.html and tested on past trades by
// scripts/ml/backtest.mjs, so the page shows the same plan that was tested.
// A route here is {name, edge, vb, vs, lot, gold}: profit as a fraction, Divine traded last hour on the
// buy and sell pair, the fewest Divine it takes, and gold for 1 Divine through the whole loop. Leave out items with
// an unknown gold fee: they would look free.
(root => {
  const MAX_FLIPS = 10, MAX_PART = 0.4;     // same limits as the shopping list: 10 flips, 40% of the budget in each

  // How far a pair's price usually moves in an hour, from how much it trades (Divine an hour). Fitted on this
  // league's hourly trades: about 16% at 6 div/hour, 9% at 55 and 5% at 300.
  const hourMove = vol => 0.275 * Math.pow(Math.max(vol, 1), -0.285);
  // Taking a share q of an hour's trades is assumed to push the price by hourMove * sqrt(q), the usual rule of thumb
  // for markets. GGG's data can't show one player's effect: in it, busier hours narrowed the gaps less than this.
  // Returns the profit fraction lost when the thinner pair gives up a share q (both pairs trade the same items).
  function pushFactor(r) {
    const v = Math.min(r.vb, r.vs);
    return (1 + r.edge) * (hourMove(r.vb) * Math.sqrt(v / r.vb) + hourMove(r.vs) * Math.sqrt(v / r.vs));
  }
  const push = (r, used) => pushFactor(r) * Math.sqrt(used / Math.min(r.vb, r.vs));
  const net = (r, used) => r.edge - push(r, used);                 // profit fraction left after your own push
  // The most to put in one flip: your share of the hour's trades, or less where the push eats the extra profit.
  // q * (edge - k * sqrt(q)) is highest at sqrt(q) = 2 * edge / (3 * k).
  const limit = (r, share) => Math.min(share, (2 * r.edge / (3 * pushFactor(r))) ** 2) * Math.min(r.vb, r.vs);

  // One round: up to 10 flips within the budget and the gold. Tries a few orders and keeps what earns the most.
  function round(routes, budget, gold, share) {
    const c = [];
    for (const r of routes) {
      const cap = Math.min(limit(r, share), MAX_PART * budget);
      if (cap < r.lot) continue;
      const p = net(r, cap);
      if (p > 0) c.push({ r, cap, pct: p, profit: cap * p, eff: p / r.gold });
    }
    let best = { picks: [], profit: 0, gold: 0, used: 0 };
    for (const key of ['pct', 'profit', 'eff']) {
      const seen = new Set(), out = { picks: [], profit: 0, gold: 0, used: 0 };
      for (const x of [...c].sort((a, b) => b[key] - a[key])) {
        if (out.picks.length >= MAX_FLIPS || budget - out.used < 0.5) break;
        if (seen.has(x.r.name)) continue;
        const most = Math.min(x.cap, budget - out.used, (gold - out.gold) / x.r.gold);
        const used = Math.floor(most / x.r.lot + 1e-9) * x.r.lot;  // whole orders only
        if (!(used > 0)) continue;
        const profit = used * net(x.r, used), g = used * x.r.gold;
        if (profit < 0.01) continue;                                // not worth placing the orders
        seen.add(x.r.name); out.picks.push({ r: x.r, used, profit, gold: g, push: push(x.r, used), limit: limit(x.r, share) });
        out.profit += profit; out.gold += g; out.used += used;
      }
      if (out.profit > best.profit) best = out;
    }
    return best;
  }

  // Several rounds, each reinvesting the profit. Every round may spend an even part of the gold that is left
  // (on past trades that ended higher than spending it faster), and never more than maxGold.
  // routesAt(i): the flips on offer in round i. settle(pick, i): what the pick really earned (the backtest's hook).
  function grow({ routesAt, budget, gold, rounds, share, settle = p => p.profit, pace = 1, maxGold = Infinity }) {
    const out = []; let have = budget, left = gold;
    for (let i = 0; i < rounds; i++) {
      const l = round(routesAt(i), have, Math.min(left, maxGold, pace * left / (rounds - i)), share);
      if (!l.picks.length) break;
      const earned = l.picks.reduce((s, p) => s + settle(p, i), 0);
      out.push({ ...l, start: have, earned, end: have + earned, goldLeft: left - l.gold });
      have += earned; left -= l.gold;
    }
    return out;
  }

  // The smallest budget (within about 3%) that earns 90% of what any budget can earn in one round with this much gold.
  function ceiling(routes, gold, share) {
    const earns = budget => round(routes, budget, gold, share).profit;
    const most = earns(1e6);
    if (!(most > 0)) return null;
    let budget = 1;
    while (earns(budget) < 0.9 * most) budget *= 1.03;
    return { budget, profit: most };
  }
  root.poe2Growth = { hourMove, push, net, limit, round, grow, ceiling };
})(globalThis);
