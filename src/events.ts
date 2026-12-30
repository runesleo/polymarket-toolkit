import { fetchGammaEventsBySlug, GAMMA_API_BASE, pmGetJson } from "./index.ts";

export type GammaRecord = Record<string, unknown>;
export function isRecord(value: unknown): value is GammaRecord {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function finiteDecimal(value: unknown): number | null {
  if (typeof value === "string" && /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(value.trim()))
    value = Number(value);
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export function amount(value: unknown, max = Infinity): number | null {
  const n = finiteDecimal(value);
  return n != null && n >= 0 && n <= max ? n : null;
}

export function parseArray(value: unknown): unknown[] | null {
  if (typeof value === "string") {
    try { value = JSON.parse(value); } catch { return null; }
  }
  return Array.isArray(value) ? value : null;
}

function yesPrice(market: GammaRecord) {
  const prices = parseArray(market.outcomePrices);
  if (prices?.length !== 2) return null;
  if (market.outcomes == null) return amount(prices[0], 1);

  const labels = parseArray(market.outcomes);
  if (labels?.length !== 2) return null;
  const index = labels.findIndex(label => text(label).toLowerCase() === "yes");
  return index === -1 ? null : amount(prices[index], 1);
}

export const text = (value: unknown) => typeof value === "string" ? value.trim() : "";
export const round = (n: number) => Number(n.toPrecision(15));

export const basisPoints = (delta: number) => Math.round(Number((delta * 10000).toFixed(6)));

export function outcomeData(market: GammaRecord) {
  const labels = parseArray(market.outcomes)?.map(text);
  if (!labels || labels.length < 2 || labels.some(label => !label)) return null;
  const names = labels.map(label => label.toLowerCase());
  if (new Set(names).size !== names.length) return null;
  const binary = names.length === 2 && names.includes("yes") && names.includes("no");
  const prices = parseArray(market.outcomePrices)?.map(p => amount(p, 1));
  return {
    labels,
    yesIndex: binary ? names.indexOf("yes") : null,
    prices: prices?.length === labels.length && prices.every(p => p != null) ? prices : null,
  };
}

export function outcomePrices(market: GammaRecord) {
  const data = outcomeData(market);
  if (!data?.prices) return null;
  const { labels, prices, yesIndex } = data;
  return {
    labels, prices,
    yesPrice: yesIndex === null ? null : prices[yesIndex],
    noPrice: yesIndex === null ? null : prices[1 - yesIndex],
  };
}

export function spreadBps(market: GammaRecord) {
  const bid = amount(market.bestBid, 1);
  const ask = amount(market.bestAsk, 1);
  if (bid == null || ask == null || ask <= bid) return null;
  const mid = (bid + ask) / 2;
  return mid > 0 ? basisPoints((ask - bid) / mid) : null;
}

export function stats(row: GammaRecord) {
  return {
    slug: text(row.slug),
    volume24hr: amount(row.volume24hr),
    liquidity: amount(row.liquidityNum) ?? amount(row.liquidity),
  };
}

export function marketQuotes(market: GammaRecord) {
  const bestBid = amount(market.bestBid, 1);
  const bestAsk = amount(market.bestAsk, 1);
  const spread = bestBid != null && bestAsk != null && bestAsk >= bestBid
    ? round(bestAsk - bestBid) : null;
  return {
    bestBid, bestAsk, spread,
    spreadCents: spread == null ? null : Number((spread * 100).toFixed(4)),
    acceptingOrders: typeof market.acceptingOrders === "boolean" ? market.acceptingOrders : null,
  };
}

function outcome(market: GammaRecord) {
  const question = text(market.question);
  const groupItemTitle = text(market.groupItemTitle);
  const fields = stats(market);
  return {
    ...fields, question, groupItemTitle,
    label: groupItemTitle || question || fields.slug || "Unnamed outcome",
    yesPrice: yesPrice(market),
    ...marketQuotes(market),
  };
}

export const bundleNote = "Any gross ask underround is before trading fees, gas, merge mechanics and depth beyond top-of-book.";
export const overlapNote = "Non-NegRisk outcomes may not be mutually exclusive. Sums above $1 are informational, not arbitrage.";

export function analyzeEvent(event: GammaRecord) {
  const markets = Array.isArray(event.markets) ? event.markets.filter(isRecord) : [];
  const closedOutcomesCount = markets.filter(m => m.closed === true).length;
  const outcomes = markets.filter(m => m.active !== false && m.closed !== true).map(outcome)
    .sort((a, b) => (b.yesPrice ?? -1) - (a.yesPrice ?? -1) ||
      (b.volume24hr ?? -1) - (a.volume24hr ?? -1) || a.label.localeCompare(b.label));

  function completeSum(key: "yesPrice" | "bestAsk" | "bestBid") {
    if (!outcomes.length) return null;
    let sum = 0;
    for (const row of outcomes) {
      const value = row[key];
      if (value == null) return null;
      sum += value;
    }
    return round(sum);
  }

  const yesPriceSum = completeSum("yesPrice");
  const crossed = outcomes.some(({ bestBid, bestAsk }) =>
    bestBid != null && bestAsk != null && bestBid > bestAsk);
  const yesAskSum = crossed ? null : completeSum("bestAsk");
  const yesBidSum = crossed ? null : completeSum("bestBid");
  const negRisk = event.negRisk === true;
  const notes = negRisk ? [bundleNote] : [overlapNote, bundleNote];
  if (crossed) notes.push("Crossed quotes (best bid above best ask) prevent computing bundle bid and ask sums.");
  return {
    ...stats(event), title: text(event.title), negRisk, mutuallyExclusiveAssumed: negRisk,
    totalMarkets: markets.length, activeOutcomesCount: outcomes.length, closedOutcomesCount,
    inactiveOutcomesCount: markets.length - outcomes.length - closedOutcomesCount,
    pricedOutcomesCount: outcomes.filter(o => o.yesPrice != null).length,
    completeAskQuotes: yesAskSum != null, completeBidQuotes: yesBidSum != null,
    completeQuotes: yesAskSum != null && yesBidSum != null,
    yesPriceSum, yesAskSum, yesBidSum,
    overroundBps: yesPriceSum == null ? null : basisPoints(yesPriceSum - 1),
    askOverroundBps: yesAskSum == null ? null : basisPoints(yesAskSum - 1),
    bidUnderroundBps: yesBidSum == null ? null : basisPoints(1 - yesBidSum),
    notes,
    outcomes,
  };
}

export type EventOptions = {
  slug?: string;
  limit?: number;
  minVolume24hr?: number;
  negRiskOnly?: boolean;
  sort?: "volume" | "overround" | "outcomes";
};

function eventRecords(response: unknown): GammaRecord[] {
  if (!Array.isArray(response)) throw new Error("Gamma events response must be an array");
  return response.filter(isRecord);
}

export function analyzeEventScan(response: unknown, options: EventOptions = {}) {
  const { limit = 15, minVolume24hr = 0, negRiskOnly = false, sort = "volume" } = options;
  const events = eventRecords(response);
  const multi = events.map(analyzeEvent).filter(e => e.activeOutcomesCount >= 2);
  function score(e: ReturnType<typeof analyzeEvent>) {
    if (sort === "overround") return e.overroundBps == null ? -1 : Math.abs(e.overroundBps);
    if (sort === "outcomes") return e.activeOutcomesCount;
    return e.volume24hr ?? -1;
  }
  const matched = multi.filter(e => (e.volume24hr ?? 0) >= minVolume24hr && (!negRiskOnly || e.negRisk))
    .sort((a, b) => score(b) - score(a));
  return {
    summary: {
      eventsScanned: events.length, multiOutcomeCount: multi.length, matchedCount: matched.length,
      sort, minVolume24hr, negRiskOnly, limit, notes: negRiskOnly ? [bundleNote] : [overlapNote, bundleNote],
    },
    rows: matched.slice(0, limit).map(({ outcomes, ...event }) => ({ ...event, topOutcome: outcomes[0] })),
  };
}

export async function fetchGammaActiveEvents(limit = 100) {
  const url = new URL(`${GAMMA_API_BASE}/events`);
  url.search = new URLSearchParams({
    active: "true", closed: "false", limit: String(limit), order: "volume24hr", ascending: "false",
  }).toString();
  return pmGetJson<unknown[]>(url);
}

export type EventDeps = {
  fetchEventsBySlug?: typeof fetchGammaEventsBySlug;
  fetchEvents?: typeof fetchGammaActiveEvents;
};

export async function scanEvents(options: EventOptions = {}, deps: EventDeps = {}) {
  const { slug } = options;
  if (slug) {
    const events = await (deps.fetchEventsBySlug ?? fetchGammaEventsBySlug)(slug);
    const match = eventRecords(events).find(e => e.slug === slug);
    return { found: match != null, slug, event: match ? analyzeEvent(match) : null };
  }
  return analyzeEventScan(await (deps.fetchEvents ?? fetchGammaActiveEvents)(100), options);
}
