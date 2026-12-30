# polymarket-toolkit-mcp

MCP server exposing [polymarket-toolkit](https://github.com/runesleo/polymarket-toolkit)'s
**read-only** Polymarket data CLI as [Model Context Protocol](https://modelcontextprotocol.io)
tools for AI agents. No keys, no orders — data only.

## Quick start

```bash
claude mcp add polymarket-toolkit -- npx -y polymarket-toolkit-mcp@0.7.3
```

Generic MCP client config:

```json
{
  "mcpServers": {
    "polymarket-toolkit": {
      "command": "npx",
      "args": ["-y", "polymarket-toolkit-mcp@0.7.3"]
    }
  }
}
```

## Tools (19, all read-only)

`pm_rewards`, `pm_event`, `pm_arb`, `pm_ending`, `pm_search`, `pm_movers` and `pm_book` are available from a source checkout of this repository and will ship in the next MCP package release. The pinned npm package `polymarket-toolkit-mcp@0.7.3` exposes the previous 12 tools.

| Tool | What it answers |
|---|---|
| `pm_profile` | PnL + open positions snapshot for an address/username |
| `pm_activity` | Recent trades for an address/username |
| `pm_brier` | Prediction-quality (Brier) score from settled positions |
| `pm_mix` | Recent passive-maker versus aggressive-taker execution mix |
| `pm_markout` | Execution quality versus a same-token market baseline |
| `pm_pnl_check` | Fee-inclusive PnL cross-check vs leaderboard |
| `pm_scan` | Active markets ranked by 24h volume + spread |
| `pm_arb` | Rank NegRisk bundles and binary markets by absolute implied-price deviation from $1 |
| `pm_ending` | Find contested markets closing soon, ranked by time, liquidity or 24h volume |
| `pm_search` | Find events by keyword and return event slugs, market slugs and leading prices |
| `pm_movers` | Rank live markets by absolute first outcome price change over an hour, day, week or month |
| `pm_book` | Live CLOB spread, depth bands and simulated buy or sell VWAP and slippage |
| `pm_event` | Full YES ladder by event slug or ranked multi-outcome scan with NegRisk and bundle spreads |
| `pm_rewards` | Daily LP pools, minimum qualifying shares and maximum distance from midpoint for a scan or one market slug |
| `pm_updown` | Crypto up/down market fields for an event slug |
| `pm_leaderboard` | Profit leaderboard snapshot |
| `pm_redeem_watchdog` | Redeemable positions for an address (no signing) |
| `pm_v2_check` | V2 CTF readiness diagnostics |
| `pm_rate_limits` | Known Polymarket API rate limits (offline) |

Try `pm_search` with `{"query":"bitcoin price","limit":5}`, then pass an `eventSlug` to `pm_event` or a slug from `marketSlugs` to `pm_book`. The query accepts up to 200 characters. Choose `status` of `active` (default), `resolved` or `all` (omits the status filter and repaginates Gamma’s 20-event pages). Page numbers start at 1. Both `limit` (events, default 10) and `markets` (leading outcomes per event, default 3) accept 1–50. The default `sort` is `relevance`. Sorting by `volume`, `liquidity` or `ending` applies only to the returned page.

`pm_movers` ranks one Gamma page of up to 500 active markets by absolute change in the first outcome’s price. The sample favors high 24h volume. Choose a `window` of `1h`, `1d` (default), `1w` or `1m` (month) and a `direction` of `all` (default), `up` or `down`. Defaults are 5000 USD liquidity, 1000 USD in 24h volume and a minimum move of 5 percentage points (`minChangePct`, 0–100). Set `excludeSettled` to true to omit prices ≤1% or ≥99%. The default `limit` is 20 (0–500, 0 for counts only).

`pm_ending` samples up to 500 active markets closing in the next `hours` (default 72, positive up to 8760) with at least `minLiquidity` USD (default 5000). The inclusive `minProb`–`maxProb` band (default 0.05–0.95) applies to Yes for Yes/No markets and the leading outcome otherwise. Choose `sort` from `soonest` (default), `liquidity` or `volume` (24h). The default `limit` is 20 (0–100, 0 for counts only).

`pm_arb` defaults to `type: "all"` and samples up to 100 events and 200 markets by 24h volume, counting nested binary markets once. Select `negrisk` for events alone or `binary` for standalone markets alone. Defaults are `minEdgeBps` 50 (absolute), `minLiquidity` 1000 USD and `limit` 20 (0–100, 0 for counts only). Negative bps mean underround and positive bps mean overround, including on bids. Gross deviations exclude fees, gas, merge/split mechanics and depth beyond the best quotes. Check `acceptingOrders` and verify depth with `pm_book`.

`pm_book` accepts a market slug with an optional outcome label or zero-based index (default first), or a numeric outcome token ID. It reports depth within ±1%, ±2% and ±5% of mid. One-sided, locked and crossed books return an empty `depthBands` array. Set `levels` to 0–50 (default 5) to control displayed quotes. Simulate a buy (default) or sell with `shares` or a USDC `amount` to spend or receive. Check for partial fills. Simulations use the full visible snapshot and exclude fees, gas and later changes.

`pm_event` returns a full ladder for one slug. Without a slug it samples up to 100 active events by 24h volume and ranks multi-outcome events by `volume`, absolute `overround` or `outcomes` (15 rows by default, 0 for counts only). Missing quotes give null totals on that side. Non-NegRisk outcomes can overlap. Gross bundle spreads exclude fees, gas, merge mechanics and depth beyond the best quotes.

`pm_rewards` defaults to a sample of the top ~1,000 markets by 24h volume.
Check `summary.incomplete` and `summary.incompleteReason`. Rankings and totals cover
only scanned markets. The daily pool per $1,000 of displayed liquidity is a crowding
proxy. It cannot predict APY or an individual payout.

## Security model

- Every tool shells out to the toolkit's `pm` CLI (argv array, no shell) — the server can do
  exactly what the read-only CLI can do, nothing more.
- Inputs are allowlist-validated twice (MCP SDK layer + independent handler re-validation).
- Subprocess guards: 60s timeout, 2MB output cap, concurrency limit.
- **No trading over MCP** — order placement lives in the toolkit's separate opt-in
  [`executor/`](https://github.com/runesleo/polymarket-toolkit/tree/main/executor) package,
  human-wired only.

Full docs: [docs/mcp.md](https://github.com/runesleo/polymarket-toolkit/blob/main/docs/mcp.md)
