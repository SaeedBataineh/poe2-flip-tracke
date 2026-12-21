// Shared by the page (ml.js) and the training scripts (scripts/ml/build-rows.mjs), so a flip is described
// to the model in exactly the same way when it learns and when it scores live flips.
// Classic script: in the browser it sets window.poe2MLFeatures; Node imports it for the same global.
(function (root) {
  const CUR = { divine: 0, exalted: 1, chaos: 2 };
  const FEATURES = ['edge', 'raw', 'loss', 'streak', 'prev_edge', 'lv_buy', 'lv_sell', 'lval', 'chg_buy', 'chg_sell', 'buy_cur', 'sell_cur', 'unit', 'legs'];
  const lg = x => (x > 0 ? Math.log10(x) : -3);

  // f: a flip as the page builds it ({b, s, edge, raw}; b and s are pairs with id, rate, vol and buy/sell lots).
  // it: the item ({name, cat, pairs}). past: earlier updates, newest first, each {M, by:{name:{pairId:rate}}}.
  // ctx: {routeEdge(cat, rates, M, buyId, sellId), unit (traded one copy at a time), M}.
  function flipFeatures(f, it, past, ctx) {
    let streak = 1;
    for (const sn of past) {
      const e = ctx.routeEdge(it.cat, sn.by[it.name], sn.M, f.b.id, f.s.id);
      if (e == null || e <= 0) break;
      streak++;
    }
    const p0 = past[0]?.by[it.name];
    const prev = past[0] ? ctx.routeEdge(it.cat, p0, past[0].M, f.b.id, f.s.id) : null;
    const chg = id => (p0?.[id] > 0 && f[id === f.b.id ? 'b' : 's'].rate > 0 ? Math.log(f[id === f.b.id ? 'b' : 's'].rate / p0[id]) : 0);
    const M = ctx.M || {};
    return {
      edge: f.edge, raw: f.raw ?? 0,
      loss: (f.b.buy?.loss || 0) + (f.s.sell?.loss || 0),
      streak: Math.min(streak, 4),
      prev_edge: prev == null ? -1 : Math.max(-0.99, prev),
      lv_buy: lg(f.b.vol), lv_sell: lg(f.s.vol),
      lval: M[f.b.id] ? lg(f.b.rate / M[f.b.id]) : -3,
      chg_buy: chg(f.b.id), chg_sell: chg(f.s.id),
      buy_cur: CUR[f.b.id], sell_cur: CUR[f.s.id],
      unit: ctx.unit ? 1 : 0,
      legs: it.pairs.filter(p => p.rate > 0 && p.vol >= 3).length
    };
  }

  // Gradient boosted trees exported by scripts/ml/train.py: chance the flip still pays next update.
  function predict(model, x) {
    let s = model.init;
    const v = model.features.map(k => Math.fround(x[k])); // sklearn compares in float32
    for (const [feat, thr, left, right, val] of model.trees) {
      let n = 0;
      while (left[n] !== -1) n = v[feat[n]] <= thr[n] ? left[n] : right[n];
      s += model.lr * val[n];
    }
    return 1 / (1 + Math.exp(-s));
  }

  root.poe2MLFeatures = { FEATURES, flipFeatures, predict };
})(typeof window !== 'undefined' ? window : globalThis);
