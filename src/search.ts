import { GAMMA_API_BASE } from "./index.ts";
import { amount, isRecord, outcomeData, text, type GammaRecord } from "./events.ts";

export type SearchOptions = {
  query: string;
  status?: "active" | "resolved" | "all";
  limit?: number;
  page?: number;
  sort?: "relevance" | "volume" | "liquidity" | "ending";
  markets?: number;
};
export type SearchDeps = { fetch?: typeof fetch };

export function searchOptions({
  query, status = "active", limit = 10, page = 1, sort = "relevance", markets = 3,
}: Omit<SearchOptions, "status" | "sort"> & { status?: string; sort?: string }): Required<SearchOptions> {
  const hasControls = /[\u0000-\u001F\u007F-\u009F]/.test(query);
  query = text(query);
  if (!query || query.length > 200 || hasControls)
    throw new Error("Search query must contain 1–200 characters without control characters");
  if (status !== "active" && status !== "resolved" && status !== "all")
    throw new Error("--status must be active, resolved or all");
  if (sort !== "relevance" && sort !== "volume" && sort !== "liquidity" && sort !== "ending")
    throw new Error("--sort must be relevance, volume, liquidity or ending");
  for (const [key, value] of Object.entries({ limit, markets, page })) {
    if (!Number.isSafeInteger(value) || value < 1) throw new Error(`--${key} requires a positive integer`);
    if (key !== "page" && value > 50) throw new Error(`--${key} cannot exceed 50`);
  }
  if (!Number.isSafeInteger(page * limit)) throw new Error("--page is too large for this limit");
  return { query, status, limit, page, sort, markets };
}

async function fetchPage(options: Required<SearchOptions>, page: number, request: typeof fetch, signal: AbortSignal) {
  const { query, status, limit } = options;
  const url = new URL("/public-search", GAMMA_API_BASE);
  url.searchParams.set("q", query);
  if (status !== "all") url.searchParams.set("events_status", status);
  url.searchParams.set("limit_per_type", String(limit));
  url.searchParams.set("page", String(page));
  const response = await request(url, { signal, headers: { accept: "application/json" } });
  if (!response.ok) throw new Error(`Gamma search HTTP ${response.status} ${response.statusText}`.trim());
  let data: unknown;
  try {
    data = await response.json();
  } catch (error) {
    if (error instanceof SyntaxError) throw new Error("Gamma search returned non-JSON data");
    throw error;
  }
  if (isRecord(data) && data.error) throw new Error(`Gamma search error: ${text(data.error) || "invalid request"}`);
  const invalid = new Error("Unexpected Gamma search response: expected events and pagination");
  if (!isRecord(data) || !isRecord(data.pagination)) throw invalid;
  const { hasMore, totalResults } = data.pagination;
  // Gamma omits the events key for an empty page.
  const events = data.events === undefined && hasMore === false ? [] : data.events;
  if (typeof hasMore !== "boolean" || typeof totalResults !== "number" ||
      !Number.isSafeInteger(totalResults) || totalResults < 0 || !Array.isArray(events) ||
      !events.every(isRecord)) throw invalid;
  return { events, totalResults, hasMore };
}

function normalizeEvent(event: GammaRecord, maxMarkets: number) {
  const eventSlug = text(event.slug);
  const closed = typeof event.closed === "boolean" ? event.closed : null;
  const end = Date.parse(text(event.endDate));
  const markets = Array.isArray(event.markets) ? event.markets.filter(isRecord) : [];
  const leaders = markets.filter(m => closed || m.closed !== true).flatMap(m => {
    const marketSlug = text(m.slug);
    const question = text(m.question) || marketSlug;
    const base = { marketSlug, question, closed: typeof m.closed === "boolean" ? m.closed : null };
    const data = outcomeData(m);
    if (!data) return [];
    const { labels, prices, yesIndex } = data;
    const leader = (outcomeLabel: string, outcomeIndex: number) => ({
      ...base, outcomeLabel, outcomeIndex, price: prices?.[outcomeIndex] ?? null,
      label: yesIndex !== null && markets.length > 1 ? text(m.groupItemTitle) || question : outcomeLabel,
    });
    return yesIndex === null ? labels.map(leader) : [leader(labels[yesIndex], yesIndex)];
  }).sort((a, b) => (b.price ?? -1) - (a.price ?? -1)).slice(0, maxMarkets);
  return {
    eventSlug, title: text(event.title) || eventSlug, closed,
    volume: amount(event.volume), liquidity: amount(event.liquidity),
    endDate: Number.isFinite(end) ? new Date(end).toISOString() : null,
    marketSlugs: markets.map(m => text(m.slug)).filter(Boolean), leaders,
  };
}

export async function searchEvents(input: SearchOptions, deps: SearchDeps = {}) {
  const options = searchOptions(input);
  const { page, limit, status, sort } = options;
  const notes: string[] = [];
  const signal = AbortSignal.timeout(20_000);
  // Without a status Gamma ignores limit_per_type. Translate the requested
  // range to contiguous upstream pages before applying any local ordering.
  const size = status === "all" ? 20 : limit;
  const start = (page - 1) * limit;
  const offset = start % size;
  const first = Math.floor(start / size) + 1;
  const get = (n: number) => fetchPage(options, n, deps.fetch ?? fetch, signal);
  const result = await get(first);
  const { events, totalResults } = result;
  let hasMore = result.hasMore;
  for (let i = 1; hasMore && i * size < offset + limit; i++) {
    const next = await get(first + i);
    events.push(...next.events);
    hasMore = next.hasMore;
  }
  hasMore ||= events.length > offset + limit;
  const pageEvents = events.slice(offset, offset + limit);
  const rows = pageEvents.filter(e => text(e.slug)).map(e => normalizeEvent(e, options.markets));
  const skippedMalformedCount = pageEvents.length - rows.length;
  if (skippedMalformedCount) notes.push(`Skipped ${skippedMalformedCount} event(s) without a usable slug on this page.`);
  if (status === "all") notes.push("No events_status filter. Gamma supplies unfiltered pages of 20 events.");
  if (sort !== "relevance") {
    notes.push(`Sorted by ${sort} client-side on the returned page only.`);
    rows.sort((a, b) => sort === "ending"
      ? (a.endDate ? Date.parse(a.endDate) : Infinity) - (b.endDate ? Date.parse(b.endDate) : Infinity)
      : (b[sort] ?? -1) - (a[sort] ?? -1));
  }
  return { summary: { ...options, totalResults, hasMore, returnedCount: rows.length, skippedMalformedCount, notes }, rows };
}
