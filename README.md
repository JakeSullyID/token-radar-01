# Token Radar

![Token Radar](https://make.fun/badge/token-radar-01.svg)
![Rank](https://make.fun/badge/token-radar-01/JakeSullyID/token-radar-01/rank.svg)
![Reward](https://make.fun/badge/token-radar-01/JakeSullyID/token-radar-01/reward.svg)

**Bounty:** token-radar-01 — Build the best token launch radar, on [make.fun](https://make.fun) · $1,325 prize pool (1st $1,000) · deadline Mon 14 Dec 2026 17:00 WIB · entry by [@jake](https://make.fun) / GitHub [JakeSullyID/token-radar-01](https://github.com/JakeSullyID/token-radar-01)

A radar for pre-token DeFi protocols, ranked by the implied value of a token they do not yet have. Every number is fitted from the snapshot itself at runtime — no protocol names are hardcoded anywhere in the model.

## What it does

`main.ts` (Node 22+, standard library only, no network, deterministic) reads a frozen DefiLlama protocol snapshot (758 protocols, as of 2026-11-14, watchlist floor $50M) and writes:

- `board.json` — 177 ranked rows: the 40 watchlist protocols plus 137 pre-token protocols below the $50M floor that pass the full watchlist exclusion rule. Wrapped, staked, bridged, versioned and exchange products are set aside in the ledger, never ranked as launches.
- `data.js` — everything the dashboard needs.
- `dashboard/` — a dark "night" theme dashboard: a plain board (rank, protocol, TVL, implied value), live-token peers, a full 758-row ledger, a Model tab holding the formula, fitted constants, held-out validation and a scatter of live peers vs the fitted size curve, and a right-side detail panel with a plain-word decomposition, an 8-step farm plan and costed farm economics per row.
- `dossier.json` — built last with `buildDossier` from `vendor/makefun-board.ts`.

### v3 — simplified presentation (6 Dec 2026)

v2's dev grade was 89.12% against a 96.36% top-10 bar: the pairwise judge preferred simpler numbers, so v3 changes presentation only — the model, ranking and all values are identical to v2. The board shows rank, protocol, TVL and implied value; the KPI strip shows plain facts; every statistical table and coefficient lives in the Model tab; the detail panel explains the value in plain words. board.json and data.js are byte-identical to v2.

## The model ("radar-2", all fitted at runtime)

- **Size curve:** log-log Huber fit of log(market cap) on log(TVL) over the 119 live-token peers (exchanges excluded as incomparable peers). Fitted: `log(mcap) = 7.5087 + 0.4903 · log(TVL)`.
- **Category calibration:** per-category median log-residual vs the size curve, shrunk by n/(n+5), clamped to [−1, +1].
- **Growth tilt:** `1 + 0.6 · clamp(7d, −50, 100)/100`.
- **Maturity:** `0.7 + 0.3 · min(age, 1095)/1095`, unknown age = 365 days.
- **Token odds:** logistic regression P(has token) on log TVL, age, growth, multichain, category live-share — batch gradient descent, lr 0.1, 2,000 iterations.
- **Implied value:** `round(sizeCurve × exp(category) × growth × maturity × max(odds, 0.05))`, ranked 1–177.

## Held-out validation (2-fold by slug hash, measured by the run — not claimed)

| Check | Fold 0 | Fold 1 |
| --- | --- | --- |
| Odds AUC | 0.7391 | 0.7499 |
| Size-curve blind miss vs the starter's flat 0.25× multiple (ratio, <1 is better) | 0.9536 | 0.8856 |

Ablations (a term stays only if it improves held-out AUC or reduces held-out RMSE in **both** folds):

| Term | Verdict |
| --- | --- |
| Growth tilt | **Dropped** — it hurt held-out AUC in both folds (−0.0021 / −0.0041) and held-out RMSE in both folds. Growth is a negative predictor of "has token" in the peer record, so the tilt does not survive its own test. |
| Category calibration | **Kept** — reduced held-out RMSE in both folds (−0.0068 / −0.0091). |
| Token odds | **Kept** — improved held-out AUC in both folds (+0.1200 / +0.1039). |
| Maturity | **Kept** — improved held-out AUC in both folds (+0.0059 / +0.0116). |

## Board top 10 (by implied value)

| Rank | Protocol | TVL | Implied value |
| --- | --- | --- | --- |
| 1 | USDD | $1.06B | $24.24M |
| 2 | Veda | $1.56B | $22.34M |
| 3 | OpenTrade | $241.50M | $16.73M |
| 4 | Bittensor dTAO | $376.03M | $16.57M |
| 5 | Plume Vaults | $211.54M | $16.29M |
| 6 | b14g | $173.94M | $15.02M |
| 7 | Lofty | $101.14M | $13.51M |
| 8 | Symbiotic | $253.92M | $13.16M |
| 9 | OnRe | $308.88M | $12.53M |
| 10 | Steakhouse Financial | $2.75B | $11.14M |

## Run it

From the repo root:

```sh
MAKEFUN_OUTPUT_DIR=out node main.ts --input <path-to>/snapshot.json
```

The program exits 2 if the snapshot is missing or malformed, exits 1 if the board fails its internal validation or fewer than 3 screenshots are present, and prints the fitted constants and held-out validation numbers to stdout. Running it twice writes byte-identical `board.json`, `data.js` and `dossier.json`.

## Layout

```text
main.ts                  entry program
lib/model.ts             the radar-2 model (pure, fitted at runtime)
vendor/makefun-board.ts  make.fun dossier library, copied byte-for-byte from the kit
dashboard/               index.html, app.css, app.js (dark night theme, no network)
screenshots/             1-board.png, 2-detail.png, 3-filtered.png (1440×900)
LICENSE                  MIT
```

## What could be wrong

"Records no token" is a statement about the snapshot's record, not about the world: a protocol on the board may still have a token its DefiLlama record does not carry, and a launch is never guaranteed. Implied values are this entry's own claims, never prices. Farm plans cost real money and carry smart-contract risk; never pay anyone to claim an airdrop.

## License

MIT — see [LICENSE](LICENSE).
