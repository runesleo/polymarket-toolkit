import { parseArgs } from "node:util";
import { fetchGammaMarketsKeyset, scanRewards, type FetchMarkets, type RewardOptions } from "../../rewards.ts";
import { printJson } from "../util.ts";

export function parseRewardArgs(args: string[]): RewardOptions & { json: boolean } {
  // Give a direct error for negative values before parseArgs treats them as flags.
  for (const [i, arg] of args.entries()) {
    if (/^--(pages|limit|min-rate|max-min-size)$/.test(arg) && /^-[\d.]/.test(args[i + 1]))
      throw new Error(`${arg} cannot be negative`);
  }
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      json: { type: "boolean", default: false },
      pages: { type: "string" },
      limit: { type: "string" },
      "min-rate": { type: "string" },
      "max-min-size": { type: "string" },
      sort: { type: "string", default: "rate" },
    },
  });
  if (positionals.length > 1) throw new Error("Expected at most one market slug");
  const slug = positionals[0]?.trim();
  if (slug === "") throw new Error("Market slug cannot be empty");
  if (values.sort !== "rate" && values.sort !== "pool-per-liquidity")
    throw new Error("--sort must be rate or pool-per-liquidity");

  function numeric(key: "pages" | "limit" | "min-rate" | "max-min-size") {
    const raw = values[key];
    if (raw === undefined) return undefined;
    const count = key === "pages" || key === "limit";
    const pattern = count ? /^\d+$/ : /^(?:\d+\.?\d*|\.\d+)$/;
    const n = pattern.test(raw) ? Number(raw) : NaN;
    if (!Number.isFinite(n) ||
        (count && !Number.isSafeInteger(n)) || (key === "pages" && n === 0)) {
      const expected = key === "pages" ? "a positive integer or all" :
        count ? "a non-negative integer" : "a non-negative number";
      throw new Error(`--${key} requires ${expected}`);
    }
    return n;
  }

  return {
    json: values.json, slug, sort: values.sort,
    pages: values.pages === "all" ? "all" : numeric("pages"), limit: numeric("limit"),
    minRate: numeric("min-rate"), maxMinSize: numeric("max-min-size"),
  };
}

function format(n: number | null, digits = 2) {
  if (n == null) return "—";
  return n.toLocaleString("en-US", n > 0 && n < 10 ** -digits
    ? { maximumSignificantDigits: 3 }
    : { maximumFractionDigits: digits });
}

export async function runRewards(argv: string[], fetchMarkets: FetchMarkets = fetchGammaMarketsKeyset) {
  const options = parseRewardArgs(argv);
  const { summary, rows } = await scanRewards(fetchMarkets, options);
  if (options.json) return printJson({ summary, rows });

  console.log(`LP rewards · ${summary.asOf} UTC · read-only Gamma snapshot`);
  const order = options.slug ? "Slug lookup" : "24h volume descending";
  console.log(`${order} · keyset pages ${summary.pagesFetched}/${summary.pageBudget} · ${summary.scope}`);
  console.log(
    `${summary.marketsScanned} scanned · ${summary.rewardedCount} rewarded · ` +
    `$${format(summary.totalDailyPool)}/day total · ${summary.matchedCount} matched`,
  );
  if (summary.incomplete) console.log(`INCOMPLETE · ${summary.incompleteReason}${summary.volumeSelectedSample ? " · volume-selected sample" : ""}`);
  if (summary.closed) console.log(`${options.slug} is closed · closed markets are not scanned for rewards`);
  else if (options.slug && !summary.marketsScanned) console.log(`Market not found · ${options.slug}`);
  else if (options.slug && !summary.rewardedCount)
    console.log(`${options.slug} · no active liquidity reward`);
  else if (!summary.matchedCount && options.limit !== 0) console.log("No rewards match the display filters.");

  for (const row of rows) {
    console.log(
      `$${format(row.dailyRate)}/day · min ${row.minSize ?? "—"} shares · ` +
      `max from midpoint ${row.maxSpreadCents ?? "—"}¢ · bid-ask spread ${row.spreadCents ?? "—"}¢ · ` +
      `liq $${format(row.liquidity, 0)} · pool/1k $${format(row.poolPer1kLiquidity, 4)} · ` +
      `${row.acceptingOrders === false ? "[NOT ACCEPTING ORDERS] " : ""}${row.question}`,
    );
    console.log(`  slug: ${row.slug}`);
    if (options.slug) {
      for (const c of row.rewardConfigs)
        console.log(`  $${format(c.rate)}/day · ${c.startDate ?? "open"} through ${c.endDate ?? "open"}`);
    }
  }
  console.log("Pool/1k is the daily pool per $1,000 of displayed liquidity, a crowding proxy only.");
  console.log("It is not an APY or expected payout. Maker scores and competing qualifying orders determine payouts.");
}
