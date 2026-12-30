import assert from "node:assert/strict";
import { test } from "node:test";
import { scanEnding, type EndingSort } from "../src/ending.ts";
import { parseEndingArgs, runEnding } from "../src/cli/commands/ending.ts";

const now = Date.parse("2026-12-31T00:00:00Z");
const after = (hours: number, ms = 0) => new Date(now + hours * 3_600_000 + ms).toISOString();
const market = {
  slug: "race", question: "Who wins?", endDate: after(2), liquidityNum: "5000", volume24hr: "250",
  outcomes: '["NO","yes"]', outcomePrices: '["0.7","0.3"]', bestBid: "0.49", bestAsk: "0.51",
  acceptingOrders: false, events: [{ slug: "election" }], eventSlug: "fallback",
};
const deps = (...markets: unknown[]) => ({ now: () => now, fetchMarkets: async () => markets });

test("default window excludes now and includes the exact horizon", async () => {
  const { summary, rows } = await scanEnding({}, deps(
    ...[after(-1), after(0), after(72), after(72, 1), undefined, "invalid"].map(endDate => ({ ...market, endDate })),
    { ...market, closed: true }, { ...market, active: false }, { ...market, liquidityNum: 4999 }, null,
  ));
  assert.deepEqual(summary, {
    asOf: after(0), hours: 72, minLiquidity: 5000, minProb: 0.05, maxProb: 0.95, sort: "soonest", limit: 20,
    marketsScanned: 10, possiblyTruncated: false, matchedCount: 1, returnedCount: 1, skippedExpiredCount: 2, skippedOutsideHorizonCount: 1,
    skippedLowLiquidityCount: 1, skippedUncontestedCount: 0, notes: summary.notes,
  });
  assert.deepEqual(rows, [{
    marketSlug: "race", eventSlug: "election", question: "Who wins?", endDate: after(72), hoursToClose: 72,
    leadingOutcome: "NO", leadingPrice: 0.7, yesPrice: 0.3, noPrice: 0.7, spreadBps: 400,
    liquidity: 5000, volume24hr: 250, acceptingOrders: false,
  }]);
});

test("custom fractional window, normalized timestamps and metadata fallbacks", async () => {
  const alternate = { ...market, events: [], question: "", title: "Title", endDate: null,
    end_date: "2026-12-31T08:10:00+08:00", liquidityNum: null, liquidity: "0", acceptingOrders: "false" };
  const { rows } = await scanEnding({ hours: 0.5, minLiquidity: 0 }, deps(
    alternate, { ...market, endDate: after(0.5) }, { ...market, endDate: after(0.5, 1) },
  ));
  assert.deepEqual(rows.map(r => r.hoursToClose), [0.1667, 0.5]);
  const row = rows[0];
  assert.deepEqual([row.eventSlug, row.question, row.endDate, row.liquidity, row.acceptingOrders],
    ["fallback", "Title", after(1 / 6), 0, null]);
});

test("inclusive bands use Yes or the first highest-priced outcome", async () => {
  const pair = { ...market, outcomes: ["Up", "Down"], outcomePrices: [0.3, 0.7] };
  const multi = { ...pair, outcomes: ["A", "B", "C"], outcomePrices: [0.4, 0.4, 0.2] };
  const data = deps(market, pair, multi,
    { ...market, outcomePrices: [0.995, 0.005] }, { ...pair, outcomePrices: [0.005, 0.995] },
    { ...multi, outcomePrices: [0, 0.01, 0.99] });
  const { rows, summary } = await scanEnding({}, data);
  assert.equal(summary.skippedUncontestedCount, 3);
  assert.deepEqual(rows.map(r => [r.leadingOutcome, r.leadingPrice, r.yesPrice, r.noPrice]),
    [["NO", 0.7, 0.3, 0.7], ["Down", 0.7, null, null], ["A", 0.4, null, null]]);
  assert.deepEqual((await scanEnding({ minProb: 0.3, maxProb: 0.4 }, data)).rows, [rows[0], rows[2]]);
  assert.deepEqual((await scanEnding({ minProb: 0.7, maxProb: 0.7 }, data)).rows, [rows[1]]);
});

test("rejects malformed outcomes, invalid prices and missing or invalid liquidity", async () => {
  const { rows } = await scanEnding({ minLiquidity: 0 }, deps(
    ...["bad", [], [0.3], [0, null], [1, ""], [NaN, 0.4], [Infinity, 0.4], [-1, 0.4], [1.1, 0.4]]
      .map(outcomePrices => ({ ...market, outcomePrices })),
    { ...market, outcomes: ["Yes", " YES "] },
    { ...market, outcomes: ["", "No"] }, { ...market, outcomes: null },
    ...[undefined, -1, Infinity, "bad"].map(liquidityNum => ({ ...market, liquidityNum })),
  ));
  assert.deepEqual(rows, []);
});

test("falls back to liquidity only when liquidityNum is invalid", async () => {
  const { rows } = await scanEnding({}, deps(
    ...["", "invalid", 0].map(liquidityNum => ({ ...market, liquidityNum, liquidity: "6000" })),
  ));
  assert.deepEqual(rows.map(row => row.liquidity), [6000, 6000]);
});

test("bounds quotes at one and rounds half basis points accurately", async () => {
  const { rows } = await scanEnding({}, deps(
    { ...market, bestBid: 0.5, bestAsk: 1.5 },
    { ...market, bestBid: 0.057, bestAsk: 0.071 },
  ));
  assert.deepEqual(rows.map(row => row.spreadBps), [null, 2188]);
});

test("sorts exact close times before rounding even when display hours tie", async () => {
  const early = { ...market, slug: "z", endDate: after(0, 1000) };
  const late = { ...market, slug: "a", endDate: after(0, 1100) };
  for (const sort of ["soonest", "liquidity", "volume"] as const) {
    const later = sort === "soonest" ? { ...late, liquidityNum: "6000" } : late;
    const { rows } = await scanEnding({ sort }, deps(later, early));
    assert.deepEqual(rows.map(row => row.marketSlug), ["z", "a"]);
    assert.deepEqual(rows.map(row => row.hoursToClose), [0.0003, 0.0003]);
  }
});

test("warns at the observed Gamma page cap before filtering or limiting", async () => {
  for (const count of [99, 100, 500]) {
    const data = deps(...Array(count).fill({ ...market, closed: true }));
    const { summary } = await scanEnding({ limit: 1 }, data);
    assert.equal(summary.marketsScanned, count);
    assert.equal(summary.possiblyTruncated, count >= 100);
    assert.equal(summary.notes.some(note => /warning.*truncated/i.test(note)), count >= 100);
  }
});

test("CLI and core enforce the inclusive one-year maximum", async () => {
  assert.equal(parseEndingArgs(["--hours", "8760"]).hours, 8760);
  assert.equal((await scanEnding({ hours: 8760 }, deps())).summary.hours, 8760);
  for (const hours of [8760.01, 1e9]) {
    assert.throws(() => parseEndingArgs(["--hours", String(hours)]), /--hours.*8760/);
    await assert.rejects(scanEnding({ hours }, deps()), /--hours.*8760/);
  }
  assert.throws(() => parseEndingArgs(["--hours", "1e9"]), /--hours/);
});

test("spreads require a positive midpoint and strictly increasing finite quotes", async () => {
  const quotes = [[0.2, 0.3], [0, 0.5], [0, 0], [0.4, 0.4], [0.5, 0.4], [undefined, 1], [0], [-1, 1], [0, Infinity]];
  const { rows } = await scanEnding({}, deps(...quotes.map(([bestBid, bestAsk]) => ({ ...market, bestBid, bestAsk }))));
  assert.deepEqual(rows.map(r => r.spreadBps), [4000, 20000, null, null, null, null, null, null, null]);
});

test("sorts by each priority and breaks ties by slug before limiting", async () => {
  const row = (slug: string, hours: number, liquidityNum: number, volume24hr: number) =>
    ({ ...market, slug, endDate: after(hours), liquidityNum, volume24hr });
  const data = deps(row("b", 2, 6000, 20), row("a", 2, 6000, 20), row("c", 1, 5000, 30),
    row("d", 3, 7000, 10), row("e", 2, 6000, 30), row("f", 1, 6000, 20));
  const slugs = async (sort: EndingSort) => (await scanEnding({ sort }, data)).rows.map(r => r.marketSlug).join("");
  assert.equal(await slugs("soonest"), "fceabd");
  assert.equal(await slugs("liquidity"), "dfeabc");
  assert.equal(await slugs("volume"), "ecfabd");
  const { summary, rows } = await scanEnding({ limit: 0 }, data);
  assert.deepEqual([summary.matchedCount, summary.returnedCount, rows], [6, 0, []]);
  assert.equal((await scanEnding({ limit: 1 }, data)).rows[0].marketSlug, "f");
});

test("Gamma query uses a single clock reading, sort-specific ordering and optional liquidity", async t => {
  const urls: URL[] = [];
  t.mock.method(globalThis, "fetch", async (url: URL) => {
    urls.push(url);
    return Response.json([]);
  });
  let calls = 0;
  for (const sort of ["soonest", "liquidity", "volume"] as const) {
    await scanEnding({ sort, hours: 1.5, minLiquidity: sort === "volume" ? 0 : undefined },
      { now: () => { calls++; return new Date(now); } });
  }
  assert.equal(calls, 3);
  assert.equal(urls.length, 3);
  for (const [i, url] of urls.entries()) {
    assert.equal(url.origin + url.pathname, "https://gamma-api.polymarket.com/markets");
    assert.deepEqual(Object.fromEntries(url.searchParams), {
      active: "true", closed: "false", end_date_min: after(0), end_date_max: after(1.5),
      ...(i === 2 ? {} : { liquidity_num_min: "5000" }), limit: "500",
      order: ["endDate", "liquidityNum", "volume24hr"][i], ascending: String(i === 0),
    });
  }
});

test("core validates options before fetching", async () => {
  let calls = 0;
  for (const options of [
    { hours: 0 }, { hours: Infinity }, { minLiquidity: NaN }, { minLiquidity: -1 }, { minProb: -1 },
    { maxProb: 1.1 }, { minProb: NaN }, { maxProb: Infinity }, { minProb: 0.6, maxProb: 0.5 },
    { minProb: 0.96 }, { maxProb: 0.04 }, { limit: -1 }, { limit: 1.5 }, { limit: 2 ** 53 },
    { sort: "bad" as EndingSort },
  ]) {
    await assert.rejects(scanEnding(options, { fetchMarkets: async () => { calls++; return []; } }), /--/);
  }
  assert.equal(calls, 0);
});

test("CLI validates decimal flags, effective bounds, sort and limit", () => {
  assert.deepEqual(parseEndingArgs(["--hours", ".5", "--min-liquidity", "0", "--min-prob", "0",
    "--max-prob", "1", "--sort", "volume", "--limit", "0", "--json"]),
    { hours: 0.5, minLiquidity: 0, minProb: 0, maxProb: 1, sort: "volume", limit: 0, json: true });
  for (const key of ["hours", "min-liquidity", "min-prob", "max-prob", "limit"]) {
    assert.throws(() => parseEndingArgs(["--" + key, "-1"]), /negative/);
    assert.throws(() => parseEndingArgs(["--" + key + "=-1"]));
  }
  for (const args of [
    ["extra"], ["--unknown"], ["--hours", "0"], ["--hours", "1e3"], ["--min-liquidity", ""],
    ["--limit", "1.1"], ["--limit", "9007199254740992"], ["--sort", "endDate"], ["--max-prob", "1.1"],
    ["--min-prob", "2"], ["--min-prob", ".96"], ["--max-prob", ".04"], ["--min-prob", ".6", "--max-prob", ".5"],
  ]) assert.throws(() => parseEndingArgs(args));
});

test("human output shows Yes or leader, spread when available and order status, JSON preserves result", async t => {
  const lines: string[] = [];
  t.mock.method(console, "log", (line: string) => lines.push(line));
  const data = deps(market, { ...market, slug: "up-down", outcomes: ["Up", "Down"], outcomePrices: [0.4, 0.6],
    bestAsk: undefined, acceptingOrders: true });
  await runEnding([], data);
  assert.match(lines[0], /72h.*2 markets scanned.*2 matched/);
  assert.match(lines[1], /1\. 2h to close.*Who wins/);
  assert.match(lines[2], /Yes 30\.00%.*spread 400 bps.*liquidity \$5,000.*24h volume \$250.*\[NOT ACCEPTING ORDERS\].*race/);
  assert.match(lines[4], /Down 60\.00%.*up-down/);
  assert.doesNotMatch(lines[4], /spread|NOT ACCEPTING/);
  lines.length = 0;
  await runEnding(["--json"], data);
  assert.deepEqual(JSON.parse(lines.join("")), await scanEnding({}, data));
});
