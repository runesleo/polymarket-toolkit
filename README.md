# Polymarket Toolkit

**For anyone who wants to research Polymarket on their own** — run the CLI yourself, or install skills for Claude / Cursor / OpenClaw and let AI run the tools. Read-only public APIs. No API keys. No signing.

> **Nothing to install?** [**probpocket.com/lookup**](https://probpocket.com/lookup/?utm_source=toolkit&utm_content=readme-top) answers the same first question in a browser: paste an address, see lifetime PnL, what the wallet actually makes its money on, and how its leaderboard days compare with its real settled total. Free, no signup. Same public APIs as this CLI.

[中文说明](./README.zh.md)

Machine-readable product facts: [ai-info.json](./ai-info.json) · [llms.txt](./llms.txt). Both are generated from `content/ai-identity.json`; `npm run check:ai-discovery` fails on tool, package-version, or output drift.

## Install as a plugin

- **Claude Code** (2.1.275 or later): `/plugin install polymarket-toolkit --marketplace runesleo/x-reader`
- **Codex**: `codex plugin marketplace add runesleo/x-reader`, then `codex plugin add polymarket-toolkit@runesleo`

The `runesleo` marketplace also lists Leo's other tools; see [runesleo/x-reader](https://github.com/runesleo/x-reader).

## Toolbox · pick a drawer

| I want to… | Start here |
|------------|------------|
| **Research an address** | `pm profile <addr>` · skills `polymarket-profile` / `polymarket-pnl` / `polymarket-brier` |
| **See whether they actually cash out** | `pm cashflow <addr>` — on-chain pUSD withdrawals, separated from trade settlement |
| **Check execution quality** | `pm markout <addr>` — markout vs market baseline (adverse selection) |
| **Classify a trader** | `pm mix <addr>` — passive market maker or aggressive taker |
| **Scan markets & prices** | `pm markets` · [`examples/01,09,11`](./examples/) · [`docs/cookbook.md`](./docs/cookbook.md) |
| **Wire my own data pipeline** | [`src/index.ts`](./src/index.ts) · cookbook · `examples/14` |
| **Validation checklists** | [`docs/templates/`](./docs/templates/) — handoff · backtest · paper · live-gate · runbook |
| **PnL cross-check (LB snapshot)** | `pm pnl-check` · [`docs/fee-inclusive-pnl.md`](./docs/fee-inclusive-pnl.md) |
| **Track leaderboard / redeem / activity** | `pm lb` · `pm redeem` · `pm activity` · [`examples/05–08,15–20`](./examples/) |
| **Give an AI agent tools** | [`skills/`](./skills/) — copy into Claude / OpenClaw / Cursor |

Full index: [**docs/toolbox.md**](./docs/toolbox.md)

### 30-second try

```bash
git clone https://github.com/runesleo/polymarket-toolkit.git && cd polymarket-toolkit
./bin/pm profile 0x63ce342161250d705dc0b16df89036c8e5f9ba9a
```

**What you get:** LB PnL snapshot + first-page positions. For audit-grade PnL, use the `polymarket-pnl` skill.

**V2 merge/split broken?** → [`docs/v2-ctf-ops-faq.md`](./docs/v2-ctf-ops-faq.md) + `./bin/pm v2-check 0x…`

## CLI (`pm`)

Node **22+** (uses `--experimental-strip-types`). From repo root:

```bash
./bin/pm help
./bin/pm profile 0x63ce342161250d705dc0b16df89036c8e5f9ba9a
./bin/pm profile Theo4 --json
./bin/pm brier 0x63ce342161250d705dc0b16df89036c8e5f9ba9a
./bin/pm redeem 0x63ce342161250d705dc0b16df89036c8e5f9ba9a 25
./bin/pm markets --limit 5 --active
./bin/pm activity 0x63ce342161250d705dc0b16df89036c8e5f9ba9a --type TRADE --max-pages 5
```

Prefer `./bin/pm` from repo root (no install step). Or: `npm run pm -- profile …` · optional `npm link` for global `pm`.

| Command | What it does |
|---------|--------------|
| `pm profile` | LB PnL + open positions sample + Brier hint |
| `pm activity` | Activity pagination (v2 cursor) + incomplete-scan warnings |
| `pm scan` | Top markets by 24h volume + spread |
| `pm book <market-slug\|token-id>` | Live CLOB depth, spread and simulated buy or sell slippage |
| `pm arb` | Rank NegRisk bundles and binary pairs by absolute deviation from $1 |
| `pm search <query...>` | Find event and market slugs by keyword |
| `pm movers` | Rank live markets by the first outcome’s absolute price change |
| `pm ending` | Find contested markets closing within a time window |
| `pm event [event-slug]` | Full YES probability ladder or multi-outcome event scan with bundle quotes |
| `pm rewards [slug]` | Active LP reward pools, minimum shares, spread limits and pool per $1,000 of liquidity |
| `pm updown` | Crypto updown event fields / resolution source |
| `pm v2-check` | V2 CTF split/merge checklist + activity sample |
| `pm lb` | Leaderboard snapshot + day-over-day diff |
| `pm pnl-check` | LB snapshot + hints — not audit-grade PnL |
| `pm limits` | Official API rate limit pacing |
| `pm brier` | Brier score from settled positions (sample) |
| `pm markout` | Execution quality — markout vs market baseline |
| `pm mix` | Execution style — maker/taker split, cross-checked against fees |
| `pm fees` | Lifetime taker fees from `/activity` · pre-fee → net PnL |
| `pm redeem` | Read-only redeem watchdog JSON |
| `pm markets` | Quick Gamma market list |

Audit-grade PnL (Python): `python3 skills/polymarket-pnl/compute_precise_pnl.py --address …`

### `pm search` — find events and markets by keyword

```bash
./bin/pm search bitcoin price
./bin/pm search "Fed rates" --status resolved --limit 5 --page 2 --sort volume --markets 4 --json
```

Search public Gamma data with up to 200 characters. The default is page 1 of active events in relevance order, 10 events per page. Set `--limit` from 1 to 50. Choose `--status active|resolved|all`. With `all`, the CLI omits `events_status` and slices Gamma’s unfiltered 20-event pages to fit your requested page size. Use `resolved` for targeted historical searches. With `--sort volume|liquidity|ending`, the CLI sorts only the returned page by highest volume, highest liquidity or earliest end date.

Each event shows the binary Yes price or its highest-priced outcomes. Set `--markets` from 1 to 50 (default 3). Closed markets appear in the preview only for closed events. With `--json`, pass `rows[].eventSlug` to `pm event <slug>` or any slug in `rows[].marketSlugs` to `pm book <market-slug>`. The slug list includes markets outside the preview.

To inspect a specific leader, use its `marketSlug` and zero-based `outcomeIndex` with `pm book <marketSlug> --outcome <outcomeIndex>`. For example, if the outcomes are `["No","Yes"]`, use `--outcome 1` for Yes. Omitting the flag selects No in this example. Each entry in `rows[].leaders` includes the actual `outcomeLabel` separately from the display `label`, which may describe a group.

### `pm movers` — live market movers and momentum scanner

```bash
./bin/pm movers
./bin/pm movers --window 1h --direction down --min-change-pct 2.5 --exclude-settled
./bin/pm movers --window 1w --min-liquidity 10000 --min-volume 5000 --limit 0 --json
```

By default, the scanner shows the 20 largest absolute moves of at least 5 percentage points over one day among sampled markets with at least $5,000 in liquidity and $1,000 in 24h volume. Choose `--window 1h|1d|1w|1m` (hour, day, week or month) and `--direction all|up|down`. Direction follows the first listed outcome, even when it is No. A move from 30% to 35% is +5pp.

Use `--exclude-settled` to omit first outcome prices at or below 1% or at or above 99%. This price filter does not verify settlement. The scanner requests one Gamma page of 500 active markets by descending 24h volume and warns when the sample may be truncated. Use `--limit 0` for summary counts or `--json` for structured output.

### `pm ending` — contested markets closing soon

```bash
./bin/pm ending
./bin/pm ending --hours 24 --min-liquidity 10000 --min-prob 0.2 --max-prob 0.8 --sort volume --limit 10
./bin/pm ending --limit 0 --json
```

By default, the scanner shows up to 20 active markets scheduled to close in the next 72 hours with at least $5,000 in liquidity. The inclusive 5%–95% band applies to the Yes price for Yes/No markets and the highest outcome price otherwise. A market closing exactly at the horizon qualifies.

Gamma supplies up to 500 markets per scan, ordered by `soonest` (default), highest `liquidity`, or highest 24h `volume`. The sort can change the sample. Use `--limit 0` for summary counts or `--json` for structured output. Spreads are in basis points relative to the bid/ask midpoint. Scheduled end dates can change, and rows flag markets that have stopped accepting orders.

### `pm arb` — underround and overround scanner

```bash
./bin/pm arb
./bin/pm arb --type negrisk --min-edge-bps 25 --min-liquidity 5000 --limit 10
./bin/pm arb --type binary --limit 0 --json
```

The default `all` scan samples up to 100 active Gamma events and 200 active markets by 24h volume. It also checks binary markets inside events and removes duplicates by slug or ID. Use `negrisk` for events alone or `binary` for the standalone market sample alone. Only NegRisk events with at least two active outcomes and complete YES prices qualify for bundle analysis. Other events can have overlapping outcomes.

By default, the scan shows the 20 largest absolute deviations of at least 50 bps with at least $1,000 liquidity. Set `--limit 0` for counts only. Every signed value, including bid bps, measures the sum minus $1. For example, a sum of $0.99 is −100 bps (underround) and $1.01 is +100 bps (overround). Binary rows retain both outcome labels and flag markets that have stopped accepting orders.

These gross deviations exclude trading fees, gas, merge/split mechanics and depth beyond the best quotes. Check executable depth with `pm book` for each leg.

### `pm event` — probability ladders and bundle spreads

```bash
./bin/pm event --min-volume 10000 --neg-risk-only --sort overround --limit 10
./bin/pm event --sort outcomes --json
./bin/pm event <event-slug> --json
```

The scan samples up to 100 active Gamma events by 24h volume, keeps events with at least two live outcomes and shows 15 by default. Use `--limit 0` for counts only. Sort by `volume` (default), `outcomes` or `overround` (absolute YES sum deviation from $1). Supply a slug with only optional `--json` for every live outcome, highest YES price first.

YES and ask basis points measure the sum minus $1. Bid basis points measure $1 minus the bid sum. Each sum requires complete data on its own side. Only NegRisk events assume mutually exclusive outcomes. Other markets can overlap, so sums above $1 do not imply arbitrage. An ask sum below $1 is gross of fees, gas, merge mechanics and depth beyond the best quotes.

### `pm book` — orderbook depth and slippage

```bash
./bin/pm book <market-slug> --outcome No --amount 100
./bin/pm book <market-slug> --outcome 0 --side sell --shares 250 --levels 10
./bin/pm book <token-id> --side sell --amount 50 --levels 0 --json
```

A market slug defaults to the first outcome. Select another by case-insensitive label or zero-based index. A numeric outcome token ID goes straight to the CLOB. Depth bands include all quotes within ±1%, ±2% and ±5% of midpoint. One-sided, locked and crossed books return an empty `depthBands` array. `--levels` shows 0–50 quotes per side (default 5). Calculations always use the full snapshot.

Supply either `--shares` or `--amount` to simulate a fill. The amount is USDC to spend for a buy (default) or target proceeds for a sell. Check `fullyFilled` and `unfilled` in the requested units before interpreting VWAP. Positive slippage means worse execution. Price impact measures VWAP against mid, falling back to the best opposing quote on a one-sided book. No orders are placed. Estimates exclude fees, gas, hidden liquidity and subsequent book changes.

### `pm rewards` — liquidity reward pools

```bash
./bin/pm rewards --pages 10 --limit 20 --min-rate 10 --max-min-size 100
./bin/pm rewards --pages all --sort pool-per-liquidity --json
./bin/pm rewards <slug>
```

Without a slug, Gamma keyset pagination reads up to 100 markets per page in **descending 24h volume** order. The default budget is 10 pages. Use `--pages N` for a larger budget or `--pages all` to follow cursors until exhaustion (safety cap of 2,000 pages). A missing next cursor ends the scan even on a full page. If a cursor repeats, the budget runs out with a cursor remaining, or a later request fails, the command keeps the results and reports why the scan is incomplete. A completed scan means the cursor chain was exhausted, but live volume changes can move markets across page boundaries during traversal, so a point-in-time snapshot is not guaranteed.

**Rankings and totals cover only scanned markets.** A partial scan is a volume-selected sample. Totals include all unique scanned markets before display filters. By default the command shows the top 20 by daily pool (`--sort rate`). Use `--limit 0` for a summary only. JSON reports the order, page budget, pagination method and `matchedCount` after filtering and before the row limit.

Only positive reward rates active on the UTC date count. Minimum size is in shares. The reward limit is the maximum distance in cents of an individual order from the midpoint. The bid–ask spread is best ask minus best bid and is unavailable unless both quotes are finite and satisfy `0 ≤ bid ≤ ask ≤ 1`. Neither field establishes eligibility. Rows with `acceptingOrders: false` are flagged in the CLI.

`poolPer1kLiquidity` divides the daily USD pool by displayed liquidity and multiplies by 1,000. It is a rough crowding proxy. APY and individual payouts cannot be inferred from this snapshot because scoring depends on competing makers’ qualifying orders.

### `pm fees` — why your number never matches the profile

```bash
./bin/pm fees 0xYourProxy
```

> **Polymarket's own PnL — profile, the leaderboard, the `user-pnl` curve — is *pre-fee*.
> A cashflow replay is *post-fee*. `gap ≈ lifetime taker fees − maker rebates`.**

The fee is already in `/activity`: `usdcSize` is **not** `size × price`, and the
residual is what you were charged. That means lifetime fees, per-fill taker
proof, and the pre-fee → net conversion come from one REST call — no RPC, no
receipt decoding, no credentials.

Verified by predicting the gap before comparing, on four wallets: a heavy-taker
wallet landed at a **$0.84 residual against a $1,308.87 prediction**, and a pure
maker matched the official number to **$0.40**.

⚠️ The taker test is one-directional. `fee > 0` proves you were the taker —
makers are never charged. `fee == 0` means maker **or** fee-exempt category, so
it is reported as an upper bound on passive share, never as a maker count.

⚠️ Fees are recent. The earliest on record here is late June 2026, rate stepping
0.03 → 0.05 → 0.07. Any reconciliation that passed before then proves nothing
about today.

### `pm markout` — is this address getting picked off?

```bash
./bin/pm markout 0x9a18f10966262d9be5d662754256380583fabb54 --fills 200
```

Markout is where a fill stands some seconds later: `(reference − fill) × direction`, in
cents per share. Negative means the price walked away from you — adverse selection.

Three things this command does that a hand-rolled version usually gets wrong:

- **Passive fills are included.** Upstream `/v2/trades?user=` defaults to
  `taker_only=true`, which omits maker fills. The toolkit explicitly requests
  `taker_only=false` to include both passive and aggressive fills.
- **The reference is a windowed VWAP, not the next print.** Prints alternate between bid
  and ask, and that bounce alone makes every SELL look good and every BUY look bad.
- **Everything is measured against a baseline** — the same tokens over the same span,
  minus this wallet. Levels drift; the excess is the part that means something.

Read the excess column and the coverage column together. In short-dated markets a large
`tau` leaves most fills with nothing ahead of them to be priced against, and the mean
then describes the surviving handful rather than the trader.

**Why these three defaults exist.** I ran 15 strategies on Polymarket over half a year,
and the ones that cost the most failed at measurement, not at strategy: the same logic
made +77% on paper and lost −74% live; 18.3% of my own trade records were quietly wrong,
two thirds of those being false wins; market-making went 0 for 10 while the platform
shipped three fee formulas in a single night. Each flag above is one of those mistakes
turned into a default, so it isn't paid for twice.

The full write-up — 15 strategies, 5 deep pits, 14,000 words — is at
[leolabs.me/pm-quant](https://leolabs.me/pm-quant) ($49). It comes with monthly supplement
notes; the current one measures a ~300ms server-side floor on taker orders that no colo or
private line removes, against 56ms for maker.

## TypeScript library

Zero-dependency helpers in [`src/index.ts`](./src/index.ts). Run demos with Node 22+:

```bash
npx tsx examples/01-fetch-gamma-markets.ts
node --experimental-strip-types examples/01-fetch-gamma-markets.ts
```

- **Examples:** [`examples/`](./examples/) — one numbered script per API pattern
- **Cookbook:** [`docs/cookbook.md`](./docs/cookbook.md) — bilingual recipes

## Skills (AI agents)

| Skill | What it does |
|-------|-------------|
| `polymarket-profile` | Deep profile — PnL, win rate, positions, categories, strategy detection |
| `polymarket-brier` | Prediction accuracy scoring, calibration analysis |
| `polymarket-pnl` | Audit-grade PnL via cashflow reconstruction (~0.2% MAPE vs. official) |

Install: copy the chosen skill into the skills directory configured by your agent client.
`polymarket-pnl` also needs: `pip install httpx`

Skill details: [`skills/*/SKILL.md`](./skills/) · long-form docs in sections below.

---

## What's in this repo

| Included | Not included |
|----------|--------------|
| Read-only APIs, CLI, skills, docs, templates | Private keys, signing, or trade execution |
| V2 FAQ + `pm v2-check` diagnostics | Runnable merge/split/redeem modules |
| `polymarket-pnl` audit script | Custodial wallets or one-click trading |
| Builder attribution helper for future CLOB executors | Builder API credentials or reward guarantees |
| Opt-in [`executor/`](./executor) sub-package (isolated deps, dry-run default) | Custody, strategy logic, or one-click trading |
| [`mcp/`](./mcp) MCP server — read-only tools for AI agents ([docs/mcp.md](./docs/mcp.md)) | MCP-exposed order placement |

The core (`src/`, CLI, skills) never holds keys or sends transactions. Order execution lives only in the opt-in [`executor/`](./executor) sub-package, which signs with **your** env-provided key, defaults to dry-run, and is never imported by the core. For normal redemption, use the official Polymarket app.

New to [Polymarket](https://polymarket.com/?r=githuball&via=runes-leo&utm_source=github&utm_content=polymarket-toolkit)? Sign up via the link above (**affiliate disclosure:** the author may earn referral rewards; no extra cost to you).

Building your own order executor? Start from the opt-in [`executor/`](./executor) sub-package ([docs/executor.md](./docs/executor.md)) — CLOB V2 limit orders with dry-run default, notional cap, and default builder attribution via [`src/builder.ts`](./src/builder.ts) (override / opt-out via env). See [builder attribution](./docs/builder-attribution.md) for the disclosure and FAQ. Read-only CLI/skills still do not send orders.

---

## Release notes

### v0.7 — MCP server for AI agents

- **`mcp/`** — [Model Context Protocol](https://modelcontextprotocol.io) server exposing 19 read-only tools (`pm_profile`, `pm_activity`, `pm_brier`, `pm_mix`, `pm_markout`, `pm_pnl_check`, `pm_scan`, `pm_rewards`, `pm_event`, `pm_arb`, `pm_ending`, `pm_search`, `pm_movers`, `pm_book`, `pm_updown`, `pm_leaderboard`, `pm_redeem_watchdog`, `pm_v2_check`, `pm_rate_limits`) — [docs/mcp.md](./docs/mcp.md)
- The CLI is the contract: every tool shells out to `pm`, so the server is exactly as read-only as the CLI; inputs are allowlist-validated before reaching argv
- Order placement is deliberately **not** exposed over MCP — the executor stays a separate, human-wired opt-in

### v0.6 — Opt-in executor sub-package

- **`executor/`** — isolated CLOB V2 order execution module ([docs/executor.md](./docs/executor.md)): own dependencies, never imported by the zero-dependency core
- **Safety ladder** — dry-run by default (`EXECUTOR_LIVE=1` to post), notional cap `EXECUTOR_MAX_USD` (default $10), fail-closed credential validation
- **Builder attribution wired end-to-end** — default / override / opt-out via core [`src/builder.ts`](./src/builder.ts), full disclosure in docs
- Core CLI/skills remain read-only and key-free — scope table updated above

### v0.5 — Toolbox CLI + roadmap flagships

- **`pm` CLI** — profile · activity · scan · updown · v2-check · brier · redeem · markets
- **Activity cap detection** — duplicate-page warnings near ~4000 rows
- **V2 CTF FAQ** — [`docs/v2-ctf-ops-faq.md`](./docs/v2-ctf-ops-faq.md) (split/merge/convert · infra alignment)
- **Builder attribution helper** — [`src/builder.ts`](./src/builder.ts) + [`docs/builder-attribution.md`](./docs/builder-attribution.md) for future CLOB executors, with default / override / opt-out paths
- **Market scanner** · **crypto updown fields** · **handoff template** — [toolbox.md](./docs/toolbox.md)

### v0.4 — Redeem watchdog

**New public helper: redeem watchdog** — inspect redeemable positions without private keys.

Polymarket's pUSD-era redemption flow handles normal user redemption inside the official app. This release does **not** replace or work around that flow. It adds a read-only status lane for agents and dashboards: which wallet still has rows surfaced as `redeemable=true` by the public Data API, what their `currentValue` is (winning rows pay out, losing rows pay $0), and whether a strategy account is below a configured cash watermark. v0.4 adds `fetchRedeemablePositionsPage`, `summarizeRedeemablePositions`, and `resolveRedeemMode` for that workflow. It never signs or sends transactions.

```ts
import {
  fetchRedeemablePositionsPage,
  summarizeRedeemablePositions,
} from "./src/index.ts";

const positions = await fetchRedeemablePositionsPage("0x...");
console.log(summarizeRedeemablePositions(positions as never[]));
```

Also: **`pm` CLI** (toolbox drawers) — see [docs/toolbox.md](./docs/toolbox.md).

### v0.3 — polymarket-pnl skill

**New Skill: `polymarket-pnl`** — Audit-grade PnL via Data API cashflow reconstruction.

Most profilers (including `polymarket-profile`) use position-level `cashPnL` which is an approximation. `polymarket-pnl` replays every BUY / SELL / REDEEM / MERGE / SPLIT / REBATE event and reconciles against current unrealized position value. Validated against Polymarket's official `/profit` endpoint on the public leaderboard: **MAPE ~0.2%**, all top accounts within 1% error. Use this when the number has to hold up to scrutiny.

---

## Redeem Watchdog Helpers

Inspect redeemable positions for a public proxy wallet without touching keys, allowances, relayers, or transactions.

### What you get

- **Redeemable scan** — `fetchRedeemablePositionsPage(user)` calls Data API `/v2/positions?status=REDEEMABLE`
- **Condition rollup** — `summarizeRedeemablePositions(rows)` groups rows by `conditionId` and sums `currentValue` (losing rows contribute `$0`, which is the correct payable amount — not their `size`)
- **Policy label** — `resolveRedeemMode({ lowWatermark })` returns `"watchdog"` or `"low_watermark"`. There is intentionally no `"active"` value: this toolkit never executes a redeem, so an active label belongs in your own wallet system, not here.

### Example

```bash
npx tsx examples/15-redeem-watchdog.ts 0x63ce342161250d705dc0b16df89036c8e5f9ba9a 25
```

```json
{
  "mode": "low_watermark",
  "redeemableCount": 3,
  "conditionCount": 3,
  "estimatedRedeemableValue": 0,
  "topConditions": [
    { "conditionId": "0x...", "slug": "btc-updown-5m-1771773600", "count": 1, "estimatedCurrentValue": 0 }
  ]
}
```

> Three rows surfaced as `redeemable=true` but every `currentValue` is `0` — they are losing tokens that redeem to `$0`. The Data API still surfaces them after resolution; the helper reports them honestly without inflating payable value.

### Safety boundary

This toolkit only reads public APIs. It does not redeem tokens, sign Safe transactions, call relayers, move funds, or require private keys. The official Polymarket app remains the right place for normal user redemption. Treat this helper as a dashboard/agent primitive; execution stays in your own wallet system.

---

## polymarket-profile

Turn any Polymarket address into a complete trading profile.

### What you get

- **PnL Overview** — Total profit/loss, 7d/30d trends
- **Win Rate** — Accurate settlement-based calculation (not position-level approximation)
- **Open Positions** — Current holdings with unrealized PnL and expiry dates
- **Activity Breakdown** — TRADE / SPLIT / MERGE / REDEEM volume with full pagination
- **Category Distribution** — Where the money goes: Crypto, Politics, Sports, Weather, etc.
- **Top Wins & Losses** — Best and worst settled positions
- **Strategy Pattern** — Auto-detected: Market Maker, SPLIT Arbitrage, Diversified, Whale, etc.

### How it works

The skill instructs your AI agent to call Polymarket's public APIs (lb-api, data-api, gamma-api), process the data, and output a structured profile. No API key needed, no local database, no setup.

```
You: Profile this Polymarket address: 0x63ce342161250d705dc0b16df89036c8e5f9ba9a

AI: Fetching data... (paginating 12 pages of activity)

    ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
      Polymarket Profile: 0x8dxd
    ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

    📊 Overview
      Total PnL:  $2,382,780.64
      Win Rate:   6/11 (54.5%)
      ...

    🎯 Strategy: Market Maker (high-frequency, concentrated in Crypto)
    ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
```

### Setup

**Claude Code:**
```bash
# Replace the placeholder with the skills directory configured by your client
export AGENT_SKILLS_DIR=/path/to/your/agent/skills
cp -R skills/polymarket-profile "$AGENT_SKILLS_DIR/"
```

**OpenClaw:**
```bash
cp -R skills/polymarket-profile ~/.openclaw/skills/
```

**Any other AI agent:**
Just paste the content of `skills/polymarket-profile/SKILL.md` into your conversation and ask your AI to follow the instructions.

### Requirements

- An AI agent that can run `curl` commands
- Internet access to Polymarket APIs (some endpoints may need a proxy in certain regions)
- That's it. No API keys, no database, no dependencies.

New to Polymarket? [Create an account here](https://polymarket.com/?r=githuball&via=runes-leo&utm_source=github&utm_content=polymarket-toolkit).

### Supported input

| Input | Example | Resolution |
|-------|---------|------------|
| 0x address | `0x63ce342161250d705dc0b16df89036c8e5f9ba9a` | Direct |
| Profile URL | `polymarket.com/profile/Theo4` | Auto-resolve via leaderboard |
| Username | `Theo4` | Auto-resolve via leaderboard |

Username lookup works for all leaderboard-ranked users (auto-resolved via the Data API v2 leaderboard). Unranked accounts (zero trading history) require the 0x address directly.

### Data sources

All public, no authentication required:

| API | What it provides |
|-----|-----------------|
| `data-api.polymarket.com/v2` | PnL, leaderboard rankings, positions, activity history |
| `gamma-api.polymarket.com` | Market metadata, categories, tags |

### Known limitations

- Username → address auto-resolution works for leaderboard-ranked users only (unranked accounts need 0x address)
- Category mapping uses Gamma API tags + keyword fallback (not 100% accurate)
- Top Wins/Losses uses position-level cashPnl (approximate, not per-trade)
- Large accounts (10K+ trades) may take 30+ seconds to paginate
- Week / month leaderboard PnL may be empty (or 0 before Polymarket computes it) for inactive accounts
- **Activity paging:** Data API v1 stalled around ~4000 rows; v2's cursor does not. `pm activity` / `fetchActivityPages` still report a scan cut short by the page limit as incomplete

---

## polymarket-brier

Rate any trader's prediction accuracy with Brier Score — the standard metric used by Metaculus, Good Judgment Project, and forecasting research.

### Why not just look at PnL?

| Trader Type | PnL | Brier Score | Signal Value |
|-------------|-----|-------------|-------------|
| Skilled predictor | High | Good (low) | Best signal source |
| Market maker | High | Poor (high) | Earns spread, not predictions |
| SPLIT arbitrageur | High | N/A | Market-neutral, no directional view |
| Accurate but cautious | Low | Good (low) | Good signal, small sizing |

### Example

```
You: What's the Brier Score for Theo4?

AI: Fetching settled positions...

  ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
    Brier Score: Theo4
  ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

  📊 Prediction Accuracy
    Brier Score:      0.12 (Good)
    Settled Markets:  36
    Correct:          29/36 (81%)

  📐 Calibration
    | Confidence | Positions | Forecast | Actual | Gap  |
    |------------|-----------|----------|--------|------|
    | High       | 12        | 87%      | 83%    | -4%  |
    | Moderate   | 15        | 68%      | 67%    | -1%  |
    | Coin flip  | 6         | 52%      | 50%    | -2%  |
    | Contrarian | 3         | 28%      | 33%    | +5%  |
```

### Setup

```bash
# Claude Code
export AGENT_SKILLS_DIR=/path/to/your/agent/skills
cp -R skills/polymarket-brier "$AGENT_SKILLS_DIR/"

# OpenClaw
cp -R skills/polymarket-brier ~/.openclaw/skills/
```

After installation: "What's the Brier Score for 0x63ce..." or "How accurate is Theo4's predictions?"

New to Polymarket? [Create an account here](https://polymarket.com/?r=githuball&via=runes-leo&utm_source=github&utm_content=polymarket-toolkit).

---

## polymarket-pnl

Audit-grade PnL for any Polymarket address via Data API cashflow reconstruction. Replays every BUY / SELL / REDEEM / MERGE / SPLIT / REBATE event and reconciles against current unrealized position value.

### Why not just use position-level cashPnL?

Position-level `cashPnL` (what most profilers surface) is rounded at the position level and drops partial fills, making it approximate. `polymarket-pnl` walks the full activity log — every trade event, every REDEEM, every MERGE — and computes PnL from the cashflow identity:

```
PnL = SUM(SELL + REDEEM + MERGE + REBATE) - SUM(BUY + SPLIT) + unrealized_position_value
```

Validated on Polymarket's own leaderboard: `precise_pnl` matches the official `/profit` endpoint within **0.2% MAPE** on top traders.

### Example

```
You: Compute precise PnL for the top 10 leaderboard addresses.

AI: Fetching leaderboard... (10 addresses)
    Processing 0x56687bf447... (15,993 trades)
    ...

    ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
      Benchmark: Precise PnL vs Leaderboard (official /profit)
    ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
      ✅ 0x56687bf447... precise=$22,032,643.17  official=$22,053,933.75  err=0.1%
      ✅ 0x1f2dd6d473... precise=$16,580,235.20  official=$16,619,506.63  err=0.2%
      ...

      MAPE: 0.2%  |  <10%: 10/10  |  <30%: 10/10
```

### Setup

```bash
# Claude Code
export AGENT_SKILLS_DIR=/path/to/your/agent/skills
cp -R skills/polymarket-pnl "$AGENT_SKILLS_DIR/"
pip install httpx  # the only runtime dependency

# OpenClaw
cp -R skills/polymarket-pnl ~/.openclaw/skills/
pip install httpx
```

### CLI usage

```bash
# Single address
python3 compute_precise_pnl.py --address 0x63ce342161250d705dc0b16df89036c8e5f9ba9a

# Bulk over the leaderboard
python3 compute_precise_pnl.py --leaderboard 50 -o top50.jsonl

# Benchmark a local PnL dataset vs. recomputed precise PnL
python3 compute_precise_pnl.py --leaderboard 100 \
  --benchmark local_pnl.jsonl \
  -o benchmark.jsonl
```

Output is JSONL with one record per address. See `skills/polymarket-pnl/SKILL.md` for the full output schema.

### When to use `polymarket-profile` vs `polymarket-pnl`

- **`polymarket-profile`** — curl-only, qualitative profile (win rate, positions, categories). Best for "who is this address?"
- **`polymarket-pnl`** — Python + audit-grade cashflow reconstruction. Best for "what is their real PnL?" — writing research, benchmarking a model, or building a dataset.

New to Polymarket? [Create an account here](https://polymarket.com/?r=githuball&via=runes-leo&utm_source=github&utm_content=polymarket-toolkit).

---

## Validation templates

Strategy validation docs from hypothesis → tiny-live (MIT templates):

| Template | Purpose | Path |
|----------|---------|------|
| AI handoff | Cross-session task handoff (7 fields) | [handoff-template.md](./docs/templates/handoff-template.md) |
| Backtest report | Conclusions + abandon line | [backtest-report-template.md](./docs/templates/backtest-report-template.md) |
| Paper checklist | Anti-fake-paper · fill rules + logging | [paper-checklist.md](./docs/templates/paper-checklist.md) |
| Live gate (12 steps) | Tiny-live technical + ops gates | [live-gate-checklist.md](./docs/templates/live-gate-checklist.md) |
| Platform change runbook | V2 / API migration response | [platform-change-runbook.md](./docs/templates/platform-change-runbook.md) |

Also: [fee-inclusive-pnl.md](./docs/fee-inclusive-pnl.md) · full index: [toolbox.md](./docs/toolbox.md)

> Templates are document skeletons; runnable paper/live execution code lives in your own repo.

---

## Roadmap

**Analysis Tools**
- [x] PnL Calculator — Cashflow-reconstructed PnL, ~0.2% MAPE vs. official leaderboard
- [x] Brier Score Rating — Prediction quality scoring per address
- [x] `pm profile` CLI — Quick address snapshot
- [ ] Trading Style Tags — Conservative / Aggressive / Event-driven / Market Maker labels

**Market Intelligence**
- [x] Market Scanner Lite — `pm scan` (24h volume + spread)
- [x] Crypto updown fields — `pm updown` + docs/crypto-updown-price-source.md
- [ ] Market Liquidity Gauge — Depth / maker concentration (deeper)
- [x] LP Reward Scanner — `pm rewards` reports daily pools and pool per $1,000 of displayed liquidity. It does not estimate APY.

**Platform / V2**
- [x] V2 CTF split/merge FAQ + `pm v2-check` (read-only)
- [x] Activity API cap warnings

**Validation templates**
- [x] Strategy handoff — docs/templates/handoff-template.md
- [x] Backtest report — docs/templates/backtest-report-template.md
- [x] Paper checklist — docs/templates/paper-checklist.md
- [x] Live gate 12 steps — docs/templates/live-gate-checklist.md
- [x] Platform change runbook — docs/templates/platform-change-runbook.md

**Tracking & Alerts**
- [x] Leaderboard Tracker Lite — `pm lb` + snapshot diff
- [x] fee-inclusive PnL guide — docs/fee-inclusive-pnl.md + `pm pnl-check`
- [ ] Whale Alert — Large position changes from top traders
- [x] Redeem Watchdog — public redeemable-position status for agent dashboards

**API** (planned)
- [ ] REST API for all tools above — integrate Polymarket intelligence into your own apps

## Data and network access

The CLI, MCP server, and skills run on your machine and only read public data. There is no telemetry, and nothing is sent to the author's servers. They need no API keys and read no credentials.

When you look up an address or a market, requests go only to these places:

| What | Where it goes |
|---|---|
| Profit, volume, and leaderboard rankings | `data-api.polymarket.com` (`/v2/leaderboard`) |
| Positions, activity, and trades | `data-api.polymarket.com` |
| Market and event metadata | `gamma-api.polymarket.com` |
| Order books and prices | `clob.polymarket.com` |
| Official PnL curve (TypeScript library) | `data-api.polymarket.com` (`/v2/user-pnl`) |
| Live order book stream (TypeScript library and examples) | `wss://ws-subscriptions-clob.polymarket.com` |
| On-chain pUSD balance and block times (`pm cashflow`) | A public Polygon RPC, `polygon.gateway.tenderly.co` by default, or the URL you pass with `--rpc` |

Installing the plugin starts the MCP server with `npx`, which downloads the pinned `polymarket-toolkit-mcp` package and its dependencies from the npm registry. The `polymarket-pnl` skill needs `httpx`, which `pip` downloads from PyPI.

The opt-in [`executor/`](./executor) package is the only part that uses keys. The plugin, skills, and MCP server never load it. If you run it yourself, it reads your keys from `EXECUTOR_*` environment variables and sends orders to `clob.polymarket.com` only when `EXECUTOR_LIVE=1`. Those orders carry the author's public builder code unless you override it or turn it off (see [builder attribution](./docs/builder-attribution.md)).

Stored only on your machine: leaderboard snapshots you save with `pm lb --save` (`.pm-toolkit/lb-snapshots/` in the current directory; the MCP server never saves them), and the `polymarket-pnl` output file (`precise_pnl.jsonl` in the current directory, or the path you pass with `--output`).

## More from this workshop

Full map: **[runesleo](https://github.com/runesleo/runesleo)** — all open-source projects and working systems.

- [x-reader](https://github.com/runesleo/x-reader) — universal content reader MCP, 10+ platforms
- [claude-code-workflow](https://github.com/runesleo/claude-code-workflow) — QuietHarness: shared AI working system for Claude Code / Codex / Cursor
- [ai-health-vault](https://github.com/runesleo/ai-health-vault) — AI + Obsidian health management system
- [claude-video-kit](https://github.com/runesleo/claude-video-kit) — Agent Skill + Remotion video pipeline

## About the author

*Leo ([@runes_leo](https://x.com/runes_leo)) — AI × Crypto independent builder. Trading on [Polymarket](https://polymarket.com/?r=githuball&via=runes-leo&utm_source=github&utm_content=polymarket-toolkit), building data and trading systems with Claude Code and Codex.*

*[leolabs.me](https://leolabs.me) — writing · community · open-source tools · indie projects · all platforms.*

*[X Subscription](https://x.com/runes_leo/creator-subscriptions/subscribe) — paid content weekly, or just buy me a coffee 😁*

*Learn in public, Build in public.*

*Affiliate disclosure: Polymarket signup links in this repo may earn referral rewards; unrelated to MIT toolkit functionality.*
