import { parseArgs } from "node:util";
import { getBook, validateBookOptions, type BookDeps, type BookLevel, type BookOptions } from "../../book.ts";
import { printJson } from "../util.ts";

export function parseBookArgs(args: string[]): BookOptions & { json: boolean } {
  for (const [i, arg] of args.entries()) {
    if (/^--(amount|shares|levels|outcome)$/.test(arg) && /^-[\d.]/.test(args[i + 1]))
      throw new Error(`${arg} cannot be negative`);
  }
  const { values, positionals } = parseArgs({
    args, allowPositionals: true,
    options: {
      json: { type: "boolean", default: false },
      outcome: { type: "string" },
      side: { type: "string" },
      amount: { type: "string" },
      shares: { type: "string" },
      levels: { type: "string" },
    },
  });
  if (positionals.length !== 1) throw new Error("Expected exactly one market slug or token id");
  const side = values.side ?? "buy";
  if (side !== "buy" && side !== "sell") throw new Error("--side must be buy or sell");
  if (values.side !== undefined && values.amount === undefined && values.shares === undefined)
    throw new Error("--side requires --amount or --shares");
  if (values.levels !== undefined && !/^\d+$/.test(values.levels))
    throw new Error("--levels requires an integer from 0 to 50");
  function size(key: "amount" | "shares") {
    const value = values[key];
    if (value === undefined) return undefined;
    if (!/^(?:\d+\.?\d*|\.\d+)$/.test(value)) throw new Error(`--${key} requires a positive number`);
    return Number(value);
  }
  const options: BookOptions = {
    target: positionals[0].trim(), outcome: values.outcome?.trim(), side,
    amount: size("amount"), shares: size("shares"), levels: Number(values.levels ?? 5),
  };
  validateBookOptions(options);
  return { ...options, json: values.json };
}

const fmt = (n: number | null) => n == null ? "—" : n.toLocaleString("en-US", { maximumFractionDigits: 4 });
const cents = (n: number | null) => n == null ? "—" : fmt(n * 100) + "¢";
const ladder = (rows: BookLevel[]) => rows.map(r => `${cents(r.price)} × ${fmt(r.size)}`).join(" · ") || "—";

export async function runBook(argv: string[], deps: BookDeps = {}) {
  const options = parseBookArgs(argv);
  const result = await getBook(options, deps);
  if (options.json) return printJson(result);
  const { market, book, simulation: s } = result;
  if (!book) return console.log(`Market not found · ${result.target}`);
  if (market) console.log(`${market.question || market.slug} · ${market.outcome} [${market.index}]`);
  console.log(`Token ${result.tokenId} · ${book.bidLevels} bids · ${book.askLevels} asks`);
  console.log(`Best bid ${cents(book.bestBid)} · best ask ${cents(book.bestAsk)} · mid ${cents(book.mid)} · ` +
    `spread ${book.spreadCents == null ? "—" : book.spreadCents + "¢"} (${fmt(book.spreadBps)} bps)`);
  for (const d of book.depthBands) {
    console.log(`±${d.pct}% of mid · bids ${fmt(d.bidShares)} shares ($${fmt(d.bidUsdc)}) · ` +
      `asks ${fmt(d.askShares)} shares ($${fmt(d.askUsdc)})`);
  }
  if (options.levels) {
    console.log(`Bids · ${ladder(book.bids)}`);
    console.log(`Asks · ${ladder(book.asks)}`);
  }
  if (s) {
    const unit = s.inputMode === "usdc" ? "USDC" : "shares";
    console.log(`Simulated ${s.side} ${fmt(s.requested)} ${unit} · filled ${fmt(s.filledShares)} shares for ` +
      `${fmt(s.totalUsdc)} USDC · unfilled ${fmt(s.unfilled)} ${unit} · ${s.levelsConsumed} levels`);
    console.log(`VWAP ${cents(s.vwap)} · worst ${cents(s.worstFillPrice)} · slippage ` +
      `${fmt(s.slippageVsMidBps)} bps vs mid · ${fmt(s.slippageVsBestBps)} bps vs best`);
    for (const warning of s.warnings) console.log(`Warning: ${warning}`);
  }
  console.log(result.notes.join(" "));
}
