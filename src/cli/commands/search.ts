import { parseArgs } from "node:util";
import { searchEvents, searchOptions, type SearchDeps } from "../../search.ts";
import { money, percent, printJson } from "../util.ts";

export function parseSearchArgs(args: string[]) {
  for (const [i, arg] of args.entries()) {
    if (arg === "--") break;
    if (/^--(limit|page|markets)$/.test(arg) && /^-[\d.]/.test(args[i + 1]))
      throw new Error(`${arg} requires a positive integer`);
  }
  const { values, positionals, tokens } = parseArgs({
    args, allowPositionals: true, tokens: true,
    options: {
      status: { type: "string" }, sort: { type: "string" }, limit: { type: "string" },
      page: { type: "string" }, markets: { type: "string" }, json: { type: "boolean", default: false },
    },
  });
  const seen = new Set<string>();
  for (const token of tokens) {
    if (token.kind !== "option" || token.value === undefined) continue;
    if (seen.has(token.name)) throw new Error(`Duplicate option --${token.name}`);
    seen.add(token.name);
  }
  function integer(key: "limit" | "page" | "markets") {
    const value = values[key];
    if (value === undefined) return undefined;
    if (!/^\d+$/.test(value)) throw new Error(`--${key} requires a positive integer`);
    return Number(value);
  }
  const options = searchOptions({
    query: positionals.join(" "), status: values.status, sort: values.sort,
    limit: integer("limit"), page: integer("page"), markets: integer("markets"),
  });
  return { ...options, json: values.json };
}

export async function runSearch(argv: string[], deps: SearchDeps = {}) {
  const { json, ...options } = parseSearchArgs(argv);
  const result = await searchEvents(options, deps);
  if (json) return printJson(result);
  const { summary, rows } = result;
  console.log(`Search "${summary.query}" · ${summary.status} · page ${summary.page} · ${rows.length} shown of ${summary.totalResults}` +
    (summary.hasMore ? " · more available" : ""));
  for (const [i, row] of rows.entries()) {
    console.log(`${i + 1}. ${row.title} · ${row.eventSlug} · closed: ${row.closed ?? "unknown"}`);
    console.log(`   volume ${money(row.volume)} · liquidity ${money(row.liquidity)} · ends ${row.endDate ?? "—"}`);
    for (const leader of row.leaders) {
      const outcome = leader.label === leader.outcomeLabel ? "" : ` (${leader.outcomeLabel})`;
      const selector = leader.outcomeIndex === 0 ? "" : ` --outcome ${leader.outcomeIndex}`;
      console.log(`   ${leader.label}${outcome} ${percent(leader.price)} · ${leader.marketSlug}${selector}${leader.closed ? " [closed]" : ""}`);
    }
  }
  for (const note of summary.notes) console.log(note);
}
