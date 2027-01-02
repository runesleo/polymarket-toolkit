import { runSearch } from "./commands/search.ts";
import { runArb } from "./commands/arb.ts";
import { runEnding } from "./commands/ending.ts";
import { runMovers } from "./commands/movers.ts";
import { runBook } from "./commands/book.ts";
import { runEvent } from "./commands/event.ts";
import { runActivity } from "./commands/activity.ts";
import { runBrier } from "./commands/brier.ts";
import { runCashflow } from "./commands/cashflow.ts";
import { runFees } from "./commands/fees.ts";
import { runLb } from "./commands/lb.ts";
import { runLimits } from "./commands/limits.ts";
import { runMarkets } from "./commands/markets.ts";
import { runMarkout } from "./commands/markout.ts";
import { runMix } from "./commands/mix.ts";
import { runPnlCheck } from "./commands/pnl-check.ts";
import { runProfile } from "./commands/profile.ts";
import { runRedeem } from "./commands/redeem.ts";
import { runRewards } from "./commands/rewards.ts";
import { runScan } from "./commands/scan.ts";
import { runUpdown } from "./commands/updown.ts";
import { runV2Check } from "./commands/v2-check.ts";
import { usage } from "./util.ts";

async function main(): Promise<void> {
  const [cmd, ...rest] = process.argv.slice(2);

  if (!cmd || cmd === "help" || cmd === "--help" || cmd === "-h") {
    usage();
    return;
  }

  switch (cmd) {
    case "profile":
      await runProfile(rest);
      break;
    case "redeem":
      await runRedeem(rest);
      break;
    case "activity":
      await runActivity(rest);
      break;
    case "brier":
      await runBrier(rest);
      break;
    case "search":
      await runSearch(rest);
      break;
    case "markets":
      await runMarkets(rest);
      break;
    case "markout":
      await runMarkout(rest);
      break;
    case "mix":
      await runMix(rest);
      break;
    case "fees":
      await runFees(rest);
      break;
    case "cashflow":
      await runCashflow(rest);
      break;
    case "arb":
      await runArb(rest);
      break;
    case "ending":
      await runEnding(rest);
      break;
    case "movers":
      await runMovers(rest);
      break;
    case "book":
      await runBook(rest);
      break;
    case "event":
      await runEvent(rest);
      break;
    case "rewards":
      await runRewards(rest);
      break;
    case "scan":
      await runScan(rest);
      break;
    case "updown":
      await runUpdown(rest);
      break;
    case "v2-check":
      await runV2Check(rest);
      break;
    case "lb":
      await runLb(rest);
      break;
    case "pnl-check":
      await runPnlCheck(rest);
      break;
    case "limits":
      await runLimits(rest);
      break;
    default:
      console.error(`Unknown command: ${cmd}\n`);
      usage();
      process.exit(1);
  }
}

main().catch((err: unknown) => {
  const message = err instanceof Error ? err.message : String(err);
  console.error(`Error: ${message}`);
  process.exit(1);
});
