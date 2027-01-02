/** Shared CLI helpers — no side effects at import time. */

const EVM_RE = /^0x[a-fA-F0-9]{40}$/;

export function isEvmAddress(value: string): boolean {
  return EVM_RE.test(value.trim());
}

export function normalizeAddress(value: string): string {
  const v = value.trim();
  if (!isEvmAddress(v)) {
    throw new Error(`Invalid EVM address: ${value}`);
  }
  return v.toLowerCase();
}

export function printJson(value: unknown): void {
  console.log(JSON.stringify(value, null, 2));
}

export const money = (n: number | null) => n == null ? "—" : "$" + n.toLocaleString("en-US", { maximumFractionDigits: 2 });
export const percent = (n: number | null) => n == null ? "—" : (100 * n).toFixed(2) + "%";
export function sum(value: number | null, bps: number | null) {
  return value == null || bps == null ? "—" : `${value.toFixed(4)} (${bps > 0 ? "+" : ""}${bps} bps)`;
}

export function usage(): void {
  console.log(`pm — Polymarket Toolkit CLI (builders · public APIs only)

Usage:
  pm profile <address|username> [--json]   Address snapshot (PnL, positions, Brier)
  pm activity <address> [--type TRADE]     Activity pagination + cap warnings
  pm search <query...> [--status active|resolved|all] [--limit N] [--page N]
    [--sort relevance|volume|liquidity|ending] [--markets N] [--json]   Find event and market slugs
  pm scan [--limit N] [--min-volume N]     Market scanner (24h volume · spread)
  pm event [event-slug] [--json]           YES ladder or multi-outcome event scan
    Scan only: [--limit N] [--min-volume N] [--neg-risk-only] [--sort volume|overround|outcomes]
  pm arb [--type all|negrisk|binary] [--json]   Scan implied sums for underround and overround
    [--limit N] [--min-edge-bps N] [--min-liquidity N]
  pm ending [--hours 72] [--min-liquidity 5000] [--json]   Scan contested markets closing soon
    [--min-prob 0.05] [--max-prob 0.95] [--sort soonest|liquidity|volume] [--limit 20]
  pm movers [--window 1h|1d|1w|1m] [--json]   Rank markets by absolute price change
    [--min-liquidity 5000] [--min-volume 1000] [--min-change-pct 5]
    [--direction all|up|down] [--exclude-settled] [--limit 20]
  pm book <market-slug|token-id> [--outcome <name|index>] [--side buy|sell]
    [--amount <usdc> | --shares <n>] [--levels <n>] [--json]   Orderbook depth and slippage
  pm rewards [slug] [--pages N|all] [--json]   LP reward pools + qualifying size and spread
    [--limit N] [--min-rate N] [--max-min-size N] [--sort rate|pool-per-liquidity]
  pm updown <event-slug> [--json]          Crypto updown Gamma fields / resolution
  pm v2-check [address]                    V2 split/merge infra checklist (+ activity)
  pm lb [--category overall] [--save]      Leaderboard snapshot + diff
  pm lb --diff [--category overall]        Diff vs yesterday snapshot
  pm pnl-check <address>                   LB snapshot + hints; not audit-grade PnL
  pm limits [gamma|data|clob|all]          API rate limit pacing table
  pm redeem <address> [low_watermark]      Redeem watchdog (read-only)
  pm brier <address|username> [--json]     Brier score from settled positions
  pm markout <address> [--fills N]         Execution quality vs market baseline
  pm mix <address> [--limit N]             Maker/taker split of recent fills
  pm cashflow <address> [--days N]         On-chain cash-outs vs trade settlement
  pm markets [--limit N] [--active]        List Gamma markets (quick scan)
  pm help                                  Show this message

Examples:
  pm profile 0x63ce342161250d705dc0b16df89036c8e5f9ba9a
  pm redeem 0x63ce342161250d705dc0b16df89036c8e5f9ba9a 25
  pm markets --limit 5 --active

Skills (for AI agents): skills/polymarket-profile · polymarket-pnl · polymarket-brier
Cookbook: docs/cookbook.md · Examples: examples/

No API keys. No signing. Read-only public APIs only.
`);
}
