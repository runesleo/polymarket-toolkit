import { fetchGammaMarkets } from "./index.ts";
import { finiteDecimal, isRecord, outcomePrices, round, spreadBps, stats, text } from "./events.ts";

export type MoverWindow = "1h" | "1d" | "1w" | "1m";
export type MoverDirection = "all" | "up" | "down";
export type MoversOptions = {
  window?: MoverWindow;
  minLiquidity?: number;
  minVolume?: number;
  minChangePct?: number;
  direction?: MoverDirection;
  excludeSettled?: boolean;
  limit?: number;
};
export type MoversFetchParams = { minLiquidity: number };
export type MoversDeps = {
  fetchMarkets?: (params: MoversFetchParams) => Promise<unknown[]>;
  now?: () => Date | number;
};
export type MoverMarketRow = {
  marketSlug: string;
  eventSlug: string | null;
  question: string;
  endDate: string | null;
  primaryOutcome: string;
  primaryPrice: number;
  yesPrice: number | null;
  noPrice: number | null;
  priceChange: number;
  priceChangePct: number;
  absChangePct: number;
  previousPrice: number | null;
  direction: "up" | "down" | "flat";
  spreadBps: number | null;
  liquidity: number;
  volume24hr: number | null;
  acceptingOrders: boolean | null;
};
export type MoversScanResult = {
  summary: Required<MoversOptions> & {
    asOf: string;
    marketsScanned: number;
    possiblyTruncated: boolean;
    matchedCount: number;
    returnedCount: number;
    skippedMissingChangeCount: number;
    skippedLowLiquidityCount: number;
    skippedLowVolumeCount: number;
    skippedSettledCount: number;
    skippedSmallMoveCount: number;
    skippedDirectionCount: number;
    notes: string[];
  };
  rows: MoverMarketRow[];
};

export function moversOptions({
  window = "1d", minLiquidity = 5000, minVolume = 1000, minChangePct = 5,
  direction = "all", excludeSettled = false, limit = 20,
}: Omit<MoversOptions, "window" | "direction"> & { window?: string; direction?: string } = {}): Required<MoversOptions> {
  if (window !== "1h" && window !== "1d" && window !== "1w" && window !== "1m")
    throw new Error("--window must be 1h, 1d, 1w or 1m");
  if (!Number.isFinite(minLiquidity) || minLiquidity < 0)
    throw new Error("--min-liquidity requires a non-negative finite number");
  if (!Number.isFinite(minVolume) || minVolume < 0)
    throw new Error("--min-volume requires a non-negative finite number");
  if (!Number.isFinite(minChangePct) || minChangePct < 0 || minChangePct > 100)
    throw new Error("--min-change-pct must be between 0 and 100");
  if (direction !== "all" && direction !== "up" && direction !== "down")
    throw new Error("--direction must be all, up or down");
  if (typeof excludeSettled !== "boolean") throw new Error("--exclude-settled must be a boolean");
  if (!Number.isSafeInteger(limit) || limit < 0) throw new Error("--limit requires a non-negative integer");
  return { window, minLiquidity, minVolume, minChangePct, direction, excludeSettled, limit };
}

const changeFields = {
  "1h": "oneHourPriceChange", "1d": "oneDayPriceChange",
  "1w": "oneWeekPriceChange", "1m": "oneMonthPriceChange",
};
const normalizeZero = (value: number) => value === 0 ? 0 : value;
const requestLimit = 500;
// Gamma can cap a 500-row request at 100 markets.
const observedPageLimit = 100;

export function fetchGammaMoverMarkets({ minLiquidity }: MoversFetchParams) {
  return fetchGammaMarkets({
    active: true, closed: false, ...(minLiquidity > 0 ? { liquidity_num_min: minLiquidity } : {}),
    limit: requestLimit, order: "volume24hr", ascending: false,
  });
}

export async function scanMovers(options: MoversOptions = {}, deps: MoversDeps = {}): Promise<MoversScanResult> {
  const filters = moversOptions(options);
  const { window, minLiquidity, minVolume, minChangePct, direction, excludeSettled, limit } = filters;
  const asOf = new Date((deps.now ?? Date.now)()).toISOString();
  const markets = await (deps.fetchMarkets ?? fetchGammaMoverMarkets)({ minLiquidity });
  if (!Array.isArray(markets)) throw new Error("Gamma markets response must be an array");
  const seen = new Set<string>();
  const matched: MoverMarketRow[] = [];
  let skippedMissingChangeCount = 0, skippedLowLiquidityCount = 0, skippedLowVolumeCount = 0;
  let skippedSettledCount = 0, skippedSmallMoveCount = 0, skippedDirectionCount = 0;
  for (const market of markets) {
    if (!isRecord(market) || market.closed === true || market.active === false) continue;
    const { slug: marketSlug, liquidity, volume24hr } = stats(market);
    if (!marketSlug) continue;
    const id = text(market.id) || text(market.conditionId) || text(market.condition_id);
    const key = id ? `id:${id}` : `slug:${marketSlug}`;
    if (seen.has(key)) continue;
    const change = finiteDecimal(market[changeFields[window]]);
    if (change == null || Math.abs(change) > 1) { skippedMissingChangeCount++; continue; }
    const outcomes = outcomePrices(market);
    if (!outcomes) continue;
    const { labels, prices, yesPrice, noPrice } = outcomes;
    const primaryPrice = prices[0];
    if (liquidity == null || liquidity < minLiquidity) { skippedLowLiquidityCount++; continue; }
    if ((volume24hr ?? 0) < minVolume) { skippedLowVolumeCount++; continue; }
    if (excludeSettled && (primaryPrice <= 0.01 || primaryPrice >= 0.99)) { skippedSettledCount++; continue; }
    const priceChange = normalizeZero(round(change));
    if (minChangePct > 0 && (priceChange === 0 || Math.abs(priceChange) * 100 < minChangePct * (1 - 1e-12))) {
      skippedSmallMoveCount++;
      continue;
    }
    if ((direction === "up" && priceChange <= 0) || (direction === "down" && priceChange >= 0)) {
      skippedDirectionCount++;
      continue;
    }
    seen.add(key);
    const priceChangePct = normalizeZero(Number((priceChange * 100).toFixed(2)));
    const previous = primaryPrice - priceChange;
    const endMs = Date.parse(text(market.endDate) || text(market.end_date));
    const parent = Array.isArray(market.events) ? market.events[0] : null;
    matched.push({
      marketSlug, eventSlug: (isRecord(parent) && text(parent.slug)) || text(market.eventSlug) || null,
      question: text(market.question) || text(market.title) || marketSlug,
      endDate: Number.isFinite(endMs) ? new Date(endMs).toISOString() : null,
      primaryOutcome: labels[0], primaryPrice, yesPrice, noPrice,
      priceChange, priceChangePct, absChangePct: Math.abs(priceChangePct),
      previousPrice: previous >= -1e-9 && previous <= 1 + 1e-9
        ? Number(Math.max(0, Math.min(1, previous)).toFixed(4)) : null,
      direction: priceChange > 0 ? "up" : priceChange < 0 ? "down" : "flat",
      spreadBps: spreadBps(market), liquidity, volume24hr,
      acceptingOrders: typeof market.acceptingOrders === "boolean" ? market.acceptingOrders : null,
    });
  }
  matched.sort((a, b) => Math.abs(b.priceChange) - Math.abs(a.priceChange) ||
    (b.volume24hr ?? -1) - (a.volume24hr ?? -1) || b.liquidity - a.liquidity ||
    a.marketSlug.localeCompare(b.marketSlug));
  const rows = matched.slice(0, limit);
  const possiblyTruncated = markets.length >= observedPageLimit;
  return {
    summary: {
      asOf, ...filters, marketsScanned: markets.length, possiblyTruncated,
      matchedCount: matched.length, returnedCount: rows.length,
      skippedMissingChangeCount, skippedLowLiquidityCount, skippedLowVolumeCount,
      skippedSettledCount, skippedSmallMoveCount, skippedDirectionCount,
      notes: [
        `Requests one Gamma page (limit ${requestLimit}) ordered by descending 24h volume.`,
        ...(possiblyTruncated ? ["Warning: Gamma may have truncated the page. Additional matching markets may exist."] : []),
        `Gamma's ${changeFields[window]} tracks the primary (first) outcome. Moves are shown in percentage points (pp).`,
      ],
    },
    rows,
  };
}
