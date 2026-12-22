/** `xpay security` - quantum readiness of the active profile, layer by layer. */

import chalk from "chalk";
import { profileExists, profilePath, readConfigFile, readWalletFile } from "../profile/storage.js";
import { checkConnections, quantumReport, type QuantumStatus } from "../security/index.js";
import { getActiveProfile } from "./accounts.js";

const LABEL: Record<QuantumStatus, string> = {
  resistant: chalk.green("quantum-resistant"),
  vulnerable: chalk.yellow("not quantum-resistant yet"),
  unprotected: chalk.red("not encrypted"),
  unknown: chalk.dim("not checked"),
};

export async function runSecurity(opts: { profile?: string; json?: boolean; offline?: boolean }): Promise<void> {
  const name = opts.profile ?? getActiveProfile();
  if (!profileExists(name)) {
    console.error(chalk.red(`✗ Profile "${name}" not found.`) + " Run `xpay init` to create one.");
    process.exit(1);
  }
  const dir = profilePath(name);
  const report = quantumReport(
    readWalletFile(dir),
    readConfigFile(dir),
    opts.offline ? undefined : await checkConnections(),
  );

  if (opts.json) {
    console.log(JSON.stringify({ profile: name, ...report }, null, 2));
    return;
  }

  console.log("");
  console.log(chalk.bold(`Quantum readiness for "${name}"`));
  for (const layer of report.layers) {
    console.log("");
    console.log(`  ${chalk.bold(layer.name)}  ${LABEL[layer.status]}  ${chalk.dim(layer.algorithm)}`);
    console.log(`    ${layer.detail}`);
    if (layer.action) console.log(chalk.dim(`    → ${layer.action}`));
  }
  console.log("");
  console.log(chalk.dim(`  No quantum computer today can break these signatures. Chain status checked ${report.asOf}.`));
  console.log("");
}
