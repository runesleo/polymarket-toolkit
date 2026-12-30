import assert from "node:assert/strict";
import test from "node:test";
import { analyzeArbScan, scanArb } from "../src/arb.ts";
import { parseArbArgs, runArb } from "../src/cli/commands/arb.ts";

const pair = {
  slug: "pair", question: "Which way?", liquidityNum: "1000", volume24hr: 500,
  outcomes: '["Up","Down"]', outcomePrices: '["0.6","0.42"]',
  bestBid: "0.59", bestAsk: "0.61", acceptingOrders: false,
};
const a = {
  slug: "alice", groupItemTitle: "Alice", outcomes: ["Yes", "No"],
  outcomePrices: [0.55, 0.45], bestBid: 0.54, bestAsk: 0.56,
};
const b = { ...a, slug: "bob", groupItemTitle: "Bob", outcomePrices: [0.44, 0.56], bestBid: 0.43, bestAsk: 0.45 };
const event = { slug: "race", title: "Winner", negRisk: true, liquidity: 2000, markets: [a, b] };
const deps = { fetchEvents: async () => [event], fetchMarkets: async () => [pair] };

test("NegRisk bundles use active YES prices and signed sum-minus-one edges on both sides", () => {
  const { rows, summary } = analyzeArbScan([
    event,
    { ...event, slug: "over", markets: [a, { ...b, outcomePrices: [0.48, 0.52], bestAsk: null }] },
    { ...event, negRisk: false }, { ...event, negRisk: "true" }, { ...event, closed: true },
    { ...event, active: false }, { ...event, markets: [a, { ...b, closed: true }] },
    { ...event, markets: [a, b, { ...a, outcomePrices: [] }] },
  ], [], { type: "negrisk" });
  assert.equal(summary.negRiskCandidates, 2);
  assert.equal(summary.marketsScanned, 0);
  const [over, under] = rows;
  assert.ok(over.type === "negrisk" && under.type === "negrisk");
  assert.deepEqual([over.direction, over.edgeBps, over.askSum, over.askEdgeBps, over.completeQuotes],
    ["overround", 300, null, null, false]);
  assert.deepEqual([under.direction, under.priceSum, under.edgeBps, under.absEdgeBps, under.outcomeCount],
    ["underround", 0.99, -100, 100, 2]);
  assert.deepEqual([under.askSum, under.askEdgeBps, under.bidSum, under.bidEdgeBps, under.completeQuotes],
    [1.01, 100, 0.97, -300, true]);
  assert.deepEqual(under.topOutcome, { label: "Alice", yesPrice: 0.55 });
});

test("binary rows keep custom labels, order status, event references and safe spreads", () => {
  const { rows } = analyzeArbScan([], [
    { ...pair, events: [{ slug: "parent" }] },
    { ...a, liquidity: 1200, outcomePrices: [0.48, 0.51], bestAsk: 0.5 },
    { ...a, slug: "yes-no", liquidity: 1000, outcomePrices: [0.55, 0.455], acceptingOrders: true },
  ]);
  const [up, yes, over] = rows;
  assert.ok(up.type === "binary" && yes.type === "binary" && over.type === "binary");
  assert.deepEqual(up.outcomes, [{ label: "Up", price: 0.6 }, { label: "Down", price: 0.42 }]);
  assert.deepEqual([up.title, up.eventSlug, up.priceSum, up.direction, up.edgeBps, up.spreadCents, up.acceptingOrders],
    ["Which way?", "parent", 1.02, "overround", 200, 2, false]);
  assert.deepEqual([yes.title, yes.direction, yes.edgeBps, yes.bestBid, yes.bestAsk, yes.spreadCents, yes.acceptingOrders],
    ["alice", "underround", -100, 0.54, 0.5, null, null]);
  assert.deepEqual([over.direction, over.edgeBps, over.acceptingOrders], ["overround", 50, true]);
});

test("combined scans deduplicate active markets by slug or ID and include nested-only pairs", () => {
  const { rows, summary } = analyzeArbScan([
    { slug: "parent", negRisk: false, markets: [pair, { ...a, id: 15 }, b, { ...a, slug: "closed", closed: true }] },
  ], [{ ...pair, acceptingOrders: undefined, liquidityNum: undefined }, { ...a, id: "15", slug: "renamed" }, { ...pair, slug: "inactive", active: false }],
  { minLiquidity: 0, minEdgeBps: 0 });
  assert.equal(summary.marketsScanned, 3);
  assert.equal(summary.binaryCandidates, 3);
  assert.deepEqual(rows.map(r => r.slug), ["pair", "bob", "renamed"]);
  assert.ok(rows.every(r => r.type === "binary" && r.eventSlug === "parent"));
  assert.ok(rows[0].type === "binary");
  assert.equal(rows[0].acceptingOrders, false);
  assert.equal(rows[0].liquidity, 1000);
  assert.equal(rows[1].direction, "fair");
});

test("invalid prices, malformed or missing labels and closed markets do not qualify", () => {
  const invalid = [null, "oops", [], [1], [0, 1, 0], ["", 1], [true, 0], [-0.1, 1],
    [1.01, 0], [Infinity, 0], [NaN, 0], [null, 1]];
  const { summary } = analyzeArbScan([], [
    ...invalid.map((outcomePrices, i) => ({ ...pair, slug: String(i), outcomePrices })),
    ...[undefined, [], ["a"], ["a", ""], [1, 2], ["a", "b", "c"]]
      .map((outcomes, i) => ({ ...pair, slug: "labels" + i, outcomes })),
    { ...pair, closed: true },
  ], { minEdgeBps: 0 });
  assert.equal(summary.binaryCandidates, 0);
  assert.throws(() => analyzeArbScan({}, []), /events response/);
  assert.throws(() => analyzeArbScan([], {}), /markets response/);
});

test("counts precede limits and thresholds include equality", async () => {
  const { summary, rows } = await scanArb({}, deps);
  assert.deepEqual(summary, {
    eventsScanned: 1, marketsScanned: 3, negRiskCandidates: 1, binaryCandidates: 3, skippedPartialNegRiskCount: 0,
    matchedCount: 2, negRiskMatched: 1, binaryMatched: 1, type: "all",
    minEdgeBps: 50, minLiquidity: 1000, limit: 20, notes: summary.notes,
  });
  assert.match(summary.notes.join(" "), /fees.*gas.*merge\/split.*depth.*mutually exclusive.*pm book/);
  assert.deepEqual(rows.map(r => r.slug), ["pair", "race"]);
  const zero = await scanArb({ limit: 0 }, deps);
  assert.deepEqual(zero.rows, []);
  assert.equal(zero.summary.matchedCount, 2);
  assert.deepEqual((await scanArb({ minEdgeBps: 200 }, deps)).rows, rows.slice(0, 1));
  assert.deepEqual((await scanArb({ minLiquidity: 1000.1 }, deps)).rows, rows.slice(1));
  assert.deepEqual((await scanArb({ limit: 1 }, deps)).rows, rows.slice(0, 1));
});

test("ties break by liquidity, volume and slug, with missing values last", () => {
  const { rows } = analyzeArbScan([], [
    { ...pair, slug: "z", liquidityNum: 1200, volume24hr: 0 },
    { ...pair, slug: "d" }, { ...pair, slug: "c" }, { ...pair, slug: "b", volume24hr: null },
    { ...pair, slug: "a", liquidityNum: null }, { ...pair, slug: "first", outcomePrices: [0.4, 0.5] },
  ], { minLiquidity: 0 });
  assert.deepEqual(rows.map(r => r.slug), ["first", "z", "c", "d", "b", "a"]);
});

test("scan type selects only the required Gamma requests", async () => {
  const calls: string[] = [];
  const sources = {
    fetchEvents: async (limit?: number) => { calls.push("events " + limit); return [event]; },
    fetchMarkets: async (limit?: number) => { calls.push("markets " + limit); return [pair]; },
  };
  for (const type of ["binary", "negrisk", "all"] as const) {
    const { rows } = await scanArb({ type }, sources);
    assert.deepEqual(rows.map(r => r.type), type === "all" ? ["binary", "negrisk"] : [type]);
    assert.deepEqual(calls.splice(0), type === "all" ? ["events 100", "markets 200"] :
      [type === "binary" ? "markets 200" : "events 100"]);
  }
});

test("CLI parses decimal filters, rejects positionals, unknown flags and invalid numbers", () => {
  assert.deepEqual(parseArbArgs(["--limit", "0", "--type", "binary", "--min-edge-bps", ".5", "--min-liquidity=0", "--json"]),
    { limit: 0, type: "binary", minEdgeBps: 0.5, minLiquidity: 0, json: true });
  for (const args of [["slug"], ["--unknown"], ["--type", "both"], ["--limit=1.5"], ["--limit", "9007199254740992"]])
    assert.throws(() => parseArbArgs(args));
  for (const key of ["--limit", "--min-edge-bps", "--min-liquidity"]) {
    for (const value of ["-1", "NaN", "Infinity", "1e3", "", "abc", "9".repeat(400)])
      assert.throws(() => parseArbArgs([key, value]));
  }
});

test("CLI prints signed rows, warnings and full JSON", async t => {
  const lines: string[] = [];
  t.mock.method(console, "log", (line: string) => lines.push(line));
  await runArb([], deps);
  const output = lines.join("\n");
  assert.match(output, /2 matched/);
  assert.match(output, /1\. \[BINARY\] OVERROUND.*1\.0200 \(\+200 bps\)/);
  assert.match(output, /Up 60\.00%.*Down 42\.00%.*spread 2¢.*NOT ACCEPTING ORDERS.*pair/);
  assert.match(output, /2\. \[NEGRISK\] UNDERROUND.*-100 bps/);
  assert.match(output, /2 outcomes.*Ask sum 1\.0100.*Bid sum 0\.9700.*-300 bps.*race/);
  lines.length = 0;
  await runArb(["--json"], deps);
  assert.deepEqual(JSON.parse(lines.join("")), await scanArb({}, deps));
});

test("default fetchers request active Gamma samples ordered by descending 24h volume", async t => {
  const urls: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: URL) => {
    urls.push(url.href);
    return Response.json([]);
  });
  await scanArb();
  assert.deepEqual(urls, [
    "https://gamma-api.polymarket.com/events?active=true&closed=false&limit=100&order=volume24hr&ascending=false",
    "https://gamma-api.polymarket.com/markets?active=true&closed=false&limit=200&order=volume24hr&ascending=false",
  ]);
});

test("closed YES, closed NO and inactive legs each exclude a partial bundle", async t => {
  const partial = [
    { closed: true, outcomePrices: [1, 0] },
    { closed: true, outcomePrices: [0, 1] },
    { active: false },
  ].map((leg, i) => ({ ...event, slug: "partial-" + i, markets: [a, b, { ...a, slug: "third", ...leg }] }));
  const events = [...partial, event, { ...partial[0], negRisk: false }];
  const { rows, summary } = analyzeArbScan(events, [], { type: "negrisk" });
  assert.equal(summary.skippedPartialNegRiskCount, 3);
  assert.equal(summary.negRiskCandidates, 1);
  assert.match(summary.notes.join(" "), /Partial NegRisk.*closed or inactive.*excluded/);
  assert.deepEqual(rows.map(r => r.slug), ["race"]);
  const [row] = rows;
  assert.ok(row.type === "negrisk");
  assert.deepEqual([row.completeOutcomes, row.closedOutcomesCount, row.inactiveOutcomesCount], [true, 0, 0]);
  const lines: string[] = [];
  t.mock.method(console, "log", (line: string) => lines.push(line));
  await runArb(["--type", "negrisk"], { fetchEvents: async () => events });
  assert.match(lines[0], /3 partial NegRisk skipped/);
});

test("binary metadata survives missing or malformed standalone prices", () => {
  for (const outcomePrices of [undefined, "bad"]) {
    const { rows } = analyzeArbScan([
      { slug: "parent", markets: [{ ...pair, id: 7, slug: "", acceptingOrders: true, liquidityNum: null, volume24hr: null }] },
    ], [{ ...pair, id: "7", outcomePrices }]);
    assert.equal(rows.length, 1);
    const [row] = rows;
    assert.ok(row.type === "binary");
    assert.deepEqual([row.slug, row.eventSlug, row.liquidity, row.volume24hr, row.acceptingOrders],
      ["pair", "parent", 1000, 500, false]);
  }
});

test("fractional thresholds and ranking are symmetric across $1", async t => {
  const markets = [0.50495, 0.49505, 0.50001, 0.49998].map((p, i) =>
    ({ ...pair, slug: String(i), outcomePrices: [0.5, p] }));
  const scan = (minEdgeBps: number) => analyzeArbScan([], markets, { minEdgeBps }).rows;
  assert.deepEqual(scan(50), []);
  assert.deepEqual(scan(49.5).map(r => [r.edgeBps, r.absEdgeBps]), [[49.5, 49.5], [-49.5, 49.5]]);
  assert.deepEqual(scan(0).slice(2).map(r => [r.edgeBps, r.direction]), [[-0.2, "underround"], [0.1, "overround"]]);
  const lines: string[] = [];
  t.mock.method(console, "log", (line: string) => lines.push(line));
  await runArb(["--type", "binary", "--min-edge-bps", "49.5"], { fetchMarkets: async () => markets });
  assert.match(lines.join(" "), /\+49\.5 bps.*-49\.5 bps/);
});

test("NegRisk preserves fractional edges and flags halted legs even with full quotes", async t => {
  const open = { ...a, acceptingOrders: true };
  const leg = { ...b, outcomePrices: [0.45495, 0.54505], bestAsk: 0.4551234, bestBid: 0.44999 };
  const events = [false, true, undefined].map(acceptingOrders =>
    ({ ...event, markets: [open, { ...leg, acceptingOrders }] }));
  const { rows } = analyzeArbScan(events, [], { type: "negrisk", minEdgeBps: 49.5 });
  assert.deepEqual(rows.map(row => {
    assert.ok(row.type === "negrisk");
    assert.deepEqual([row.edgeBps, row.askEdgeBps, row.bidEdgeBps], [49.5, 151.234, -100.1]);
    return [row.haltedOutcomesCount, row.acceptingOrders, row.completeQuotes];
  }), [[1, false, false], [0, true, true], [0, null, true]]);
  const lines: string[] = [];
  t.mock.method(console, "log", (line: string) => lines.push(line));
  await runArb(["--type", "negrisk", "--min-edge-bps", "49.5"], { fetchEvents: async () => events });
  assert.match(lines.join(" "), /\+151\.23 bps.*\[1 HALTED\]/);
  assert.equal(lines.filter(line => line.includes("HALTED")).length, 1);
  assert.doesNotMatch(lines[0], /partial NegRisk skipped/);
});
