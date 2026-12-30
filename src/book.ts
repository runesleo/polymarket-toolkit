import { fetchClobBook, fetchGammaMarkets } from "./index.ts";

export type OrderOptions = { side?: "buy" | "sell"; amount?: number; shares?: number };
export type BookOptions = OrderOptions & { target: string; outcome?: string; levels?: number };
export type BookDeps = {
  fetchMarkets?: typeof fetchGammaMarkets;
  fetchBook?: typeof fetchClobBook;
};
export type BookLevel = { price: number; size: number };

const round = (n: number) => Number(n.toPrecision(15));
const note = "Read-only live snapshot. Quotes exclude trading fees, gas, hidden liquidity and subsequent order changes.";

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function positive(value: unknown) {
  if (typeof value === "string" && /^(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(value.trim()))
    value = Number(value);
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null;
}

// Kahan summation keeps small fills from losing precision across many levels.
class Sum {
  value = 0;
  private correction = 0;

  add(n: number) {
    const adjusted = n - this.correction;
    const next = this.value + adjusted;
    this.correction = (next - this.value) - adjusted;
    this.value = next;
  }
}

function levels(rows: unknown[], descending: boolean) {
  const sizes = new Map<number, Sum>();
  for (const row of rows) {
    if (!isRecord(row)) continue;
    const price = positive(row.price);
    const size = positive(row.size);
    if (price == null || price > 1 || size == null) continue;
    const sum = sizes.get(price) ?? new Sum();
    sum.add(size);
    sizes.set(price, sum);
  }
  const result = Array.from(sizes, ([price, sum]) => ({ price, size: round(sum.value) }));
  return result.sort((a, b) => descending ? b.price - a.price : a.price - b.price);
}

function totals(rows: BookLevel[]) {
  const shares = new Sum(), usdc = new Sum();
  for (const { price, size } of rows) {
    shares.add(size);
    usdc.add(price * size);
  }
  return { shares: round(shares.value), usdc: round(usdc.value), levels: rows.length };
}

export function normalizeBook(raw: unknown) {
  if (!isRecord(raw) || !Array.isArray(raw.bids) || !Array.isArray(raw.asks))
    throw new Error("CLOB book must contain bids and asks arrays");
  const bids = levels(raw.bids, true);
  const asks = levels(raw.asks, false);
  const bestBid = bids.at(0)?.price ?? null;
  const bestAsk = asks.at(0)?.price ?? null;
  const mid = bestBid != null && bestAsk != null ? round((bestBid + bestAsk) / 2) : null;
  const spread = bestBid != null && bestAsk != null ? round(bestAsk - bestBid) : null;
  const bid = totals(bids);
  const ask = totals(asks);
  const crossed = bestBid != null && bestAsk != null && bestBid >= bestAsk;
  // A locked or crossed market has no reliable midpoint for quoting depth.
  const depthBands = crossed || mid == null || mid <= 0 ? [] : [1, 2, 5].map(pct => {
    const low = round(mid * (1 - pct / 100));
    const high = round(mid * (1 + pct / 100));
    const inBand = ({ price }: BookLevel) => price >= low && price <= high;
    const b = totals(bids.filter(inBand));
    const a = totals(asks.filter(inBand));
    return {
      pct, bidShares: b.shares, bidUsdc: b.usdc, bidLevels: b.levels,
      askShares: a.shares, askUsdc: a.usdc, askLevels: a.levels,
    };
  });
  return {
    bids, asks, bestBid, bestAsk, mid, spread,
    spreadCents: spread == null ? null : Math.round(round(spread * 10000)) / 100,
    spreadBps: spread == null || !mid ? null : Math.round(round(spread / mid * 10000)),
    crossed,
    bidLevels: bid.levels, totalBidShares: bid.shares, totalBidUsdc: bid.usdc,
    askLevels: ask.levels, totalAskShares: ask.shares, totalAskUsdc: ask.usdc,
    tickSize: positive(raw.tick_size), minOrderSize: positive(raw.min_order_size),
    negRisk: typeof raw.neg_risk === "boolean" ? raw.neg_risk : null,
    timestamp: typeof raw.timestamp === "string" || typeof raw.timestamp === "number" ? raw.timestamp : null,
    depthBands,
  };
}

function validateOrder({ side, amount, shares }: OrderOptions) {
  if (side !== undefined && side !== "buy" && side !== "sell") throw new Error("--side must be buy or sell");
  if (amount !== undefined && shares !== undefined) throw new Error("--amount and --shares are mutually exclusive");
  for (const [key, value] of Object.entries({ amount, shares })) {
    if (value !== undefined && (!Number.isFinite(value) || value <= 0))
      throw new Error(`--${key} requires a positive number`);
  }
}

export function validateBookOptions(options: BookOptions) {
  validateOrder(options);
  const { target, outcome, levels = 5 } = options;
  if (!target.trim()) throw new Error("Expected a market slug or token id");
  if (outcome !== undefined && !outcome.trim()) throw new Error("--outcome cannot be empty");
  if (outcome !== undefined && /^-[\d.]/.test(outcome.trim())) throw new Error("--outcome cannot be negative");
  if (outcome !== undefined && /^\d+$/.test(target.trim())) throw new Error("--outcome requires a market slug");
  if (!Number.isInteger(levels) || levels < 0 || levels > 50) throw new Error("--levels requires an integer from 0 to 50");
}

const crossedWarning = "Crossed book: best bid is at or above best ask.";

export function simulateOrder(book: ReturnType<typeof normalizeBook>, options: OrderOptions) {
  validateOrder(options);
  const { side = "buy", amount, shares } = options;
  const requested = amount ?? shares;
  if (requested == null) throw new Error("Simulation requires --amount or --shares");
  const inputMode = amount == null ? "shares" : "usdc";
  const buy = side === "buy";
  const rows = buy ? book.asks : book.bids;
  const best = buy ? book.bestAsk : book.bestBid;
  const shareSum = new Sum(), usdcSum = new Sum();
  let unfilled = requested, levelsConsumed = 0;
  let worstFillPrice: number | null = null;
  for (const { price, size } of rows) {
    const capacity = inputMode === "usdc" ? price * size : size;
    const taken = Math.min(unfilled, capacity);
    shareSum.add(inputMode === "usdc" ? taken / price : taken);
    usdcSum.add(inputMode === "usdc" ? taken : taken * price);
    worstFillPrice = price;
    levelsConsumed++;
    unfilled = requested - (inputMode === "usdc" ? usdcSum.value : shareSum.value);
    // Avoid consuming another level for floating-point dust on an exact fill.
    if (unfilled <= requested * Number.EPSILON * levelsConsumed) {
      unfilled = 0;
      break;
    }
  }
  const filledShares = shareSum.value;
  const totalUsdc = usdcSum.value;
  const warnings: string[] = [];
  if (book.crossed) warnings.push(crossedWarning);
  if (!rows.length) warnings.push(`Empty opposing book: no ${buy ? "asks" : "bids"}.`);
  else if (unfilled > 0) warnings.push("Partial fill: insufficient depth.");
  if (filledShares > 0 && book.minOrderSize != null && filledShares + 1e-9 < book.minOrderSize)
    warnings.push(`Fill below min_order_size of ${book.minOrderSize} shares.`);
  const vwap = filledShares > 0 ? round(totalUsdc / filledShares) : null;
  const referencePrice = book.mid ?? best;
  function slippage(reference: number | null) {
    if (vwap == null || !reference) return null;
    const delta = round(buy ? vwap - reference : reference - vwap);
    return round(delta / reference * 10000);
  }
  const impact = slippage(referencePrice);
  return {
    side, inputMode, requested, filledShares: round(filledShares), totalUsdc: round(totalUsdc),
    unfilled: round(unfilled), fullyFilled: unfilled === 0, levelsConsumed, vwap, worstFillPrice, referencePrice,
    slippageVsMidBps: slippage(book.mid), slippageVsBestBps: slippage(best),
    priceImpactPct: impact == null ? null : round(impact / 100), warnings,
  };
}

function parseArray(value: unknown): unknown[] {
  if (typeof value === "string") {
    try { value = JSON.parse(value); } catch { return []; }
  }
  return Array.isArray(value) ? value : [];
}

async function resolveMarket(slug: string, outcome: string, fetchMarkets: typeof fetchGammaMarkets) {
  const markets = await fetchMarkets({ slug });
  if (!Array.isArray(markets)) throw new Error("Gamma markets response must be an array");
  const market = markets.filter(isRecord).find(m => m.slug === slug);
  if (!market) return null;
  const labels = parseArray(market.outcomes).map(v => typeof v === "string" ? v.trim() : "");
  const tokens = parseArray(market.clobTokenIds);
  if (!labels.length || labels.length !== tokens.length || labels.includes(""))
    throw new Error(`Invalid outcomes or token ids for ${slug}`);
  const index = /^\d+$/.test(outcome) ? Number(outcome) : labels.findIndex(l => l.toLowerCase() === outcome.toLowerCase());
  if (!labels[index]) throw new Error(`Unknown outcome "${outcome}". Available outcomes: ${labels.join(", ")}`);
  const tokenId = tokens[index];
  if (typeof tokenId !== "string" || !/^\d+$/.test(tokenId)) throw new Error(`Invalid token id for ${labels[index]}`);
  return { slug, question: typeof market.question === "string" ? market.question : "", outcome: labels[index], index, tokenId };
}

export async function getBook(options: BookOptions, deps: BookDeps = {}) {
  validateBookOptions(options);
  const target = options.target.trim();
  const { levels = 5, outcome = "0" } = options;
  const direct = /^\d+$/.test(target);
  const market = direct ? null : await resolveMarket(target, outcome.trim(), deps.fetchMarkets ?? fetchGammaMarkets);
  if (!direct && !market) return { found: false, target, market: null, book: null };
  const tokenId = market?.tokenId ?? target;
  const snapshot = normalizeBook(await (deps.fetchBook ?? fetchClobBook)(tokenId));
  const simulation = options.amount == null && options.shares == null ? null : simulateOrder(snapshot, options);
  const book = { ...snapshot, bids: snapshot.bids.slice(0, levels), asks: snapshot.asks.slice(0, levels) };
  const notes = snapshot.crossed && !simulation ? [crossedWarning, note] : [note];
  return { found: true, target, market, tokenId, book, simulation, notes };
}
