import assert from "node:assert/strict";
import { test } from "node:test";
import { spawnSync } from "node:child_process";
import { rewardRow, scanRewards } from "../src/rewards.ts";
import { parseRewardArgs, runRewards } from "../src/cli/commands/rewards.ts";

const day = "2026-12-30";
const market = {
  id: "1", slug: "example", question: "Example?", conditionId: "0x1",
  active: true, closed: false, endDate: "2027-01-01",
  rewardsMinSize: "50", rewardsMaxSpread: "3.5", spread: "0.035",
  bestBid: "0.45", bestAsk: "0.55", competitive: "0.9",
  orderPriceMinTickSize: "0.01", liquidityNum: "2500", volume24hr: "123",
  clobRewards: [{ rewardsDailyRate: "25" }],
};

test("UTC dates are inclusive, open bounds are allowed, malformed configs are ignored", () => {
  const row = rewardRow({ ...market, clobRewards: [
    { rewardsDailyRate: "2.5", startDate: day },
    { rewardsDailyRate: 4, endDate: day },
    { rewardsDailyRate: 9, startDate: "2026-12-31" },
    { rewardsDailyRate: 8, endDate: "2026-12-29" },
    { rewardsDailyRate: 7, startDate: "2026-02-30" },
    { rewardsDailyRate: 6, endDate: "bad" },
    { rewardsDailyRate: -1 }, { rewardsDailyRate: "oops" }, null, {}, 1,
  ] }, day);
  assert.equal(row?.dailyRate, 6.5);
  assert.deepEqual(row?.rewardConfigs, [
    { startDate: day, endDate: null, rate: 2.5 },
    { startDate: null, endDate: day, rate: 4 },
  ]);
});

test("thresholds alone, closed/inactive markets and bad rows never qualify", () => {
  for (const value of [null, undefined, 42, {}, { ...market, closed: true },
    { ...market, active: false }, ...[null, undefined, {}, [], [{ rewardsDailyRate: 0 }]]
      .map(clobRewards => ({ ...market, clobRewards }))]) {
    assert.equal(rewardRow(value, day), null);
  }
});

test("spread units, unknown quotes, and missing or zero liquidity", () => {
  const row = rewardRow({ ...market, bestBid: null, liquidityNum: 0, spread: "0.04" }, day);
  assert.equal(row?.spreadCents, null);
  assert.equal(row?.maxSpreadCents, 3.5);
  assert.equal(row?.midpoint, null);
  assert.equal(row?.poolPer1kLiquidity, null);
  const missing = rewardRow({ ...market, liquidityNum: "", spread: null }, day);
  assert.equal(missing?.spreadCents, 10);
  assert.equal(missing?.poolPer1kLiquidity, null);
});

test("both rankings break ties deterministically, filters and limit preserve totals", async () => {
  const fetch = async () => ({ markets: [
    ["b", 25, 1000, 50], ["a", 25, 1000, 100], ["c", 10, 100, 50],
    ["d", 40, 0, null], ["e", 5, 200, 10],
  ].map(([slug, rewardsDailyRate, liquidityNum, rewardsMinSize]) => ({
    slug, rewardsMinSize, liquidityNum, clobRewards: [{ rewardsDailyRate }],
  })) });
  const ranked = await scanRewards(fetch);
  assert.deepEqual(ranked.rows.map(r => r.slug), ["d", "a", "b", "c", "e"]);
  const byPool = await scanRewards(fetch, { sort: "pool-per-liquidity" });
  assert.deepEqual(byPool.rows.map(r => r.slug), ["c", "a", "b", "e", "d"]);
  const filtered = await scanRewards(fetch, { minRate: 10, maxMinSize: 50 });
  assert.deepEqual(filtered.rows.map(r => r.slug), ["b", "c"]);
  const limited = await scanRewards(fetch, { limit: 1 });
  assert.equal(limited.rows.length, 1);
  assert.equal(filtered.summary.totalDailyPool, 105);
  assert.equal(limited.summary.rewardedCount, 5);
});

function page(start: number, length = 100) {
  return Array.from({ length }, (_, i) => ({
    ...market, id: start + i, conditionId: "condition-" + (start + i),
  }));
}

test("only decimal strings and finite numbers qualify", () => {
  for (const rewardsDailyRate of ["0x10", "0b10", "0o10", "", " ", "1_000", "1e999", true, Infinity, NaN]) {
    assert.equal(rewardRow({ clobRewards: [{ rewardsDailyRate }] }, day), null);
  }
  assert.equal(rewardRow({ clobRewards: [{ rewardsDailyRate: "1.5e-3" }] }, day)?.dailyRate, 0.0015);
});

test("after_cursor advances through short pages and a full final page completes at budget", async () => {
  const queries: Record<string, string | number | boolean>[] = [];
  const pages = [
    { markets: page(0, 2), next_cursor: "a+/=" },
    { markets: page(1, 2), next_cursor: "b" },
    { markets: page(3) },
  ];
  const { summary } = await scanRewards(async query => {
    queries.push(query);
    return pages.shift()!;
  }, { pages: 3 }, day);
  const base = { active: true, closed: false, order: "volume24hr", ascending: false, limit: 100 };
  assert.deepEqual(queries, [base, { ...base, after_cursor: "a+/=" }, { ...base, after_cursor: "b" }]);
  assert.equal(summary.marketsScanned, 103);
  assert.equal(summary.totalDailyPool, 2575);
  assert.equal(summary.pagesFetched, 3);
  assert.equal(summary.incomplete, false);
});

test("CLI requests Gamma keyset pages and reports the scope of partial results", async t => {
  const log = t.mock.method(console, "log", () => {});
  const urls: URL[] = [];
  t.mock.method(globalThis, "fetch", async (url: URL) => {
    urls.push(url);
    return urls.length === 1
      ? Response.json({ markets: [market], next_cursor: "a+/=" })
      : new Response("unavailable", { status: 503 });
  });
  await runRewards(["--pages", "all"]);
  assert.equal(urls.length, 2);
  assert.equal(urls[0].origin + urls[0].pathname, "https://gamma-api.polymarket.com/markets/keyset");
  assert.equal(urls[1].searchParams.get("after_cursor"), "a+/=");
  const output = log.mock.calls.map(c => c.arguments[0]).join("\n");
  assert.match(output, /24h volume descending .*1\/2000 .*Rankings and totals cover only scanned markets/);
  assert.match(output, /INCOMPLETE .*HTTP 503.*volume-selected sample/);
  assert.match(output, /Example\?/);
});

test("budget, safety cap and cursor cycles report incomplete scans", async () => {
  const budget = await scanRewards(async () => ({ markets: [market], next_cursor: "a" }), { pages: 1 });
  assert.equal(budget.summary.incomplete, true);
  assert.equal(budget.summary.volumeSelectedSample, true);
  assert.match(budget.summary.incompleteReason!, /budget/i);
  let i = 0;
  const capped = await scanRewards(async () => ({ markets: [], next_cursor: String(++i) }), { pages: "all" });
  assert.equal(i, capped.summary.pageBudget);
  assert.match(capped.summary.incompleteReason!, /safety cap/i);
  const repeated = await scanRewards(async q => ({
    markets: [market], next_cursor: q.after_cursor === "a" ? "b" : "a",
  }));
  assert.equal(repeated.summary.pagesFetched, 3);
  assert.equal(repeated.summary.marketsScanned, 1);
  assert.match(repeated.summary.incompleteReason!, /repeated/i);
});

test("late failures retain rows and totals while first page errors propagate", async () => {
  const fail = async () => { throw new Error("HTTP 503"); };
  await assert.rejects(scanRewards(fail), /503/);
  const { summary, rows } = await scanRewards(async q =>
    q.after_cursor ? fail() : { markets: [market], next_cursor: "a" });
  assert.equal(summary.incomplete, true);
  assert.equal(summary.incompleteReason, "HTTP 503");
  assert.equal(summary.pagesFetched, 1);
  assert.equal(summary.totalDailyPool, 25);
  assert.equal(rows.length, 1);
});

test("slug-only copies deduplicate in either order without merging distinct IDs", async () => {
  const weak = { slug: market.slug, clobRewards: market.clobRewards };
  const other = { ...market, id: "other", conditionId: "0x2" };
  for (const pair of [[weak, market], [market, weak]]) {
    const { summary } = await scanRewards(async () => ({ markets: [...pair, other, weak,
      { ...other, id: undefined }, { ...market, conditionId: undefined }] }));
    assert.equal(summary.marketsScanned, 2);
    assert.equal(summary.totalDailyPool, 50);
  }
});

test("blank slugs fail before fetching", async () => {
  let calls = 0;
  for (const slug of ["", "   "]) {
    await assert.rejects(runRewards([slug], async () => { calls++; return { markets: [] }; }), /slug/i);
  }
  assert.equal(calls, 0);
});

test("tiny daily pools remain visible in totals, rows and pool per thousand", async t => {
  const log = t.mock.method(console, "log", () => {});
  await runRewards([], async () => ({ markets: [
    { ...market, liquidityNum: 100000, clobRewards: [{ rewardsDailyRate: "0.001" }] },
  ] }));
  const lines = log.mock.calls.map(c => c.arguments[0]);
  assert.ok(lines.some(line => line.includes("$0.001/day total")));
  assert.ok(lines.some(line => line.startsWith("$0.001/day") && line.includes("pool/1k $0.00001")));
});

test("zero limit gives summary only with pre-limit match count", async t => {
  const log = t.mock.method(console, "log", () => {});
  const fetch = async () => ({ markets: [market, { id: 2, clobRewards: [{ rewardsDailyRate: 1 }] }] });
  const args = ["--limit", "0", "--min-rate", "5"];
  await runRewards(args, fetch);
  assert.ok(!log.mock.calls.some(c => /No rewards match|Example/.test(c.arguments[0])));
  await runRewards([...args, "--json"], fetch);
  const { summary, rows } = JSON.parse(log.mock.calls.at(-1)!.arguments[0]);
  assert.equal(summary.matchedCount, 1);
  assert.equal(summary.rewardedCount, 2);
  assert.equal(summary.selectionOrder, "volume24hr desc");
  assert.equal(summary.pageBudget, 10);
  assert.equal(summary.pagination, "keyset");
  assert.deepEqual(rows, []);
});

test("invalid flags fail before network access", () => {
  for (const args of [["--limit", "abc"], ["--pages", "0"], ["--pages", "1.5"],
    ["--limit", "-1"], ["--min-rate", "Infinity"], ["--max-min-size", "-2"],
    ["--sort", "other"], ["--min-rate"]]) {
    assert.throws(() => parseRewardArgs(args), new RegExp(args[0]));
  }
  for (const key of ["--pages", "--limit"]) {
    for (const value of ["1.", "1.00000000000000001", "1.0"])
      assert.throws(() => parseRewardArgs([key, value]), /integer/);
  }
  assert.equal(parseRewardArgs(["--max-min-size", "1.25"]).maxMinSize, 1.25);
  assert.equal(parseRewardArgs(["--min-rate", ".5"]).minRate, 0.5);
  const result = spawnSync(process.execPath, ["bin/pm", "rewards", "--pages", "-3"], { encoding: "utf8" });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /--pages cannot be negative/);
});

test("CLI emits one JSON object with stable fields; slug mode explains absent rewards", async t => {
  const log = t.mock.method(console, "log", () => {});
  await runRewards(["--json"], async () => ({ markets: [market, { id: 2, rewardsMaxSpread: 5 }] }));
  assert.equal(log.mock.calls.length, 1);
  const payload = JSON.parse(log.mock.calls[0].arguments[0]);
  assert.equal(payload.summary.marketsScanned, 2);
  assert.equal(payload.summary.rewardedCount, 1);
  assert.deepEqual(payload.rows, [{
    slug: "example", question: "Example?", conditionId: "0x1", dailyRate: 25,
    minSize: 50, maxSpreadCents: 3.5, spread: 0.1, spreadCents: 10, acceptingOrders: null,
    bestBid: 0.45, bestAsk: 0.55, midpoint: 0.5,
    liquidity: 2500, competitive: 0.9, tickSize: 0.01, volume24hr: 123,
    marketEndDate: "2027-01-01", poolPer1kLiquidity: 10,
    rewardConfigs: [{ startDate: null, endDate: null, rate: 25 }],
  }]);
  await runRewards(["example"], async query => {
    assert.deepEqual(query, { slug: "example", closed: "any" });
    return { markets: [{ ...market, clobRewards: null }] };
  });
  assert.ok(log.mock.calls.some(call => /no active liquidity reward/.test(call.arguments[0])));
});

function permutations<T>(items: T[]): T[][] {
  if (!items.length) return [[]];
  return items.flatMap((item, i) =>
    permutations(items.filter((_, j) => j !== i)).map(rest => [item, ...rest]));
}

test("reconciliation across pages is independent of arrival order", async () => {
  const weak = { slug: market.slug };
  const byId = { ...weak, id: market.id };
  const byCondition = { ...weak, conditionId: market.conditionId };
  const other = { ...market, id: "2", conditionId: "0x2" };
  const cases = [
    { records: [weak, market], count: 1, total: 25 },
    { records: [market, { ...market, clobRewards: [] }], count: 1, total: 25 },
    { records: [byId, byCondition], count: 1, total: 0 },
    { records: [byId, byCondition, market], count: 1, total: 25 },
    { records: [weak, market, other], count: 2, total: 50 },
    { records: [weak, byId, { ...market, slug: "new" }, other], count: 2, total: 50 },
    { records: [byCondition, { ...weak, conditionId: "0x2" }], count: 2, total: 0 },
    { records: [byId, { ...weak, id: "2" }], count: 2, total: 0 },
  ];
  for (const { records, count, total } of cases) {
    let expected;
    for (const order of permutations(records)) {
      let i = 0;
      const result = await scanRewards(async () => ({
        markets: [order[i++]], next_cursor: i < order.length ? String(i) : null,
      }), {}, day);
      assert.equal(result.summary.marketsScanned, count);
      assert.equal(result.summary.totalDailyPool, total);
      expected ??= result;
      assert.deepEqual(result, expected);
    }
  }
});

test("spread requires valid non-crossed quotes and ignores Gamma spread", () => {
  for (const [bestBid, bestAsk] of [[null, 0.1], [0, undefined], [NaN, 1], [0, Infinity],
    [-0.1, 0.1], [0.2, 1.1], [0.6, 0.5]]) {
    const row = rewardRow({ ...market, bestBid, bestAsk }, day);
    assert.equal(row?.spread, null);
    assert.equal(row?.spreadCents, null);
  }
  assert.equal(rewardRow({ ...market, bestBid: 0, bestAsk: 1 }, day)?.spreadCents, 100);
  assert.equal(rewardRow({ ...market, bestBid: 0, bestAsk: 0 }, day)?.spread, 0);
});

test("closed slug lookups are distinguished from missing markets", async t => {
  const log = t.mock.method(console, "log", () => {});
  const fetch = async () => ({ markets: [{ ...market, closed: true }] });
  await runRewards(["example"], fetch);
  const output = log.mock.calls.map(c => c.arguments[0]).join("\n");
  assert.match(output, /is closed .*closed markets are not scanned for rewards/);
  assert.doesNotMatch(output, /Market not found/);
  const result = await scanRewards(fetch, { slug: "example" });
  assert.equal(result.summary.closed, true);
  assert.deepEqual(result.rows, []);
  await runRewards(["missing"], async () => ({ markets: [] }));
  assert.ok(log.mock.calls.some(c => /Market not found/.test(c.arguments[0])));
});

test("order acceptance is nullable and false is flagged in human output", async t => {
  const log = t.mock.method(console, "log", () => {});
  for (const value of [true, false, "false", undefined]) {
    assert.equal(rewardRow({ ...market, acceptingOrders: value }, day)?.acceptingOrders,
      typeof value === "boolean" ? value : null);
  }
  await runRewards([], async () => ({ markets: [{ ...market, acceptingOrders: false }] }));
  assert.ok(log.mock.calls.some(c => /not accepting orders/i.test(c.arguments[0])));
});

test("pool totals suppress floating point noise and retain tiny rates", async () => {
  for (const [rates, total] of [[[0.1, 0.2], 0.3], [[1e-9], 1e-9]] as const) {
    const result = await scanRewards(async () => ({
      markets: rates.map((rewardsDailyRate, id) => ({ id, clobRewards: [{ rewardsDailyRate }] })),
    }));
    assert.equal(result.summary.totalDailyPool, total);
  }
});
