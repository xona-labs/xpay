/**
 * Spending guardrail - enforced *before* signing so a hallucinating agent
 * can't sneak past it. This is the security primitive that makes xPay
 * "agentic" rather than just "an SDK with a wallet".
 *
 * v0 implements: per-tx cap, per-day cap, allowed host list. v0.2 adds
 * per-counterparty caps and a biometric-required threshold.
 */

import type { PaymentRequirement, Resource } from "../types.js";
import { AGENC_SCHEME } from "../agenc/api.js";
import { solUsdPrice } from "../agenc/price.js";
import { describeVerdict, verifyPaymentHeader, type WormholeConfig } from "./wormhole.js";
import {
  ODDSENGINE_HOST,
  cachePayee,
  getCachedPayee,
  type PayeeVerdict,
} from "../oddsengine/index.js";

export type { WormholeConfig } from "./wormhole.js";

export interface GuardrailConfig {
  /** Max USD per single call. */
  maxPerTx?: number;
  /** Max USD across a rolling 24h window. */
  maxPerDay?: number;
  /** Glob-style host whitelist. `["*"]` allows everything. */
  allowedHosts?: string[];
  /** Calls above this USD threshold require an external approval hook. */
  requireApprovalAbove?: number;
  /**
   * Optional callback invoked when {@link GuardrailConfig.requireApprovalAbove}
   * is hit - *or* when Bento escalates a call for human review. Implementor
   * decides how to surface the prompt (biometric, push, webhook). Resolve
   * `true` to allow, `false` to deny.
   */
  onApprovalRequired?: (ctx: { resource: Resource; usd: number }) => Promise<boolean>;
  /**
   * Bento Guard intent firewall. When `enabled`, each call is screened by
   * Bento's `protect()` (prompt-injection / wallet-drain / intent analysis)
   * *after* the local caps pass and *before* signing. Requires the wallet to
   * be registered at https://app.bentoguard.xyz and `AGENT_WALLET_PRIVATE_KEY`
   * in the environment - `createXPay` sets that automatically from the active
   * profile. A `BLOCKED` verdict throws; an `ESCALATED` verdict defers to
   * {@link GuardrailConfig.onApprovalRequired} (or fails closed if none is set).
   */
  bento?: {
    enabled?: boolean;
    /** Per-call timeout for the Bento relayer round-trip. Default 8000ms. */
    timeoutMs?: number;
  };
  /**
   * Agent Wormhole conformance check. ON BY DEFAULT (set `enabled: false` to
   * opt out). Every x402 v2 payment header is decoded after signing and
   * compared to the 402 quote before it is sent; a mismatch (wrong payee/mint/
   * amount, extra instructions, Permit-style standing approvals, foreign
   * payer) throws. When Wormhole can't decide, or isn't installed, the call
   * falls back to the local guardrail above. See ./wormhole.ts.
   */
  wormhole?: WormholeConfig;
  /**
   * OddsEngine payee check (partner, opt-in). Before paying or sending to an
   * address not seen before, ask OddsEngine whether it is a drainer,
   * drainer-funded, a look-alike, or brand new (~$0.015 per new payee, paid
   * from the wallet; verdicts are cached). Covers what Wormhole can't: Wormhole
   * proves the payment matches the quote, this asks whether the payee in the
   * quote should be paid at all.
   *   - "DO NOT SIGN" always blocks.
   *   - "CAREFUL" follows `onCareful`.
   *   - OddsEngine unreachable or unclear: the call proceeds (fail open) with
   *     a warning, so a partner outage never stops payments.
   */
  oddsEngine?: OddsEngineGuardConfig;
}

export interface OddsEngineGuardConfig {
  enabled?: boolean;
  /**
   * What to do on a CAREFUL verdict:
   *   - "approve" (default): defer to `onApprovalRequired`, fail closed if none
   *   - "warn": log and proceed
   *   - "block": refuse
   */
  onCareful?: "approve" | "warn" | "block";
  /** Skip the check for payments below this USD amount. Default 0 (check every new payee). */
  minUsd?: number;
  /** Give up on OddsEngine after this long and proceed. Default 45000ms (includes paying for the check). */
  timeoutMs?: number;
}

/** Performs a (paid) payee check. Injected by createXPay so the guardrail stays transport-free. */
export type PayeeChecker = (args: { to: string; network: string; amountUsd: number }) => Promise<PayeeVerdict>;

interface SpendEntry {
  at: number;
  usd: number;
}

export class Guardrail {
  private readonly config: GuardrailConfig;
  private readonly history: SpendEntry[] = [];
  private readonly seenNonces = new Set<string>();

  private payeeChecker?: PayeeChecker;
  /** Payees with a check in flight, so concurrent calls to one payee pay once. */
  private readonly payeeInflight = new Map<string, Promise<PayeeVerdict | undefined>>();

  constructor(config: GuardrailConfig = {}) {
    this.config = config;
  }

  /** Wire the paid OddsEngine call (createXPay does this). */
  setPayeeChecker(fn: PayeeChecker): void {
    this.payeeChecker = fn;
  }

  oddsEngineEnabled(): boolean {
    return Boolean(this.config.oddsEngine?.enabled);
  }

  /** Runtime toggle (MCP enable/disable tools); persisted separately in the profile. */
  setOddsEngine(cfg: OddsEngineGuardConfig | undefined): void {
    (this.config as GuardrailConfig).oddsEngine = cfg;
  }

  /**
   * Check a pending call. Throws if blocked.
   * Called by {@link use} before any on-chain action.
   */
  async check(args: { resource: Resource; requirement: PaymentRequirement }): Promise<void> {
    const usd = await this.estimateUsd(args.requirement);

    // Host whitelist. Skipped for direct transfers and swaps (they target
    // addresses/tokens, not hosts, `xpay://swap/...` would parse to a bogus
    // host), amount caps still apply, so a leaked CLI can't drain the wallet.
    if (
      !["transfer", "swap"].includes(args.resource.type) &&
      this.config.allowedHosts &&
      this.config.allowedHosts.length > 0
    ) {
      const allowed = this.config.allowedHosts;
      if (!allowed.includes("*")) {
        const host = safeHost(args.resource.resource);
        const ok = allowed.some((pattern) => hostMatches(host, pattern));
        if (!ok) {
          throw new GuardrailError(`Host "${host}" is not in the allowed list`);
        }
      }
    }

    // Per-tx cap.
    if (this.config.maxPerTx !== undefined && usd > this.config.maxPerTx) {
      throw new GuardrailError(
        `Single call would spend $${usd.toFixed(4)}, exceeds maxPerTx $${this.config.maxPerTx}`,
      );
    }

    // Per-day cap.
    if (this.config.maxPerDay !== undefined) {
      const dayAgo = Date.now() - 24 * 60 * 60 * 1000;
      const spent = this.history.filter((h) => h.at >= dayAgo).reduce((s, h) => s + h.usd, 0);
      if (spent + usd > this.config.maxPerDay) {
        throw new GuardrailError(
          `Daily spend $${(spent + usd).toFixed(4)} would exceed maxPerDay $${this.config.maxPerDay}`,
        );
      }
    }

    // Approval gate.
    if (
      this.config.requireApprovalAbove !== undefined &&
      usd >= this.config.requireApprovalAbove
    ) {
      if (!this.config.onApprovalRequired) {
        throw new GuardrailError(
          `Call requires approval ($${usd.toFixed(4)} >= $${this.config.requireApprovalAbove}) but no onApprovalRequired hook is configured`,
        );
      }
      const approved = await this.config.onApprovalRequired({ resource: args.resource, usd });
      if (!approved) {
        throw new GuardrailError(`Call denied by approval hook`);
      }
    }

    // OddsEngine payee check: after the cheap local checks, before Bento.
    if (this.config.oddsEngine?.enabled) {
      await this.screenPayee(args.resource, args.requirement, usd);
    }

    // Bento intent firewall. Runs last - it's a network round-trip to the
    // Bento relayer, so the cheap deterministic checks above reject the
    // obvious cases first. Only fires when explicitly enabled.
    if (this.config.bento?.enabled) {
      await this.checkBento(args.resource, usd);
    }

    this.history.push({ at: Date.now(), usd });
  }

  /**
   * OddsEngine payee screen. Only for calls that send money to a payee the
   * agent chose: x402 payments to an http(s) resource and direct transfers.
   * Swaps/trades (payee is a DEX), AgenC escrow hires, and OddsEngine's own
   * check (which would recurse) are skipped.
   */
  private async screenPayee(resource: Resource, requirement: PaymentRequirement, usd: number): Promise<void> {
    const cfg = this.config.oddsEngine ?? {};
    const to = requirement.payTo;
    if (!to || !this.payeeChecker) return;
    if (requirement.scheme === AGENC_SCHEME) return;
    const isTransfer = resource.type === "transfer";
    const isHttp = /^https?:\/\//i.test(resource.resource);
    if (!isTransfer && !isHttp) return;
    if (isHttp && safeHost(resource.resource) === ODDSENGINE_HOST) return;
    if (usd < (cfg.minUsd ?? 0)) return;

    const network = requirement.network;
    let verdict = getCachedPayee(network, to);
    if (!verdict) {
      const key = `${network}:${to}`;
      let pending = this.payeeInflight.get(key);
      if (!pending) {
        const checker = this.payeeChecker;
        const timeoutMs = cfg.timeoutMs ?? 45_000;
        pending = Promise.race([
          checker({ to, network, amountUsd: usd }),
          new Promise<never>((_, rej) => setTimeout(() => rej(new Error(`timed out after ${timeoutMs}ms`)), timeoutMs).unref?.()),
        ])
          .then((v) => {
            cachePayee(v);
            return v;
          })
          .catch((err) => {
            const msg = err instanceof Error ? err.message : String(err);
            // A guardrail refusal of the check itself (e.g. caps) is not an
            // OddsEngine outage; the payment it was guarding would hit the
            // same caps anyway, so treat both the same: warn, proceed.
            console.warn(`[xpay] OddsEngine payee check unavailable (${msg}); continuing on local guardrail only.`);
            return undefined;
          })
          .finally(() => this.payeeInflight.delete(key));
        this.payeeInflight.set(key, pending);
      }
      verdict = await pending;
    }
    if (!verdict || verdict.level === "normal" || verdict.level === "unknown") return;

    const why = describePayeeReasons(verdict);
    if (verdict.level === "block") {
      throw new GuardrailError(`OddsEngine: DO NOT SIGN for payee ${to} on ${verdict.chain}${why}`);
    }

    // CAREFUL
    const mode = cfg.onCareful ?? "approve";
    if (mode === "warn") {
      console.warn(`[xpay] OddsEngine: CAREFUL for payee ${to} on ${verdict.chain}${why}; proceeding (onCareful: "warn").`);
      return;
    }
    if (mode === "approve" && this.config.onApprovalRequired) {
      const approved = await this.config.onApprovalRequired({ resource, usd });
      if (approved) return;
      throw new GuardrailError(`OddsEngine flagged payee ${to} as CAREFUL and it was not approved${why}`);
    }
    throw new GuardrailError(
      `OddsEngine flagged payee ${to} on ${verdict.chain} as CAREFUL${why}. Ask the wallet owner before paying; ` +
        `set guardrail oddsEngine.onCareful to "warn" to proceed on CAREFUL verdicts.`,
    );
  }

  /**
   * Screen a pending call through Bento's `protect()`. Bento analyses *intent*
   * (prompt-injection, wallet-drain, intent-vs-execution mismatch) and returns
   * a verdict. We translate that verdict into the guardrail's own outcomes:
   *   - ALLOW     → return (call proceeds)
   *   - BLOCKED   → throw
   *   - ESCALATED → defer to onApprovalRequired, else fail closed
   */
  private async checkBento(resource: Resource, usd: number): Promise<void> {
    const { protect } = await loadBento();

    let verdict: BentoVerdict;
    try {
      verdict = await protect(describeSpend(resource, usd), {
        autoPollEscalation: false,
        timeout: this.config.bento?.timeoutMs ?? 8000,
        silent: true,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      // The most common first-run failure: the agent wallet hasn't been
      // registered in the Bento Dashboard. The relayer reports this as
      // "Agent not found" / "Agent security check failed" (confirmed against
      // the live relayer). Surface the fix instead of a raw error.
      if (/agent not found|security check failed|not\s+(?:been\s+)?registered/i.test(msg)) {
        throw new GuardrailError(
          "Bento is enabled but this agent wallet isn't registered. Log in to " +
            "https://app.bentoguard.xyz with your owner wallet and register this agent " +
            "address, then retry - or run `xpay bento disable`.",
        );
      }
      throw new GuardrailError(`Bento intent check failed: ${msg}`);
    }

    if (verdict.recommendation === "BLOCKED") {
      const risk = verdict.riskScore !== undefined ? ` (risk ${verdict.riskScore}/100)` : "";
      throw new GuardrailError(
        `Bento blocked this call - ${verdict.reasoning ?? "flagged as malicious intent"}${risk}`,
      );
    }

    if (verdict.recommendation === "ESCALATED") {
      // Ambiguous call. Reuse the same human-in-the-loop hook the local
      // guardrail uses for its approval threshold.
      if (this.config.onApprovalRequired) {
        const approved = await this.config.onApprovalRequired({ resource, usd });
        if (!approved) {
          const where = verdict.reviewUrl ? ` (${verdict.reviewUrl})` : "";
          throw new GuardrailError(`Bento escalated this call and it was not approved${where}`);
        }
        return;
      }
      // No approver wired - fail closed (treat ambiguous as blocked).
      const where = verdict.approveUrl ? ` - approve at ${verdict.approveUrl}` : "";
      throw new GuardrailError(
        `Bento escalated this call for human review${where}. Configure an ` +
          "onApprovalRequired hook to handle escalations, or run `xpay bento disable`.",
      );
    }
  }

  /**
   * Post-sign, pre-send conformance check via Agent Wormhole. Called by
   * `use()` with the X-Payment header it just built. No-op unless
   * `wormhole.enabled`. Throws {@link GuardrailError} to stop the send.
   */
  async verifyPayment(args: {
    resource: Resource;
    requirement: PaymentRequirement;
    header: string;
    payer: string;
  }): Promise<void> {
    // On by default. Only an explicit `enabled: false` turns it off.
    const cfg = this.config.wormhole ?? {};
    if (cfg.enabled === false) return;
    const explicit = cfg.enabled === true;

    let verdict;
    try {
      verdict = await verifyPaymentHeader({ ...args, config: cfg, seenNonces: this.seenNonces });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      // Opted in explicitly: a broken check is a hard stop. On by default:
      // fall back to the local guardrail (caps already passed in check()).
      if (explicit) throw new GuardrailError(msg);
      this.warnOnce(`load:${msg}`, `Wormhole check unavailable (${msg}), relying on local guardrail`);
      return;
    }
    if (!verdict) {
      verdict = {
        decision: "abstain" as const,
        findings: [],
        reason: `network ${args.requirement.network} is not covered by Wormhole`,
      };
    }

    if (verdict.decision === "allow") {
      if (process.env.XPAY_DEBUG) {
        console.warn(`xpay guardrail: Wormhole allow (${args.requirement.network}, payTo ${args.requirement.payTo}, amount ${args.requirement.amount})`);
      }
      return;
    }
    // A refusal is a decoded mismatch (wrong payee/mint/amount/payer, standing
    // approval, replay). Always blocks, whatever onAbstain says.
    if (verdict.decision === "refuse") {
      throw new GuardrailError(`Wormhole refused this payment - ${describeVerdict(verdict)}`);
    }

    // abstain: Wormhole couldn't decide (e.g. chain not in its domain table).
    // Default "fallback" proceeds on the local guardrail's checks alone.
    const mode = cfg.onAbstain ?? "fallback";
    const detail = describeVerdict(verdict);
    if (mode === "fallback") {
      this.warnOnce(
        `abstain:${args.requirement.network}:${args.requirement.asset}`,
        `Wormhole can't verify ${args.requirement.network} payments (${detail}), relying on local guardrail`,
      );
      return;
    }
    if (mode === "approve" && this.config.onApprovalRequired) {
      const usd = await this.estimateUsd(args.requirement);
      const ok = await this.config.onApprovalRequired({ resource: args.resource, usd });
      if (ok) return;
      throw new GuardrailError(`Wormhole could not verify this payment and it was not approved - ${detail}`);
    }
    throw new GuardrailError(
      `Wormhole could not verify this payment (${detail}). Configure onApprovalRequired, ` +
        `set guardrail.wormhole.onAbstain to "fallback", or disable the check.`,
    );
  }

  private readonly warned = new Set<string>();
  private warnOnce(key: string, msg: string): void {
    if (this.warned.has(key)) return;
    this.warned.add(key);
    console.warn(`xpay guardrail: ${msg}`);
  }

  /** Whether the Wormhole conformance check is active on this instance. */
  wormholeEnabled(): boolean {
    return this.config.wormhole?.enabled !== false;
  }

  /**
   * Best-effort USD estimate. USDC (6 decimals) everywhere, except AgenC
   * hires which are priced in native SOL lamports (9 decimals) and converted
   * at spot. Fails CLOSED: if any cap is configured and the SOL price can't
   * be fetched, the call is blocked rather than passed through unpriced.
   */
  private async estimateUsd(req: PaymentRequirement): Promise<number> {
    if (!req.amount) return 0;
    if (req.scheme === "swap") {
      // The swap module computes the input-side USD (Jupiter's estimate or
      // spot price) and passes it along - same trust boundary as the atomic
      // amounts on any other requirement it builds.
      const est = Number((req.extra as Record<string, unknown> | undefined)?.usdEstimate);
      if (Number.isFinite(est) && est >= 0) return est;
      if (this.hasCaps()) {
        throw new GuardrailError(
          "cannot price this swap in USD (no market price for the input token). " +
            "Blocked because spending caps are configured.",
        );
      }
      return 0;
    }
    if (req.scheme === AGENC_SCHEME) {
      const sol = Number(req.amount) / 1e9;
      try {
        return sol * (await solUsdPrice());
      } catch (err) {
        if (this.hasCaps()) {
          throw new GuardrailError(
            `cannot price a ${sol} SOL AgenC hire - SOL/USD feed unavailable ` +
              `(${err instanceof Error ? err.message : String(err)}). ` +
              `Blocked because spending caps are configured.`,
          );
        }
        return 0; // no caps to enforce - nothing to compare against
      }
    }
    // USDC has 6 decimals on every chain we currently support.
    return Number(req.amount) / 1_000_000;
  }

  private hasCaps(): boolean {
    return (
      this.config.maxPerTx !== undefined ||
      this.config.maxPerDay !== undefined ||
      this.config.requireApprovalAbove !== undefined
    );
  }

  /** Sum of recent spend, in USD, within the last 24h. */
  recentSpend(): number {
    const dayAgo = Date.now() - 24 * 60 * 60 * 1000;
    return this.history.filter((h) => h.at >= dayAgo).reduce((s, h) => s + h.usd, 0);
  }

  /** Whether the Bento intent firewall is active on this instance. */
  bentoEnabled(): boolean {
    return Boolean(this.config.bento?.enabled);
  }

  /**
   * Toggle the Bento firewall on this live instance - lets the MCP
   * `xpay_bento_enable` tool activate screening for the current session
   * without a server restart. Persisting the flag to disk is separate
   * (the caller does that via `setProfileBento`). Requires
   * `AGENT_WALLET_PRIVATE_KEY` in the environment for `protect()` to run.
   */
  setBentoEnabled(enabled: boolean): void {
    this.config.bento = { ...this.config.bento, enabled };
  }
}

export class GuardrailError extends Error {
  constructor(message: string) {
    super(`xpay guardrail: ${message}`);
    this.name = "GuardrailError";
  }
}

/**
 * Render a pending spend as the natural-language instruction Bento's
 * `protect()` expects. Bento screens *intent*, so we describe what the call
 * does in plain terms - amount, destination, and whether it's a service call,
 * an escrow hire, or a direct transfer (the case most prone to a drain attempt).
 */
function describeSpend(resource: Resource, usd: number): string {
  const amount = usd > 0 ? `$${usd.toFixed(usd < 0.01 ? 6 : 2)} USDC` : "an unspecified amount";
  if (resource.type === "transfer") {
    // Transfer resource URLs look like xpay://transfer/<network>/<address>.
    const to = resource.resource.split("/").filter(Boolean).pop() ?? "an unknown address";
    return `Transfer ${amount} directly to wallet address ${to}.`;
  }
  if (resource.type === "swap") {
    const pair = resource.resource.split("/").pop() ?? "tokens";
    return `Swap ${amount} worth of ${pair.replace("-", " into ")} inside the user's own wallet (no external recipient; the output token stays in the same wallet).`;
  }
  if (resource.type === "agenc") {
    const name = typeof resource.metadata?.name === "string" ? resource.metadata.name : "a service";
    const lamports = resource.accepts[0]?.amount;
    const sol = lamports ? ` (◎${(Number(lamports) / 1e9).toFixed(4)} SOL)` : "";
    return `Hire the AgenC marketplace listing "${name}" for roughly ${amount}${sol}, escrowed on-chain until the work is reviewed.`;
  }
  const host = safeHost(resource.resource) || resource.resource;
  return `Pay ${amount} to call the paid API at ${host} (${resource.method} ${resource.resource}).`;
}

function safeHost(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return "";
  }
}

/** First few OddsEngine reasons as " (a; b; c)", or "" when there are none. */
function describePayeeReasons(v: PayeeVerdict): string {
  const parts = v.reasons
    .slice(0, 3)
    .map((r) => (typeof r === "string" ? r : (r as { text?: string; reason?: string })?.text ?? (r as { reason?: string })?.reason ?? JSON.stringify(r)))
    .filter(Boolean);
  return parts.length ? ` (${parts.join("; ")})` : "";
}

// -----------------------------------------------------------------------------
// Bento SDK - loaded lazily so the optional native dependency is only required
// when a profile actually enables the firewall.
// -----------------------------------------------------------------------------

interface BentoVerdict {
  recommendation: "ALLOW" | "BLOCKED" | "ESCALATED" | string;
  riskScore?: number;
  reasoning?: string;
  actionId?: string;
  approveUrl?: string;
  blockUrl?: string;
  reviewUrl?: string;
}

interface BentoModule {
  protect(instruction: string, options?: Record<string, unknown>): Promise<BentoVerdict>;
}

let bentoModule: BentoModule | null = null;

async function loadBento(): Promise<BentoModule> {
  if (bentoModule) return bentoModule;
  // Non-literal specifier keeps TypeScript from resolving the optional package
  // at build time - it may not be installed in every environment.
  const specifier = "@bentoguard/sdk";
  try {
    bentoModule = (await import(specifier)) as unknown as BentoModule;
  } catch {
    throw new GuardrailError(
      "Bento is enabled but @bentoguard/sdk could not be loaded. Install it with " +
        "`npm i @bentoguard/sdk` (Node 18+), or run `xpay bento disable`.",
    );
  }
  return bentoModule;
}

function hostMatches(host: string, pattern: string): boolean {
  if (pattern === host) return true;
  if (pattern.startsWith("*.")) {
    const suffix = pattern.slice(1); // ".example.com"
    return host.endsWith(suffix);
  }
  return false;
}
