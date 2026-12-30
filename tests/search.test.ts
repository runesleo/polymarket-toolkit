import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { searchEvents, searchOptions, type SearchOptions } from "../src/search.ts";
import { parseSearchArgs, runSearch } from "../src/cli/commands/search.ts";

const query = "Fed rates & CPI";
const binary = { slug: "rate-cut", question: "Cut?", outcomes: '["No","Yes"]', outcomePrices: '["0.3","0.7"]' };
const event = { slug: "rates", title: "Fed rates", closed: false, volume: "1234", liquidity: "42",
  endDate: "2027-02-01", markets: [binary] };
const page = (events: unknown[]) => ({ events, pagination: { totalResults: events.length, hasMore: false } });
const deps = (data: unknown) => ({ fetch: async () => Response.json(data) });

test("search validates before fetching and joins CLI words", async () => {
  assert.deepEqual(parseSearchArgs(["Fed", "rates", "--json"]), {
    query: "Fed rates", status: "active", limit: 10, page: 1, sort: "relevance", markets: 3, json: true,
  });
  assert.deepEqual(parseSearchArgs([query, "--status", "resolved", "--limit", "50", "--markets=4",
    "--page", "2", "--sort", "volume"]), {
    query, status: "resolved", limit: 50, page: 2, sort: "volume", markets: 4, json: false,
  });
  let calls = 0;
  for (const invalid of [{ query: "" }, { query: "  " }, { query: "x".repeat(201) }, { status: "open" },
    { sort: "price" }, { markets: 51 }, { page: Infinity }, { limit: NaN }, { limit: 51 }, { page: 0 }]) {
    await assert.rejects(searchEvents({ query, ...invalid } as SearchOptions, {
      fetch: async () => { calls++; return Response.json(page([])); },
    }), /query|--/i);
  }
  assert.equal(calls, 0);
  for (const name of ["limit", "page", "markets"]) {
    for (const arg of ["-1", "0", "NaN", "1.5", "1e1", "", "0x10", "9007199254740992"])
      assert.throws(() => parseSearchArgs([query, "--" + name, arg]), new RegExp("--" + name));
  }
  for (const args of [[], [" "], [query, "--status", "bogus"], [query, "--sort", "date"], [query, "--save"]])
    assert.throws(() => parseSearchArgs(args));
  const cli = spawnSync(process.execPath, ["--experimental-strip-types", "src/cli/main.ts", "search", " "], { encoding: "utf8" });
  assert.equal(cli.status, 1);
  assert.match(cli.stderr, /search query/i);
});

test("Gamma request has only public search parameters and a timeout", async () => {
  const { summary, rows } = await searchEvents({ query, status: "resolved", page: 3, limit: 5 }, {
    fetch: async (input, init) => {
      const url = new URL(String(input));
      assert.equal(url.origin + url.pathname, "https://gamma-api.polymarket.com/public-search");
      assert.deepEqual(Object.fromEntries(url.searchParams), { q: query, events_status: "resolved", page: "3", limit_per_type: "5" });
      assert.equal(init?.method ?? "GET", "GET");
      assert.ok(init?.signal instanceof AbortSignal);
      return Response.json({ pagination: { totalResults: 0, hasMore: false } });
    },
  });
  assert.equal(summary.returnedCount, 0);
  assert.deepEqual(rows, []);
});

test("all slices across unfiltered Gamma page boundaries before sorting", async () => {
  const calls: number[] = [];
  const result = await searchEvents({ query, status: "all", limit: 7, page: 3, sort: "volume" }, {
    fetch: async input => {
      const params = new URL(String(input)).searchParams;
      assert.equal(params.has("events_status"), false);
      const n = Number(params.get("page"));
      calls.push(n);
      const events = Array.from({ length: 20 }, (_, i) => ({ slug: String(i), volume: (n - 1) * 20 + i }));
      return Response.json({ events, pagination: { totalResults: 40, hasMore: n === 1 } });
    },
  });
  assert.deepEqual(calls, [1, 2]);
  assert.deepEqual(result.rows.map(r => r.volume), [20, 19, 18, 17, 16, 15, 14]);
  assert.equal(result.summary.hasMore, true);
  assert.match(result.summary.notes.join(" "), /client-side.*page/);
});

test("prices respect label order, closed events, previews and all market slugs", async () => {
  const markets = [binary, { ...binary, slug: "hold", groupItemTitle: "Hold", outcomePrices: [0.2, 0.8] },
    { ...binary, slug: "settled", closed: true, outcomePrices: [0, 1] }];
  const { rows } = await searchEvents({ query, markets: 1 }, deps(page([
    event, { ...event, markets }, { ...event, markets, closed: true },
    { slug: "multi", markets: [{ slug: "m", outcomes: ["A", "B", "C"], outcomePrices: [0.3, 0.6, 0.1] }] },
  ])));
  assert.deepEqual(rows.map(r => [r.leaders[0].label, r.leaders[0].price]),
    [["Yes", 0.7], ["Hold", 0.8], ["Cut?", 1], ["B", 0.6]]);
  assert.deepEqual(rows[1].marketSlugs, ["rate-cut", "hold", "settled"]);
  assert.equal(rows[1].leaders.length, 1);
  assert.equal(rows[2].leaders[0].closed, true);
});

test("missing values sort last, missing markets and malformed prices remain usable", async () => {
  const data = deps(page([{ slug: "unknown", liquidity: -1, volume: "NaN", endDate: "invalid" },
    event, { slug: "early", endDate: "2027-01-01", liquidity: 0, markets: [
      { ...binary, outcomes: "bad" }, { ...binary, outcomePrices: "[2,-1]" },
    ] }]));
  const { rows } = await searchEvents({ query }, data);
  assert.deepEqual(rows[0], { eventSlug: "unknown", title: "unknown", closed: null,
    volume: null, liquidity: null, endDate: null, marketSlugs: [], leaders: [] });
  assert.deepEqual(rows[2].leaders.map(l => l.price), [null]);
  for (const sort of ["ending", "liquidity"] as const) {
    const result = await searchEvents({ query, sort }, data);
    assert.deepEqual(result.rows.map(r => r.eventSlug),
      sort === "ending" ? ["early", "rates", "unknown"] : ["rates", "early", "unknown"]);
  }
});

test("reports HTTP, non-JSON, API and malformed response errors", async () => {
  await assert.rejects(searchEvents({ query }, { fetch: async () => new Response("", { status: 429 }) }), /HTTP 429/);
  await assert.rejects(searchEvents({ query }, { fetch: async () => new Response("<html>") }), /non-JSON/);
  await assert.rejects(searchEvents({ query }, deps({ type: "error", error: "bad query" })), /bad query/);
  for (const data of [null, [], {}, { events: [] }, page([null]), { ...page([]), events: "invalid" }])
    await assert.rejects(searchEvents({ query }, deps(data)), /Unexpected Gamma/);
});

test("CLI displays slugs, prices and event metadata or exact JSON", async t => {
  const lines: string[] = [];
  t.mock.method(console, "log", (line: string) => lines.push(line));
  const data = deps(page([event]));
  await runSearch([query], data);
  assert.match(lines[1], /Fed rates.*rates.*closed: false/);
  assert.match(lines[2], /volume \$1,234.*liquidity \$42.*2027-02-01/);
  assert.match(lines[3], /Yes 70.00%.*rate-cut --outcome 1/);
  lines.length = 0;
  await runSearch([query, "--json"], data);
  assert.deepEqual(JSON.parse(lines.join("")), await searchEvents(searchOptions({ query }), data));
});

test("queries reject controls before trimming and duplicate options before -- only", () => {
  for (const value of ["\tx", "x\n", "x\u007f", "\u0080x", "x\u0085", "x\u009f"])
    assert.throws(() => parseSearchArgs([value]), /control/);
  for (const [key, value] of Object.entries({ limit: "2", page: "1", markets: "3", status: "all", sort: "volume" })) {
    for (const first of ["-1", value])
      assert.throws(() => parseSearchArgs([query, "--" + key + "=" + first, "--" + key, value]), /Duplicate/);
  }
  const parsed = parseSearchArgs(["--limit", "2", "--", "--limit", "-1", "--json", "--", "--sort=bad"]);
  assert.equal(parsed.query, "--limit -1 --json -- --sort=bad");
  assert.equal(parsed.limit, 2);
  assert.equal(parsed.json, false);
});

test("leaders retain original book selectors independently of price and display label", async t => {
  const markets = [
    { ...binary, groupItemTitle: "Cut" },
    { slug: "abc", outcomes: ["A", "B", "C"], outcomePrices: [0.2, 0.8] },
    { slug: "teams", outcomes: ["Red", "Blue"], outcomePrices: "bad" },
    { ...binary, outcomes: ["Yes", "No"], outcomePrices: [1, -1] },
    ...[undefined, "bad", [], ["A", "a"], ["", "Yes"]].map(outcomes => ({ ...binary, outcomes })),
  ];
  const data = deps(page([{ ...event, markets }, { slug: "choice", markets: [
    { slug: "colors", outcomes: ["Red", "Blue"], outcomePrices: [0.2, 0.8] },
  ] }]));
  const { rows } = await searchEvents({ query, markets: 20 }, data);
  assert.deepEqual(rows[0].leaders.map(l => [l.label, l.outcomeLabel, l.outcomeIndex, l.price]), [
    ["Cut", "Yes", 1, 0.7], ["A", "A", 0, null], ["B", "B", 1, null], ["C", "C", 2, null],
    ["Red", "Red", 0, null], ["Blue", "Blue", 1, null], ["Cut?", "Yes", 0, null],
  ]);
  assert.deepEqual(rows[1].leaders.map(l => [l.outcomeLabel, l.outcomeIndex]), [["Blue", 1], ["Red", 0]]);
  const lines: string[] = [];
  t.mock.method(console, "log", (line: string) => lines.push(line));
  await runSearch([query], data);
  assert.match(lines.join("\n"), /Cut \(Yes\).*rate-cut --outcome 1/);
  assert.match(lines.join("\n"), /Blue .*colors --outcome 1/);
});

function unfiltered(events: unknown[], calls: number[]) {
  return {
    fetch: async (input: URL | RequestInfo) => {
      const n = Number(new URL(String(input)).searchParams.get("page"));
      calls.push(n);
      return Response.json({
        events: events.slice((n - 1) * 20, n * 20),
        pagination: { totalResults: events.length, hasMore: n * 20 < events.length },
      });
    },
  };
}

test("all requests only overlapping upstream pages and stops at the last page", async () => {
  for (const [limit, page, total, expectedCalls] of [
    [7, 5, 60, [2]], [20, 2, 40, [2]], [20, 2, 41, [2]], [21, 1, 21, [1, 2]],
    [21, 2, 60, [2, 3]], [49, 2, 98, [3, 4, 5]], [49, 3, 160, [5, 6, 7, 8]],
    [50, 2, 100, [3, 4, 5]], [50, 2, 62, [3, 4]], [50, 3, 62, [6]], [7, 6, 35, [2]],
  ] as const) {
    const events = Array.from({ length: total }, (_, i) => ({ slug: String(i) }));
    const calls: number[] = [];
    const { rows, summary } = await searchEvents({ query, status: "all", limit, page }, unfiltered(events, calls));
    assert.deepEqual(calls, expectedCalls);
    assert.deepEqual(rows.map(r => r.eventSlug), events.slice((page - 1) * limit, page * limit).map(e => e.slug));
    assert.equal(summary.hasMore, total > page * limit);
    assert.equal(summary.totalResults, total);
    assert.equal(summary.returnedCount, rows.length);
  }
});

test("only discarded records inside the requested slice are counted, without backfilling", async () => {
  const events = Array.from({ length: 30 }, (_, i) => ({ slug: [13, 14, 20, 21].includes(i) ? " " : String(i) }));
  const { rows, summary } = await searchEvents({ query, status: "all", limit: 7, page: 3 }, unfiltered(events, []));
  assert.deepEqual(rows.map(r => r.eventSlug), ["15", "16", "17", "18", "19"]);
  assert.equal(summary.skippedMalformedCount, 2);
  assert.match(summary.notes.join(" "), /Skipped 2 .*slug/);
  assert.equal(summary.totalResults, 30);
  assert.equal(summary.hasMore, true);
});

test("equal and missing sort keys preserve relevance within each group", async () => {
  const keys = { volume: 0, liquidity: 0, endDate: "2027-01-01" };
  const data = deps(page([{ slug: "z" }, { slug: "b", ...keys }, { slug: "y" }, { slug: "a", ...keys }]));
  for (const sort of ["volume", "liquidity", "ending"] as const) {
    const { rows } = await searchEvents({ query, sort }, data);
    assert.deepEqual(rows.map(r => r.eventSlug), ["b", "a", "z", "y"]);
  }
});

test("a shared timeout aborts a later fetch without returning partial results", async t => {
  const controller = new AbortController();
  t.mock.method(AbortSignal, "timeout", () => controller.signal);
  let calls = 0;
  await assert.rejects(searchEvents({ query, status: "all", limit: 50 }, {
    fetch: async (_, init) => {
      assert.equal(init?.signal, controller.signal);
      if (++calls === 1) return Response.json({
        events: Array(20).fill(event), pagination: { totalResults: 60, hasMore: true },
      });
      controller.abort();
      controller.signal.throwIfAborted();
      throw new Error("Expected abort");
    },
  }), { name: "AbortError" });
  assert.equal(calls, 2);
});

test("aborting while consuming the response body preserves the abort error", async t => {
  const controller = new AbortController();
  t.mock.method(AbortSignal, "timeout", () => controller.signal);
  await assert.rejects(searchEvents({ query }, {
    fetch: async (_, init) => {
      const signal = init?.signal;
      assert.ok(signal);
      return new Response(new ReadableStream({
        start(stream) {
          signal.addEventListener("abort", () => stream.error(signal.reason));
        },
        pull() { controller.abort(); },
      }, { highWaterMark: 0 }));
    },
  }), { name: "AbortError" });
});
