/**
 * OddsEngine partner integration (https://engine.oddsengine.live).
 *
 * Two x402-paid GET endpoints, paid from the wallet like any other resource:
 *
 *   /v1/x402/check  ~$0.015  payee check: is the address the agent is about to
 *                            pay a drainer, drainer-funded, a look-alike, or
 *                            brand new? Returns a verdict:
 *                            "DO NOT SIGN" | "CAREFUL" | "LOOKS NORMAL".
 *   /v1/x402/scan   ~$0.02   token facts: supply, launch-block buys, dev and
 *                            funder network, mint/freeze authority, market.
 *                            Facts only, OddsEngine deliberately gives NO
 *                            safety verdict on tokens, so nothing here blocks.
 *
 * Billing note (observed Nov 30 2026): OddsEngine charges what a call actually
 * costs and keeps the rest of each settlement as credit on the payer wallet.
 * A scan whose deep pass is still running is not charged at all.
 *
 * Wormhole answers "does the signed payment match the quote?"; the payee check
 * answers the question it can't: "is the payee in that quote someone we should
 * pay at all?". The guardrail runs it before signing, for payees not seen
 * before (see Guardrail `oddsEngine` option).
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { homedir } from "node:os";

export const ODDSENGINE_BASE = process.env.XPAY_ODDSENGINE_ENDPOINT ?? "https://api.oddsengine.live";
export const ODDSENGINE_HOST = new URL(ODDSENGINE_BASE).host;

/** Minimal slice of `xpay.useByUrl` the client needs (keeps this module free of the XPay type). */
export type PaidGet = (url: string) => Promise<{ data: unknown }>;

export type PayeeLevel = "block" | "careful" | "normal" | "unknown";

export interface PayeeVerdict {
  level: PayeeLevel;
  /** OddsEngine's verdict line, e.g. "🟢 LOOKS NORMAL". */
  verdict: string;
  reasons: unknown[];
  recipient?: unknown;
  chain: string;
  address: string;
  /** Epoch ms of the check (cached verdicts keep their original time). */
  checkedAt: number;
  cached?: boolean;
}

/** Map an xPay / CAIP network to OddsEngine's `chain` parameter. */
export function oddsChain(network: string): string {
  const n = network.toLowerCase();
  if (n === "solana" || n.startsWith("solana:") || n.startsWith("solana-")) return "solana";
  const byId: Record<string, string> = {
    "eip155:1": "ethereum",
    "eip155:8453": "base",
    "eip155:42161": "arbitrum",
    "eip155:10": "optimism",
    "eip155:56": "bnb",
    "eip155:137": "polygon",
    "eip155:4663": "robinhood",
  };
  return byId[n] ?? n.replace(/^eip155:/, "");
}

/** Turn OddsEngine's free-text verdict into something a guardrail can act on. */
export function parseVerdict(verdict: unknown): PayeeLevel {
  const v = String(verdict ?? "").toUpperCase();
  if (v.includes("DO NOT SIGN")) return "block";
  if (v.includes("CAREFUL")) return "careful";
  if (v.includes("LOOKS NORMAL")) return "normal";
  return "unknown";
}

export async function checkPayee(
  paidGet: PaidGet,
  args: { to: string; network: string; amountUsd?: number },
): Promise<PayeeVerdict> {
  const chain = oddsChain(args.network);
  const qs = new URLSearchParams({ to: args.to, chain });
  if (args.amountUsd !== undefined) qs.set("cap_usd", String(args.amountUsd));
  const { data } = await paidGet(`${ODDSENGINE_BASE}/v1/x402/check?${qs}`);
  const d = (data ?? {}) as Record<string, unknown>;
  return {
    level: parseVerdict(d.verdict),
    verdict: String(d.verdict ?? ""),
    reasons: Array.isArray(d.reasons) ? d.reasons : [],
    recipient: d.recipient,
    chain,
    address: args.to,
    checkedAt: Date.now(),
  };
}

/**
 * Token fact scan. `wait` is how long OddsEngine may hold the request for its
 * deep pass (0-90s). Their default (75s) can outlive proxies, so we use 30.
 */
export async function scanToken(paidGet: PaidGet, args: { q: string; wait?: number }): Promise<unknown> {
  const wait = Math.max(0, Math.min(90, Math.round(args.wait ?? 30)));
  const qs = new URLSearchParams({ q: args.q, wait: String(wait) });
  const { data } = await paidGet(`${ODDSENGINE_BASE}/v1/x402/scan?${qs}`);
  return data;
}

// ─── Payee verdict cache ─────────────────────────────────────────────────────
// A payee is checked once, not on every call: a known merchant should cost
// $0.015 once, not per request. Normal verdicts are trusted for 30 days,
// careful/blocked for 1 day so a cleared address gets re-checked soon.

const NORMAL_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const RISKY_TTL_MS = 24 * 60 * 60 * 1000;

function cachePath(): string {
  const root = process.env.XPAY_HOME ?? join(homedir(), ".xpay");
  return join(root, "cache", "oddsengine-payees.json");
}

const memory = new Map<string, PayeeVerdict>();
let loaded = false;

const keyOf = (chain: string, address: string) =>
  `${chain}:${chain === "solana" ? address : address.toLowerCase()}`;

function load(): void {
  if (loaded) return;
  loaded = true;
  try {
    const p = cachePath();
    if (!existsSync(p)) return;
    const raw = JSON.parse(readFileSync(p, "utf8")) as Record<string, PayeeVerdict>;
    for (const [k, v] of Object.entries(raw)) memory.set(k, v);
  } catch { /* corrupt cache: start empty */ }
}

function persist(): void {
  try {
    const p = cachePath();
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, JSON.stringify(Object.fromEntries(memory), null, 1));
  } catch { /* read-only home: memory cache still works */ }
}

export function getCachedPayee(network: string, address: string): PayeeVerdict | undefined {
  load();
  const chain = oddsChain(network);
  const hit = memory.get(keyOf(chain, address));
  if (!hit) return undefined;
  const ttl = hit.level === "normal" ? NORMAL_TTL_MS : RISKY_TTL_MS;
  if (Date.now() - hit.checkedAt > ttl) return undefined;
  return { ...hit, cached: true };
}

export function cachePayee(v: PayeeVerdict): void {
  if (v.level === "unknown") return; // nothing to trust; check again next time
  load();
  memory.set(keyOf(v.chain, v.address), v);
  persist();
}

/** Test hook. */
export function _resetPayeeCache(): void {
  memory.clear();
  loaded = true;
}
