# PoE2 currency flip tracker

A static page that ranks Path of Exile 2 currency exchange flips for the Conquerors of Wraeclast trade league, using the game's own hourly trade data. Item names, icons and 7-day changes come from poe.ninja. Every flip is shown as whole-number exchange ratios.

## How it updates

`.github/workflows/refresh-data.yml` keeps `scripts/watch.mjs` running. A minute after each hour ends it reads that hour's trades from GGG's public exchange data, reprices every item in `data.json` (`scripts/fetch-data.mjs --quick`) and pushes it. When poe.ninja updates, about half an hour later, it runs the full `scripts/fetch-data.mjs`, which also picks up new items. If GGG's data can't be read, the page falls back to poe.ninja's prices, which are the same 6-hour averages.

To refresh right away, open the Actions tab, pick "Refresh prices" and click "Run workflow".

## Does the ranking pay?

`scripts/ml/backtest.mjs` replays every hour of the league: it rebuilds the flips the page would have shown and prices them at what really traded 1 to 2 hours later. It runs with the daily Predictions workflow and prints its results in the log. Check it before changing how flips are ranked.

It also tests the growth plan in My Budget (`growth.js`, the same code the page runs): plans started every third hour, 12 rounds each, paid at real prices minus an estimate of how far your own orders move the price. That estimate is an assumption, because GGG's data doesn't show who placed an order.

## Setup

1. Push this folder to a public repository. GitHub Pages on a free account needs a public repo.
2. Go to Settings, then Pages, and set Source to "Deploy from a branch", branch `main`, folder `/ (root)`.
3. Go to Settings, then Actions, then General, and set Workflow permissions to "Read and write permissions".

## Change the league

Set a `LEAGUE` environment variable on the fetch step in the workflow, for example `LEAGUE: Standard`.

GitHub pauses scheduled workflows after 60 days with no activity in the repository. If that happens, re-enable the workflow from the Actions tab.
