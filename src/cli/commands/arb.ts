import { parseArgs } from "node:util";
import { scanArb, type ArbDeps, type ArbOptions } from "../../arb.ts";
import { money, percent, printJson, sum as formatSum } from "../util.ts";

export function parseArbArgs(args: string[]): ArbOptions & { json: boolean } {
  for (const [i, arg] of args.entries()) {
    if (/^--(limit|min-edge-bps|min-liquidity)$/.test(arg) && /^-[\d.]/.test(args[i + 1]))
      throw new Error(`${arg} cannot be negative`);
  }
  const { values, positionals } = parseArgs({
    args, allowPositionals: true,
    options: {
      json: { type: "boolean", default: false },
      limit: { type: "string" },
      "min-edge-bps": { type: "string" },
      "min-liquidity": { type: "string" },
      type: { type: "string" },
    },
  });
  if (positionals.length) throw new Error("pm arb does not accept positional arguments");
  const type = values.type ?? "all";
  if (type !== "all" && type !== "negrisk" && type !== "binary")
    throw new Error("--type must be all, negrisk or binary");
  const limit = values.limit;
  if (limit !== undefined && (!/^\d+$/.test(limit) || !Number.isSafeInteger(Number(limit))))
    throw new Error("--limit requires a non-negative integer");
  function minimum(key: "min-edge-bps" | "min-liquidity") {
    const value = values[key];
    if (value === undefined) return undefined;
    if (!/^(?:\d+\.?\d*|\.\d+)$/.test(value) || !Number.isFinite(Number(value)))
      throw new Error(`--${key} requires a non-negative number`);
    return Number(value);
  }
  return {
    type, json: values.json, limit: limit === undefined ? undefined : Number(limit),
    minEdgeBps: minimum("min-edge-bps"), minLiquidity: minimum("min-liquidity"),
  };
}

function sum(value: number | null, bps: number | null) {
  return formatSum(value, bps == null ? null : Number(bps.toFixed(2)));
}

export async function runArb(argv: string[], deps: ArbDeps = {}) {
  const options = parseArbArgs(argv);
  const result = await scanArb(options, deps);
  if (options.json) return printJson(result);
  const { summary, rows } = result;
  console.log(`Arb scan · ${summary.eventsScanned} events · ${summary.marketsScanned} markets · ` +
    `${summary.matchedCount} matched (${summary.negRiskMatched} NegRisk, ${summary.binaryMatched} binary)` +
    (summary.skippedPartialNegRiskCount > 0 ? ` · ${summary.skippedPartialNegRiskCount} partial NegRisk skipped` : ""));
  for (const [i, row] of rows.entries()) {
    console.log(`${i + 1}. [${row.type.toUpperCase()}] ${row.direction.toUpperCase()} · sum ${sum(row.priceSum, row.edgeBps)} · ${row.title || row.slug}`);
    const details = row.type === "negrisk"
      ? `${row.outcomeCount} outcomes · Ask sum ${sum(row.askSum, row.askEdgeBps)} · Bid sum ${sum(row.bidSum, row.bidEdgeBps)}` +
        (row.haltedOutcomesCount > 0 ? ` [${row.haltedOutcomesCount} HALTED]` : "")
      : row.outcomes.map(o => `${o.label} ${percent(o.price)}`).join(" · ") +
        ` · spread ${row.spreadCents == null ? "—" : row.spreadCents + "¢"}` +
        (row.acceptingOrders === false ? " [NOT ACCEPTING ORDERS]" : "");
    console.log(`   ${details} · liquidity ${money(row.liquidity)} · 24h volume ${money(row.volume24hr)} · ${row.slug}`);
  }
  console.log(summary.notes.join(" "));
}
