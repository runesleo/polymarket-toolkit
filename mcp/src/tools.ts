/**
 * Tool definitions: each maps validated inputs to a `pm` CLI argv. Pure and
 * unit-tested — no process spawning here. The CLI is the contract; this layer
 * never bypasses it, so MCP stays exactly as read-only as the CLI.
 */

import { z } from "zod";

/** Reject anything that could smuggle extra CLI flags. */
const SAFE_VALUE = /^[A-Za-z0-9_.@-]+$/;
const safeString = (label: string) =>
  z
    .string()
    .min(1)
    .max(120)
    .refine((v) => !v.startsWith("-") && SAFE_VALUE.test(v), {
      message: `${label} contains unsupported characters`,
    });

const nonNegativeNumber = z.number().min(0);

const addressOrUsername = safeString("address/username").describe(
  "0x proxy wallet address or a leaderboard username",
);

export class ToolArgumentError extends Error {}

export interface PmTool {
  name: string;
  description: string;
  schema: z.ZodRawShape;
  buildArgv(args: Record<string, unknown>): string[];
}

function cliValue(value: unknown) {
  // CLI numeric filters accept decimal literals only.
  return typeof value === "number" && String(value).includes("e")
    ? value.toLocaleString("en-US", { useGrouping: false, maximumSignificantDigits: 17 })
    : String(value);
}

function scanArgv(command: string, args: Record<string, unknown>, keys: string[]) {
  const argv = [command];
  if (args.query !== undefined) argv.push(String(args.query));
  if (args.slug !== undefined) argv.push(String(args.slug));
  for (const key of keys) {
    const value = args[key];
    if (value === undefined) continue;
    if (args.slug !== undefined) throw new ToolArgumentError(`slug cannot be combined with ${key}`);
    const flag = "--" + key.replaceAll("_", "-").replace(/[A-Z]/g, c => "-" + c.toLowerCase());
    if (typeof value === "boolean") {
      if (value) argv.push(flag);
      continue;
    }
    argv.push(flag, cliValue(value));
  }
  return [...argv, "--json"];
}

export const PM_TOOLS: PmTool[] = [
  {
    name: "pm_profile",
    description:
      "Address snapshot: leaderboard PnL (all/7d/30d), open positions, redeemable count for a Polymarket address or username.",
    schema: { input: addressOrUsername },
    buildArgv: (a) => ["profile", String(a.input), "--json"],
  },
  {
    name: "pm_activity",
    description: "Recent on-chain activity (trades etc.) for an address or username.",
    schema: {
      input: addressOrUsername,
      limit: z.number().int().min(1).max(500).optional().describe("max rows (default 20)"),
    },
    // Always pin limit + single page: the CLI's own default is 500 rows × 10 pages,
    // which would blow the subprocess timeout and buffer for a chat tool call.
    buildArgv: (a) => [
      "activity",
      String(a.input),
      "--limit",
      String(a.limit ?? 20),
      "--max-pages",
      "1",
      "--json",
    ],
  },
  {
    name: "pm_brier",
    description:
      "Prediction-quality rating: Brier score computed from an address's settled positions.",
    schema: { input: addressOrUsername },
    buildArgv: (a) => ["brier", String(a.input), "--json"],
  },
  {
    name: "pm_mix",
    description:
      "Execution style: what share of a wallet's recent fills were passive (maker) versus aggressive (taker). Counted over the overlap of two calls, since the two endpoints reach back different distances.",
    schema: {
      input: addressOrUsername,
      limit: z.number().int().min(50).max(500).optional().describe("rows per call (default 500)"),
    },
    buildArgv: (a) => ["mix", String(a.input), "--limit", String(a.limit ?? 500), "--json"],
  },
  {
    name: "pm_markout",
    description:
      "Execution quality: markout at several horizons against a baseline of every other wallet trading the same tokens. Negative excess means the address's fills are adversely selected. Measures execution, not PnL — rebates and holding to resolution sit outside it.",
    schema: {
      input: addressOrUsername,
      fills: z
        .number()
        .int()
        .min(20)
        .max(300)
        .optional()
        .describe("how many recent fills to score (default 100)"),
    },
    // Each distinct market in the sample costs one more book fetch, so keep the default
    // fill count well under the CLI's: a wide sample spans more markets and would run
    // past the subprocess timeout.
    buildArgv: (a) => ["markout", String(a.input), "--fills", String(a.fills ?? 100), "--json"],
  },
  {
    name: "pm_pnl_check",
    description:
      "Fee-inclusive PnL cross-check for a 0x address (cashflow-reconstructed vs leaderboard).",
    schema: { address: safeString("address").describe("0x proxy wallet address") },
    buildArgv: (a) => ["pnl-check", String(a.address), "--json"],
  },
  {
    name: "pm_scan",
    description: "Market scanner: rank active markets by 24h volume and spread.",
    schema: {},
    buildArgv: () => ["scan"],
  },
  {
    name: "pm_rewards",
    description:
      "Scan public Gamma LP rewards or look up one market by slug alone. Shows daily pools, minimum qualifying size in shares and maximum qualifying spread from midpoint in cents. Pool per $1,000 of displayed liquidity is a crowding proxy, not an APY or expected payout. The default sample covers the top ~1,000 markets by 24h volume. Check summary.incomplete before interpreting rankings and totals.",
    schema: {
      slug: safeString("market slug").optional().describe("One Gamma market slug, used alone"),
      pages: z.number().int().min(1).max(50).optional().describe("Pages of up to 100 markets (default 10)"),
      limit: z.number().int().min(0).max(100).optional().describe("Rows (default 20, 0 for summary only)"),
      min_rate: z.number().nonnegative().optional().describe("Minimum daily pool in USD"),
      max_min_size: z.number().nonnegative().optional().describe("Maximum required minimum order size in shares"),
      sort: z.enum(["rate", "pool-per-liquidity"]).optional().describe("Rank by daily pool (default) or pool per $1,000 of liquidity"),
    },
    buildArgv: (a) => scanArgv("rewards", a, ["pages", "limit", "min_rate", "max_min_size", "sort"]),
  },
  {
    name: "pm_event",
    description:
      "Look up a Gamma event slug for its full YES probability ladder or scan the top 100 active events by 24h volume for multi-outcome bundle spreads. Overround ranks by absolute deviation from $1. Only NegRisk assumes mutually exclusive outcomes. Quotes exclude fees, gas and depth.",
    schema: {
      slug: safeString("event slug").optional().describe("One Gamma event slug, used alone"),
      limit: z.number().int().min(0).max(100).optional().describe("Rows (default 15, 0 for summary only)"),
      min_volume: z.number().nonnegative().optional().describe("Minimum event 24h volume in USD"),
      neg_risk_only: z.boolean().optional(),
      sort: z.enum(["volume", "overround", "outcomes"]).optional(),
    },
    buildArgv: (a) => scanArgv("event", a, ["limit", "min_volume", "neg_risk_only", "sort"]),
  },
  {
    name: "pm_arb",
    description:
      "Rank NegRisk YES bundles and binary market pairs by absolute implied-price deviation from $1. Negative edges indicate underround, positive edges overround. Gross of fees, gas, merge/split mechanics and depth. Verify with pm_book.",
    schema: {
      limit: z.number().int().min(0).max(100).optional().describe("Rows (default 20, 0 for summary only)"),
      minEdgeBps: z.number().finite().nonnegative().optional().describe("Minimum absolute deviation in bps (default 50)"),
      minLiquidity: z.number().finite().nonnegative().optional().describe("Minimum liquidity in USD (default 1000)"),
      type: z.enum(["all", "negrisk", "binary"]).optional().describe("Scan type (default all)"),
    },
    buildArgv: (a) => scanArgv("arb", a, ["limit", "minEdgeBps", "minLiquidity", "type"]),
  },
  {
    name: "pm_ending",
    description:
      "Scan up to 500 contested markets closing soon. Filter by Yes price for Yes/No markets or leading price otherwise. Includes time to close, spread, liquidity and 24h volume.",
    schema: {
      hours: z.number().positive().max(8760).optional().describe("Hours until close (default 72)"),
      minLiquidity: z.number().min(0).optional().describe("Minimum liquidity in USD (default 5000)"),
      minProb: z.number().min(0).max(1).optional().describe("Inclusive minimum probability (default 0.05)"),
      maxProb: z.number().min(0).max(1).optional().describe("Inclusive maximum probability (default 0.95)"),
      sort: z.enum(["soonest", "liquidity", "volume"]).optional().describe("Ranking (default soonest)"),
      limit: z.number().int().min(0).max(100).optional().describe("Rows (default 20, 0 for summary only)"),
    },
    buildArgv: (a) => {
      if (Number(a.minProb ?? 0.05) > Number(a.maxProb ?? 0.95))
        throw new ToolArgumentError("minProb cannot exceed maxProb");
      return scanArgv("ending", a, ["hours", "minLiquidity", "minProb", "maxProb", "sort", "limit"]);
    },
  },
  {
    name: "pm_search",
    description:
      "Find Polymarket events by keyword. Returns event slugs for pm_event, market slugs for pm_book and leading outcome prices.",
    schema: {
      query: z.string().regex(/^[^\u0000-\u001F\u007F-\u009F]*$/).trim().min(1).max(200).regex(/^(?!-)/).describe("Search keywords, including spaces"),
      status: z.enum(["active", "resolved", "all"]).optional().describe("Event status (default active, all omits the filter)"),
      limit: z.number().int().min(1).max(50).optional().describe("Events per page (default 10)"),
      page: z.number().int().min(1).optional().describe("Page number starting at 1 (default 1)"),
      sort: z.enum(["relevance", "volume", "liquidity", "ending"]).optional().describe("Relevance by default, other sorts apply to this page only"),
      markets: z.number().int().min(1).max(50).optional().describe("Leading outcomes per event (default 3)"),
    },
    buildArgv: (a) => {
      if (!Number.isSafeInteger(Number(a.page ?? 1) * Number(a.limit ?? 10)))
        throw new ToolArgumentError("page is too large for this limit");
      return scanArgv("search", a, ["status", "limit", "page", "sort", "markets"]);
    },
  },
  {
    name: "pm_movers",
    description:
      "Rank active markets by absolute price change of the first outcome. Includes signed percentage points, previous and current prices, spread, liquidity and 24h volume.",
    schema: {
      window: z.enum(["1h", "1d", "1w", "1m"]).optional().describe("Change window (default 1d)"),
      minLiquidity: nonNegativeNumber.optional().describe("Minimum liquidity in USD (default 5000)"),
      minVolume: nonNegativeNumber.optional().describe("Minimum 24h volume in USD (default 1000)"),
      minChangePct: nonNegativeNumber.max(100).optional().describe("Minimum absolute move in percentage points (default 5)"),
      direction: z.enum(["all", "up", "down"]).optional().describe("First outcome direction (default all)"),
      excludeSettled: z.boolean().optional().describe("Exclude first outcome prices at or below 1% or at or above 99%"),
      limit: z.number().int().min(0).max(500).optional().describe("Rows (default 20, 0 for summary only)"),
    },
    buildArgv: (a) => scanArgv("movers", a, [
      "window", "minLiquidity", "minVolume", "minChangePct", "direction", "excludeSettled", "limit",
    ]),
  },
  {
    name: "pm_book",
    description:
      "Read-only live CLOB orderbook for a Polymarket market slug or outcome token ID. Shows spread and ±1%/±2%/±5% depth around mid for uncrossed, two-sided books. Optionally simulate buy or sell VWAP and slippage in USDC or shares. Excludes fees and gas.",
    schema: {
      target: safeString("market slug or token id"),
      outcome: z.string().max(128)
        .refine(v => !!v.trim() && !v.trimStart().startsWith("-") && !/[\p{Cc}\p{Zl}\p{Zp};]/u.test(v),
          { message: "Invalid outcome label or index" })
        .optional().describe("Market slug only. Outcome label or zero-based index (default 0)"),
      side: z.enum(["buy", "sell"]).optional().describe("Simulation side (default buy)"),
      amount: z.number().positive().optional().describe("USDC to spend or target proceeds, exclusive with shares"),
      shares: z.number().positive().optional().describe("Outcome shares, exclusive with amount"),
      levels: z.number().int().min(0).max(50).optional().describe("Displayed levels per side (default 5)"),
    },
    buildArgv: (a) => {
      if (a.amount !== undefined && a.shares !== undefined)
        throw new ToolArgumentError("amount and shares are mutually exclusive");
      if (a.outcome !== undefined && /^\d+$/.test(String(a.target)))
        throw new ToolArgumentError("outcome requires a market slug");
      if (a.side !== undefined && a.amount === undefined && a.shares === undefined)
        throw new ToolArgumentError("side requires amount or shares");
      const argv = ["book", String(a.target)];
      for (const key of ["outcome", "side", "amount", "shares", "levels"]) {
        if (a[key] !== undefined) argv.push("--" + key, cliValue(a[key]));
      }
      return [...argv, "--json"];
    },
  },
  {
    name: "pm_updown",
    description:
      "Crypto up/down market fields for an event slug (e.g. btc-updown-15m-1779796800).",
    schema: { slug: safeString("event slug").describe("Gamma event slug") },
    buildArgv: (a) => ["updown", String(a.slug), "--json"],
  },
  {
    name: "pm_leaderboard",
    description: "Profit leaderboard snapshot (read-only, no local snapshot writes).",
    schema: {},
    buildArgv: () => ["lb"],
  },
  {
    name: "pm_redeem_watchdog",
    description: "Redeemable-position status for a 0x address — no signing, read-only.",
    schema: { address: safeString("address").describe("0x proxy wallet address") },
    buildArgv: (a) => ["redeem", String(a.address)],
  },
  {
    name: "pm_v2_check",
    description: "V2 CTF readiness diagnostics (contract/infra alignment FAQ checks).",
    schema: {},
    buildArgv: () => ["v2-check"],
  },
  {
    name: "pm_rate_limits",
    description: "Known Polymarket API rate limits registry (local, no network).",
    schema: {},
    buildArgv: () => ["limits"],
  },
];
