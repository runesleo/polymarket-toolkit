import assert from "node:assert/strict";
import test from "node:test";
import { analyzeEvent, analyzeEventScan, scanEvents, type EventDeps } from "../src/events.ts";
import { parseEventArgs, runEvent } from "../src/cli/commands/event.ts";

const first = {
  groupItemTitle: "Alpha", slug: "a", question: "Alpha wins?", outcomePrices: '["0.585","0.415"]',
  bestBid: "0.58", bestAsk: 0.59, volume24hr: "42", liquidityNum: "bad", liquidity: "25", acceptingOrders: false,
};
const second = { question: "Beta", outcomePrices: [0.425, 0.575], bestBid: 0.41, bestAsk: "0.43" };
const race = {
  title: "Race winner", slug: "race", volume24hr: "200", liquidityNum: "15", negRisk: true,
  markets: [second, first, { closed: true }, { active: false }],
};

test("NegRisk ladder counts live markets and prices both sides independently", () => {
  const e = analyzeEvent(race);
  assert.equal(e.mutuallyExclusiveAssumed, true);
  assert.deepEqual([e.totalMarkets, e.activeOutcomesCount, e.closedOutcomesCount, e.inactiveOutcomesCount], [4, 2, 1, 1]);
  assert.deepEqual([e.yesPriceSum, e.yesAskSum, e.yesBidSum], [1.01, 1.02, 0.99]);
  assert.deepEqual([e.overroundBps, e.askOverroundBps, e.bidUnderroundBps], [100, 200, 100]);
  assert.ok(e.completeQuotes && e.completeBidQuotes && e.completeAskQuotes);
  const [a, b] = e.outcomes;
  assert.deepEqual([a.label, a.question, a.slug, a.volume24hr, a.liquidity], ["Alpha", "Alpha wins?", "a", 42, 25]);
  assert.deepEqual([a.spread, a.spreadCents, a.acceptingOrders], [0.01, 1, false]);
  assert.deepEqual([b.label, b.acceptingOrders], ["Beta", null]);
});

test("YES prices require binary prices and follow the YES label when supplied", () => {
  const price = (outcomes?: unknown, outcomePrices: unknown = [0.2, 0.8]) =>
    analyzeEvent({ markets: [{ outcomes, outcomePrices }] }).outcomes[0].yesPrice;
  assert.equal(price(), 0.2);
  assert.equal(price(["No", "Yes"]), 0.8);
  assert.equal(price('["NO","yEs"]', '["0.2","0.8"]'), 0.8);
  assert.equal(price(["Team A", "Team B"]), null);
  assert.equal(price(undefined, [0.2, 0.3, 0.5]), null);
  assert.equal(price(["Yes"]), null);
  assert.equal(price("{"), null);
});

test("crossed quotes invalidate both bundle sides while preserving YES prices", () => {
  const e = analyzeEvent({ ...race, markets: [{ ...first, bestBid: 0.91, bestAsk: 0.90 }, second] });
  assert.deepEqual([e.outcomes[0].spread, e.outcomes[0].spreadCents], [null, null]);
  assert.deepEqual([e.yesAskSum, e.yesBidSum, e.askOverroundBps, e.bidUnderroundBps], [null, null, null, null]);
  assert.deepEqual([e.completeAskQuotes, e.completeBidQuotes, e.completeQuotes], [false, false, false]);
  assert.equal(e.yesPriceSum, 1.01);
  assert.match(e.notes.join(" "), /crossed quotes/i);
});

test("only boolean true enables NegRisk assumptions and passes the filter", () => {
  for (const negRisk of ["false", "true", 1]) {
    const event = { ...race, negRisk };
    const e = analyzeEvent(event);
    assert.equal(e.negRisk, false);
    assert.equal(e.mutuallyExclusiveAssumed, false);
    assert.equal(analyzeEventScan([event], { negRiskOnly: true }).summary.matchedCount, 0);
  }
});

test("spread cents and half basis points round cleanly", () => {
  const e = analyzeEvent({ markets: [
    { outcomePrices: [0.5, 0.5], bestBid: 0.5, bestAsk: 0.5 },
    { outcomePrices: [0.50105, 0.49895], bestBid: 0.49895, bestAsk: 0.50105 },
  ] });
  assert.equal(e.yesPriceSum, 1.00105);
  assert.deepEqual([e.overroundBps, e.askOverroundBps, e.bidUnderroundBps], [11, 11, 11]);
  const market = analyzeEvent({ markets: [{ bestBid: 0.56, bestAsk: 0.57 }] });
  assert.equal(market.outcomes[0].spreadCents, 1);
});

test("Gamma responses must be arrays for scans and slug lookups", async t => {
  t.mock.method(globalThis, "fetch", async () => Response.json({ error: "unexpected" }));
  const error = new Error("Gamma events response must be an array");
  await assert.rejects(scanEvents(), error);
  await assert.rejects(scanEvents({ slug: "race" }), error);
});

test("eventsScanned counts only event objects before filtering for multiple outcomes", () => {
  const { summary } = analyzeEventScan([null, 1, "bad", [], race, { markets: [first] }]);
  assert.equal(summary.eventsScanned, 2);
  assert.equal(summary.multiOutcomeCount, 1);
});

test("gross underround and overlapping outcomes carry interpretation notes", () => {
  const e = analyzeEvent({ ...race, markets: [first, { outcomePrices: [".39", ".61"], bestAsk: ".40" }] });
  assert.equal(e.overroundBps, -250);
  assert.equal(e.askOverroundBps, -100);
  assert.match(e.notes.join(" "), /fees.*gas.*merge.*depth/);
  const overlap = analyzeEvent({ ...race, negRisk: false });
  assert.equal(overlap.mutuallyExclusiveAssumed, false);
  assert.match(overlap.notes.join(" "), /may not be mutually exclusive.*not arbitrage/);
});

test("invalid prices never become zero and missing sides invalidate only their own totals", () => {
  for (const outcomePrices of [undefined, null, "{", "null", "{}", [], [0.5], ["", 1], [null, 1], [false, 1], [Infinity, 1], [-0.1, 1], ["1.1", 0]]) {
    const e = analyzeEvent({ markets: [first, { outcomePrices, bestBid: 0, bestAsk: "" }] });
    assert.equal(e.pricedOutcomesCount, 1);
    assert.deepEqual([e.outcomes[1].yesPrice, e.yesPriceSum, e.overroundBps, e.yesAskSum, e.askOverroundBps],
      [null, null, null, null, null]);
    assert.deepEqual([e.completeQuotes, e.completeAskQuotes, e.completeBidQuotes, e.yesBidSum], [false, false, true, 0.58]);
  }
  const e = analyzeEvent({ markets: [{ outcomePrices: [0, 1], bestAsk: 0 }, { outcomePrices: [1, 0], bestBid: 0.89, bestAsk: 0.9 }] });
  assert.deepEqual([e.yesPriceSum, e.yesBidSum, e.bidUnderroundBps, e.yesAskSum], [1, null, null, 0.9]);
  assert.equal(e.completeBidQuotes, false);
  assert.equal(e.outcomes[1].spread, null);
  const empty = analyzeEvent({ markets: [{ active: false }] });
  assert.deepEqual([empty.yesPriceSum, empty.yesBidSum, empty.yesAskSum, empty.completeQuotes], [null, null, null, false]);
});

test("ladder orders by price, volume and label with unpriced outcomes last", () => {
  const e = analyzeEvent({ markets: [
    { slug: "unknown", volume24hr: 100 }, { ...first, groupItemTitle: "Z" },
    first, { ...first, groupItemTitle: "B", volume24hr: 50 }, { slug: "zero", outcomePrices: [0, 1] },
  ] });
  assert.deepEqual(e.outcomes.map(o => o.label), ["B", "Alpha", "Z", "zero", "unknown"]);
});

const sample = [
  race, { slug: "single", markets: [first, { closed: true }] },
  { slug: "large", volume24hr: 1000, markets: [second, second, { outcomePrices: [0.15, 0.85] }] },
  { slug: "low", volume24hr: 100, negRisk: true, markets: [second, second] },
  { slug: "unknown", volume24hr: 300, markets: [first, {}] },
];

test("scan ranks only multi-outcome events, filters before limiting and retains summary counts", () => {
  const slugs = (sort: "volume" | "overround" | "outcomes") =>
    analyzeEventScan(sample, { sort }).rows.map(e => e.slug);
  assert.deepEqual(slugs("volume"), ["large", "unknown", "race", "low"]);
  assert.deepEqual(slugs("overround"), ["low", "race", "large", "unknown"]);
  assert.equal(slugs("outcomes")[0], "large");
  const options = { minVolume24hr: 200, negRiskOnly: true };
  const { rows, summary } = analyzeEventScan(sample, { ...options, limit: 0 });
  assert.deepEqual(rows, []);
  assert.deepEqual([summary.eventsScanned, summary.multiOutcomeCount, summary.matchedCount], [5, 4, 1]);
  assert.equal(analyzeEventScan(sample, options).rows[0].slug, "race");
  assert.equal(analyzeEventScan(Array(20).fill(race)).rows.length, 15);
});

test("CLI rejects ambiguous modes, unsafe counts and non-decimal literals", () => {
  for (const args of [["a", "b"], [" "], ["--unknown"], ["--sort", "price"], ["--limit", "1.2"],
    ["--limit", "9007199254740992"], ["--min-volume", "1e3"], ["--min-volume", ""], ["--limit=-2"]])
    assert.throws(() => parseEventArgs(args));
  for (const flag of ["--limit", "--min-volume"])
    assert.throws(() => parseEventArgs([flag, "-1"]), /cannot be negative/);
  for (const flags of [["--limit", "0"], ["--min-volume", "0"], ["--neg-risk-only"], ["--sort", "volume"]])
    assert.throws(() => parseEventArgs(["race", ...flags]), /cannot be combined/);
  assert.equal(parseEventArgs([" race ", "--json"]).slug, "race");
  const opts = parseEventArgs(["--sort", "outcomes", "--limit", "0", "--min-volume", ".5", "--neg-risk-only"]);
  assert.deepEqual([opts.sort, opts.limit, opts.minVolume24hr, opts.negRiskOnly], ["outcomes", 0, 0.5, true]);
});

test("CLI renders lookup, scan and not-found results in text and JSON", async t => {
  const deps: EventDeps = {
    fetchEventsBySlug: async slug => slug === "race" ? [race] : [],
    fetchEvents: async limit => { assert.equal(limit, 100); return sample; },
  };
  const lines: string[] = [];
  t.mock.method(console, "log", (line: string) => lines.push(line));
  async function output(...args: string[]) {
    lines.length = 0;
    await runEvent(args, deps);
    return lines.join("\n");
  }
  assert.match(await output("race"), /Race winner.*NegRisk yes.*YES sum 1.0100.*Ask sum 1.0200.*Bid sum 0.9900.*Alpha.*NOT ACCEPTING ORDERS.*Beta.*fees/s);
  assert.deepEqual(JSON.parse(await output("race", "--json")).event, analyzeEvent(race));
  assert.match(await output("missing"), /Event not found.*missing/);
  assert.deepEqual(JSON.parse(await output("missing", "--json")), { found: false, slug: "missing", event: null });
  assert.match(await output("--neg-risk-only"), /5 scanned.*2 matched.*NegRisk.*Alpha 58.50%.*race/s);
  assert.equal(JSON.parse(await output("--json", "--sort", "overround")).rows[0].slug, "low");
});

test("default fetchers use public Gamma event URLs", async t => {
  const urls: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: URL) => {
    urls.push(url.href);
    return Response.json([]);
  });
  await scanEvents({ slug: "one&two" });
  await scanEvents();
  assert.deepEqual(urls, [
    "https://gamma-api.polymarket.com/events?slug=one%26two",
    "https://gamma-api.polymarket.com/events?active=true&closed=false&limit=100&order=volume24hr&ascending=false",
  ]);
});
