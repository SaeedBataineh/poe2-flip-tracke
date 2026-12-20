# PoE2 currency flip tracker

A static page that ranks Path of Exile 2 currency exchange flips for the Conquerors of Wraeclast trade league, using poe.ninja prices. Every flip is shown as whole-number exchange ratios.

## How it updates

`.github/workflows/refresh-data.yml` runs every hour. It runs `scripts/fetch-data.mjs`, which pulls prices from poe.ninja and rewrites `data.json`, then commits the file if anything changed. GitHub Pages serves the new data on the next page load.

To refresh right away, open the Actions tab, pick "Refresh prices" and click "Run workflow".

## Setup

1. Push this folder to a public repository. GitHub Pages on a free account needs a public repo.
2. Go to Settings, then Pages, and set Source to "Deploy from a branch", branch `main`, folder `/ (root)`.
3. Go to Settings, then Actions, then General, and set Workflow permissions to "Read and write permissions".

## Change the league

Set a `LEAGUE` environment variable on the fetch step in the workflow, for example `LEAGUE: Standard`.

GitHub pauses scheduled workflows after 60 days with no activity in the repository. If that happens, re-enable the workflow from the Actions tab.
