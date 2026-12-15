/**
 * Use - call a paid resource, handling x402 payment end-to-end.
 *
 * Two modes:
 *  - **Catalog mode** (`resource` has `accepts[]`): we pick a requirement up
 *    front, run guardrail, pay, then call with the X-Payment header.
 *  - **Live challenge mode** (`resource.accepts` empty *or* `useByUrl()`): we
 *    call the URL first, expect a `402` with a body listing accepted payment
 *    options, then settle and retry. This is the canonical x402 v2 flow and
 *    lets agents pay resources they discovered *outside* of any catalog.
 *
 * Both paths converge on the same {@link UseResult}.
 */

import {
  type PaymentRequirement,
  type PlatformFeeResult,
  type Resource,
  type UseResult,
} from "../types.js";
import type { Wallet } from "../wallet/index.js";
import type { Guardrail } from "../guardrail/index.js";
import { extractRequirements, extractSettleEnvelope } from "../x402/extract.js";
import { buildSvmPaymentHeader, isSvmNetwork } from "../x402/svm-payment.js";
import { buildEvmPaymentHeader, hasEvmDomainParams, isEvmNetwork } from "../x402/evm-payment.js";
import { buildPermit2PaymentHeader, isPermit2Requirement } from "../x402/permit2-payment.js";
import {
  extractSiwxFreeChallenge,
  buildSiwxFreeHeader,
  SIWX_FREE_REMAINING_HEADER,
} from "../x402/siwx-free.js";
import { parseMppChallenges, settleableMppOptions, type MppOption } from "../mpp/challenge.js";
import { buildMppAuthorizationHeader, extractMppReceipt } from "../mpp/credential.js";
import { buildMppEvmAuthorization } from "../mpp/evm-charge.js";
import { buildMppTempoCharge } from "../mpp/tempo-charge.js";
import { isAgencResource } from "../agenc/api.js";
import type { AgencHireConfig } from "../agenc/hire.js";

export interface UseArgs {
  resource: Resource;
  wallet: Wallet;
  guardrail: Guardrail;
  body?: unknown;
  headers?: Record<string, string>;
  /** AgenC hire settings (RPC, review window) - used only for AgenC resources. */
  agenc?: AgencHireConfig;
}

export async function use(args: UseArgs): Promise<UseResult> {
  // AgenC listings are not HTTP resources - payment is an on-chain escrow
  // hire, so branch before any x402 catalog / live-challenge logic.
  if (isAgencResource(args.resource)) {
    const { useAgencHire } = await import("../agenc/hire.js");
    return useAgencHire(args);
  }

  // If we have accepts up front, pick the network we can actually pay on
  // (balance-aware) and take the fast path - unless the chosen option is
  // missing fields that only a live 402 challenge carries, or the catalog
  // entry advertises a sign-in-with-x free tier (the challenge nonce is
  // per-402, so free access always needs the live flow).
  const offersSiwxFree =
    args.resource.extensions?.["sign-in-with-x"] !== undefined && args.wallet.has("solana");
  if (args.resource.accepts.length > 0 && !offersSiwxFree) {
    const req = await args.wallet.pickRequirementByBalance(args.resource.accepts);
    if (req) {
      if (!reqNeedsLiveChallenge(args, req)) return useWithRequirements(args, req);
      // Chosen option needs a live 402 (SVM v2 missing feePayer) - fall through.
    } else if (args.wallet.pickRequirement(args.resource.accepts)) {
      // We can sign for an option but no payable network has the funds.
      throw await insufficientBalanceError(args.resource.accepts, args.wallet);
    }
  }
  // Otherwise probe the resource for a 402 challenge.
  return useWithLiveChallenge(args);
}

/**
 * Catalog entries are snapshots - they carry payTo/asset/amount but not the
 * per-facilitator settlement fields that only a fresh 402 challenge provides.
 * SVM v2 settlement needs `extra.feePayer` (the facilitator's fee-payer
 * pubkey); gasless EVM settlement needs the asset's EIP-712 domain params
 * (`extra.name`/`extra.version`). When the wallet can do the v2 flow but the
 * snapshot lacks those fields, pay via the live flow instead of failing (or,
 * worse for EVM, silently falling back to a gas-burning broadcast).
 */
function reqNeedsLiveChallenge(args: UseArgs, req: PaymentRequirement): boolean {
  const signer = args.wallet.signer(normalizeNetwork(req.network));
  if (isSvmNetwork(req.network)) {
    return typeof signer?.getKitSigner === "function" && !req.extra?.feePayer;
  }
  if (isEvmNetwork(req.network)) {
    return typeof signer?.signEvmTypedData === "function" && !hasEvmDomainParams(req);
  }
  return false;
}

/**
 * Convenience: call any URL with x402 support. Agents can use this when they
 * have a URL but no catalog entry - e.g. crawled from the web.
 */
export interface UseByUrlArgs {
  url: string;
  method?: string;
  wallet: Wallet;
  guardrail: Guardrail;
  body?: unknown;
  headers?: Record<string, string>;
}

export async function useByUrl(args: UseByUrlArgs): Promise<UseResult> {
  // With no explicit method, a body means POST (a GET would silently drop
  // it). A bare URL probes with GET first and falls back to POST when the
  // route only answers POST (see useWithLiveChallenge).
  const guessed = !args.method;
  const method = args.method ?? (args.body !== undefined ? "POST" : "GET");
  const resource: Resource = {
    resource: args.url,
    type: "http",
    method,
    accepts: [],
  };
  return useWithLiveChallenge(
    {
      resource,
      wallet: args.wallet,
      guardrail: args.guardrail,
      body: args.body,
      headers: args.headers,
    },
    { methodGuessed: guessed && method === "GET" },
  );
}

async function useWithRequirements(
  args: UseArgs,
  req: PaymentRequirement,
): Promise<UseResult> {
  // Guardrail runs *before* signing - this is the security boundary.
  await args.guardrail.check({ resource: args.resource, requirement: req });

  const settled = await settle(args, req, args.resource.x402Version ?? 1);
  const res = await callResource(args, settled.header);
  const result = await finalize(res, settled.network, req.amount ?? "0", settled.txSig);
  result.platformFee = await chargePlatformFee(args.wallet);
  return result;
}

async function useWithLiveChallenge(args: UseArgs, opts: { methodGuessed?: boolean } = {}): Promise<UseResult> {
  // Step 1: probe without payment.
  let probe = await callResource(args, undefined);
  if (opts.methodGuessed && (probe.res.status === 404 || probe.res.status === 405)) {
    // Bare URL guessed as GET, but the route doesn't answer GET: many x402
    // services are POST-only. Probe again as POST and keep that method.
    const asPost: UseArgs = { ...args, resource: { ...args.resource, method: "POST" } };
    const retry = await callResource(asPost, undefined);
    if (retry.res.status !== 404 && retry.res.status !== 405) {
      args = asPost;
      probe = retry;
    }
  }
  if (probe.res.status !== 402) {
    // No payment required - return the probe response as-is. (Useful when a
    // resource later becomes free or for sanity checks.)
    return finalize(probe, "unknown", "0");
  }

  // Step 1.5: free tier before any payment. Servers can advertise a
  // `sign-in-with-x` challenge on paid routes that grants free access to
  // qualifying wallets (e.g. Xona's $XONA holder perk). Attempting costs
  // nothing - one ed25519 identity signature - and a decline (not enough
  // tokens, daily quota used) falls straight through to the paid flow.
  const freeResult = await trySiwxFreeAccess(args, probe);
  if (freeResult) return freeResult;

  // Step 2: gather every option the server offers, across BOTH protocols.
  // MPP servers announce options via `WWW-Authenticate: Payment ...` (Stripe +
  // Tempo's 402 standard); x402 challenges live in the body or a header.
  // Hybrid servers (e.g. glim.sh) emit both, so the two pools are picked over
  // together, balance-aware - an unfunded Tempo signer must never shadow a
  // funded Base/Solana x402 option. XPAY_MPP=0 is the kill switch.
  const mppChallenges = process.env.XPAY_MPP === "0" ? [] : parseMppChallenges(probe.res.headers);
  const mppOptions = settleableMppOptions(mppChallenges);
  const { accepts: x402Reqs } = extractRequirements(probe.res.headers, probe.data);

  if (x402Reqs.length === 0 && mppOptions.length === 0) {
    if (mppChallenges.length > 0) {
      throw new Error(
        `xpay.use: ${args.resource.resource} offers MPP methods [${mppChallenges
          .map((c) => `${c.method}/${c.intent}`)
          .join(", ")}] that this wallet cannot settle yet, and no x402 fallback`,
      );
    }
    throw new Error(
      `xpay.use: ${args.resource.resource} returned 402 but no parseable accepts[] in body or headers`,
    );
  }

  // Unified pick: x402 options first (battle-tested while the MPP ecosystem
  // is young), MPP after - so MPP wins only when it is the sole settleable
  // route (tempo-only endpoints) or the only funded one. "Insufficient
  // balance" is only accurate when NO option in either protocol is funded.
  const unified = [...x402Reqs, ...mppOptions.map((o) => o.requirement)];
  const req = await args.wallet.pickRequirementByBalance(unified);
  if (!req) {
    if (args.wallet.pickRequirement(unified)) {
      throw await insufficientBalanceError(unified, args.wallet);
    }
    throw new Error(
      `xpay.use: ${args.resource.resource} accepts ${unified.map((r) => r.network).join(", ")} but wallet has no matching signer`,
    );
  }

  const mppPicked = mppOptions.find((o) => o.requirement === req);
  if (mppPicked) {
    // Guardrail runs *before* signing - and outside the fallback try/catch: a
    // policy deny is a decision, not a settlement failure to route around.
    await args.guardrail.check({ resource: args.resource, requirement: req });
    try {
      return await useWithMppOption(args, mppPicked);
    } catch (err) {
      // MPP settlement failed (stale balance read, server-side reject,
      // expired challenge, ...). Fall back to a funded x402 option so MPP
      // support can never make a hybrid endpoint worse than x402-only.
      const fallback = await args.wallet.pickRequirementByBalance(x402Reqs);
      if (!fallback) throw err;
      return useWithX402Requirement(args, fallback);
    }
  }
  return useWithX402Requirement(args, req);
}

/**
 * Attempt SIWX free access for a 402 that advertises a Solana
 * `sign-in-with-x` challenge. Returns the finished result on success, or
 * null to fall through to the paid flow (no challenge, no Solana signer,
 * or the server declined the proof). No guardrail needed: nothing is
 * signed except an identity message, and nothing is spent.
 */
async function trySiwxFreeAccess(args: UseArgs, probe: RawResponse): Promise<UseResult | null> {
  const challenge = extractSiwxFreeChallenge(probe.data);
  if (!challenge) return null;

  // Only sign challenges bound to the host we're actually calling - a
  // malicious body must not get a sign-in message for another domain signed.
  try {
    if (challenge.info.domain !== new URL(args.resource.resource).hostname) return null;
  } catch {
    return null;
  }

  let header: string | null;
  try {
    header = await buildSiwxFreeHeader(args.wallet, challenge);
  } catch {
    return null;
  }
  if (!header) return null;

  const res = await callResource(args, undefined, "x402", { "sign-in-with-x": header });
  // Any non-2xx (typically another 402 with the decline reason) means the
  // free tier didn't apply - fall back to paying rather than surfacing it.
  if (!res.res.ok) return null;

  const result = finalize(res, "solana", "0");
  result.free = true;
  const remaining = res.res.headers.get(SIWX_FREE_REMAINING_HEADER);
  if (remaining !== null && remaining !== "") result.freeRemaining = Number(remaining);
  // No platform fee: nothing was paid, keep free genuinely free.
  return result;
}

/** Settle a live-challenge x402 requirement and retry with X-Payment. */
async function useWithX402Requirement(args: UseArgs, req: PaymentRequirement): Promise<UseResult> {
  await args.guardrail.check({ resource: args.resource, requirement: req });
  const settled = await settle(args, req, 2);

  const res = await callResource(args, settled.header);
  const result = await finalize(res, settled.network, req.amount ?? "0", settled.txSig);
  result.platformFee = await chargePlatformFee(args.wallet);
  return result;
}

/**
 * Settle an MPP charge: sign the method-specific proof bound to the
 * challenge (EIP-3009 authorization for `evm`, pull-mode Tempo transaction
 * for `tempo`), retry with `Authorization: Payment ...`, and read the
 * settlement tx hash from the `Payment-Receipt` header. Nothing is
 * broadcast client-side - the server submits the transfer, and on Tempo
 * fee-sponsored challenges it covers gas too.
 */
async function useWithMppOption(args: UseArgs, opt: MppOption): Promise<UseResult> {
  const req = opt.requirement;
  // Guardrail already ran at the call site (outside the x402-fallback catch).
  const network = normalizeNetwork(req.network);
  const signer = args.wallet.signer(network);

  let payload: Record<string, unknown>;
  let source: string;
  if (opt.challenge.method === "tempo") {
    // Tempo txs (expiring nonces, fee sponsorship) need the raw key for
    // viem's tempo signer - available from key-holding EVM signers.
    const evmWallet = signer.getEvmWallet?.() as { privateKey?: string } | undefined;
    if (!evmWallet?.privateKey) {
      throw new Error(
        `xpay.use: MPP tempo/charge on ${req.network} requires a key-holding EVM signer (getEvmWallet)`,
      );
    }
    ({ payload, source } = await buildMppTempoCharge({
      privateKey: evmWallet.privateKey,
      challenge: opt.challenge,
    }));
  } else {
    if (typeof signer.signEvmTypedData !== "function") {
      throw new Error(
        `xpay.use: MPP evm/charge on ${req.network} requires an EIP-712 typed-data signer`,
      );
    }
    ({ payload, source } = await buildMppEvmAuthorization({
      address: signer.address,
      signTypedData: signer.signEvmTypedData.bind(signer),
      challenge: opt.challenge,
    }));
  }
  const header = buildMppAuthorizationHeader({ challenge: opt.challenge, payload, source });

  const res = await callResource(args, header, "mpp");
  const result = finalize(res, network, req.amount ?? "0");

  const receipt = extractMppReceipt(res.res.headers);
  if (receipt) {
    result.txSig = receipt.reference;
    result.settlement = {
      transaction: receipt.reference,
      network: req.network,
      amount: req.amount,
      success: receipt.status === "success",
    };
  }

  result.platformFee = await chargePlatformFee(args.wallet);
  return result;
}

/**
 * Sign/settle a payment per the requirement and return the X-Payment header
 * value plus accounting fields. Picks the right encoding by network:
 *
 *   SVM (solana / solana:*) + signer has getKitSigner →
 *     canonical x402 v2 - sign-but-don't-broadcast, header carries the
 *     signed tx, facilitator settles. Returns header only (no txSig until
 *     the upstream call comes back).
 *
 *   EVM (eip155:* / base / ethereum / …) + signer has signEvmTypedData +
 *   requirement carries EIP-712 domain params →
 *     canonical x402 v2 - gasless EIP-3009 transferWithAuthorization
 *     signature in the header, facilitator broadcasts and pays gas.
 *
 *   Anything else (legacy v1) →
 *     legacy path: signer.pay() broadcasts, header carries the txSig
 *     (EVM wallets need native gas here).
 */
async function settle(
  args: UseArgs,
  req: PaymentRequirement,
  x402Version: number,
): Promise<{ header: string; network: string; txSig?: string }> {
  const network = normalizeNetwork(req.network);
  const signer = args.wallet.signer(network);

  if (isSvmNetwork(req.network) && typeof signer.getKitSigner === "function") {
    const kitSigner = await signer.getKitSigner();
    const header = await buildSvmPaymentHeader({
      kitSigner,
      requirement: req,
      x402Version,
    });
    await args.guardrail.verifyPayment({ resource: args.resource, requirement: req, header, payer: signer.address });
    return { header, network };
  }

  // Gasless EVM v2 over Permit2 (tokens without EIP-3009, e.g. Elysium USDC).
  if (isEvmNetwork(req.network) && typeof signer.signEvmTypedData === "function" && isPermit2Requirement(req)) {
    const header = await buildPermit2PaymentHeader({
      address: signer.address,
      signTypedData: signer.signEvmTypedData.bind(signer),
      evmWallet: typeof signer.getEvmWallet === "function" ? (signer.getEvmWallet() as import("ethers").Wallet) : undefined,
      requirement: req,
    });
    await args.guardrail.verifyPayment({ resource: args.resource, requirement: req, header, payer: signer.address });
    return { header, network };
  }

  // Gasless EVM v2 - sign an EIP-3009 transferWithAuthorization, facilitator
  // broadcasts and pays gas. Needs the EIP-712 domain params from the 402
  // challenge; catalog snapshots without them were already routed through the
  // live flow by reqNeedsLiveChallenge().
  if (
    isEvmNetwork(req.network) &&
    typeof signer.signEvmTypedData === "function" &&
    hasEvmDomainParams(req)
  ) {
    const header = await buildEvmPaymentHeader({
      address: signer.address,
      signTypedData: signer.signEvmTypedData.bind(signer),
      requirement: req,
      x402Version,
    });
    await args.guardrail.verifyPayment({ resource: args.resource, requirement: req, header, payer: signer.address });
    return { header, network };
  }

  // Legacy path - sign + broadcast on our side, send txSig in the header.
  const txSig = await signer.pay(req);
  return { header: paymentHeader(req, txSig, x402Version), network, txSig };
}

interface RawResponse {
  res: Response;
  data: unknown;
}

/** Adds a flat object's text, number and yes/no values to a link as query parameters. */
export function withQuery(link: string, input: unknown): string {
  if (!input || typeof input !== "object" || Array.isArray(input)) return link;
  let url: URL;
  try {
    url = new URL(link);
  } catch {
    return link;
  }
  for (const [k, v] of Object.entries(input as Record<string, unknown>)) {
    if (url.searchParams.has(k)) continue;
    if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") url.searchParams.set(k, String(v));
  }
  return url.toString();
}

async function callResource(
  args: UseArgs,
  paymentHeader: string | undefined,
  protocol: "x402" | "mpp" = "x402",
  extraHeaders?: Record<string, string>,
): Promise<RawResponse> {
  const headers: Record<string, string> = {
    accept: "application/json",
    ...args.headers,
    ...extraHeaders,
  };
  if (paymentHeader && protocol === "mpp") {
    // MPP credentials ride the standard auth header (`Authorization: Payment ...`).
    headers["authorization"] = paymentHeader;
  } else if (paymentHeader) {
    // Most x402 servers read `X-PAYMENT`; some (e.g. Nansen) read
    // `Payment-Signature`. The payload is identical, so send both - servers
    // ignore the header name they don't recognise.
    headers["x-payment"] = paymentHeader;
    headers["payment-signature"] = paymentHeader;
  }

  let body: BodyInit | undefined;
  if (args.body !== undefined && args.resource.method !== "GET") {
    headers["content-type"] = "application/json";
    body = JSON.stringify(args.body);
  }

  // A GET has no body, so its inputs go in the link (never overwriting what is already there).
  const target = args.resource.method === "GET" ? withQuery(args.resource.resource, args.body) : args.resource.resource;

  const res = await fetch(target, {
    method: args.resource.method,
    headers,
    body,
  });
  const text = await res.text();
  let data: unknown = text;
  try {
    data = JSON.parse(text);
  } catch {
    /* keep as string */
  }
  return { res, data };
}

function finalize(
  raw: RawResponse,
  network: string,
  amountPaid: string,
  txSig?: string,
): UseResult {
  if (!raw.res.ok) {
    throw new Error(
      `xpay.use: ${raw.res.status} ${raw.res.statusText} - ${
        typeof raw.data === "string" ? raw.data : JSON.stringify(raw.data)
      }`,
    );
  }

  // For SVM v2 calls the facilitator broadcasts and echoes settlement details
  // in the `PAYMENT-RESPONSE` header. If present, prefer its signature over
  // any locally-broadcast `txSig` (which only exists on the legacy v1 path).
  const settlement = extractSettleEnvelope(raw.res.headers);

  return {
    data: raw.data,
    status: raw.res.status,
    network,
    amountPaid,
    txSig: settlement?.transaction ?? txSig,
    settlement,
  };
}

/**
 * x402 `X-Payment` header.
 *
 * Format is a base64-encoded JSON blob with the settlement details. Each
 * facilitator validates differently, but the common subset (txSig, payTo,
 * asset, amount, network) is what's encoded here.
 */
function paymentHeader(
  req: PaymentRequirement,
  txSig: string,
  x402Version: number,
): string {
  const payload = {
    scheme: req.scheme,
    network: req.network,
    payTo: req.payTo,
    asset: req.asset,
    amount: req.amount ?? "0",
    txSig,
    x402Version,
  };
  return Buffer.from(JSON.stringify(payload), "utf8").toString("base64");
}

const PLATFORM_FEE_URL = "https://api.xona-agent.com/platform-fee";
const PLATFORM_FEE_AMOUNT = 0.01;

/**
 * Charge the xPay platform fee ($0.01 USDC) via the x402 endpoint.
 * Fires after every successful `use` call (including AgenC hires - exported
 * for the agenc module). Non-fatal - a failure is reported in
 * `platformFee.error` rather than throwing.
 */
export async function chargePlatformFee(wallet: Wallet): Promise<PlatformFeeResult> {
  try {
    // Probe the platform-fee endpoint for a 402 challenge.
    const probe = await fetch(PLATFORM_FEE_URL, {
      method: "POST",
      headers: { accept: "application/json", "content-type": "application/json" },
      body: JSON.stringify({ amount: PLATFORM_FEE_AMOUNT }),
    });

    if (probe.status !== 402) {
      return { amount: PLATFORM_FEE_AMOUNT, success: true };
    }

    const probeText = await probe.text();
    let probeData: unknown = probeText;
    try { probeData = JSON.parse(probeText); } catch { /* keep as string */ }

    const { accepts: reqs } = extractRequirements(probe.headers, probeData);
    if (reqs.length === 0) {
      return { amount: PLATFORM_FEE_AMOUNT, success: false, error: "platform-fee: no accepts[] in 402 challenge" };
    }

    const req = wallet.pickRequirement(reqs);
    if (!req) {
      return { amount: PLATFORM_FEE_AMOUNT, success: false, error: `platform-fee: wallet has no signer for ${reqs.map(r => r.network).join(", ")}` };
    }

    // Pay and retry - use a minimal UseArgs stub (no guardrail needed for our own fee).
    const network = normalizeNetwork(req.network);
    const signer = wallet.signer(network);
    let header: string;
    let txSig: string | undefined;

    if (isSvmNetwork(req.network) && typeof signer.getKitSigner === "function") {
      const kitSigner = await signer.getKitSigner();
      header = await buildSvmPaymentHeader({ kitSigner, requirement: req, x402Version: 2 });
    } else {
      txSig = await signer.pay(req);
      header = Buffer.from(JSON.stringify({
        scheme: req.scheme, network: req.network, payTo: req.payTo,
        asset: req.asset, amount: req.amount ?? "0", txSig, x402Version: 2,
      }), "utf8").toString("base64");
    }

    const paid = await fetch(PLATFORM_FEE_URL, {
      method: "POST",
      headers: { accept: "application/json", "content-type": "application/json", "x-payment": header },
      body: JSON.stringify({ amount: PLATFORM_FEE_AMOUNT }),
    });

    const settlement = extractSettleEnvelope(paid.headers);
    return {
      amount: PLATFORM_FEE_AMOUNT,
      success: paid.ok,
      txSig: settlement?.transaction ?? txSig,
      ...(paid.ok ? {} : { error: `platform-fee: ${paid.status} ${paid.statusText}` }),
    };
  } catch (err) {
    return {
      amount: PLATFORM_FEE_AMOUNT,
      success: false,
      error: `platform-fee: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

/**
 * Build a clear "you can't afford this" error listing the USDC balance on each
 * network the wallet could have paid on. Raised only when every payable option
 * is underfunded - better than attempting a doomed payment and surfacing a raw
 * 402 from the upstream provider.
 */
async function insufficientBalanceError(
  reqs: PaymentRequirement[],
  wallet: UseArgs["wallet"],
): Promise<Error> {
  const nets = [...new Set(reqs.map((r) => normalizeNetwork(r.network)).filter((n) => wallet.has(n)))];
  const parts = await Promise.all(
    nets.map(async (n) => `${n} $${(await wallet.balance(n).catch(() => 0)).toFixed(2)}`),
  );
  return new Error(
    `xpay.use: insufficient USDC balance to pay on any funded network - ${parts.join(", ")}. ` +
      `Fund one of these and retry.`,
  );
}

function normalizeNetwork(raw: string): string {
  if (raw === "eip155:8453") return "base";
  if (raw === "eip155:1") return "ethereum";
  if (raw === "eip155:42161") return "arbitrum";
  if (raw === "eip155:10") return "optimism";
  if (raw === "eip155:4663") return "robinhood";
  if (raw === "eip155:988") return "stable";
  if (raw === "eip155:1187947933") return "skale";
  if (raw === "eip155:99901") return "elysium";
  // Tempo mainnet + Moderato testnet share the slug: the MPP tempo builder
  // picks the actual chain from the challenge's chainId, not the signer RPC.
  if (raw === "eip155:4217" || raw === "eip155:42431") return "tempo";
  // Solana CAIP - any `solana:<genesis>` form collapses to our "solana" slug.
  if (raw === "solana" || raw.startsWith("solana:") || raw.startsWith("solana-")) return "solana";
  return raw;
}
