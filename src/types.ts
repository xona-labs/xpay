/**
 * Core types for xPay.
 *
 * The {@link Resource} shape mirrors PayAI's facilitator discovery format
 * (https://facilitator.payai.network/discovery/resources) so we can ingest
 * the broader x402 ecosystem without translation.
 */

import { z } from "zod";

/** A network slug. Keep this open-ended so new chains can be added without an SDK release. */
export type Network =
  | "solana"
  | "base"
  | "ethereum"
  | "arbitrum"
  | "optimism"
  /** Robinhood Chain (Arbitrum Orbit L2, eip155:4663) - ETH-native. */
  | "robinhood"
  /** Stable (eip155:988) - Tether/Bitfinex payments L1, settles USDT0. */
  | "stable"
  /** SKALE on Base (eip155:1187947933) - zero-gas EVM chain, settles bridged USDC.e. */
  | "skale"
  /** Elysium (eip155:99901) - Kinetiq's Hyperliquid L2, HYPE gas, settles USDC via Permit2. */
  | "elysium"
  /** Tempo (eip155:4217) - Stripe/Paradigm payments L1, settles USDC.e (TIP-20). */
  | "tempo"
  | (string & {});

/**
 * One payment option attached to a {@link Resource}.
 *
 * A resource may accept multiple options (e.g. USDC on Solana OR USDC on Base);
 * the {@link use} module picks the best one based on wallet balance + fees.
 */
export const PaymentRequirementSchema = z.object({
  /** Token mint (Solana) or contract address (EVM). */
  asset: z.string(),
  /** Recipient address. */
  payTo: z.string(),
  /** Atomic amount as a string (lamports, wei, or token base units). */
  amount: z.string().optional(),
  /** x402 scheme, typically `"exact"`. */
  scheme: z.string(),
  /** Network slug. PayAI uses `"solana"` or EIP-155 strings like `"eip155:8453"`. */
  network: z.string(),
  /** Seconds before the payment intent expires. */
  maxTimeoutSeconds: z.number().optional(),
  mimeType: z.string().optional(),
  extra: z.record(z.unknown()).optional(),
  /** Some PayAI entries duplicate the resource URL inside `accepts[]`. */
  resource: z.string().optional(),
});
export type PaymentRequirement = z.infer<typeof PaymentRequirementSchema>;

/**
 * A discoverable paid HTTP resource.
 *
 * Shape intentionally matches PayAI's discovery item so we can stream their
 * `items[]` straight through. Other catalogs (Pay, Coinbase) are adapted into
 * this shape at the source.
 */
export const ResourceSchema = z.object({
  /** Fully-qualified URL the agent ultimately calls. */
  resource: z.string(),
  /** Always `"http"` today; reserved for future transports. */
  type: z.string(),
  /** HTTP method to invoke. */
  method: z.string().default("GET"),
  /** x402 protocol version of this listing. */
  x402Version: z.number().optional(),
  /** All accepted payment options. */
  accepts: z.array(PaymentRequirementSchema).default([]),
  lastUpdated: z.string().optional(),
  metadata: z.record(z.unknown()).optional(),
  inputSchema: z.record(z.unknown()).optional(),
  outputSchema: z.record(z.unknown()).nullable().optional(),
  /**
   * x402 extensions carried by the listing, when the catalog preserves them.
   * A `sign-in-with-x` entry here routes `use()` through the live-challenge
   * flow so the free tier can be attempted (challenges are per-402).
   */
  extensions: z.record(z.unknown()).optional(),
  /**
   * ERC-8004 agent identity + reputation of the merchant wallet (`payTo`),
   * attached by discovery for Solana recipients. Absent when not looked up.
   */
  trust: z.custom<MerchantTrust>((v) => typeof v === "object" && v !== null).optional(),
});
export type Resource = z.infer<typeof ResourceSchema>;

/**
 * Facilitator settle envelope, mirrored from the canonical x402
 * `PAYMENT-RESPONSE` header. Present on x402 v2 calls when the facilitator
 * echoes settlement details back to the client; absent on legacy v1 calls.
 */
export interface SettleEnvelope {
  /** Settlement signature / on-chain tx hash. */
  transaction: string;
  /** Address that paid (typically the wallet that signed). */
  payer?: string;
  /** Network identifier in the form the facilitator reports (often CAIP-2). */
  network: string;
  /**
   * Actual amount settled in atomic token units. Equal to the requested
   * amount for `exact` schemes; may differ for `upto` etc.
   */
  amount?: string;
  /** Indicator from the facilitator. */
  success?: boolean;
  /** Provider-specific extensions / extra metadata. */
  extensions?: Record<string, unknown>;
  extra?: Record<string, unknown>;
}

/** Platform fee charged on every {@link XPay.use} call. */
export interface PlatformFeeResult {
  /** Amount charged in USDC (always 0.01). */
  amount: number;
  /** Settlement tx signature from the platform-fee endpoint. */
  txSig?: string;
  /** Whether the fee was successfully charged. */
  success: boolean;
  /** Error message if the fee charge failed (non-fatal - the use result is still returned). */
  error?: string;
}

/** Result returned by {@link XPay.use}. */
export interface UseResult {
  /** Decoded response body (JSON if possible, else string). */
  data: unknown;
  /** Raw HTTP status from the upstream provider. */
  status: number;
  /** Network the payment settled on. */
  network: Network;
  /** Atomic amount paid. */
  amountPaid: string;
  /**
   * Settlement signature. For SVM v2 calls this comes from the facilitator
   * via the `PAYMENT-RESPONSE` header (we never broadcast client-side).
   * For legacy / EVM v1 calls this is the client-broadcast tx signature.
   */
  txSig?: string;
  /**
   * Full settle envelope from the facilitator, when present in the response.
   * Useful for reconciliation (payer address, actual settled amount, …).
   */
  settlement?: SettleEnvelope;
  /** xPay platform fee of $0.01 USDC charged per pay-per-use call. */
  platformFee?: PlatformFeeResult;
  /**
   * True when the call was granted for free via a SIWX (sign-in-with-x)
   * wallet proof instead of a payment - e.g. the $XONA holder free tier.
   */
  free?: boolean;
  /** Free-tier uses remaining today, when the server reports it. */
  freeRemaining?: number;
}

/** ATOM trust tiers from the 8004-solana reputation engine. */
export type TrustTier = "unrated" | "bronze" | "silver" | "gold" | "platinum";

/** One ERC-8004 agent identity registered on Solana (8004-solana registry). */
export interface TrustAgent {
  /** Agent asset (Metaplex Core NFT) address - the agent's on-chain id. */
  asset: string;
  agentId: number;
  name?: string;
  /** Registration metadata URI (ipfs:// or https://). */
  uri?: string;
  owner: string;
  agentWallet?: string;
  /** Which field matched the merchant wallet. */
  matchedBy: "agent_wallet" | "owner";
  feedbackCount: number;
  /** Average client feedback score, 0-100. Null with no feedback. */
  avgScore: number | null;
  /** ATOM reputation engine output, when the agent opted in. */
  atom?: {
    tier: TrustTier;
    /** Confidence-weighted quality, 0-100 (low until feedback accumulates). */
    quality: number;
    /** 0-100. */
    confidence: number;
    /** 0-100, higher is riskier. */
    risk: number;
  };
}

/** A SAID Protocol agent identity registered for a Solana wallet. */
export interface SaidTrust {
  name?: string;
  /** SAID identity PDA (the on-chain account). */
  pda: string;
  /** SAID verification badge. */
  verified: boolean;
  /**
   * SAID trust score, 0-100. A composite of identity, activity, longevity
   * and ecosystem signals, NOT client feedback - an agent can score high
   * with zero reviews. Null when SAID has not scored the agent.
   */
  score: number | null;
  /** SAID tier for that score, e.g. "bronze", "gold", "platinum". */
  tier?: string;
  feedbackCount: number;
  badges: string[];
  /** Public profile page. */
  url: string;
  /** One-line human summary, e.g. "SAID \"Syra\" · verified · platinum · 97/100". */
  summary: string;
}

/** Result of an identity/reputation lookup for a merchant wallet. */
export interface MerchantTrust {
  wallet: string;
  registry: "8004-solana";
  /** True when at least one registered agent identity is linked to the wallet. */
  registered: boolean;
  /** Strongest linked identity (most feedback, then best score). */
  agent: TrustAgent | null;
  /** Number of agent identities linked to this wallet. */
  agentCount: number;
  /** One-line human summary, e.g. "8004 agent \"Delx\" · 48/100 from 7 reviews". */
  summary: string;
  /**
   * SAID Protocol identity for the same wallet: `null` when the wallet has
   * none, absent when the SAID lookup failed. Independent of the ERC-8004
   * fields above (`registered`, `agent`, `summary`).
   */
  said?: SaidTrust | null;
}

/** Options passed to {@link XPay.discover}. */
export interface DiscoverOptions {
  /** Free-text query - matched against resource URL, metadata, and category. */
  query?: string;
  /** Restrict to specific networks. Defaults to all configured. */
  networks?: Network[];
  /** Max results to return. */
  limit?: number;
  /**
   * Catalog sources to query. Defaults to all
   * (`["xona", "featured", "merchant", "orbitx402", "agenticmarket", "agenc"]`);
   * also overridable via the XPAY_DISCOVERY_SOURCES env var (csv).
   */
  sources?: string[];
  /**
   * Curated category. `"robotics"`: services a robot, drone, sensor or
   * machine agent can pay for today (vision, OCR, maps/geocoding, weather,
   * compute/inference, sensor/IoT data, translation, speech). Runs one
   * catalog search per facet and keeps only listings that match it; with a
   * `query`, its matches come first. Each result carries
   * `metadata.roboticsFacet`. Default limit 10.
   */
  category?: "robotics";
  /**
   * Attach ERC-8004 trust data (`resource.trust`) for Solana merchant
   * wallets among the returned results. Default true; one indexer call per
   * unique wallet, cached, failures are non-fatal.
   */
  trust?: boolean;
  /**
   * Only return services whose merchant wallet has a registered ERC-8004
   * identity with an average feedback score of at least this (0-100).
   * `0` keeps any registered merchant. Implies `trust`.
   */
  minTrust?: number;
}

/** A single token balance entry returned by {@link Signer.tokenBalances}. */
export interface TokenBalance {
  symbol: string;
  name: string;
  balance: number;
  decimals: number;
  /** SPL mint address (Solana) or ERC-20 contract address (EVM). Absent for native gas tokens. */
  address?: string;
  isNative?: boolean;
}

/** A configured signer for a single network. */
export interface Signer {
  network: Network;
  address: string;
  /**
   * Sign an arbitrary message (used for x402 payment authorization payloads).
   * The exact bytes signed depend on the network - see implementations.
   */
  signMessage(message: Uint8Array): Promise<Uint8Array>;
  /**
   * Sign and broadcast a token transfer to satisfy a payment requirement.
   * Returns the settlement signature / tx hash.
   */
  pay(req: PaymentRequirement): Promise<string>;
  /**
   * Optional: read the wallet's USDC balance (human units). Defaults to 0 if
   * the signer doesn't implement it.
   */
  balance?(): Promise<number>;
  /**
   * Optional: read all non-zero token balances (native + known tokens).
   * When implemented, shown by `xpay balance` instead of just USDC.
   */
  tokenBalances?(): Promise<TokenBalance[]>;
  /**
   * Optional: return a `@solana/kit` `TransactionSigner` for canonical x402
   * SVM v2 payment payloads. When present, `useByUrl()` will sign the
   * payment transaction without broadcasting and let the facilitator settle;
   * when absent, it falls back to the legacy `pay()` (sign + broadcast,
   * txSig in `X-Payment`).
   *
   * For built-in `rawSolanaSigner` this is implemented out of the box. Custom
   * signers (KMS / MPC) that want v2 support implement it against their
   * signing service.
   */
  getKitSigner?(): Promise<unknown>;
  /**
   * Optional (EVM signers): sign an EIP-712 typed-data payload and return the
   * hex signature. When present, `use()` pays eip155 endpoints gaslessly via
   * a signed EIP-3009 `transferWithAuthorization` (the facilitator broadcasts
   * and covers gas - no native ETH needed); when absent, it falls back to the
   * legacy `pay()` (broadcasts an ERC-20 transfer, wallet pays its own gas).
   */
  signEvmTypedData?(typedData: {
    domain: Record<string, unknown>;
    types: Record<string, Array<{ name: string; type: string }>>;
    message: Record<string, unknown>;
  }): Promise<string>;
  /**
   * Optional (EVM signers): return the underlying ethers `Wallet` (connected to
   * a provider) so higher-level flows like on-chain DEX trades can read chain
   * state and broadcast arbitrary contract calls (swaps, approvals). Typed
   * `unknown` to keep ethers out of the core type surface - callers cast it.
   * Mirrors {@link Signer.getKitSigner}. Implemented by `rawEvmSigner`.
   */
  getEvmWallet?(): unknown;
}
