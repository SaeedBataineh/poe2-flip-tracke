"""Trains the tracker's models and writes ml.json for the page.

1. Flip survival: gradient boosted trees on ml-cache/flips.csv (built by build-rows.mjs from GGG's hourly
   history) predict whether a flip still pays on the trades of 2 hours later. Tested on the most recent quarter of
   hours after training on the rest; the page only uses the model if it beats the simple
   "how many updates did it hold" rule on those held-out hours, and falls back to that rule otherwise.
2. Price forecasts: gradient boosted trees on poe.ninja's daily history (ml-cache/daily.json.gz, four past
   leagues plus this one so far) predict each item's Divine price change 3 and 7 days ahead, with a
   10%-90% range. Tested on the latest past league after training on the older ones, against
   "no change" and "do what past leagues did".
3. Alerts: per-item baselines (usual move between updates, usual daily volume) that the page compares
   with each new poe.ninja update.

Run: python scripts/ml/train.py   (needs numpy, scikit-learn)
"""
import gzip, json, math, os, sys, time
from datetime import datetime, timezone
import numpy as np
from sklearn.ensemble import GradientBoostingClassifier, HistGradientBoostingRegressor
from sklearn.metrics import roc_auc_score, brier_score_loss

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..')
CACHE = os.path.join(ROOT, 'ml-cache')
OUT = os.path.join(ROOT, 'ml.json')
RNG = 7
r4 = lambda x: None if x is None or not math.isfinite(x) else float(f'{x:.4g}')


def log(*a):
    print(*a, flush=True)


# ---------------------------------------------------------------- 1. flip survival
def export_trees(clf, features, X0):
    trees = []
    for est in clf.estimators_[:, 0]:
        t = est.tree_
        trees.append([t.feature.tolist(), [float(v) if v != -2 else 0 for v in t.threshold.tolist()],
                      t.children_left.tolist(), t.children_right.tolist(),
                      [float(f'{v:.6g}') for v in t.value[:, 0, 0].tolist()]])
    lr = clf.learning_rate
    # init = raw score minus the trees' part, read off one row so it matches sklearn exactly
    raw0 = clf.decision_function(X0[:1])[0]
    part = sum(e.predict(X0[:1])[0] for e in clf.estimators_[:, 0]) * lr
    return {'features': features, 'lr': lr, 'init': float(raw0 - part), 'trees': trees}


def heuristic_table(df_streak, df_edge, y):
    """Share of flips that still paid 2 hours later, by streak (1-4) and profit band."""
    bands = [0, 0.02, 0.05, 0.1, 0.2, 1e9]
    tab = []
    for s in range(1, 5):
        row = []
        for lo, hi in zip(bands[:-1], bands[1:]):
            m = (df_streak == s) & (df_edge > lo) & (df_edge <= hi)
            n = int(m.sum())
            row.append([r4(float(y[m].mean())) if n >= 30 else None, n])
        tab.append(row)
    return {'bands': bands[:-1], 'rates': tab, 'overall': r4(float(y.mean()))}


def heuristic_predict(table, streak, edge):
    bands = table['bands']
    out = np.empty(len(streak))
    for i, (s, e) in enumerate(zip(streak, edge)):
        b = max(k for k, lo in enumerate(bands) if e > lo or k == 0)
        p = table['rates'][int(min(max(s, 1), 4)) - 1][b][0]
        out[i] = p if p is not None else table['overall']
    return out


def survival():
    path = os.path.join(CACHE, 'flips.csv')
    if not os.path.exists(path):
        log('No flips.csv; skipping the survival model')
        return None
    import csv
    with open(path) as f:
        rd = csv.reader(f)
        head = next(rd)
        rows = list(rd)
    feats = head[2:-2]
    ts = np.array([int(r[0]) for r in rows])
    X = np.array([[float(v) for v in r[2:-2]] for r in rows])
    y = np.array([int(r[-1]) for r in rows])
    hours = np.unique(ts)
    log(f'Survival: {len(y)} flips over {len(hours)} hours, {y.mean():.1%} still paid 2 hours later')
    calib = {}
    try:
        calib = json.load(open(os.path.join(CACHE, 'calibration.json')))
    except Exception:
        pass
    res = {'rows': int(len(y)), 'hours': int(len(hours)), 'from': int(ts.min()) if len(ts) else None,
           'to': int(ts.max()) if len(ts) else None, 'calibration': calib, 'use': 'heuristic'}
    si, ei = feats.index('streak'), feats.index('edge')
    if len(hours) < 24 or len(y) < 500:
        res['heuristic'] = heuristic_table(X[:, si], X[:, ei], y) if len(y) else None
        res['why'] = 'not enough history yet'
        return res
    cut = hours[int(len(hours) * 0.75)]
    tr, te = ts < cut - 2 * 3600, ts >= cut  # answers come 2 hours later, so leave a gap
    params = dict(n_estimators=200, max_depth=3, learning_rate=0.05, subsample=0.8, min_samples_leaf=40, random_state=RNG)
    clf = GradientBoostingClassifier(**params).fit(X[tr], y[tr])
    p = clf.predict_proba(X[te])[:, 1]
    heur = heuristic_table(X[tr][:, si], X[tr][:, ei], y[tr])
    ph = heuristic_predict(heur, X[te][:, si], X[te][:, ei])
    base = np.full(te.sum(), y[tr].mean())
    def scores(q):
        return {'auc': r4(roc_auc_score(y[te], q)) if len(set(y[te])) > 1 else None,
                'brier': r4(brier_score_loss(y[te], q)),
                'acc': r4(float(((q >= 0.5) == y[te]).mean()))}
    ev = {'test_rows': int(te.sum()), 'test_from': int(cut), 'base_rate': r4(float(y[te].mean())),
          'model': scores(p), 'heuristic': scores(ph), 'constant': scores(base)}
    # How reliable the stated chances are: actual share that held, by predicted band
    bins = [0, .5, .8, .9, .95, 1.01]
    ev['reliability'] = [[lo, r4(float(y[te][(p >= lo) & (p < hi)].mean())) if ((p >= lo) & (p < hi)).sum() >= 20 else None,
                          int(((p >= lo) & (p < hi)).sum())] for lo, hi in zip(bins[:-1], bins[1:])]
    imp = sorted(zip(feats, clf.feature_importances_), key=lambda t: -t[1])
    ev['importance'] = [[k, r4(float(v))] for k, v in imp]
    res['eval'] = ev
    log('Survival test:', json.dumps({k: ev[k] for k in ('base_rate', 'model', 'heuristic', 'constant')}))
    res['heuristic'] = heuristic_table(X[:, si], X[:, ei], y)
    m, h = ev['model'], ev['heuristic']
    if m['auc'] and m['auc'] >= 0.55 and (h['auc'] is None or m['auc'] >= h['auc'] + 0.01) and m['brier'] <= h['brier']:
        full = GradientBoostingClassifier(**params).fit(X, y)
        res['model'] = export_trees(full, feats, X)
        res['use'] = 'model'
    else:
        res['why'] = 'the model did not beat the simple held-for-N-updates rule on held-out hours'
    return res


# ---------------------------------------------------------------- 2. price forecasts
HORIZONS = (3, 7)
# Forecasts start from yesterday's (last complete) day, so a target h days from today is h + 1 days after it.
SHIFT = 1
FC_FEATS = ['day', 'lp', 'r1', 'r3', 'r7', 'lv', 'vchg', 'vola', 'prior', 'prior_n', 'lvl', 'cat', 'dow']


def series_feats(s, d, start_ms, cat_code):
    """Features for day index d (0-based) of one league's series s = [[price, vol] | None]."""
    P = lambda k: s[k][0] if 0 <= k < len(s) and s[k] and s[k][0] and s[k][0] > 0 else None
    V = lambda k: s[k][1] if 0 <= k < len(s) and s[k] and s[k][1] is not None else None
    p = P(d)
    if p is None:
        return None
    def ret(k):
        q = P(d - k)
        return math.log(p / q) if q else 0.0
    rets = [math.log(P(k) / P(k - 1)) for k in range(max(1, d - 6), d + 1) if P(k) and P(k - 1)]
    vs = [V(k) for k in range(d - 2, d + 1) if V(k) is not None]
    vs0 = [V(k) for k in range(d - 5, d - 2) if V(k) is not None]
    lv = math.log10(np.mean(vs) + 1e-3) if vs else -3
    vchg = math.log((np.mean(vs) + 1e-3) / (np.mean(vs0) + 1e-3)) if vs and vs0 else 0.0
    dow = datetime.fromtimestamp(start_ms / 1000 + d * 86400, tz=timezone.utc).weekday()
    return {'day': d + 1, 'lp': math.log10(p), 'r1': ret(1), 'r3': ret(3), 'r7': ret(7), 'lv': lv, 'vchg': vchg,
            'vola': float(np.std(rets)) if len(rets) >= 3 else 0.0, 'cat': cat_code, 'dow': dow}


def smooth(s, d, trailing=False):
    """Median price of the day before, the day and the day after (or the two days before, when trailing:
    the base a forecast starts from must not peek at the next day)."""
    ks = (d - 2, d - 1, d) if trailing else (d - 1, d, d + 1)
    xs = [s[k][0] for k in ks if 0 <= k < len(s) and s[k] and s[k][0] and s[k][0] > 0]
    return float(np.median(xs)) if xs else None


def prior_move(item, li, d, h, leagues_idx, skip=None):
    """Median log change from league day d to d+h in the other past leagues (smoothed prices),
    how many leagues that is from, and how today's price compares with theirs on the same day (log ratio)."""
    ch, lv = [], []
    now = smooth(item['s'][li], d, trailing=True)
    for lj in leagues_idx:
        if lj == li or lj == skip:
            continue
        s = item['s'][lj]
        if not s:
            continue
        a, b = smooth(s, d), smooth(s, d + h)
        if a and b:
            ch.append(math.log(b / a))
        if a and now:
            lv.append(math.log(now / a))
    return (float(np.median(ch)) if ch else 0.0, len(ch), float(np.median(lv)) if lv else 0.0)


def forecasts(data):
    path = os.path.join(CACHE, 'daily.json.gz')
    if not os.path.exists(path):
        log('No daily.json.gz; skipping forecasts')
        return None
    D = json.load(gzip.open(path))
    leagues = D['leagues']
    cur = next(k for k, l in enumerate(leagues) if l.get('current'))
    past = [k for k, l in enumerate(leagues) if not l.get('current')]
    # newest past league is the test league
    test_l = max(past, key=lambda k: leagues[k]['start'])
    cats = sorted({it['cat'] for it in D['i'].values()})
    starts = [int(datetime.fromisoformat(l['start']).replace(tzinfo=timezone.utc).timestamp() * 1000) for l in leagues]
    out = {}
    for h in HORIZONS:
        X, Y, G, prior_only, PT, VOL = [], [], [], [], [], []
        for name, it in D['i'].items():
            cc = cats.index(it['cat'])
            for li, s in enumerate(it['s']):
                if not s:
                    continue
                # priors for past leagues come from the other past leagues; for this league from all past ones
                hs = h + SHIFT
                for d in range(3, len(s) - hs - 1):
                    f = series_feats(s, d, starts[li], cc)
                    if f is None:
                        continue
                    a, b = smooth(s, d, trailing=True), smooth(s, d + hs)
                    if not a or not b:
                        continue
                    vol = s[d][1] or 0
                    if vol < 1:     # too thinly traded to learn from
                        continue
                    pm, pn, f['lvl'] = prior_move(it, li, d, hs, past)
                    f['prior'], f['prior_n'] = pm, pn
                    X.append([f[k] for k in FC_FEATS])
                    Y.append(max(-2.0, min(2.0, math.log(b / a))))
                    G.append(li)
                    VOL.append(vol)
                    prior_only.append(pm)
                    PT.append(prior_move(it, li, d, hs, past, skip=test_l))  # for the backtest: never look at the test league
        X, Y, G, prior_only = np.array(X), np.array(Y), np.array(G), np.array(prior_only)
        PT, VOL = np.array(PT), np.array(VOL)
        pi, pni, lvi = FC_FEATS.index('prior'), FC_FEATS.index('prior_n'), FC_FEATS.index('lvl')
        log(f'Forecast {h}d: {len(Y)} training rows ({", ".join(f"{leagues[k]["name"]}: {(G == k).sum()}" for k in range(len(leagues)))})')
        if len(Y) < 1000:
            out[h] = None
            continue
        cat_mask = [k == 'cat' for k in FC_FEATS]
        mk = lambda a: HistGradientBoostingRegressor(loss='quantile', quantile=a, max_iter=300, max_depth=4, learning_rate=0.05,
                                                     min_samples_leaf=100, l2_regularization=1.0, categorical_features=cat_mask,
                                                     random_state=RNG)
        ev = {}
        for tag, test_mask in (('last_league', G == test_l), ('this_league', G == cur)):
            train_mask = (G != test_l) & (G != cur) if tag == 'last_league' else (G != cur)
            if test_mask.sum() < 100 or train_mask.sum() < 500:
                continue
            Xe = X.copy()
            if tag == 'last_league':
                Xe[:, pi], Xe[:, pni], Xe[:, lvi] = PT[:, 0], PT[:, 1], PT[:, 2]
            m50 = mk(0.5).fit(Xe[train_mask], Y[train_mask])
            q10 = mk(0.1).fit(Xe[train_mask], Y[train_mask]).predict(Xe[test_mask])
            q90 = mk(0.9).fit(Xe[train_mask], Y[train_mask]).predict(Xe[test_mask])
            pr = m50.predict(Xe[test_mask])
            yt, pp = Y[test_mask], Xe[test_mask][:, pi]
            def summary(k):
                big = k & (np.abs(yt) > 0.05)
                dir_acc = lambda q: r4(float((np.sign(q[big]) == np.sign(yt[big])).mean())) if big.sum() else None
                return {'rows': int(k.sum()),
                        'mae': {'model': r4(float(np.abs(pr[k] - yt[k]).mean())), 'no_change': r4(float(np.abs(yt[k]).mean())),
                                'past_leagues': r4(float(np.abs(pp[k] - yt[k]).mean()))},
                        'direction': {'model': dir_acc(pr), 'past_leagues': dir_acc(pp)},
                        'coverage_10_90': r4(float(((yt[k] >= q10[k]) & (yt[k] <= q90[k])).mean()))}
            allk = np.ones(len(yt), bool)
            ev[tag] = {'league': leagues[test_l if tag == 'last_league' else cur]['name'], **summary(allk),
                       'liquid': summary(VOL[test_mask] >= 20)}  # items trading at least 20 div/day, as the page shows by default
        log(f'Forecast {h}d test:', json.dumps(ev))
        fit = lambda a: mk(a).fit(X, Y)
        models = {a: fit(a) for a in (0.1, 0.5, 0.9)}
        out[h] = {'eval': ev, 'models': models}

    # Predict for every item that trades now, from the last complete day of this league
    now_vals = {r[0]: r for r in data['i']}
    lc = leagues[cur]
    items = []
    for name, it in D['i'].items():
        s = it['s'][cur]
        r = now_vals.get(name)
        if not s or not r or not r[2]:
            continue
        d_now = lc['days'] - 2  # yesterday: the last complete day (today is lc['days'] - 1)
        if not series_feats(s, d_now, starts[cur], 0):
            continue
        f = series_feats(s, d_now, starts[cur], cats.index(it['cat']))
        base = smooth(s, d_now, trailing=True)
        if not base:
            continue
        row = [name, r4(base)]
        ok = False
        for h in HORIZONS:
            if not out.get(h):
                row.append(None)
                continue
            pm, pn, f['lvl'] = prior_move(it, cur, d_now, h + SHIFT, past)
            f['prior'], f['prior_n'] = pm, pn
            x = np.array([[f[k] for k in FC_FEATS]])
            q = sorted(float(out[h]['models'][a].predict(x)[0]) for a in (0.1, 0.5, 0.9))
            # predicted price levels (Divine) for the 10%, 50%, 90% quantiles, then the past leagues' move
            row.append([r4(base * math.exp(v)) for v in q] + [r4(math.expm1(pm)) if pn else None, pn])
            ok = True
        if ok:
            items.append(row)
    return {'horizons': list(HORIZONS), 'league_day': lc['days'],
            'leagues': [l['name'] for l in leagues if not l.get('current')],
            'eval': {h: out[h]['eval'] for h in HORIZONS if out.get(h)},
            'i': items}, D


# ---------------------------------------------------------------- 3. alert baselines
def alerts(D):
    try:
        hs = json.load(open(os.path.join(CACHE, 'hourly-stats.json')))
    except Exception:
        hs = []
    daily = {}
    if D:
        cur = next(k for k, l in enumerate(D['leagues']) if l.get('current'))
        for name, it in D['i'].items():
            s = it['s'][cur]
            if not s:
                continue
            vs = [x[1] for x in s[-8:-1] if x and x[1] is not None]
            if len(vs) >= 4:
                daily[name] = r4(float(np.median(vs)))
    return {'move': {n: m for n, m, v, k in hs}, 'vol': daily}


def main():
    t0 = time.time()
    data = json.load(open(os.path.join(ROOT, 'data.json')))
    res = {'t': datetime.now(timezone.utc).isoformat(timespec='seconds').replace('+00:00', 'Z'), 'league': data.get('league')}
    res['survival'] = survival()
    fc = forecasts(data)
    D = None
    if fc:
        res['forecast'], D = fc
    res['alerts'] = alerts(D)
    if not res['survival'] and not res.get('forecast'):
        sys.exit('Nothing trained; keeping the old ml.json')
    with open(OUT, 'w') as f:
        json.dump(res, f, separators=(',', ':'), allow_nan=False)
    log(f'Wrote ml.json ({os.path.getsize(OUT) // 1024} KB) in {time.time() - t0:.0f}s')


if __name__ == '__main__':
    main()
