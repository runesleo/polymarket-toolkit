# MCP server (package v0.7.3) — toolkit tools for AI agents

The [`mcp/`](../mcp) sub-package exposes the toolkit's **read-only** CLI as
[Model Context Protocol](https://modelcontextprotocol.io) tools, so Claude, Codex, Cursor, or any
MCP client can query Polymarket data directly. Same isolation model as `executor/`: own
dependencies, never imported by the zero-dependency core.

**The CLI is the contract**: every tool shells out to `pm` — the server can do exactly what the
read-only CLI can do, nothing more. No keys, no orders, no local writes (`pm lb --save` is not
exposed). Inputs are validated (charset allowlist, no leading dashes) before they ever reach argv.

## Setup

Install the released npm package:

```bash
claude mcp add polymarket-toolkit -- npx -y polymarket-toolkit-mcp@0.7.3
```

To run directly from a cloned repository instead, install its source dependencies:

```bash
cd mcp && npm install
```

Claude Code:

```bash
claude mcp add polymarket-toolkit -- node --experimental-strip-types /path/to/polymarket-toolkit/mcp/src/server.ts
```

Generic MCP client config:

```json
{
  "mcpServers": {
    "polymarket-toolkit": {
      "command": "node",
      "args": ["--experimental-strip-types", "/path/to/polymarket-toolkit/mcp/src/server.ts"]
    }
  }
}
```

## Tools (19, all read-only)

`pm_rewards`, `pm_event`, `pm_arb`, `pm_ending`, `pm_search`, `pm_movers` and `pm_book` are available from a source checkout of this repository and will ship in the next MCP package release. The pinned npm package `polymarket-toolkit-mcp@0.7.3` exposes the previous 12 tools.

| Tool | Args | Backing CLI |
|---|---|---|
| `pm_profile` | address/username | `pm profile <x> --json` |
| `pm_activity` | address/username, limit? | `pm activity <x> --json` |
| `pm_brier` | address/username | `pm brier <x> --json` |
| `pm_mix` | address/username, limit? | `pm mix <x> --json` |
| `pm_markout` | address/username, fills? | `pm markout <x> --json` |
| `pm_pnl_check` | 0x address | `pm pnl-check <x> --json` |
| `pm_scan` | — | `pm scan` |
| `pm_arb` | optional `limit`, `minEdgeBps`, `minLiquidity`, `type` | `pm arb --json` |
| `pm_ending` | optional `hours`, `minLiquidity`, `minProb`, `maxProb`, `sort`, `limit` | `pm ending --json` |
| `pm_search` | required `query`, optional `status`, `limit`, `page`, `sort`, `markets` | `pm search <query> --json` |
| `pm_movers` | optional `window`, `minLiquidity`, `minVolume`, `minChangePct`, `direction`, `excludeSettled`, `limit` | `pm movers --json` |
| `pm_book` | `target`, optional `outcome`, `side`, `amount` or `shares`, `levels` | `pm book <target> --json` |
| `pm_event` | `slug` alone or optional `limit`, `min_volume`, `neg_risk_only`, `sort` | `pm event [event-slug] --json` |
| `pm_rewards` | `slug` alone or optional `pages`, `limit`, `min_rate`, `max_min_size`, `sort` | `pm rewards [slug] --json` |
| `pm_updown` | event slug | `pm updown <slug> --json` |
| `pm_leaderboard` | — | `pm lb` |
| `pm_redeem_watchdog` | 0x address | `pm redeem <x>` |
| `pm_v2_check` | — | `pm v2-check` |
| `pm_rate_limits` | — | `pm limits` (offline) |

Try `pm_search` with `{"query":"bitcoin price","limit":5}`, then pass an `eventSlug` to `pm_event` or a slug from `marketSlugs` to `pm_book`. To follow a specific entry in `rows[].leaders`, pass its `marketSlug` as `target` and its zero-based `outcomeIndex` as a string in `outcome`. For example, use `{"target":"rate-cut","outcome":"1"}` for Yes when outcomes are `["No","Yes"]`. Omitting `outcome` selects index 0. Check `outcomeLabel` for the actual outcome because the display `label` may describe a group.

The query accepts up to 200 characters. Choose `status` of `active` (default), `resolved` or `all` (omits the status filter and repaginates Gamma’s 20-event pages). Page numbers start at 1. Both `limit` (events, default 10) and `markets` (leading outcomes per event, default 3) accept 1–50. The default `sort` is `relevance`. Sorting by `volume`, `liquidity` or `ending` applies only to the returned page.

`pm_movers` ranks one Gamma page of up to 500 active markets by absolute change in the first outcome’s price. The sample favors high 24h volume. Choose a `window` of `1h`, `1d` (default), `1w` or `1m` (month) and a `direction` of `all` (default), `up` or `down`. Defaults are 5000 USD liquidity, 1000 USD in 24h volume and a minimum move of 5 percentage points (`minChangePct`, 0–100). Set `excludeSettled` to true to omit prices ≤1% or ≥99%. The default `limit` is 20 (0–500, 0 for counts only).

`pm_ending` samples up to 500 active markets closing in the next `hours` (default 72, positive up to 8760) with at least `minLiquidity` USD (default 5000). The inclusive `minProb`–`maxProb` band (default 0.05–0.95) applies to Yes for Yes/No markets and the leading outcome otherwise. Choose `sort` from `soonest` (default), `liquidity` or `volume` (24h). The default `limit` is 20 (0–100, 0 for counts only).

`pm_arb` defaults to `type: "all"` and samples up to 100 events and 200 markets by 24h volume, counting nested binary markets once. Select `negrisk` for events alone or `binary` for standalone markets alone. Defaults are `minEdgeBps` 50 (absolute), `minLiquidity` 1000 USD and `limit` 20 (0–100, 0 for counts only). Negative bps mean underround and positive bps mean overround, including on bids. Gross deviations exclude fees, gas, merge/split mechanics and depth beyond the best quotes. Check `acceptingOrders` and verify depth with `pm_book`.

`pm_book` accepts a market slug with an optional outcome label or zero-based index (default first), or a numeric outcome token ID. It reports depth within ±1%, ±2% and ±5% of mid. One-sided, locked and crossed books return an empty `depthBands` array. Set `levels` to 0–50 (default 5) to control displayed quotes. Simulate a buy (default) or sell with `shares` or a USDC `amount` to spend or receive. Check for partial fills. Simulations use the full visible snapshot and exclude fees, gas and later changes.

`pm_event` returns a full ladder for one slug. Without a slug it samples up to 100 active events by 24h volume and ranks multi-outcome events by `volume`, absolute `overround` or `outcomes` (15 rows by default, 0 for counts only). Missing quotes give null totals on that side. Non-NegRisk outcomes can overlap. Gross bundle spreads exclude fees, gas, merge mechanics and depth beyond the best quotes.

`pm_rewards` defaults to a sample of the top ~1,000 markets by 24h volume.
Check `summary.incomplete` and `summary.incompleteReason`. Rankings and totals cover
only scanned markets. The daily pool per $1,000 of displayed liquidity is a crowding
proxy. It cannot predict APY or an individual payout.

Use `{"slug":"your-market-slug"}` alone for a lookup. For scans, `pages` accepts 1–50
(default 10) and `limit` accepts 0–100 (default 20, 0 for summary only).
Filter by minimum daily pool in USD (`min_rate`) or cap the minimum qualifying
order size in shares (`max_min_size`). Both accept non-negative numbers.
Sort by `rate` (default) or `pool-per-liquidity`. The maximum qualifying spread
is the distance from midpoint in cents, distinct from the bid–ask spread.

## Non-goals

- No order placement through MCP. The executor is a separate opt-in package and is intentionally
  **not** exposed as an MCP tool — agent-driven trading needs deliberate human wiring, not a
  chat-tool call.
- No credentials of any kind: the server runs with whatever env it inherits but never reads keys.
