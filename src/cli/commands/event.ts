import { parseArgs } from "node:util";
import { scanEvents, type EventDeps, type EventOptions } from "../../events.ts";
import { printJson } from "../util.ts";

export function parseEventArgs(args: string[]): EventOptions & { json: boolean } {
  for (const [i, arg] of args.entries()) {
    if (/^--(limit|min-volume)$/.test(arg) && /^-[\d.]/.test(args[i + 1]))
      throw new Error(`${arg} cannot be negative`);
  }
  const { values, positionals } = parseArgs({
    args, allowPositionals: true,
    options: {
      json: { type: "boolean", default: false },
      limit: { type: "string" },
      "min-volume": { type: "string" },
      "neg-risk-only": { type: "boolean" },
      sort: { type: "string" },
    },
  });
  if (positionals.length > 1) throw new Error("Expected at most one event slug");
  const slug = positionals[0]?.trim();
  if (slug === "") throw new Error("Event slug cannot be empty");
  for (const key of ["limit", "min-volume", "neg-risk-only", "sort"] as const) {
    if (slug && values[key] !== undefined) throw new Error(`Event slug cannot be combined with --${key}`);
  }
  const sort = values.sort ?? "volume";
  if (sort !== "volume" && sort !== "overround" && sort !== "outcomes")
    throw new Error("--sort must be volume, overround or outcomes");
  const volume = values["min-volume"];
  if (volume !== undefined && (!/^(?:\d+\.?\d*|\.\d+)$/.test(volume) || !Number.isFinite(Number(volume))))
    throw new Error("--min-volume requires a non-negative number");
  const limit = values.limit;
  if (limit !== undefined && (!/^\d+$/.test(limit) || !Number.isSafeInteger(Number(limit))))
    throw new Error("--limit requires a non-negative integer");
  return {
    slug, sort, json: values.json, negRiskOnly: values["neg-risk-only"] ?? false,
    limit: limit === undefined ? undefined : Number(limit),
    minVolume24hr: volume === undefined ? undefined : Number(volume),
  };
}

const money = (n: number | null) => n == null ? "—" : "$" + n.toLocaleString("en-US", { maximumFractionDigits: 2 });
const percent = (n: number | null) => n == null ? "—" : (100 * n).toFixed(2) + "%";
function sum(value: number | null, bps: number | null) {
  return value == null || bps == null ? "—" : `${value.toFixed(4)} (${bps > 0 ? "+" : ""}${bps} bps)`;
}

export async function runEvent(argv: string[], deps: EventDeps = {}) {
  const options = parseEventArgs(argv);
  const result = await scanEvents(options, deps);
  if (options.json) return printJson(result);
  if ("event" in result) {
    const e = result.event;
    if (!e) return console.log(`Event not found · ${result.slug}`);
    console.log(`${e.title} · ${e.slug} · NegRisk ${e.negRisk ? "yes" : "no"}`);
    console.log(`24h volume ${money(e.volume24hr)} · liquidity ${money(e.liquidity)} · ` +
      `${e.activeOutcomesCount} active · ${e.closedOutcomesCount} closed · ${e.inactiveOutcomesCount} inactive`);
    console.log(`YES sum ${sum(e.yesPriceSum, e.overroundBps)} · Ask sum ${sum(e.yesAskSum, e.askOverroundBps)} · ` +
      `Bid sum ${sum(e.yesBidSum, e.bidUnderroundBps)} · bid bps measure discount to $1`);
    for (const o of e.outcomes) {
      console.log(`${percent(o.yesPrice)} · ${o.label} · bid ${o.bestBid ?? "—"} · ask ${o.bestAsk ?? "—"} · ` +
        `spread ${o.spreadCents == null ? "—" : o.spreadCents + "¢"} · 24h ${money(o.volume24hr)}` +
        (o.acceptingOrders === false ? " [NOT ACCEPTING ORDERS]" : ""));
    }
    console.log(e.notes.join(" "));
    return;
  }
  const { summary, rows } = result;
  console.log(`Event scan · ${summary.eventsScanned} scanned · ${summary.multiOutcomeCount} multi-outcome · ` +
    `${summary.matchedCount} matched · sorted by ${summary.sort}`);
  for (const [i, e] of rows.entries()) {
    console.log(`${i + 1}. ${e.title} [${e.negRisk ? "NegRisk" : "non-NegRisk"}] · ${e.activeOutcomesCount} active · ` +
      `24h ${money(e.volume24hr)} · YES sum ${sum(e.yesPriceSum, e.overroundBps)} · ` +
      `Ask sum ${sum(e.yesAskSum, e.askOverroundBps)} · Bid sum ${sum(e.yesBidSum, e.bidUnderroundBps)} · ` +
      `top ${e.topOutcome.label} ${percent(e.topOutcome.yesPrice)} · ${e.slug}`);
  }
  console.log(summary.notes.join(" "));
}
