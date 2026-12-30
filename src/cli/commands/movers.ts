import { parseArgs } from "node:util";
import { moversOptions, scanMovers, type MoversDeps, type MoversOptions } from "../../movers.ts";
import { money, percent, printJson } from "../util.ts";

export function parseMoversArgs(args: string[]): MoversOptions & { json: boolean } {
  for (const [i, arg] of args.entries()) {
    if (/^--(min-liquidity|min-volume|min-change-pct|limit)$/.test(arg) && /^-[\d.]/.test(args[i + 1]))
      throw new Error(`${arg} cannot be negative`);
  }
  const { values, positionals } = parseArgs({
    args, allowPositionals: true,
    options: {
      json: { type: "boolean", default: false },
      window: { type: "string" },
      "min-liquidity": { type: "string" },
      "min-volume": { type: "string" },
      "min-change-pct": { type: "string" },
      direction: { type: "string" },
      "exclude-settled": { type: "boolean" },
      limit: { type: "string" },
    },
  });
  if (positionals.length) throw new Error("pm movers does not accept positional arguments");
  if (values.limit !== undefined && !/^\d+$/.test(values.limit))
    throw new Error("--limit requires a non-negative integer");
  function decimal(key: "min-liquidity" | "min-volume" | "min-change-pct") {
    const value = values[key];
    if (value === undefined) return undefined;
    if (!/^(?:\d+\.?\d*|\.\d+)$/.test(value)) throw new Error(`--${key} requires a non-negative number`);
    return Number(value);
  }
  const options = moversOptions({
    window: values.window, minLiquidity: decimal("min-liquidity"), minVolume: decimal("min-volume"),
    minChangePct: decimal("min-change-pct"), direction: values.direction, excludeSettled: values["exclude-settled"],
    limit: values.limit === undefined ? undefined : Number(values.limit),
  });
  return { ...options, json: values.json };
}

export async function runMovers(argv: string[], deps: MoversDeps = {}) {
  const options = parseMoversArgs(argv);
  const result = await scanMovers(options, deps);
  if (options.json) return printJson(result);
  const { summary, rows } = result;
  console.log(`Movers ${summary.window} · ${summary.marketsScanned} markets scanned · ${summary.matchedCount} matched · ${summary.returnedCount} shown`);
  for (const [i, row] of rows.entries()) {
    const move = row.priceChange !== 0 && row.priceChangePct === 0
      ? `${row.direction === "up" ? "+" : "-"}<0.01pp`
      : `${row.priceChangePct > 0 ? "+" : ""}${row.priceChangePct}pp`;
    console.log(`${i + 1}. ${move} · ${row.question}`);
    const spread = row.spreadBps == null ? "" : ` · spread ${row.spreadBps} bps`;
    console.log(`   ${row.primaryOutcome} ${percent(row.previousPrice)} → ${percent(row.primaryPrice)}${spread}` +
      ` · liquidity ${money(row.liquidity)} · 24h volume ${money(row.volume24hr)}` +
      (row.acceptingOrders === false ? " [NOT ACCEPTING ORDERS]" : "") + ` · ${row.marketSlug}`);
  }
  for (const note of summary.notes) console.log(note);
}
