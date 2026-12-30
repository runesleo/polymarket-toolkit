import { parseSearchArgs } from "../../src/cli/commands/search.ts";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { z } from "zod";

import { parseArbArgs } from "../../src/cli/commands/arb.ts";
import { parseBookArgs } from "../../src/cli/commands/book.ts";
import { parseMoversArgs } from "../../src/cli/commands/movers.ts";
import { parseEndingArgs } from "../../src/cli/commands/ending.ts";
import { parseEventArgs } from "../../src/cli/commands/event.ts";
import { parseRewardArgs } from "../../src/cli/commands/rewards.ts";
import { PM_TOOLS, ToolArgumentError } from "../src/tools.ts";
import { runPmCli } from "../src/runner.ts";
import { handleToolCall } from "../src/handler.ts";

const byName = Object.fromEntries(PM_TOOLS.map((t) => [t.name, t]));

describe("tool argv building", () => {
  it("pm_profile builds json argv", () => {
    const argv = byName.pm_profile.buildArgv({ input: "0xabc123" });
    assert.deepEqual(argv, ["profile", "0xabc123", "--json"]);
  });

  it("pm_activity always pins limit and single page (CLI default is 500×10 pages)", () => {
    assert.deepEqual(byName.pm_activity.buildArgv({ input: "someuser", limit: 50 }), [
      "activity",
      "someuser",
      "--limit",
      "50",
      "--max-pages",
      "1",
      "--json",
    ]);
    assert.deepEqual(byName.pm_activity.buildArgv({ input: "someuser" }), [
      "activity",
      "someuser",
      "--limit",
      "20",
      "--max-pages",
      "1",
      "--json",
    ]);
  });

  it("pm_markout pins a fill count below the CLI default (each market costs a book fetch)", () => {
    assert.deepEqual(byName.pm_markout.buildArgv({ input: "0xabc123" }), [
      "markout",
      "0xabc123",
      "--fills",
      "100",
      "--json",
    ]);
    assert.deepEqual(byName.pm_markout.buildArgv({ input: "0xabc123", fills: 250 }), [
      "markout",
      "0xabc123",
      "--fills",
      "250",
      "--json",
    ]);
  });

  it("pm_mix defaults to the full row limit (the overlap needs both pages deep)", () => {
    assert.deepEqual(byName.pm_mix.buildArgv({ input: "0xabc123" }), [
      "mix",
      "0xabc123",
      "--limit",
      "500",
      "--json",
    ]);
  });

  it("every tool only emits read-only pm subcommands", () => {
    const allowed = new Set([
      "profile",
      "activity",
      "brier",
      "markout",
      "mix",
      "pnl-check",
      "scan",
      "rewards",
      "event",
      "arb",
      "search",
      "movers",
      "ending",
      "book",
      "updown",
      "lb",
      "redeem",
      "v2-check",
      "limits",
    ]);
    for (const tool of PM_TOOLS) {
      const argv = tool.buildArgv({ input: "x0", address: "0xabc", slug: "s1", target: "s1" });
      assert.ok(allowed.has(argv[0]), `${tool.name} maps to unexpected command ${argv[0]}`);
      assert.ok(!argv.includes("--save"), `${tool.name} must not write snapshots`);
    }
  });
});

describe("scanner SDK validation", () => {
  it("rejects unknown keys during SDK validation before the handler runs", async () => {
    const client = new Client({ name: "validation-test", version: "1" });
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: ["--experimental-strip-types", fileURLToPath(new URL("../src/server.ts", import.meta.url))],
    });
    try {
      await client.connect(transport);
      const result = await client.callTool({ name: "pm_arb", arguments: { min_edge_bps: 50 } });
      assert.equal(result.isError, true);
      assert.match(JSON.stringify(result.content), /Input validation error.*min_edge_bps/);
      const movers = await client.callTool({ name: "pm_movers", arguments: { min_volume: 10 } });
      assert.equal(movers.isError, true);
      assert.match(JSON.stringify(movers.content), /Input validation error.*min_volume/);
      const ending = await client.callTool({ name: "pm_ending", arguments: { min_prob: 0.1 } });
      assert.equal(ending.isError, true);
      assert.match(JSON.stringify(ending.content), /Input validation error.*min_prob/);
    } finally {
      await client.close();
    }
  });
});

describe("pm_arb", () => {
  const tool = byName.pm_arb;
  const schema = z.object(tool.schema).strict();
  const argv = (args: Record<string, unknown>) => tool.buildArgv(schema.parse(args));

  it("preserves defaults and maps all filters including zeros", () => {
    assert.deepEqual(argv({}), ["arb", "--json"]);
    assert.deepEqual(argv({ limit: 0, minEdgeBps: 0, minLiquidity: 0, type: "all" }),
      ["arb", "--limit", "0", "--min-edge-bps", "0", "--min-liquidity", "0", "--type", "all", "--json"]);
    for (const type of ["binary", "negrisk"]) {
      const filters = { limit: 100, minEdgeBps: 1e-7, minLiquidity: 10.25, type };
      assert.deepEqual(parseArbArgs(argv(filters).slice(1)), { ...filters, json: true });
    }
  });

  it("rejects invalid filters and unknown keys before calling the CLI", async () => {
    for (const [key, values] of Object.entries({
      limit: [-1, 0.5, 101, "1"], minEdgeBps: [-1, Infinity, NaN, "0"],
      minLiquidity: [-0.1, Infinity, NaN, null], type: ["event", "--save"], slug: ["extra"],
    })) {
      for (const value of values) {
        const args = { [key]: value };
        assert.equal(schema.safeParse(args).success, false);
        assert.equal((await handleToolCall(tool, args)).isError, true);
      }
    }
  });
});

describe("pm_search", () => {
  const tool = byName.pm_search;
  const schema = z.object(tool.schema).strict();
  const argv = (args: Record<string, unknown>) => tool.buildArgv(schema.parse(args));

  it("passes one keyword argument and round-trips every filter", () => {
    assert.deepEqual(argv({ query: "  Fed rates  " }), ["search", "Fed rates", "--json"]);
    const args = { query: "世界杯 & sports", status: "all", limit: 50, page: 2, sort: "ending", markets: 1 };
    assert.deepEqual(argv(args), ["search", args.query, "--status", "all", "--limit", "50",
      "--page", "2", "--sort", "ending", "--markets", "1", "--json"]);
    assert.deepEqual(parseSearchArgs(argv(args).slice(1)), { ...args, json: true });
  });

  it("checks controls before trimming and matches CLI pagination bounds", () => {
    for (const query of ["\tx", "x\n", "x\u007f", "\u0080x", "x\u0085", "x\u009f"])
      assert.equal(schema.safeParse({ query }).success, false);
    for (const limit of [undefined, 2, 50]) {
      const page = Math.floor(Number.MAX_SAFE_INTEGER / (limit ?? 10));
      const args = { query: "x", limit, page };
      assert.equal(parseSearchArgs(argv(args).slice(1)).page, page);
      assert.throws(() => argv({ ...args, page: page + 1 }), ToolArgumentError);
      assert.throws(() => parseSearchArgs([...argv(args).slice(1, -3), "--page", String(page + 1)]), /too large/);
    }
  });

  it("rejects flags, invalid queries, unknown fields and invalid filters", () => {
    assert.throws(() => argv({}));
    for (const args of [
      { query: " " }, { query: " --json" }, { query: "a\0b" }, { query: "a".repeat(201) },
      { status: "open" }, { sort: "price" }, { page: 0 }, { page: 1.5 }, { limit: 51 }, { limit: "1" },
      { markets: -1 }, { markets: 51 }, { slug: "oops" },
    ]) assert.throws(() => argv({ query: "a", ...args }));
  });
});

describe("pm_movers", () => {
  const tool = byName.pm_movers;
  const schema = z.object(tool.schema).strict();
  const argv = (args: Record<string, unknown>) => tool.buildArgv(schema.parse(args));

  it("emits only supplied filters and round-trips through the CLI", () => {
    assert.deepEqual(argv({}), ["movers", "--json"]);
    assert.deepEqual(argv({ excludeSettled: false, limit: 0 }), ["movers", "--limit", "0", "--json"]);
    const args = { window: "1h", minLiquidity: 0, minVolume: 1e-7, minChangePct: 100,
      direction: "down", excludeSettled: true, limit: 500 };
    assert.deepEqual(argv(args), ["movers", "--window", "1h", "--min-liquidity", "0", "--min-volume", "0.0000001",
      "--min-change-pct", "100", "--direction", "down", "--exclude-settled", "--limit", "500", "--json"]);
    assert.deepEqual(parseMoversArgs(argv(args).slice(1)), { ...args, json: true });
  });

  it("round-trips zero filters and false through the movers CLI parser", () => {
    const args = { minLiquidity: 0, minVolume: 0, minChangePct: 0, limit: 0, excludeSettled: false };
    assert.deepEqual(parseMoversArgs(argv(args).slice(1)), { ...args, window: "1d", direction: "all", json: true });
  });

  it("rejects unknown keys, invalid ranges and wrong types", () => {
    for (const args of [
      { window: "1y" }, { direction: "flat" }, { minLiquidity: -1 }, { minVolume: Infinity },
      { minVolume: -1 }, { minChangePct: -1 }, { minChangePct: 100.01 }, { minChangePct: "5" },
      { excludeSettled: 1 }, { limit: -1 }, { limit: 501 }, { limit: 0.5 }, { slug: "extra" },
    ]) assert.throws(() => argv(args));
  });
});

describe("pm_ending", () => {
  const tool = byName.pm_ending;
  const schema = z.object(tool.schema).strict();
  const argv = (args: Record<string, unknown>) => tool.buildArgv(schema.parse(args));

  it("preserves CLI defaults and round-trips zeros and decimals", () => {
    assert.deepEqual(argv({}), ["ending", "--json"]);
    assert.deepEqual(parseEndingArgs(argv({}).slice(1)), {
      hours: 72, minLiquidity: 5000, minProb: 0.05, maxProb: 0.95, sort: "soonest", limit: 20, json: true,
    });
    const zero = { hours: 8760, minLiquidity: 0, minProb: 0, maxProb: 0, sort: "soonest", limit: 0 };
    assert.deepEqual(argv(zero), ["ending", "--hours", "8760", "--min-liquidity", "0", "--min-prob", "0",
      "--max-prob", "0", "--sort", "soonest", "--limit", "0", "--json"]);
    assert.deepEqual(parseEndingArgs(argv(zero).slice(1)), { ...zero, json: true });
    for (const sort of ["liquidity", "volume"]) {
      const filters = { hours: 0.25, minLiquidity: 12.5, minProb: 1e-7, maxProb: 1, sort, limit: 100 };
      assert.deepEqual(parseEndingArgs(argv(filters).slice(1)), { ...filters, json: true });
    }
  });

  it("rejects inverted bands including implicit bounds", async () => {
    for (const args of [{ minProb: 0.6, maxProb: 0.5 }, { minProb: 0.96 }, { maxProb: 0.04 }]) {
      assert.throws(() => argv(args), ToolArgumentError);
      const result = await handleToolCall(tool, args);
      assert.equal(result.isError, true);
      assert.match(result.content[0].text, /invalid arguments.*minProb.*maxProb/);
    }
  });

  it("rejects invalid filters and unknown keys before calling the CLI", async () => {
    for (const [key, values] of Object.entries({
      hours: [0, -1, 8760.01, 8761, 1e9, "1", NaN], minLiquidity: [-1, Infinity, null],
      minProb: [-0.1, 1.01, "0"], maxProb: [-1, 2, null], sort: ["date", "--save"],
      limit: [-1, 0.5, 101, "1"], slug: ["extra"], min_prob: [0.5],
    })) {
      for (const value of values) {
        const args = { [key]: value };
        assert.equal(schema.safeParse(args).success, false);
        assert.equal((await handleToolCall(tool, args)).isError, true);
      }
    }
  });
});

describe("pm_book", () => {
  const tool = byName.pm_book;
  const schema = z.object(tool.schema);
  const argv = (args: Record<string, unknown>) => tool.buildArgv(schema.parse(args));

  it("preserves defaults, long token ids and zero displayed levels", () => {
    const target = "123456789012345678901234567890";
    assert.deepEqual(argv({ target }), ["book", target, "--json"]);
    assert.deepEqual(argv({ target: "race-1", outcome: "No", side: "sell", shares: 2.5, levels: 0 }),
      ["book", "race-1", "--outcome", "No", "--side", "sell", "--shares", "2.5", "--levels", "0", "--json"]);
    const args = argv({ target: "race", outcome: "1", amount: 1e-7, levels: 50 });
    assert.deepEqual(args, ["book", "race", "--outcome", "1", "--amount", "0.0000001", "--levels", "50", "--json"]);
    const parsed = parseBookArgs(args.slice(1));
    assert.deepEqual([parsed.amount, parsed.levels, parsed.json], [1e-7, 50, true]);
  });

  it("passes realistic outcome labels as a single CLI argument", () => {
    for (const outcome of ["Donald Trump", "Team A / Draw", "O'Brien + Café 50%", "Yes", "0", "x".repeat(128)]) {
      const args = argv({ target: "race", outcome });
      assert.deepEqual(args, ["book", "race", "--outcome", outcome, "--json"]);
      assert.equal(parseBookArgs(args.slice(1)).outcome, outcome);
    }
    for (const outcome of ["   ", "--amount", " -x", "a\nb", "a\r", "\tYes", "a\0b", "\u0085", "a\u2028b", "x".repeat(129)])
      assert.equal(schema.safeParse({ target: "race", outcome }).success, false);
  });

  it("rejects token outcomes and standalone sides before spawning the CLI", () => {
    assert.throws(() => argv({ target: "12345678901234567890", outcome: "0" }), /outcome requires a market slug/);
    for (const side of ["buy", "sell"])
      assert.throws(() => argv({ target: "race", side }), /side requires amount or shares/);
  });

  it("rejects unsafe inputs and conflicting sizes before invoking the CLI", async () => {
    assert.equal(schema.safeParse({}).success, false);
    for (const [key, values] of Object.entries({
      target: ["", "--json", "a;b"], outcome: ["", "--side", "a;b"], side: ["bid"],
      amount: [0, -1, Infinity], shares: [-1, 0, NaN], levels: [-1, 1.2, 51],
    })) {
      for (const value of values)
        assert.equal(schema.safeParse({ target: "race", [key]: value }).success, false, `${key}=${value}`);
    }
    const result = await handleToolCall(tool, { target: "race", shares: 1, amount: 1 });
    assert.equal(result.isError, true);
    assert.match(result.content[0].text, /invalid arguments.*mutually exclusive/);
  });
});

describe("pm_event", () => {
  const tool = byName.pm_event;
  const schema = z.object(tool.schema);
  const argv = (args: Record<string, unknown>) => tool.buildArgv(schema.parse(args));

  it("preserves defaults and accepts one event slug", () => {
    assert.deepEqual(argv({}), ["event", "--json"]);
    assert.deepEqual(argv({ slug: "race-1" }), ["event", "race-1", "--json"]);
    assert.deepEqual(argv({ neg_risk_only: false }), ["event", "--json"]);
  });

  it("emits scan flags and round-trips decimal filters through the CLI", () => {
    assert.deepEqual(argv({ limit: 100, min_volume: 0, neg_risk_only: true, sort: "outcomes" }),
      ["event", "--limit", "100", "--min-volume", "0", "--neg-risk-only", "--sort", "outcomes", "--json"]);
    const [command, ...args] = argv({ limit: 0, min_volume: 1e-7, neg_risk_only: true, sort: "overround" });
    assert.equal(command, "event");
    assert.ok(args.includes("0.0000001"));
    const parsed = parseEventArgs(args);
    assert.deepEqual([parsed.limit, parsed.minVolume24hr, parsed.negRiskOnly, parsed.sort, parsed.json],
      [0, 1e-7, true, "overround", true]);
  });

  it("rejects unsafe slugs and invalid scan options", () => {
    for (const [key, values] of Object.entries({
      slug: ["", "-x", "--limit", "two words", "a;b"],
      limit: [-1, 0.5, 101], min_volume: [-0.1, Infinity, NaN],
      neg_risk_only: [1, "true"], sort: ["liquidity"],
    })) {
      for (const value of values)
        assert.equal(schema.safeParse({ [key]: value }).success, false, `${key}=${value}`);
    }
  });

  it("rejects each scan option with a slug before invoking the CLI", async () => {
    const options = { limit: 0, min_volume: 0, neg_risk_only: false, sort: "volume" };
    for (const [key, value] of Object.entries(options)) {
      const result = await handleToolCall(tool, { slug: "race-1", [key]: value });
      assert.equal(result.isError, true);
      assert.equal(result.content[0].text, `invalid arguments: slug cannot be combined with ${key}`);
    }
  });
});

describe("pm_rewards", () => {
  const tool = byName.pm_rewards;
  const schema = z.object(tool.schema);
  const argv = (args: Record<string, unknown>) => tool.buildArgv(schema.parse(args));

  it("preserves CLI defaults and supports a single market lookup", () => {
    assert.deepEqual(argv({}), ["rewards", "--json"]);
    assert.deepEqual(argv({ slug: "market-1" }), ["rewards", "market-1", "--json"]);
  });

  it("emits only supplied scan flags, including zeros and decimal filters", () => {
    assert.deepEqual(argv({ limit: 0 }), ["rewards", "--limit", "0", "--json"]);
    assert.deepEqual(argv({ min_rate: 1e-7 }), ["rewards", "--min-rate", "0.0000001", "--json"]);
    assert.deepEqual(argv({ sort: "rate" }), ["rewards", "--sort", "rate", "--json"]);
    assert.deepEqual(
      argv({ pages: 50, limit: 100, min_rate: 0, max_min_size: 25.5, sort: "pool-per-liquidity" }),
      ["rewards", "--pages", "50", "--limit", "100", "--min-rate", "0",
        "--max-min-size", "25.5", "--sort", "pool-per-liquidity", "--json"],
    );
  });

  it("round-trips a small rate and summary-only limit through the CLI parser", () => {
    const [command, ...args] = argv({ min_rate: 1e-7, limit: 0 });
    assert.equal(command, "rewards");
    const parsed = parseRewardArgs(args);
    assert.equal(parsed.minRate, 1e-7);
    assert.equal(parsed.limit, 0);
    assert.equal(parsed.json, true);
  });

  it("rejects unsafe slugs and invalid scan options", () => {
    for (const [key, values] of Object.entries({
      slug: ["", "-x", "--pages", "two words", "a;b", "$(id)"],
      pages: ["all", 0, -1, 1.5, 51],
      limit: [-1, 0.5, 101],
      min_rate: [-0.1, Infinity],
      max_min_size: [-1, NaN],
      sort: ["liquidity"],
    })) {
      for (const value of values) {
        assert.equal(schema.safeParse({ [key]: value }).success, false, `${key}=${value}`);
      }
    }
  });

  it("rejects each scan option with a slug before invoking the CLI", async () => {
    const options = { pages: 1, limit: 0, min_rate: 0, max_min_size: 0, sort: "rate" };
    for (const [key, value] of Object.entries(options)) {
      const result = await handleToolCall(tool, { slug: "market-1", [key]: value });
      assert.equal(result.isError, true);
      assert.equal(result.content[0].text, `invalid arguments: slug cannot be combined with ${key}`);
    }
  });
});

describe("input validation blocks argv injection", () => {
  it("rejects leading-dash and shell-ish values", () => {
    const schema = z.object(byName.pm_profile.schema);
    assert.equal(schema.safeParse({ input: "--save" }).success, false);
    assert.equal(schema.safeParse({ input: "a; rm -rf" }).success, false);
    assert.equal(schema.safeParse({ input: "$(whoami)" }).success, false);
    assert.equal(schema.safeParse({ input: "0xAbC_ok-1.2" }).success, true);
  });

  it("bounds activity limit", () => {
    const schema = z.object(byName.pm_activity.schema);
    assert.equal(schema.safeParse({ input: "u", limit: 0 }).success, false);
    assert.equal(schema.safeParse({ input: "u", limit: 501 }).success, false);
    assert.equal(schema.safeParse({ input: "u", limit: 100 }).success, true);
  });
});

describe("handler double-validation", () => {
  it("rejects invalid args before buildArgv even without SDK validation", async () => {
    const result = await handleToolCall(byName.pm_profile, { input: "--save" });
    assert.equal(result.isError, true);
    assert.match(result.content[0].text, /invalid arguments/);
  });

  it("rejects unknown extra keys (strict)", async () => {
    const result = await handleToolCall(byName.pm_rate_limits, { save: true });
    assert.equal(result.isError, true);
  });

  it("passes validated args through to the real CLI", async () => {
    const result = await handleToolCall(byName.pm_rate_limits, {});
    assert.notEqual(result.isError, true);
    assert.ok(result.content[0].text.length > 0);
  });
});

describe("runner", () => {
  it("executes the real CLI offline (limits registry, no network)", async () => {
    const result = await runPmCli(["limits"], 30_000);
    assert.equal(result.code, 0);
    assert.ok(result.stdout.length > 0);
  });

  it("surfaces non-zero exit as error result", async () => {
    const result = await runPmCli(["definitely-not-a-command"], 30_000);
    assert.notEqual(result.code, 0);
  });
});
