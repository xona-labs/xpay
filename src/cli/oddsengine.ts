/**
 * `xpay oddsengine enable|disable|status` - toggle the OddsEngine payee guard
 * for the active profile. When on, every payment or transfer to an address not
 * seen before is checked for drainer links first (~$0.015 per new payee, paid
 * from the wallet, verdicts cached under ~/.xpay/cache).
 */

import chalk from "chalk";
import { setProfileOddsEngine, readProfileConfig } from "../profile/index.js";
import { profileExists } from "../profile/storage.js";
import { getActiveProfile } from "./accounts.js";

type OnCareful = "approve" | "warn" | "block";

function resolveProfileOrExit(profileName?: string): string {
  const name = profileName ?? getActiveProfile();
  if (!profileExists(name)) {
    console.error(chalk.red(`✗ Profile "${name}" not found. Run \`xpay init\` first.`));
    process.exit(1);
  }
  return name;
}

export function runOddsEngineEnable(opts: { profile?: string; onCareful?: string; minUsd?: string }): void {
  const name = resolveProfileOrExit(opts.profile);
  const onCareful = (opts.onCareful ?? "approve") as OnCareful;
  if (!["approve", "warn", "block"].includes(onCareful)) {
    console.error(chalk.red(`✗ --on-careful must be approve, warn or block (got "${opts.onCareful}").`));
    process.exit(1);
  }
  const minUsd = opts.minUsd !== undefined ? Number(opts.minUsd) : undefined;
  if (minUsd !== undefined && !(minUsd >= 0)) {
    console.error(chalk.red(`✗ --min-usd must be a number >= 0.`));
    process.exit(1);
  }
  setProfileOddsEngine(name, { enabled: true, onCareful, ...(minUsd !== undefined ? { minUsd } : {}) });
  console.log("");
  console.log(chalk.green(`✔ OddsEngine payee guard enabled for "${name}".`));
  console.log(chalk.dim("  Before paying or sending to a new address, xPay pays ~$0.015 to check it"));
  console.log(chalk.dim("  for drainer links, look-alikes and brand-new wallets. Verdicts are cached."));
  console.log(chalk.dim(`  DO NOT SIGN blocks. CAREFUL: ${onCareful}. OddsEngine down: payment proceeds.`));
  console.log("");
}

export function runOddsEngineDisable(opts: { profile?: string }): void {
  const name = resolveProfileOrExit(opts.profile);
  setProfileOddsEngine(name, null);
  console.log(chalk.green(`✔ OddsEngine payee guard disabled for "${name}".`));
}

export function runOddsEngineStatus(opts: { profile?: string }): void {
  const name = resolveProfileOrExit(opts.profile);
  const cfg = readProfileConfig(name).oddsEngine;
  if (!cfg?.enabled) {
    console.log(`OddsEngine payee guard: ${chalk.dim("off")}  (enable with \`xpay oddsengine enable\`)`);
    return;
  }
  console.log(
    `OddsEngine payee guard: ${chalk.green("on")}  on-careful=${cfg.onCareful ?? "approve"}  min-usd=${cfg.minUsd ?? 0}`,
  );
}
