/**
 * Profile types. A profile is a named set of keys + config persisted under
 * `~/.xpay/<name>/` (or `<workspace>/.xpay/<name>/` when workspace-local).
 *
 * One mnemonic derives both Solana and EVM keys - standard BIP-39 + BIP-44
 * paths so the keys are recoverable in Phantom, MetaMask, Solflare, etc.
 */

export interface ProfileAddresses {
  /** Base58 Solana public key. */
  solana: string;
  /** 0x-prefixed EVM address (same address on every EVM chain). */
  evm: string;
}

/** Shape persisted on disk (`wallet.json`). */
export interface WalletFile {
  version: 1;
  createdAt: string;
  addresses: ProfileAddresses;
  /** When unencrypted (dev only), the mnemonic lives here in plaintext. */
  mnemonic?: string;
  /** When encrypted: scrypt-derived AES-256-GCM blob containing the mnemonic. */
  encrypted?: {
    cipher: "aes-256-gcm";
    kdf: { name: "scrypt"; salt: string; N: number; r: number; p: number };
    iv: string;
    ciphertext: string;
    authTag: string;
  };
}

/** Shape persisted on disk (`config.json`). Hand-edited by users sometimes. */
export interface ProfileConfig {
  version: 1;
  /** Networks the profile is active on. */
  networks: string[];
  /** Default network for transfers / pay when not specified. */
  defaultNetwork: string;
  /** Per-network RPC overrides. Falls back to SDK defaults. */
  rpcs?: Partial<Record<string, string>>;
  /** Guardrail policy (mirrors GuardrailConfig but JSON-serializable). */
  guardrail?: {
    maxPerTx?: number;
    maxPerDay?: number;
    allowedHosts?: string[];
    requireApprovalAbove?: number;
  };
  /**
   * Biometric unlock (macOS Touch ID). When enabled, the wallet passphrase is
   * held in the login keychain and released after a biometric check via
   * `xpay biometric enable`. The passphrase itself remains the recovery path.
   */
  biometric?: {
    enabled: boolean;
  };
  /** Linked API key for opt-in dashboard sync. */
  link?: {
    apiKey: string;
    endpoint: string;
  };
  /**
   * Sana agent wallet card integration.
   * Activate with `xpay sana link <key>` or set env SANABOT_API_KEY.
   * When present, the MCP server registers sana_* tools automatically.
   */
  sana?: {
    apiKey: string;
  };
  /**
   * Bento Guard intent firewall (optional).
   * Activate with `xpay bento enable` after registering this wallet's address
   * at https://app.bentoguard.xyz. When enabled, every pay / transfer is
   * screened by Bento's protect() for prompt-injection / wallet-drain intent
   * before signing - a second gate on top of the local guardrail caps.
   * Bento authenticates with the wallet's own key, so there is no API key.
   */
  bento?: {
    enabled: boolean;
  };
  /**
   * Agent Wormhole payment conformance check. ON BY DEFAULT: each signed x402
   * v2 payment is decoded and compared to the 402 quote before it is sent.
   * Offline, no account needed. Set `enabled: false` to opt out. See
   * guardrail/wormhole.ts.
   */
  wormhole?: {
    enabled?: boolean;
    onAbstain?: "fallback" | "approve" | "block";
  };
  /**
   * OddsEngine payee check (partner, opt-in via `xpay oddsengine enable`).
   * New payees are checked for drainer links before paying (~$0.015 each,
   * cached). See guardrail/index.ts `oddsEngine`.
   */
  oddsEngine?: {
    enabled: boolean;
    onCareful?: "approve" | "warn" | "block";
    minUsd?: number;
  };
  /**
   * AgenC marketplace hire settings (optional). AgenC listings surface in
   * discovery by default; these only tune how hires execute.
   */
  agenc?: {
    /** Solana RPC for hire transactions. Falls back to XPAY_SOLANA_RPC, then the SDK default. */
    rpcUrl?: string;
    /** Buyer review window after the provider submits, in seconds. Default 86400 (24h). */
    reviewWindowSecs?: number;
    /** AgenC API base override (self-hosted indexer / tests). */
    endpoint?: string;
  };
  /**
   * Native token-swap settings (Jupiter). Optional - swaps work keyless with
   * sensible defaults.
   */
  swap?: {
    /** Default max slippage in bps (50 = 0.5%). Unset → Jupiter dynamic slippage. */
    slippageBps?: number;
    /** Jupiter API key for higher rate limits. Falls back to env JUPITER_API_KEY. */
    apiKey?: string;
    /** Jupiter API base override. Falls back to env XPAY_JUPITER_ENDPOINT. */
    endpoint?: string;
  };
  /**
   * Robinhood Chain token-trading settings (NOXA Fun / Uniswap V3). Optional -
   * trades work with sensible defaults; the RPC override lives in `rpcs.robinhood`.
   */
  trading?: {
    /** Default max slippage in bps (100 = 1%). Memecoin pools move fast. */
    slippageBps?: number;
  };
  /**
   * MagicBlock Private Ephemeral Rollup integration.
   * Platform-level config - set once by the xpay operator via `xpay magicblock configure`.
   * End users never need a MagicBlock account; they just pass private:true.
   */
  magicblock?: {
    /** Override the MagicBlock Payments API base URL. */
    apiUrl?: string;
    /** Override the ephemeral rollup RPC endpoint. */
    ephemeralRpc?: string;
  };
}

/** Runtime handle returned by {@link initProfile}/{@link loadProfile}. */
export interface LoadedProfile {
  /** Profile name (directory name under `~/.xpay/`). */
  name: string;
  /** Absolute path to the profile directory. */
  path: string;
  addresses: ProfileAddresses;
  config: ProfileConfig;
  /** Decoded mnemonic - only present while the process holds the unlocked profile. */
  mnemonic: string;
}
