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

## Tools (14, all read-only)

`pm_rewards` and `pm_event` are available from a source checkout of this repository and will ship in the next MCP package release. The pinned npm package `polymarket-toolkit-mcp@0.7.3` exposes the previous 12 tools.

| Tool | What it answers |
|---|---|
| `pm_profile` | PnL + open positions snapshot for an address/username |
| `pm_activity` | Recent trades for an address/username |
| `pm_brier` | Prediction-quality (Brier) score from settled positions |
| `pm_mix` | Recent passive-maker versus aggressive-taker execution mix |
| `pm_markout` | Execution quality versus a same-token market baseline |
| `pm_pnl_check` | Fee-inclusive PnL cross-check vs leaderboard |
| `pm_scan` | Active markets ranked by 24h volume + spread |
| `pm_event` | Full YES ladder by event slug or ranked multi-outcome scan with NegRisk and bundle spreads |
| `pm_rewards` | Daily LP pools, minimum qualifying shares and maximum distance from midpoint for a scan or one market slug |
| `pm_updown` | Crypto up/down market fields for an event slug |
| `pm_leaderboard` | Profit leaderboard snapshot |
| `pm_redeem_watchdog` | Redeemable positions for an address (no signing) |
| `pm_v2_check` | V2 CTF readiness diagnostics |
| `pm_rate_limits` | Known Polymarket API rate limits (offline) |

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
