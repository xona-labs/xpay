/**
 * Quantum readiness report. Says, layer by layer, what a large quantum
 * computer could and could not break for this wallet. Read-only: it looks at
 * wallet.json metadata and never needs the passphrase. `quantumReport` itself is
 * offline; pass it the result of `checkConnections()` to include connections.
 *
 * Keep this honest. Chain facts are hand-checked and dated by `asOf`; update
 * both together, and never mark a chain resistant before its mainnet verifies
 * post-quantum signatures.
 */

import type { ProfileConfig, WalletFile } from "../profile/types.js";
import type { ConnectionCheck } from "./connection.js";

export { checkConnections, XONA_HOSTS, type ConnectionCheck } from "./connection.js";

/**
 * - `resistant`: no known quantum attack breaks it in practice.
 * - `vulnerable`: a large enough quantum computer would break it. None exists today.
 * - `unprotected`: readable right now, no quantum computer needed.
 * - `unknown`: could not be checked.
 */
export type QuantumStatus = "resistant" | "vulnerable" | "unprotected" | "unknown";

export interface QuantumLayer {
  id: "connections" | "wallet-file" | "solana" | "evm";
  name: string;
  algorithm: string;
  status: QuantumStatus;
  detail: string;
  /** What the user can do about it now, if anything. */
  action?: string;
}

export interface QuantumReport {
  /** Date the chain roadmap facts were last checked (YYYY-MM-DD). */
  asOf: string;
  /** True only when every layer is resistant. */
  quantumSafe: boolean;
  layers: QuantumLayer[];
}

export const QUANTUM_FACTS_AS_OF = "2026-12-23";

export function quantumReport(
  wallet: Pick<WalletFile, "encrypted" | "mnemonic">,
  config: Pick<ProfileConfig, "networks">,
  connections?: ConnectionCheck[],
): QuantumReport {
  const layers: QuantumLayer[] = [walletFileLayer(wallet)];
  if (connections?.length) layers.unshift(connectionLayer(connections));

  if (config.networks.includes("solana")) {
    layers.push({
      id: "solana",
      name: "Solana payments",
      algorithm: "Ed25519",
      status: "vulnerable",
      detail:
        "Normal Solana payments use classical signatures. Its developers are targeting " +
        "March 31, 2027 for post-quantum asset security, and say standard recovery-phrase " +
        "wallets, the kind xPay creates, need no action under the current plan.",
      action: "Keep your recovery phrase backed up. It is what a future migration would rely on.",
    });
  }

  // One derived key signs on every EVM chain, and several EVM signers are
  // registered on every profile, so this layer always applies.
  layers.push({
    id: "evm",
    name: "EVM payments",
    algorithm: "ECDSA secp256k1",
    status: "vulnerable",
    detail:
      "Payments on Ethereum, Base and the other EVM networks use classical signatures. " +
      "Base is targeting Q1 2027 for post-quantum accounts. Ethereum has draft proposals " +
      "and no activation date.",
    action:
      "Keep only a working balance here. Spending caps stop your agent from overspending; " +
      "they cannot stop someone who holds the key.",
  });

  return {
    asOf: QUANTUM_FACTS_AS_OF,
    quantumSafe: layers.every((l) => l.status === "resistant"),
    layers,
  };
}

function connectionLayer(checks: ConnectionCheck[]): QuantumLayer {
  const base = { id: "connections" as const, name: "Connections to Xona" };
  const scope = "Sellers and other networks run their own servers and are not covered by this check.";
  const classical = checks.filter((c) => c.postQuantum === false).map((c) => c.host);
  if (classical.length) {
    return {
      ...base,
      algorithm: "classical key exchange",
      status: "vulnerable",
      detail:
        `No post-quantum key exchange with ${classical.join(", ")}. Traffic recorded today could ` +
        `be read by a future quantum computer. Your keys are never sent. ${scope}`,
      action: "Update Node.js. Xona's servers support ML-KEM; older Node versions do not offer it.",
    };
  }
  const failed = checks.filter((c) => c.postQuantum === undefined);
  if (failed.length) {
    return {
      ...base,
      algorithm: "not checked",
      status: "unknown",
      detail: `Could not check ${failed.map((c) => `${c.host} (${c.error ?? "no answer"})`).join(", ")}.`,
      action: "Try again when you are online.",
    };
  }
  return {
    ...base,
    algorithm: [...new Set(checks.map((c) => c.group))].join(", "),
    status: "resistant",
    detail:
      "Checked just now: this machine and Xona's servers agreed on ML-KEM, the NIST " +
      `post-quantum standard for encrypting connections. ${scope}`,
  };
}

function walletFileLayer(wallet: Pick<WalletFile, "encrypted" | "mnemonic">): QuantumLayer {
  const base = { id: "wallet-file" as const, name: "Wallet file" };
  // Same precedence as unlockWalletFile: a plaintext phrase wins.
  if (wallet.mnemonic || !wallet.encrypted) {
    return {
      ...base,
      algorithm: "none",
      status: "unprotected",
      detail: "The recovery phrase is stored in plaintext. Anyone who can read the file has the wallet.",
      action:
        "Re-import it with a passphrase: `xpay init <new-name> --import`, then delete the old profile.",
    };
  }
  return {
    ...base,
    algorithm: "AES-256-GCM, scrypt key",
    status: "resistant",
    detail:
      "The recovery phrase is encrypted on this device with AES-256, which known quantum " +
      "attacks do not break in practice. It is only as strong as your passphrase.",
    action: "Use a long, unique passphrase.",
  };
}
