import assert from "node:assert/strict";
import test from "node:test";
import { getBook, normalizeBook, simulateOrder, type BookDeps } from "../src/book.ts";
import { parseBookArgs, runBook } from "../src/cli/commands/book.ts";

const raw = {
  bids: [{ price: "0.45", size: "20" }, { price: ".49", size: 10 }],
  asks: [{ price: 0.55, size: "20" }, { price: "0.51", size: "10" }],
  min_order_size: "5", tick_size: "0.01", neg_risk: false, timestamp: "123456",
};
const book = normalizeBook(raw);
const market = { slug: "race", question: "Winner?", outcomes: '["Yes","No"]', clobTokenIds: '["101","102"]' };
const deps: BookDeps = {
  fetchMarkets: async () => [null, { slug: "other" }, market],
  fetchBook: async () => raw,
};

test("CLI defaults and decimal sizes, sides and level bounds", () => {
  const opts = parseBookArgs([" race "]);
  assert.deepEqual([opts.target, opts.side, opts.levels, opts.json], ["race", "buy", 5, false]);
  const sell = parseBookArgs(["race", "--outcome", "No", "--side", "sell", "--amount", ".5", "--levels", "0", "--json"]);
  assert.deepEqual([sell.outcome, sell.side, sell.amount, sell.levels, sell.json], ["No", "sell", 0.5, 0, true]);
  assert.equal(parseBookArgs(["101", "--shares", "1.2", "--levels", "50"]).shares, 1.2);
});

test("CLI rejects invalid or ambiguous targets, flags and sizes", () => {
  for (const args of [[], [" "], ["a", "b"], ["race", "--unknown"], ["race", "--side", "bid"],
    ["101", "--outcome", "Yes"], ["race", "--outcome", " "], ["race", "--outcome=-1"], ["race", "--levels", "51"],
    ["race", "--levels", "1.5"], ["race", "--amount", "1", "--shares", "1"]])
    assert.throws(() => parseBookArgs(args));
  for (const flag of ["--amount", "--shares", "--levels"])
    assert.throws(() => parseBookArgs(["race", flag, "-1"]), /cannot be negative/);
  for (const flag of ["--amount", "--shares"])
    for (const value of ["", "0", "0x10", "1e2", "NaN", "Infinity", "9".repeat(400)])
      assert.throws(() => parseBookArgs(["race", flag, value]), /positive number/);
  for (const side of ["buy", "sell"])
    assert.throws(() => parseBookArgs(["race", "--side", side]), /--side requires --amount or --shares/);
  assert.throws(() => simulateOrder(book, { amount: 5, shares: 1 }), /mutually exclusive/);
});

test("normalize both sides, filter malformed quotes and total the whole book", () => {
  const bad = [null, {}, ...[0, -1, "", true, "NaN", "0x1", Infinity, []].flatMap(value =>
    [{ price: value, size: 2 }, { price: ".2", size: value }]), { price: 1.1, size: 1 }];
  const b = normalizeBook({ ...raw, bids: [...bad, ...raw.bids], asks: [...raw.asks, ...bad] });
  assert.deepEqual(b.bids, [{ price: 0.49, size: 10 }, { price: 0.45, size: 20 }]);
  assert.deepEqual(b.asks, [{ price: 0.51, size: 10 }, { price: 0.55, size: 20 }]);
  assert.deepEqual([b.bestBid, b.bestAsk, b.mid, b.spread, b.spreadCents, b.spreadBps, b.crossed],
    [0.49, 0.51, 0.5, 0.02, 2, 400, false]);
  assert.deepEqual([b.bidLevels, b.totalBidShares, b.totalBidUsdc, b.askLevels, b.totalAskShares, b.totalAskUsdc],
    [2, 30, 13.9, 2, 30, 16.1]);
  assert.deepEqual([b.tickSize, b.minOrderSize, b.negRisk, b.timestamp], [0.01, 5, false, "123456"]);
  assert.throws(() => normalizeBook({ error: "missing" }), /CLOB book/);
});

test("depth is cumulative, includes exact band edges and excludes distant quotes", () => {
  const rows = (prices: number[]) => prices.map(price => ({ price, size: 2 }));
  const b = normalizeBook({ bids: rows([0.49, 0.475, 0.495, 0.47]), asks: rows([0.53, 0.525, 0.505, 0.51]) });
  assert.deepEqual(b.depthBands, [
    { pct: 1, bidShares: 2, bidUsdc: 0.99, bidLevels: 1, askShares: 2, askUsdc: 1.01, askLevels: 1 },
    { pct: 2, bidShares: 4, bidUsdc: 1.97, bidLevels: 2, askShares: 4, askUsdc: 2.03, askLevels: 2 },
    { pct: 5, bidShares: 6, bidUsdc: 2.92, bidLevels: 3, askShares: 6, askUsdc: 3.08, askLevels: 3 },
  ]);
});

test("a 0.60 bid crossing a 0.40 ask has no midpoint depth bands", () => {
  const b = normalizeBook({ bids: [{ price: 0.60, size: 10 }], asks: [{ price: 0.40, size: 20 }] });
  assert.equal(b.crossed, true);
  assert.equal(b.mid, 0.5);
  assert.deepEqual(b.depthBands, []);
});

test("duplicate prices count once for depth, display and execution", async () => {
  const result = await getBook({ target: "101", levels: 1, shares: 14 }, {
    fetchBook: async () => ({
      bids: [...raw.bids, { price: 0.49, size: 3 }],
      asks: [...raw.asks, { price: 0.51, size: 4 }],
    }),
  });
  const b = result.book!;
  assert.deepEqual([b.bidLevels, b.askLevels], [2, 2]);
  assert.deepEqual(b.bids, [{ price: 0.49, size: 13 }]);
  assert.deepEqual(b.asks, [{ price: 0.51, size: 14 }]);
  assert.deepEqual([b.depthBands[1].bidLevels, b.depthBands[1].askLevels], [1, 1]);
  assert.equal(result.simulation?.levelsConsumed, 1);
  assert.equal(result.simulation?.filledShares, 14);
});

test("100 fractional levels fill exactly at the minimum order size", () => {
  const rows = (start: number) => Array.from({ length: 100 }, (_, i) => ({ price: (start + i) / 1000, size: 0.05 }));
  const b = normalizeBook({ bids: rows(400), asks: rows(501), min_order_size: 5 });
  assert.deepEqual([b.totalBidShares, b.totalAskShares], [5, 5]);
  for (const order of [{ shares: 5 }, { amount: 2.7525 }]) {
    const s = simulateOrder(b, order);
    assert.equal(s.levelsConsumed, 100);
    assert.equal(s.filledShares, 5);
    assert.equal(s.totalUsdc, 2.7525);
    assert.equal(s.fullyFilled, true);
    assert.equal(s.unfilled, 0);
    assert.deepEqual(s.warnings, []);
  }
  assert.deepEqual(simulateOrder(b, { shares: 5 - 5e-10 }).warnings, []);
  assert.match(simulateOrder(b, { shares: 5 - 2e-9 }).warnings.join(" "), /min_order_size/);
});

test("locked and crossed books preserve signed spreads and warn", () => {
  for (const price of [0.51, 0.52]) {
    const b = normalizeBook({ ...raw, bids: [{ price, size: 1 }] });
    assert.equal(b.crossed, true);
    assert.deepEqual(b.depthBands, []);
    assert.equal(b.spreadCents, price === 0.51 ? 0 : -1);
    assert.match(simulateOrder(b, { shares: 1 }).warnings.join(" "), /crossed/i);
  }
});

test("buys and sells walk best first and stop midway through the second level in either unit", () => {
  for (const side of ["buy", "sell"] as const) {
    const buy = side === "buy";
    const amount = buy ? 10.6 : 9.4;
    for (const size of [{ amount }, { shares: 20 }]) {
      const s = simulateOrder(book, { side, ...size });
      assert.deepEqual([s.side, s.inputMode, s.requested], [side, size.amount ? "usdc" : "shares", size.amount ?? 20]);
      assert.deepEqual([s.filledShares, s.totalUsdc, s.unfilled, s.fullyFilled, s.levelsConsumed, s.warnings],
        [20, amount, 0, true, 2, []]);
      assert.deepEqual([s.vwap, s.worstFillPrice, s.referencePrice], [buy ? 0.53 : 0.47, buy ? 0.55 : 0.45, 0.5]);
      assert.equal(s.slippageVsMidBps, 600);
      assert.equal(Math.round(s.slippageVsBestBps!), buy ? 392 : 408);
      assert.equal(s.priceImpactPct, 6);
    }
  }
});

test("decimal USDC fills stop at exact boundaries and warn below minimum size", () => {
  const b = normalizeBook({ ...raw, asks: [0.03, 0.07, 0.08].map(price => ({ price, size: 1 })) });
  const s = simulateOrder(b, { amount: 0.1 });
  assert.deepEqual([s.side, s.levelsConsumed, s.worstFillPrice, s.unfilled], ["buy", 2, 0.07, 0]);
  assert.match(s.warnings.join(" "), /min_order_size/);
});

test("partial fills retain remaining input units and use only executed volume", () => {
  const buy = simulateOrder(book, { amount: 20 });
  assert.deepEqual([buy.fullyFilled, buy.unfilled, buy.filledShares, buy.totalUsdc], [false, 3.9, 30, 16.1]);
  assert.match(buy.warnings.join(" "), /insufficient depth/i);
  const sell = simulateOrder(book, { side: "sell", shares: 40 });
  assert.deepEqual([sell.fullyFilled, sell.unfilled, sell.totalUsdc], [false, 10, 13.9]);
  assert.ok(Math.abs(sell.vwap! - 13.9 / 30) < 1e-12);
});

test("one-sided and empty books keep absent quotes and slippage null", () => {
  const b = normalizeBook({ bids: [], asks: raw.asks });
  assert.deepEqual([b.mid, b.spread, b.spreadBps, b.depthBands], [null, null, null, []]);
  const s = simulateOrder(b, { shares: 5 });
  assert.deepEqual([s.referencePrice, s.slippageVsMidBps, s.slippageVsBestBps, s.priceImpactPct], [0.51, null, 0, 0]);
  const empty = simulateOrder(normalizeBook({ bids: [], asks: [] }), { side: "sell", shares: 2 });
  assert.deepEqual([empty.vwap, empty.worstFillPrice, empty.referencePrice, empty.unfilled, empty.levelsConsumed],
    [null, null, null, 2, 0]);
  assert.match(empty.warnings.join(" "), /empty opposing book/i);
});

test("Gamma exact slug lookup resolves labels and indices without shifting malformed arrays", async () => {
  for (const outcome of [undefined, "nO", "1"]) {
    const result = await getBook({ target: "race", outcome }, {
      ...deps, fetchBook: async id => { assert.equal(id, outcome ? "102" : "101"); return raw; },
    });
    assert.equal(result.market?.outcome, outcome ? "No" : "Yes");
  }
  for (const outcome of ["Maybe", "2"])
    await assert.rejects(getBook({ target: "race", outcome }, deps), /Available outcomes: Yes, No/);
  await assert.rejects(getBook({ target: "race" }, {
    ...deps, fetchMarkets: async () => [{ ...market, clobTokenIds: '["101"]' }],
  }), /Invalid outcomes/);
  assert.deepEqual(await getBook({ target: "missing" }, deps), { found: false, target: "missing", market: null, book: null });
});

test("direct token skips Gamma and level limits only affect display", async () => {
  const target = "123456789012345678901234567890";
  const result = await getBook({ target, levels: 0, shares: 20 }, {
    fetchMarkets: async () => assert.fail("unexpected Gamma call"),
    fetchBook: async id => { assert.equal(id, target); return raw; },
  });
  assert.deepEqual([result.book?.asks, result.book?.bids, result.book?.askLevels, result.simulation?.levelsConsumed],
    [[], [], 2, 2]);
});

test("default display keeps the five best quotes on each side", async () => {
  const rows = Array.from({ length: 6 }, (_, i) => ({ price: (i + 1) / 10, size: 1 }));
  const result = await getBook({ target: "101" }, { fetchBook: async () => ({ bids: rows, asks: rows }) });
  assert.deepEqual(result.book?.bids, rows.slice(1).reverse());
  assert.deepEqual(result.book?.asks, rows.slice(0, 5));
  assert.equal(result.simulation, null);
  assert.match(result.notes?.join(" ") ?? "", /crossed/i);
});

test("CLI renders summaries, warnings, JSON and clean missing markets", async t => {
  const lines: string[] = [];
  t.mock.method(console, "log", (line: string) => lines.push(line));
  async function output(...args: string[]) {
    lines.length = 0;
    await runBook(args, deps);
    return lines.join("\n");
  }
  assert.match(await output("race", "--shares", "50"),
    /Winner.*Yes.*101.*49¢.*51¢.*50¢.*400 bps.*±1%.*±2%.*±5%.*Bids.*Asks.*Simulated buy.*VWAP.*slippage.*Partial fill.*fees/s);
  assert.doesNotMatch(await output("101", "--levels", "0"), /Bids ·|Asks ·|Simulated/);
  const json = JSON.parse(await output("race", "--side", "sell", "--amount", "9.4", "--json"));
  assert.deepEqual(json.book, book);
  assert.equal(json.simulation.vwap, 0.47);
  assert.match(await output("missing"), /Market not found.*missing/);
  assert.equal(JSON.parse(await output("missing", "--json")).found, false);
});

test("default fetchers use the public Gamma and CLOB URLs", async t => {
  const urls: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: URL) => {
    urls.push(url.href);
    return Response.json(urls.length === 1 ? [{ ...market, outcomes: ["Yes", "No"], clobTokenIds: ["101", "102"] }] : raw);
  });
  await getBook({ target: "race", outcome: "No" });
  assert.deepEqual(urls, ["https://gamma-api.polymarket.com/markets?slug=race", "https://clob.polymarket.com/book?token_id=102"]);
});
