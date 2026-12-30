import { fetchGammaMarkets } from "./index.ts";
import { amount, basisPoints, type GammaRecord, isRecord, parseArray, text } from "./events.ts";

export type EndingSort = "soonest" | "liquidity" | "volume";
export type EndingOptions = {
  hours?: number;
  minLiquidity?: number;
  minProb?: number;
  maxProb?: number;
  sort?: EndingSort;
  limit?: number;
};
export type EndingFetchParams = {
  endDateMin: string;
  endDateMax: string;
  minLiquidity: number;
  sort: EndingSort;
};
export type EndingDeps = {
  fetchMarkets?: (params: EndingFetchParams) => Promise<unknown[]>;
  now?: () => Date | number;
};
export type EndingMarketRow = {
  marketSlug: string;
  eventSlug: string | null;
  question: string;
  endDate: string;
  hoursToClose: number;
  leadingOutcome: string;
  leadingPrice: number;
  yesPrice: number | null;
  noPrice: number | null;
  spreadBps: number | null;
  liquidity: number;
  volume24hr: number | null;
  acceptingOrders: boolean | null;
};
type EndingCandidate = Omit<EndingMarketRow, "endDate" | "hoursToClose"> & { endMs: number };

export type EndingScanResult = {
  summary: Required<EndingOptions> & {
    asOf: string;
    marketsScanned: number;
    possiblyTruncated: boolean;
    matchedCount: number;
    returnedCount: number;
    skippedExpiredCount: number;
    skippedOutsideHorizonCount: number;
    skippedLowLiquidityCount: number;
    skippedUncontestedCount: number;
    notes: string[];
  };
  rows: EndingMarketRow[];
};

export function endingOptions({
  hours = 72, minLiquidity = 5000, minProb = 0.05, maxProb = 0.95, sort = "soonest", limit = 20,
}: Omit<EndingOptions, "sort"> & { sort?: string }): Required<EndingOptions> {
  if (!Number.isFinite(hours) || hours <= 0) throw new Error("--hours must be a positive finite number");
  if (hours > 8760) throw new Error("--hours cannot exceed 8760");
  if (!Number.isFinite(minLiquidity) || minLiquidity < 0)
    throw new Error("--min-liquidity requires a non-negative finite number");
  if (!Number.isFinite(minProb) || minProb < 0 || minProb > 1) throw new Error("--min-prob must be between 0 and 1");
  if (!Number.isFinite(maxProb) || maxProb < 0 || maxProb > 1) throw new Error("--max-prob must be between 0 and 1");
  if (minProb > maxProb) throw new Error("--min-prob cannot exceed --max-prob");
  if (sort !== "soonest" && sort !== "liquidity" && sort !== "volume")
    throw new Error("--sort must be soonest, liquidity or volume");
  if (!Number.isSafeInteger(limit) || limit < 0) throw new Error("--limit requires a non-negative integer");
  return { hours, minLiquidity, minProb, maxProb, sort, limit };
}

const requestLimit = 500;
// Gamma has returned 100 rows with more available at offset 100 despite limit=500.
const observedPageLimit = 100;

export function fetchGammaEndingMarkets({ endDateMin, endDateMax, minLiquidity, sort }: EndingFetchParams) {
  const order = { soonest: "endDate", liquidity: "liquidityNum", volume: "volume24hr" }[sort];
  return fetchGammaMarkets({
    active: true, closed: false, end_date_min: endDateMin, end_date_max: endDateMax,
    ...(minLiquidity > 0 ? { liquidity_num_min: minLiquidity } : {}),
    limit: requestLimit, order, ascending: sort === "soonest",
  });
}

function outcomePrices(market: GammaRecord) {
  const labels = parseArray(market.outcomes)?.map(text);
  const prices = parseArray(market.outcomePrices)?.map(p => amount(p, 1));
  if (!labels || labels.length < 2 || labels.some(label => !label) || prices?.length !== labels.length ||
      !prices.every(p => p != null)) return null;
  const leader = prices.reduce((best, p, i) => p > prices[best] ? i : best, 0);
  const names = labels.map(label => label.toLowerCase());
  if (new Set(names).size !== names.length) return null;
  const binary = names.length === 2 && names.includes("yes") && names.includes("no");
  return {
    leadingOutcome: labels[leader], leadingPrice: prices[leader],
    yesPrice: binary ? prices[names.indexOf("yes")] : null,
    noPrice: binary ? prices[names.indexOf("no")] : null,
  };
}

function spreadBps(market: GammaRecord) {
  const bid = amount(market.bestBid, 1);
  const ask = amount(market.bestAsk, 1);
  if (bid == null || ask == null || ask <= bid) return null;
  const mid = (bid + ask) / 2;
  return mid > 0 ? basisPoints((ask - bid) / mid) : null;
}

function compareMarkets(a: EndingCandidate, b: EndingCandidate, sort: EndingSort) {
  const time = a.endMs - b.endMs;
  const liquidity = b.liquidity - a.liquidity;
  const volume = (b.volume24hr ?? -1) - (a.volume24hr ?? -1);
  const primary = sort === "volume" ? volume || liquidity || time :
    sort === "liquidity" ? liquidity || time || volume : time || liquidity || volume;
  return primary || a.marketSlug.localeCompare(b.marketSlug);
}

export async function scanEnding(options: EndingOptions = {}, deps: EndingDeps = {}): Promise<EndingScanResult> {
  const filters = endingOptions(options);
  const { hours, minLiquidity, minProb, maxProb, sort, limit } = filters;
  const nowMs = new Date((deps.now ?? Date.now)()).getTime();
  const asOf = new Date(nowMs).toISOString();
  const horizon = nowMs + hours * 3_600_000;
  const endDateMax = new Date(horizon).toISOString();
  const markets = await (deps.fetchMarkets ?? fetchGammaEndingMarkets)({
    endDateMin: asOf, endDateMax, minLiquidity, sort,
  });
  if (!Array.isArray(markets)) throw new Error("Gamma markets response must be an array");
  const matched: EndingCandidate[] = [];
  let skippedExpiredCount = 0, skippedOutsideHorizonCount = 0;
  let skippedLowLiquidityCount = 0, skippedUncontestedCount = 0;
  for (const market of markets) {
    if (!isRecord(market) || market.closed === true || market.active === false) continue;
    const endMs = Date.parse(text(market.endDate) || text(market.end_date));
    if (!Number.isFinite(endMs)) continue;
    if (endMs <= nowMs) { skippedExpiredCount++; continue; }
    if (endMs > horizon) { skippedOutsideHorizonCount++; continue; }
    const liquidity = amount(market.liquidityNum) ?? amount(market.liquidity);
    if (liquidity == null || liquidity < minLiquidity) { skippedLowLiquidityCount++; continue; }
    const prices = outcomePrices(market);
    if (!prices) continue;
    const contestedPrice = prices.yesPrice ?? prices.leadingPrice;
    if (contestedPrice < minProb || contestedPrice > maxProb) { skippedUncontestedCount++; continue; }
    const parent = Array.isArray(market.events) ? market.events[0] : null;
    const marketSlug = text(market.slug);
    matched.push({
      marketSlug, eventSlug: (isRecord(parent) && text(parent.slug)) || text(market.eventSlug) || null,
      question: text(market.question) || text(market.title) || marketSlug,
      endMs,
      ...prices, spreadBps: spreadBps(market), liquidity, volume24hr: amount(market.volume24hr),
      acceptingOrders: typeof market.acceptingOrders === "boolean" ? market.acceptingOrders : null,
    });
  }
  matched.sort((a, b) => compareMarkets(a, b, sort));
  const rows = matched.slice(0, limit).map(({ endMs, ...row }) => ({
    ...row, endDate: new Date(endMs).toISOString(),
    hoursToClose: Number(((endMs - nowMs) / 3_600_000).toFixed(4)),
  }));
  const possiblyTruncated = markets.length >= observedPageLimit;
  return {
    summary: {
      asOf, ...filters, marketsScanned: markets.length, possiblyTruncated,
      matchedCount: matched.length, returnedCount: rows.length,
      skippedExpiredCount, skippedOutsideHorizonCount, skippedLowLiquidityCount, skippedUncontestedCount,
      notes: [
        `Requests one Gamma page (limit ${requestLimit}). Scheduled end dates can change.`,
        ...(possiblyTruncated ? ["Warning: Gamma may have truncated the page. Additional matching markets may exist."] : []),
        "The probability band applies to Yes for Yes/No markets and the leading outcome otherwise.",
      ],
    },
    rows,
  };
}
