import { GAMMA_API_BASE, pmGetJson } from "./index.ts";

/** Gamma liquidity rewards, evaluated on one UTC calendar day for the entire scan. */
type Market = Record<string, unknown>;

function isRecord(value: unknown): value is Market {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function amount(value: unknown, max = Infinity): number | null {
  if (typeof value === "string" && /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(value.trim())) value = Number(value);
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= max
    ? value : null;
}

function validDay(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) && date.toISOString().startsWith(value);
}

type RewardConfig = { startDate: string | null; endDate: string | null; rate: number };

export function rewardRow(market: unknown, asOf: string) {
  if (!isRecord(market) || market.closed === true || market.active === false ||
      !Array.isArray(market.clobRewards)) return null;

  const rewardConfigs: RewardConfig[] = [];
  let dailyRate = 0;
  for (const config of market.clobRewards) {
    if (!isRecord(config)) continue;
    const { startDate, endDate } = config;
    const rate = amount(config.rewardsDailyRate);
    if (!rate || (startDate != null && (!validDay(startDate) || startDate > asOf)) ||
        (endDate != null && (!validDay(endDate) || endDate < asOf))) continue;
    rewardConfigs.push({ startDate: startDate ?? null, endDate: endDate ?? null, rate });
    dailyRate += rate;
  }
  if (!dailyRate || !Number.isFinite(dailyRate)) return null;

  const bestBid = amount(market.bestBid, 1);
  const bestAsk = amount(market.bestAsk, 1);
  const spread = bestBid != null && bestAsk != null && bestAsk >= bestBid
    ? Number((bestAsk - bestBid).toPrecision(15)) : null;
  const spreadCents = spread == null ? null : Number((spread * 100).toPrecision(15));
  const maxSpreadCents = amount(market.rewardsMaxSpread);
  const liquidity = amount(market.liquidityNum) ?? amount(market.liquidity);
  return {
    slug: typeof market.slug === "string" ? market.slug : "",
    question: typeof market.question === "string" ? market.question : "",
    conditionId: typeof market.conditionId === "string" ? market.conditionId : null,
    dailyRate,
    minSize: amount(market.rewardsMinSize),
    maxSpreadCents,
    spread,
    spreadCents,
    acceptingOrders: typeof market.acceptingOrders === "boolean" ? market.acceptingOrders : null,
    bestBid,
    bestAsk,
    midpoint: bestBid == null || bestAsk == null ? null : (bestBid + bestAsk) / 2,
    liquidity,
    competitive: amount(market.competitive, 1),
    tickSize: amount(market.orderPriceMinTickSize, 1),
    volume24hr: amount(market.volume24hr),
    marketEndDate: typeof market.endDate === "string" ? market.endDate : null,
    rewardConfigs,
    // Daily pool per $1,000 of displayed liquidity. A rough crowding proxy only.
    // Public data doesn't reveal competing makers' qualifying orders or payout shares.
    poolPer1kLiquidity: liquidity ? amount(dailyRate / liquidity * 1000) : null,
  };
}

type RewardRow = NonNullable<ReturnType<typeof rewardRow>>;
export type RewardOptions = {
  slug?: string;
  pages?: number | "all";
  limit?: number;
  minRate?: number;
  maxMinSize?: number;
  sort?: "rate" | "pool-per-liquidity";
};

type Query = Record<string, string | number | boolean>;
type MarketPage = { markets: unknown[]; next_cursor?: string | null };
export type FetchMarkets = (query: Query) => Promise<MarketPage>;

export const fetchGammaMarketsKeyset: FetchMarkets = async query => {
  const url = new URL(`${GAMMA_API_BASE}/markets/keyset`);
  for (const [key, value] of Object.entries(query)) url.searchParams.set(key, String(value));
  return pmGetJson<MarketPage>(url);
};

function identifier(value: unknown) {
  return typeof value === "string" ? value.trim() : Number.isFinite(value) ? String(value) : "";
}

// Resolve strong links first, including bridges that arrive on later pages.
function reconcileMarkets(records: Market[]) {
  const parents = records.map((_, i) => i);
  const ids = records.map(m => new Set([identifier(m.id)].filter(Boolean)));
  const conditions = records.map(m => new Set([identifier(m.conditionId)].filter(Boolean)));
  const strong = new Map<string, number>();
  const slugs = new Map<string, number[]>();

  function root(i: number) {
    while (parents[i] !== i) {
      parents[i] = parents[parents[i]];
      i = parents[i];
    }
    return i;
  }

  function join(a: number, b: number) {
    a = root(a);
    b = root(b);
    if (a === b) return;
    parents[b] = a;
    for (const id of ids[b]) ids[a].add(id);
    for (const condition of conditions[b]) conditions[a].add(condition);
  }

  records.forEach((market, i) => {
    for (const field of ["id", "conditionId"]) {
      const value = identifier(market[field]);
      if (!value) continue;
      const key = field + ":" + value;
      const previous = strong.get(key);
      if (previous === undefined) strong.set(key, i);
      else join(previous, i);
    }
    const slug = typeof market.slug === "string" ? market.slug.trim() : "";
    if (slug) {
      if (!slugs.has(slug)) slugs.set(slug, []);
      slugs.get(slug)!.push(i);
    }
  });

  // Check whole components so a slug alias cannot bridge conflicting IDs.
  const ignored = new Set<number>();
  for (const slug of [...slugs.keys()].sort()) {
    const group = slugs.get(slug)!;
    const roots = [...new Set(group.map(root))];
    if (roots.length === 1) continue;
    if (new Set(roots.flatMap(i => [...ids[i]])).size > 1 ||
        new Set(roots.flatMap(i => [...conditions[i]])).size > 1) {
      // Slug-only copies cannot be assigned to a particular identified market.
      for (const i of roots) if (!ids[i].size && !conditions[i].size) ignored.add(i);
      continue;
    }
    for (const i of roots) join(roots[0], i);
  }

  function richness(m: Market) {
    const keys = Number(!!identifier(m.id)) + Number(!!identifier(m.conditionId));
    const rewards = Array.isArray(m.clobRewards) ? (m.clobRewards.length ? 2 : 1) : 0;
    return rewards * 3 + keys;
  }

  const best = new Map<number, Market>();
  records.forEach((m, i) => {
    const key = root(i);
    if (ignored.has(key) || (!ids[key].size && !conditions[key].size &&
        !(typeof m.slug === "string" && m.slug.trim()))) return;
    const current = best.get(key);
    if (!current) {
      best.set(key, m);
      return;
    }
    const difference = richness(m) - richness(current) ||
      Object.keys(m).length - Object.keys(current).length;
    // Break equally rich ties deterministically, even across page boundaries.
    if (difference > 0 || (!difference && JSON.stringify(m) > JSON.stringify(current)))
      best.set(key, m);
  });
  return [...best.values()];
}

const ALL_PAGE_CAP = 2000;

export async function scanRewards(
  fetchMarkets: FetchMarkets,
  options: RewardOptions = {},
  asOf = new Date().toISOString().slice(0, 10),
) {
  const slug = options.slug?.trim();
  if (slug === "") throw new Error("Market slug cannot be empty");
  const pageBudget = slug ? 1 : options.pages === "all" ? ALL_PAGE_CAP : options.pages ?? 10;
  const query: Query = slug ? { slug, closed: "any" } : {
    active: true, closed: false, order: "volume24hr", ascending: false, limit: 100,
  };
  const cursors = new Set<string>();
  let cursor: string | undefined;
  const records: Market[] = [];
  let pagesFetched = 0;
  let incompleteReason: string | null = null;

  while (true) {
    let page: MarketPage;
    try {
      page = await fetchMarkets(cursor ? { ...query, after_cursor: cursor } : query);
      if (!Array.isArray(page?.markets) ||
          (page.next_cursor != null && typeof page.next_cursor !== "string"))
        throw new Error("Invalid Gamma keyset page");
    } catch (error) {
      if (!pagesFetched) throw error;
      incompleteReason = error instanceof Error ? error.message : String(error);
      break;
    }
    pagesFetched++;
    for (const market of page.markets) if (isRecord(market)) records.push(market);
    if (!page.next_cursor) break;
    cursor = page.next_cursor;
    if (cursors.has(cursor)) {
      incompleteReason = "Repeated Gamma cursor";
      break;
    }
    cursors.add(cursor);
    if (pagesFetched >= pageBudget) {
      incompleteReason = options.pages === "all" && !slug ? "Safety cap reached" : "Page budget reached";
      break;
    }
  }

  const markets = reconcileMarkets(records);
  const closed = !!slug && markets.length > 0 && markets.every(m => m.closed === true);
  const rewarded = markets.map(m => rewardRow(m, asOf)).filter((row): row is RewardRow => row !== null);
  rewarded.sort((a, b) => a.dailyRate - b.dailyRate);
  const total = rewarded.reduce((sum, row) => sum + row.dailyRate, 0);
  const totalDailyPool = total < 1e-6 ? total : Number(total.toFixed(6));

  const matched = rewarded
    .filter(row => row.dailyRate >= (options.minRate ?? 0) &&
      (options.maxMinSize == null || (row.minSize != null && row.minSize <= options.maxMinSize)))
    .sort((a, b) => {
      if (options.sort === "pool-per-liquidity") {
        const diff = (b.poolPer1kLiquidity ?? -1) - (a.poolPer1kLiquidity ?? -1);
        if (diff) return diff;
      }
      return b.dailyRate - a.dailyRate || a.slug.localeCompare(b.slug) ||
        (a.conditionId ?? "").localeCompare(b.conditionId ?? "") ||
        JSON.stringify(a).localeCompare(JSON.stringify(b));
    });

  return {
    summary: {
      asOf, marketsScanned: closed ? 0 : markets.length, ...(slug ? { closed } : {}),
      rewardedCount: rewarded.length, totalDailyPool, pagesFetched,
      matchedCount: matched.length, pageBudget, pagination: "keyset",
      selectionOrder: slug ? "slug" : "volume24hr desc",
      scope: "Rankings and totals cover only scanned markets",
      volumeSelectedSample: !slug && incompleteReason !== null,
      incomplete: incompleteReason !== null, incompleteReason,
    },
    rows: matched.slice(0, options.limit ?? 20),
  };
}
