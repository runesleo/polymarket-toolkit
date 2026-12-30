import { fetchGammaMarkets } from "./index.ts";
import {
  amount, analyzeEvent, fetchGammaActiveEvents, type GammaRecord,
  isRecord, marketQuotes, parseArray, round, stats, text,
} from "./events.ts";

export type ArbOptions = {
  limit?: number;
  minEdgeBps?: number;
  minLiquidity?: number;
  type?: "all" | "negrisk" | "binary";
};

export function fetchGammaActiveMarkets(limit = 200) {
  return fetchGammaMarkets({ active: true, closed: false, limit, order: "volume24hr", ascending: false });
}

export type ArbDeps = {
  fetchEvents?: typeof fetchGammaActiveEvents;
  fetchMarkets?: typeof fetchGammaActiveMarkets;
};

function active(row: GammaRecord) {
  return row.active !== false && row.closed !== true;
}

function records(response: unknown, source: string) {
  if (!Array.isArray(response)) throw new Error(`Gamma ${source} response must be an array`);
  return response.filter(isRecord).filter(active);
}

function exactBps(delta: number) {
  const bps = Number((delta * 10000).toFixed(6));
  return bps === 0 ? 0 : bps;
}

function deviation(priceSum: number) {
  const edgeBps = exactBps(priceSum - 1);
  const direction = edgeBps < 0 ? "underround" : edgeBps > 0 ? "overround" : "fair";
  return { priceSum, edgeBps, absEdgeBps: Math.abs(edgeBps), direction };
}

function negRiskRow(event: GammaRecord) {
  if (event.negRisk !== true) return null;
  const e = analyzeEvent(event);
  if (e.closedOutcomesCount > 0 || e.inactiveOutcomesCount > 0) return "partial" as const;
  if (e.activeOutcomesCount < 2 || e.yesPriceSum == null) return null;
  const haltedOutcomesCount = e.outcomes.filter(o => o.acceptingOrders === false).length;
  const acceptingOrders = haltedOutcomesCount > 0 ? false :
    e.outcomes.every(o => o.acceptingOrders === true) ? true : null;
  const { label, yesPrice } = e.outcomes[0];
  return {
    type: "negrisk" as const, slug: e.slug, title: e.title,
    liquidity: e.liquidity, volume24hr: e.volume24hr,
    ...deviation(e.yesPriceSum),
    askSum: e.yesAskSum, askEdgeBps: e.yesAskSum == null ? null : exactBps(e.yesAskSum - 1),
    // Unlike pm event's bid discount, every edge here measures sum minus $1.
    bidSum: e.yesBidSum, bidEdgeBps: e.yesBidSum == null ? null : exactBps(e.yesBidSum - 1),
    completeOutcomes: true, closedOutcomesCount: e.closedOutcomesCount, inactiveOutcomesCount: e.inactiveOutcomesCount,
    haltedOutcomesCount, acceptingOrders, completeQuotes: e.completeQuotes && haltedOutcomesCount === 0,
    outcomeCount: e.activeOutcomesCount, topOutcome: { label, yesPrice },
  };
}

function binaryRow(market: GammaRecord) {
  const labels = parseArray(market.outcomes)?.map(text);
  const prices = parseArray(market.outcomePrices)?.map(p => amount(p, 1));
  if (labels?.length !== 2 || !labels[0] || !labels[1] || prices?.length !== 2) return null;
  const [p0, p1] = prices;
  if (p0 == null || p1 == null) return null;
  const priceSum = round(p0 + p1);
  const { bestBid, bestAsk, spreadCents } = marketQuotes(market);
  return {
    type: "binary" as const, title: text(market.question),
    ...deviation(priceSum),
    outcomeCount: 2, outcomes: [{ label: labels[0], price: p0 }, { label: labels[1], price: p1 }],
    bestBid, bestAsk, spreadCents,
  };
}

function scanBinaries(markets: GammaRecord[], events: GammaRecord[]) {
  type Entry = ReturnType<typeof stats> & {
    row: ReturnType<typeof binaryRow>;
    eventSlug: string | null;
    halted: boolean;
    seenAcceptingTrue: boolean;
  };
  const entries: Entry[] = [];
  const bySlug = new Map<string, Entry>();
  const byId = new Map<string, Entry>();

  // Prefer the standalone snapshot, but recover missing prices or parent slugs from events.
  function add(market: GammaRecord, parentSlug = "") {
    const { slug, liquidity, volume24hr } = stats(market);
    const id = typeof market.id === "number" ? String(market.id) : text(market.id);
    let entry = bySlug.get(slug) ?? byId.get(id);
    if (!entry) {
      entry = { row: null, slug, liquidity, volume24hr, eventSlug: null, halted: false, seenAcceptingTrue: false };
      entries.push(entry);
    }
    if (slug) bySlug.set(slug, entry);
    if (id) byId.set(id, entry);
    const parent = Array.isArray(market.events) ? market.events[0] : null;
    entry.slug ||= slug;
    entry.eventSlug = parentSlug || entry.eventSlug || (isRecord(parent) && text(parent.slug)) || null;
    entry.halted ||= market.acceptingOrders === false;
    entry.seenAcceptingTrue ||= market.acceptingOrders === true;
    entry.liquidity ??= liquidity;
    entry.volume24hr ??= volume24hr;
    entry.row ??= binaryRow(market);
  }

  for (const market of markets) add(market);
  for (const event of events) {
    if (!Array.isArray(event.markets)) continue;
    for (const market of event.markets) {
      if (isRecord(market) && active(market)) add(market, text(event.slug));
    }
  }
  const binaries = entries.flatMap(({ row, halted, seenAcceptingTrue, ...metadata }) => row ? [{
    ...row, ...metadata, title: row.title || metadata.slug,
    acceptingOrders: halted ? false : seenAcceptingTrue ? true : null,
  }] : []);
  return { marketsScanned: entries.length, binaries };
}

export function analyzeArbScan(eventData: unknown, marketData: unknown, options: ArbOptions = {}) {
  const { type = "all", minEdgeBps = 50, minLiquidity = 1000, limit = 20 } = options;
  const events = type === "binary" ? [] : records(eventData, "events");
  const bundles = events.map(negRiskRow);
  const skippedPartialNegRiskCount = bundles.filter(row => row === "partial").length;
  const negRisk = bundles.filter(row => row != null && row !== "partial");
  const { marketsScanned, binaries } = type === "negrisk"
    ? { marketsScanned: 0, binaries: [] }
    : scanBinaries(records(marketData, "markets"), events);
  const matched = [...negRisk, ...binaries]
    .filter(row => row.absEdgeBps >= minEdgeBps && (row.liquidity ?? 0) >= minLiquidity)
    .sort((a, b) => b.absEdgeBps - a.absEdgeBps ||
      (b.liquidity ?? -1) - (a.liquidity ?? -1) ||
      (b.volume24hr ?? -1) - (a.volume24hr ?? -1) || a.slug.localeCompare(b.slug));
  const negRiskMatched = matched.filter(row => row.type === "negrisk").length;
  return {
    summary: {
      eventsScanned: events.length, marketsScanned, negRiskCandidates: negRisk.length, skippedPartialNegRiskCount,
      binaryCandidates: binaries.length, matchedCount: matched.length, negRiskMatched,
      binaryMatched: matched.length - negRiskMatched, type, minEdgeBps, minLiquidity, limit,
      notes: [
        "Edges show gross implied-probability deviation from $1.00 before trading fees, gas, merge/split mechanics and orderbook depth beyond top-of-book.",
        "All signed edges (including bids) measure sum minus $1.00.",
        "Non-NegRisk multi-outcome events are excluded because outcomes may not be mutually exclusive.",
        "Partial NegRisk bundles with closed or inactive outcomes are excluded because the remaining outcomes may not pay $1 in total.",
        "Use pm book to verify executable depth.",
      ],
    },
    rows: matched.slice(0, limit),
  };
}

export async function scanArb(options: ArbOptions = {}, deps: ArbDeps = {}) {
  const [events, markets] = await Promise.all([
    options.type === "binary" ? [] : (deps.fetchEvents ?? fetchGammaActiveEvents)(100),
    options.type === "negrisk" ? [] : (deps.fetchMarkets ?? fetchGammaActiveMarkets)(200),
  ]);
  return analyzeArbScan(events, markets, options);
}
