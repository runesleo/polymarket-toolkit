import { parseArgs } from "node:util";
import { endingOptions, scanEnding, type EndingDeps, type EndingOptions } from "../../ending.ts";
import { money, percent, printJson } from "../util.ts";

export function parseEndingArgs(args: string[]): EndingOptions & { json: boolean } {
  for (const [i, arg] of args.entries()) {
    if (/^--(hours|min-liquidity|min-prob|max-prob|limit)$/.test(arg) && /^-[\d.]/.test(args[i + 1]))
      throw new Error(`${arg} cannot be negative`);
  }
  const { values, positionals } = parseArgs({
    args, allowPositionals: true,
    options: {
      json: { type: "boolean", default: false },
      hours: { type: "string" },
      "min-liquidity": { type: "string" },
      "min-prob": { type: "string" },
      "max-prob": { type: "string" },
      sort: { type: "string" },
      limit: { type: "string" },
    },
  });
  if (positionals.length) throw new Error("pm ending does not accept positional arguments");
  if (values.limit !== undefined && !/^\d+$/.test(values.limit))
    throw new Error("--limit requires a non-negative integer");
  function decimal(key: "hours" | "min-liquidity" | "min-prob" | "max-prob") {
    const value = values[key];
    if (value === undefined) return undefined;
    if (!/^(?:\d+\.?\d*|\.\d+)$/.test(value)) throw new Error(`--${key} requires a non-negative number`);
    return Number(value);
  }
  const options = endingOptions({
    hours: decimal("hours"), minLiquidity: decimal("min-liquidity"),
    minProb: decimal("min-prob"), maxProb: decimal("max-prob"), sort: values.sort,
    limit: values.limit === undefined ? undefined : Number(values.limit),
  });
  return { ...options, json: values.json };
}

export async function runEnding(argv: string[], deps: EndingDeps = {}) {
  const options = parseEndingArgs(argv);
  const result = await scanEnding(options, deps);
  if (options.json) return printJson(result);
  const { summary, rows } = result;
  console.log(`Ending within ${summary.hours}h · ${summary.marketsScanned} markets scanned · ${summary.matchedCount} matched · ${summary.returnedCount} shown`);
  for (const [i, row] of rows.entries()) {
    console.log(`${i + 1}. ${row.hoursToClose}h to close · ${row.question}`);
    const label = row.yesPrice == null ? row.leadingOutcome : "Yes";
    const spread = row.spreadBps == null ? "" : ` · spread ${row.spreadBps} bps`;
    console.log(`   ${label} ${percent(row.yesPrice ?? row.leadingPrice)}${spread} · liquidity ${money(row.liquidity)} · 24h volume ${money(row.volume24hr)}` +
      (row.acceptingOrders === false ? " [NOT ACCEPTING ORDERS]" : "") + ` · ${row.marketSlug}`);
  }
  for (const note of summary.notes) console.log(note);
}
