import assert from "node:assert/strict";
import { test } from "node:test";
import { moversOptions, scanMovers, type MoversOptions } from "../src/movers.ts";
import { parseMoversArgs, runMovers } from "../src/cli/commands/movers.ts";

const now = Date.parse("2026-12-31T00:00:00Z");
const market = {
  slug: "race", question: "Who wins?", endDate: "2027-01-01", liquidityNum: "5000", volume24hr: "1000",
  outcomes: '["No","yes"]', outcomePrices: '["0.4","0.6"]', bestBid: "0.49", bestAsk: "0.51",
  acceptingOrders: false, events: [{ slug: "election" }], eventSlug: "fallback", oneDayPriceChange: "-0.485",
};
const deps = (...markets: unknown[]) => ({ now: () => now, fetchMarkets: async () => markets });
const moved = (oneDayPriceChange: unknown) => ({ ...market, slug: `move-${oneDayPriceChange}`, oneDayPriceChange });

test("defaults and strict validation apply before fetching", async () => {
  assert.deepEqual(moversOptions({}), {
    window: "1d", minLiquidity: 5000, minVolume: 1000, minChangePct: 5,
    direction: "all", excludeSettled: false, limit: 20,
  });
  let calls = 0;
  for (const options of [
    { window: "24h" }, { direction: "flat" }, { excludeSettled: 1 }, { minLiquidity: -1 }, { minLiquidity: Infinity },
    { minVolume: "0" }, { minVolume: NaN }, { minVolume: -1 }, { minChangePct: -1 }, { minChangePct: 100.1 },
    { minChangePct: NaN }, { limit: 0.5 }, { limit: -1 }, { limit: 2 ** 53 },
  ]) {
    await assert.rejects(scanMovers(options as MoversOptions, { fetchMarkets: async () => { calls++; return []; } }), /--/);
  }
  assert.equal(calls, 0);
  await assert.rejects(scanMovers({}, { fetchMarkets: async () => ({} as unknown[]) }), /Gamma markets response must be an array/);
});

test("Gamma query requests one page by volume with optional liquidity", async t => {
  const urls: URL[] = [];
  t.mock.method(globalThis, "fetch", async (url: URL) => {
    urls.push(url);
    return Response.json([]);
  });
  await scanMovers();
  await scanMovers({ minLiquidity: 0 });
  assert.equal(urls.length, 2);
  for (const [i, url] of urls.entries()) {
    assert.equal(url.origin + url.pathname, "https://gamma-api.polymarket.com/markets");
    assert.deepEqual(Object.fromEntries(url.searchParams), {
      active: "true", closed: "false", ...(i ? {} : { liquidity_num_min: "5000" }),
      limit: "500", order: "volume24hr", ascending: "false",
    });
  }
});

test("each window uses only its own signed first outcome change", async () => {
  const data = deps({ ...market, oneHourPriceChange: "+.125", oneWeekPriceChange: -0.1 - 0.2, oneMonthPriceChange: 0.05 });
  for (const [window, expected] of [["1h", 0.125], ["1d", -0.485], ["1w", -0.3], ["1m", 0.05]] as const) {
    const { summary, rows } = await scanMovers({ window }, data);
    assert.equal(rows[0].priceChange, expected);
    assert.equal(summary.window, window);
    assert.equal(summary.asOf, new Date(now).toISOString());
    assert.match(summary.notes.join(" "), /first.*percentage points/);
  }
  assert.equal((await scanMovers({ window: "1h" }, deps(market))).summary.skippedMissingChangeCount, 1);
  assert.deepEqual((await scanMovers({}, data)).rows, [{
    marketSlug: "race", eventSlug: "election", question: "Who wins?", endDate: "2027-01-01T00:00:00.000Z",
    primaryOutcome: "No", primaryPrice: 0.4, yesPrice: 0.6, noPrice: 0.4, priceChange: -0.485,
    priceChangePct: -48.5, absChangePct: 48.5, previousPrice: 0.885, direction: "down",
    spreadBps: 400, liquidity: 5000, volume24hr: 1000, acceptingOrders: false,
  }]);
});

test("invalid changes are counted separately from inactive and malformed markets", async () => {
  const invalid = [undefined, null, true, false, NaN, Infinity, -1.01, "1.01", "", " ", "0x1", "12pp", {}, []];
  const { summary, rows } = await scanMovers({ minChangePct: 0 }, deps(
    ...invalid.map((value, i) => ({ ...moved(value), slug: `invalid-${i}` })), null, [], { closed: true }, { active: false },
    ...[["Yes"], ["Yes", " YES "], ["", "No"], ["A", "B", "C"], "oops"].map((outcomes, i) => ({ ...market, slug: `outcomes-${i}`, outcomes })),
    ...[[0, 1.1], [-1, 0.5], [true, 0], "oops"].map((outcomePrices, i) => ({ ...market, slug: `prices-${i}`, outcomePrices })),
    { ...market, outcomes: ["A", "B", "C"], outcomePrices: [0.1, 0.7, 0.2], bestAsk: 0.1,
      events: [], endDate: "unknown", acceptingOrders: "false" },
  ));
  assert.equal(summary.skippedMissingChangeCount, invalid.length);
  assert.equal(rows.length, 1);
  const [row] = rows;
  assert.deepEqual([row.primaryOutcome, row.primaryPrice, row.yesPrice, row.noPrice], ["A", 0.1, null, null]);
  assert.deepEqual([row.eventSlug, row.endDate, row.spreadBps, row.acceptingOrders], ["fallback", null, null, null]);
});

test("deduplicates by trimmed ID, condition ID or slug before limiting", async () => {
  const { summary, rows } = await scanMovers({ limit: 3 }, deps(
    { ...market, id: " 42 ", conditionId: "ignored" }, { ...market, id: "42", slug: "renamed" },
    { ...moved(0.3), id: " ", conditionId: " abc " }, { ...moved(0.3), slug: "alias", condition_id: "abc" },
    { ...moved(0.2), slug: " fallback ", condition_id: " " }, { ...moved(0.2), slug: "fallback" },
    { ...moved(0.1), slug: "race", id: "43" },
  ));
  assert.deepEqual([summary.marketsScanned, summary.matchedCount, summary.returnedCount], [7, 4, 3]);
  assert.deepEqual(rows.map(row => row.marketSlug), ["race", "move-0.3", "fallback"]);
});

test("skips missing and blank slugs even with an ID", async () => {
  const { summary, rows } = await scanMovers({}, deps(
    { ...market, slug: undefined, id: "1" }, { ...market, slug: "   ", id: "2" },
  ));
  assert.deepEqual([summary.marketsScanned, summary.matchedCount, rows], [2, 0, []]);
});

test("tiny signed moves retain their direction in CLI output without negative zero", async t => {
  const data = deps(moved(1e-5), moved(-1e-5), moved(-0));
  const { rows } = await scanMovers({ minChangePct: 0 }, data);
  assert.deepEqual(rows.map(row => row.priceChange).sort((a, b) => a - b), [-1e-5, 0, 1e-5]);
  for (const row of rows) {
    assert.equal(Object.is(row.priceChangePct, -0), false);
    assert.equal(row.priceChangePct, 0);
    assert.equal(row.absChangePct, 0);
  }
  const lines: string[] = [];
  t.mock.method(console, "log", (line: string) => lines.push(line));
  await runMovers(["--min-change-pct", "0"], data);
  for (const [i, row] of rows.entries()) {
    const expected = row.priceChange > 0 ? "+<0.01pp" : row.priceChange < 0 ? "-<0.01pp" : "0pp";
    assert.equal(lines[1 + 2 * i].split(" ")[1], expected);
  }
});

test("positive thresholds reject flat moves and include both signed boundaries", async () => {
  const { summary, rows } = await scanMovers({ minChangePct: 1e-10 }, deps(moved(0), moved(5e-13), moved(1e-12)));
  assert.equal(summary.skippedSmallMoveCount, 2);
  assert.deepEqual(rows.map(row => row.priceChange), [1e-12]);
  assert.equal((await scanMovers({ minChangePct: 5 }, deps(moved(0.05), moved(-0.05)))).summary.matchedCount, 2);
});

test("previous prices clamp only within tolerance and round to four decimals", async () => {
  for (const [change, previous] of [[0.4000000005, 0], [-0.6000000005, 1], [0.400001, null],
    [-0.600001, null], [0.123456, 0.2765]] as const) {
    assert.equal((await scanMovers({}, deps(moved(change)))).rows[0].previousPrice, previous);
  }
  const { rows } = await scanMovers({ minChangePct: 100 }, deps({ ...moved(1), slug: "a" }, { ...moved(-1), slug: "b" }, moved(0.99999)));
  assert.deepEqual(rows.map(r => r.priceChangePct), [100, -100]);
});

test("direction excludes flat moves and the threshold uses unrounded percentage points", async () => {
  const data = deps(moved(0), moved(0.05), moved(-0.06), moved(0.049999));
  const all = await scanMovers({ minChangePct: 0 }, data);
  assert.deepEqual(all.rows.map(r => r.direction), ["down", "up", "up", "flat"]);
  assert.equal((await scanMovers({}, data)).summary.skippedSmallMoveCount, 2);
  for (const direction of ["up", "down"] as const) {
    const { rows, summary } = await scanMovers({ direction, minChangePct: 0 }, data);
    assert.equal(summary.skippedDirectionCount, direction === "up" ? 2 : 3);
    assert.ok(rows.every(row => row.direction === direction));
  }
});

test("counts only the first failed filter, including both settled boundaries", async () => {
  const settled = { ...moved(0.01), slug: "low-price", outcomePrices: [0.01, 0.99] };
  const data = deps({ ...settled, slug: "low-liquidity", liquidityNum: 4999, volume24hr: 0 }, { ...settled, slug: "missing-liquidity", liquidityNum: null },
    { ...settled, slug: "low-volume", volume24hr: 999 }, { ...settled, slug: "missing-volume", volume24hr: null }, settled,
    { ...settled, slug: "high-price", outcomePrices: [0.99, 0.01] }, moved(0.01), moved(0.05),
    { ...market, liquidityNum: null, liquidity: 5000, outcomePrices: [0.011, 0.989] });
  const { summary: s } = await scanMovers({ excludeSettled: true, direction: "down" }, data);
  assert.deepEqual([s.skippedLowLiquidityCount, s.skippedLowVolumeCount, s.skippedSettledCount,
    s.skippedSmallMoveCount, s.skippedDirectionCount, s.matchedCount], [2, 2, 2, 1, 1, 1]);
  const unfiltered = await scanMovers({ minLiquidity: 0, minVolume: 0, minChangePct: 0 }, data);
  assert.equal(unfiltered.summary.matchedCount, 8);
  assert.ok(unfiltered.rows.some(row => row.volume24hr === null));
});

test("sorts by absolute change, volume, liquidity and slug before limiting", async () => {
  const row = (slug: string, change: number, volume24hr: number | null, liquidityNum = 5000) =>
    ({ ...moved(change), slug, volume24hr, liquidityNum });
  const data = deps(row("b", -0.2, 0), row("d", 0.2, null), row("a", 0.2, 0),
    row("e", -0.3, null), row("c", 0.2, 0, 6000), row("f", 0.2, 1));
  assert.equal((await scanMovers({ minVolume: 0 }, data)).rows.map(r => r.marketSlug).join(""), "efcabd");
  const { summary, rows } = await scanMovers({ limit: 0, minVolume: 0 }, data);
  assert.deepEqual([summary.matchedCount, summary.returnedCount, rows], [6, 0, []]);
  assert.equal((await scanMovers({ limit: 1, minVolume: 0 }, data)).rows[0].marketSlug, "e");
});

test("truncation warning uses raw page size", async () => {
  for (const n of [99, 100, 500]) {
    const { summary } = await scanMovers({}, deps(...Array(n).fill(null)));
    assert.equal(summary.marketsScanned, n);
    assert.equal(summary.possiblyTruncated, n >= 100);
    assert.equal(summary.notes.some(note => /truncated/.test(note)), n >= 100);
  }
});

test("CLI strictly parses flags and rejects positionals", () => {
  assert.deepEqual(parseMoversArgs([]), { ...moversOptions(), json: false });
  assert.deepEqual(parseMoversArgs(["--window", "1m", "--direction", "up", "--min-liquidity", ".5",
    "--min-volume", "0", "--min-change-pct", "100", "--limit", "0", "--exclude-settled", "--json"]),
    { window: "1m", direction: "up", minLiquidity: 0.5, minVolume: 0, minChangePct: 100,
      limit: 0, excludeSettled: true, json: true });
  for (const key of ["min-liquidity", "min-volume", "min-change-pct", "limit"]) {
    assert.throws(() => parseMoversArgs(["--" + key, "-.1"]), /cannot be negative/);
    for (const arg of ["-1", "", "1e3", "+1", "NaN", "0x1"]) assert.throws(() => parseMoversArgs([`--${key}=${arg}`]));
  }
  assert.throws(() => parseMoversArgs(["extra"]), /pm movers does not accept positional arguments/);
  for (const args of [["--unknown"], ["--window", "1y"], ["--direction", "flat"], ["--min-change-pct", "101"],
    ["--limit", "1.5"], ["--limit", "9007199254740992"], ["--exclude-settled=false"]])
    assert.throws(() => parseMoversArgs(args));
});

test("CLI prints signed moves, prices, quotes, flags and notes or exact JSON", async t => {
  const lines: string[] = [];
  t.mock.method(console, "log", (line: string) => lines.push(line));
  const data = deps(market, { ...moved(0.125), bestAsk: null, acceptingOrders: true });
  await runMovers([], data);
  assert.match(lines[0], /1d.*2 markets scanned.*2 matched.*2 shown/);
  assert.match(lines[1], /-48\.5pp.*Who wins/);
  assert.match(lines[2], /No 88\.50% → 40\.00%.*spread 400 bps.*liquidity \$5,000.*24h volume \$1,000.*\[NOT ACCEPTING ORDERS\].*race/);
  assert.match(lines[3], /\+12\.5pp/);
  assert.doesNotMatch(lines[4], /spread|NOT ACCEPTING/);
  assert.match(lines.at(-1)!, /percentage points/);
  lines.length = 0;
  await runMovers(["--json"], data);
  assert.deepEqual(JSON.parse(lines.join("")), await scanMovers({}, data));
});
