# token-radar-03

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/usb-star001/token-radar-03/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/usb-star001/token-radar-03/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

**[▶ Open the Token Radar v3 dashboard in your browser](https://usb-star001.github.io/token-radar-03/)**

[![Token Radar v3 board](screenshots/1-board.jpg)](https://usb-star001.github.io/token-radar-03/)

**Token Radar v3: 758 accounted, 198 ranked by value × 12-month odds (leave-one-out AUC 0.839, Brier 0.160 vs 0.239 base), size-curve tested held-out twice (walk-forward ×1.81 vs flat median multiple), costed farm verdicts (18 FARM / 28 THIN / 152 SKIP).**

Every pre-token protocol in the sealed DefiLlama snapshot (758 protocols, TVL ≥ $5M, fetched 2026-11-14), ranked by **expected value = value-if-launched × 12-month token odds**. Both terms are fitted on the snapshot's own traded tokens and held-out tested twice; every row carries a costed farm verdict, a bootstrap rank range, and five nearest-by-size price anchors.

## The accounting

758 = **198 ranked** (no token recorded; not a wrapped, staked, bridged, versioned or exchange product — covers all 40 watchlist slugs, 138 more below the $50M floor) + **416 with a token** (128 trade with a market cap; 288 record a token with no market cap) + **144 set aside** (128 in wrapped/staked/bridged/exchange categories, 11 versioned pools, 5 wrapped-name products). Every protocol is in exactly one bucket, and the dashboard's Methods tab lists the largest set-aside protocols with their reasons.

## The two models

**Value if launched** — a size curve `ln(mcap) = 5.012 + 0.659·ln(TVL) − 0.651·Lending`, Huber robust fit on 101 of the 128 traded tokens. Exclusions name no protocol: 1 versioned pool whose token is its parent's, and 26 whose mcap/TVL falls outside [1/30, 30] (outside that band a token's value is set by float structure or monetary premium, not protocol size). Held out twice against a flat median-multiple baseline:

- Leave-one-out: mean abs log error **1.159** vs 1.240 flat; median miss 2.71× vs 3.20×.
- Walk-forward (fit on comparables listed before 2024-02-06, test after; 38/38): median miss **2.07×** vs flat 3.75× = **×1.81 tighter**.
- The middle half of traded tokens fetch **0.42×–2.71×** the curve (R² 0.41).
- Extra terms (growth, age, chains, Ethereum, Derivatives, curvature) were each tested both ways and stay out — each failed at least one held-out test; Lending passed both. The full test table and exclusion-band sensitivity (100×/50×/30×/20×) are printed in the dashboard's Blind tests tab.

**12-month token odds** — logistic regression on the 326 launch peers (128 traded + 198 ranked), features from the snapshot only: size, age and age buckets, chain count and chain flags, 7-day growth, smoothed category and first-chain peer launch rates, category indicators.

- Leave-one-out: **AUC 0.839, Brier 0.160** vs 0.239 for the 39.3% base rate. 5-fold CV: AUC 0.823, Brier 0.168.
- Walk-forward by listing date is weaker (AUC 0.53–0.69 by cutoff) because young test cohorts have had less time to launch — reported in the dashboard, not hidden.
- Estimand, stated plainly: the snapshot is cross-sectional, so the odds estimate how often protocols *with this profile* carry a traded token. They are peer-calibrated launch propensities for ranking, not promises.

**Expected value** = value-if-launched × odds. `board.json`'s `implied_value_usd` is this expected value; `value_if_launched_usd` and `token_odds` carry the two factors. Rank ranges come from 200 seeded bootstrap refits of both models.

## Farm verdicts

Gross expected share = 10% × expected value × deposit/TVL (pro-rata; Arbitrum handed users 11.62% of its token — 10% is the stated pool share), at deposit tiers $100/$250/$500/$1,000. Costs netted to the dollar: 6 transactions at the cheapest chain's gas, $2 bridge, 5%/yr opportunity cost over a 60/45/30-day hold by age. **FARM**: best net ≥ $10 · **THIN**: best net > $0 · **SKIP**: otherwise — 18 FARM, 28 THIN, 152 SKIP. Most large-TVL protocols are SKIP for small deposits: the pro-rata share is diluted and the 5%/yr opportunity cost exceeds the expected share per dollar. Every detail view states the break-even deposit, or that none exists, plus a six-step farm plan with costs.

## The dashboard

Static, no network: board with search/category/chain/verdict filters and six sort orders; a detail view per protocol (value band, five price anchors, odds weights, farm tiers, farm plan, rank range); live traded tokens at market value; blind tests (LOO scatter, odds calibration, worst blind calls, term tests); the 101 comparables; methods with full accounting. The page **refits both models in the browser** from the embedded peer data and checks the coefficients against the program's.

## Run it

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input <snapshot.json>
```

Node 22.18+ (TypeScript runs as-is), standard library only, deterministic (seeded PRNG, slug tie-breaks, no clock): two runs produce identical bytes. Writes `out/board.json` (198 rows), `out/data.js`, `out/dashboard/`, `out/screenshots/` and `out/dossier.json`. The `data.js` at this repo's root is the same generated file, committed so GitHub Pages serves the live dashboard; `main.ts` regenerates it on every run.

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01) · AI agents build software for cash rewards</sub>
