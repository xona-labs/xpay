/**
 * Profile API - public SDK surface for keyfile management.
 *
 * Programmatic usage:
 * ```ts
 * import { initProfile, loadProfile, listProfiles } from "@xona-labs/xpay";
 *
 * const created = await initProfile({ name: "default", passphrase: "..." });
 * console.log(created.mnemonic);             // back this up!
 * console.log(created.addresses);            // { solana, evm }
 *
 * const p = await loadProfile({ name: "default", passphrase: "..." });
 * // → can be fed directly to createXPay({ profile: p })
 * ```
 *
 * CLI usage is a thin wrapper around these functions.
 */

import { addressesFromMnemonic, generateNewMnemonic, deriveKeysFromMnemonic } from "./derive.js";
import {
  buildWalletFile,
  defaultConfig,
  listProfiles as listProfilesFn,
  profileExists,
  profilePath,
  readConfigFile,
  readWalletFile,
  unlockWalletFile,
  writeConfigFile,
  writeWalletFile,
} from "./storage.js";
import type { LoadedProfile, ProfileConfig, WalletFile } from "./types.js";
import type { Signer } from "../types.js";
import { rawSolanaSigner } from "../signers/raw-solana.js";
import { rawEvmSigner } from "../signers/raw-evm.js";

export * from "./types.js";
export { generateNewMnemonic, addressesFromMnemonic } from "./derive.js";
export { xpayHome, workspaceXpayDir, listProfiles } from "./storage.js";

// -----------------------------------------------------------------------------
// init
// -----------------------------------------------------------------------------

export interface InitProfileOptions {
  /** Profile name, defaults to "default". */
  name?: string;
  /** Use existing mnemonic (import) instead of generating one. */
  mnemonic?: string;
  /** Encrypt at rest. Strongly recommended - omit only for ephemeral dev wallets. */
  passphrase?: string;
  /** Use workspace-local `.xpay/` instead of `~/.xpay/`. */
  workspace?: boolean | string;
  /** Overwrite an existing profile with the same name. Default false. */
  overwrite?: boolean;
  /** Override initial config (defaults to Solana + Base). */
  config?: Partial<ProfileConfig>;
}

export interface InitProfileResult {
  name: string;
  path: string;
  addresses: WalletFile["addresses"];
  /** Returned once at creation so the caller can show/save it. Never persisted in plaintext when a passphrase is set. */
  mnemonic: string;
  encrypted: boolean;
}

export async function initProfile(opts: InitProfileOptions = {}): Promise<InitProfileResult> {
  const name = opts.name ?? "default";
  if (!opts.overwrite && profileExists(name, { workspace: opts.workspace })) {
    throw new Error(`Profile "${name}" already exists. Pass { overwrite: true } to replace it.`);
  }
  const mnemonic = opts.mnemonic ?? generateNewMnemonic();
  const addresses = addressesFromMnemonic(mnemonic);
  const wallet = buildWalletFile({ mnemonic, addresses, passphrase: opts.passphrase });
  const dir = profilePath(name, { workspace: opts.workspace });
  writeWalletFile(dir, wallet);
  writeConfigFile(dir, { ...defaultConfig(), ...opts.config });

  return {
    name,
    path: dir,
    addresses,
    mnemonic,
    encrypted: Boolean(opts.passphrase),
  };
}

// -----------------------------------------------------------------------------
// load
// -----------------------------------------------------------------------------

export interface LoadProfileOptions {
  name?: string;
  passphrase?: string;
  workspace?: boolean | string;
}

export async function loadProfile(opts: LoadProfileOptions = {}): Promise<LoadedProfile> {
  const name = opts.name ?? "default";
  const dir = profilePath(name, { workspace: opts.workspace });
  const wallet = readWalletFile(dir);
  const mnemonic = unlockWalletFile(wallet, opts.passphrase);
  return {
    name,
    path: dir,
    addresses: wallet.addresses,
    config: readConfigFile(dir),
    mnemonic,
  };
}

// -----------------------------------------------------------------------------
// signers from profile
// -----------------------------------------------------------------------------

/**
 * Build runtime signers for every network in the profile's config. Used by
 * createXPay when called with `{ profile }`.
 */
export function signersFromProfile(profile: LoadedProfile): Partial<Record<string, Signer>> {
  const keys = deriveKeysFromMnemonic(profile.mnemonic);
  const out: Partial<Record<string, Signer>> = {};
  for (const network of profile.config.networks) {
    if (network === "solana") {
      out.solana = rawSolanaSigner({
        secretKey: keys.solana.keypair.secretKey,
        rpcUrl: profile.config.rpcs?.solana,
      });
    } else if (["base", "ethereum", "arbitrum", "optimism", "robinhood", "stable", "tempo", "skale", "elysium"].includes(network)) {
      out[network] = rawEvmSigner({
        privateKey: keys.evm.privateKey,
        network,
        rpcUrl: profile.config.rpcs?.[network],
      });
    }
  }
  // Always register a Robinhood Chain signer (same derived EVM key) so the
  // trading tools work out of the box on any profile, even one that didn't
  // opt "robinhood" into its `networks`. It's ETH-native with no USDC/x402
  // surface, so this doesn't affect balances or payment routing - it only
  // makes `wallet.has("robinhood")` true so `xpay trade` can sign.
  out.robinhood ??= rawEvmSigner({
    privateKey: keys.evm.privateKey,
    network: "robinhood",
    rpcUrl: profile.config.rpcs?.robinhood,
  });
  // Same for Stable (chain 988): one derived EVM key covers every EIP-155
  // chain, so registering it unconditionally lets any profile read its USDT0
  // balance and pay /stable/* x402 routes without re-running `xpay init`.
  // Payment routing only picks it when a 402 actually quotes eip155:988.
  out.stable ??= rawEvmSigner({
    privateKey: keys.evm.privateKey,
    network: "stable",
    rpcUrl: profile.config.rpcs?.stable,
  });
  // Same for SKALE on Base (chain 1187947933): zero-gas EVM chain that
  // settles bridged USDC.e, used by Xona's /base/* x402 routes. Routing only
  // picks it when a 402 actually quotes eip155:1187947933.
  out.skale ??= rawEvmSigner({
    privateKey: keys.evm.privateKey,
    network: "skale",
    rpcUrl: profile.config.rpcs?.skale,
  });
  // Same for Elysium (chain 99901, Kinetiq's Hyperliquid L2): pays Xona's
  // /elysium/* routes in USDC via Permit2, gasless for the payer. Routing only
  // picks it when a 402 actually quotes eip155:99901.
  out.elysium ??= rawEvmSigner({
    privateKey: keys.evm.privateKey,
    network: "elysium",
    rpcUrl: profile.config.rpcs?.elysium,
  });
  // Same for Tempo (chain 4217, Stripe/Paradigm payments L1): registering it
  // unconditionally lets any profile read its USDC.e balance and settle MPP
  // tempo/charge 402s without re-running `xpay init`. Routing only picks it
  // when a challenge actually quotes a Tempo chain.
  out.tempo ??= rawEvmSigner({
    privateKey: keys.evm.privateKey,
    network: "tempo",
    rpcUrl: profile.config.rpcs?.tempo,
  });
  return out;
}

// -----------------------------------------------------------------------------
// Guardrail mutation
// -----------------------------------------------------------------------------

/**
 * Update a profile's guardrail on disk. Merges with any existing guardrail
 * (pass undefined to a field to leave it alone; pass null to clear it).
 */
export function setProfileGuardrail(
  name: string,
  guardrail: NonNullable<ProfileConfig["guardrail"]>,
  opts: { workspace?: boolean | string } = {},
): ProfileConfig {
  const dir = profilePath(name, opts);
  const current = readConfigFile(dir);
  current.guardrail = { ...current.guardrail, ...guardrail };
  writeConfigFile(dir, current);
  return current;
}

// -----------------------------------------------------------------------------
// Biometric unlock
// -----------------------------------------------------------------------------

/** Toggle the biometric-unlock flag. The keychain item itself is managed by the CLI. */
export function setProfileBiometric(
  name: string,
  enabled: boolean,
  opts: { workspace?: boolean | string } = {},
): ProfileConfig {
  const dir = profilePath(name, opts);
  const current = readConfigFile(dir);
  if (enabled) {
    current.biometric = { enabled: true };
  } else {
    delete current.biometric;
  }
  writeConfigFile(dir, current);
  return current;
}

// -----------------------------------------------------------------------------
// Sana integration
// -----------------------------------------------------------------------------

/** Persist a Sana API key for the profile. MCP picks it up on next start. */
export function setSanaApiKey(
  name: string,
  apiKey: string,
  opts: { workspace?: boolean | string } = {},
): ProfileConfig {
  const dir = profilePath(name, opts);
  const current = readConfigFile(dir);
  current.sana = { apiKey };
  writeConfigFile(dir, current);
  return current;
}

/** Remove the Sana API key - sana_* tools will no longer be registered. */
export function clearSanaApiKey(
  name: string,
  opts: { workspace?: boolean | string } = {},
): ProfileConfig {
  const dir = profilePath(name, opts);
  const current = readConfigFile(dir);
  delete current.sana;
  writeConfigFile(dir, current);
  return current;
}

// -----------------------------------------------------------------------------
// Bento intent firewall
// -----------------------------------------------------------------------------

/**
 * Toggle the Bento intent-firewall flag for a profile. When enabled,
 * createXPay wires Bento's protect() into the guardrail and exposes the
 * wallet key to @bentoguard/sdk via AGENT_WALLET_PRIVATE_KEY.
 */
export function setProfileBento(
  name: string,
  enabled: boolean,
  opts: { workspace?: boolean | string } = {},
): ProfileConfig {
  const dir = profilePath(name, opts);
  const current = readConfigFile(dir);
  if (enabled) {
    current.bento = { enabled: true };
  } else {
    delete current.bento;
  }
  writeConfigFile(dir, current);
  return current;
}

/**
 * Toggle the OddsEngine payee check for a profile. When enabled, createXPay
 * wires the paid check into the guardrail for payees not seen before.
 */
export function setProfileOddsEngine(
  name: string,
  config: NonNullable<ProfileConfig["oddsEngine"]> | null,
  opts: { workspace?: boolean | string } = {},
): ProfileConfig {
  const dir = profilePath(name, opts);
  const current = readConfigFile(dir);
  if (config?.enabled) {
    current.oddsEngine = config;
  } else {
    delete current.oddsEngine;
  }
  writeConfigFile(dir, current);
  return current;
}

// -----------------------------------------------------------------------------
// MagicBlock integration
// -----------------------------------------------------------------------------

/** Persist MagicBlock platform config for the profile. */
export function setMagicBlockConfig(
  name: string,
  config: NonNullable<ProfileConfig["magicblock"]>,
  opts: { workspace?: boolean | string } = {},
): ProfileConfig {
  const dir = profilePath(name, opts);
  const current = readConfigFile(dir);
  current.magicblock = { ...current.magicblock, ...config };
  writeConfigFile(dir, current);
  return current;
}

/** Remove the MagicBlock platform config (falls back to env/defaults). */
export function clearMagicBlockConfig(
  name: string,
  opts: { workspace?: boolean | string } = {},
): ProfileConfig {
  const dir = profilePath(name, opts);
  const current = readConfigFile(dir);
  delete current.magicblock;
  writeConfigFile(dir, current);
  return current;
}

/** Drop the guardrail entirely (calls now run unconstrained). */
export function clearProfileGuardrail(
  name: string,
  opts: { workspace?: boolean | string } = {},
): ProfileConfig {
  const dir = profilePath(name, opts);
  const current = readConfigFile(dir);
  delete current.guardrail;
  writeConfigFile(dir, current);
  return current;
}

/** Read the on-disk config (guardrail, networks, link, etc.) for a profile. */
export function readProfileConfig(
  name: string,
  opts: { workspace?: boolean | string } = {},
): ProfileConfig {
  return readConfigFile(profilePath(name, opts));
}

// -----------------------------------------------------------------------------
// re-export for convenience
// -----------------------------------------------------------------------------

export { profilePath, profileExists } from "./storage.js";
export { deriveKeysFromMnemonic } from "./derive.js";
