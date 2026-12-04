import "./helpers.js";
import { beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { Guardrail, GuardrailError } from "../src/guardrail/index.js";
import { _resetPayeeCache, oddsChain, parseVerdict, type PayeeVerdict } from "../src/oddsengine/index.js";
import type { PaymentRequirement, Resource } from "../src/types.js";

const USDC_BASE = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const PAYEE = "0x1111111111111111111111111111111111111111";

function call(opts: { url?: string; type?: string; payTo?: string } = {}): { resource: Resource; requirement: PaymentRequirement } {
  const requirement: PaymentRequirement = {
    scheme: "exact", network: "eip155:8453", asset: USDC_BASE, payTo: opts.payTo ?? PAYEE, amount: "20000",
  } as PaymentRequirement;
  return {
    resource: { resource: opts.url ?? "https://merchant.example/api", type: opts.type ?? "http", method: "GET", accepts: [requirement] } as Resource,
    requirement,
  };
}

function verdict(level: PayeeVerdict["level"], text: string): PayeeVerdict {
  return { level, verdict: text, reasons: level === "normal" ? [] : ["funded by a known drainer"], chain: "base", address: PAYEE, checkedAt: Date.now() };
}

function guard(cfg: ConstructorParameters<typeof Guardrail>[0], result: PayeeVerdict | Error) {
  const g = new Guardrail(cfg);
  const seen: string[] = [];
  g.setPayeeChecker(async ({ to }) => {
    seen.push(to);
    if (result instanceof Error) throw result;
    return result;
  });
  return { g, seen };
}

describe("oddsengine helpers", () => {
  it("parses verdict lines", () => {
    assert.equal(parseVerdict("🟢 LOOKS NORMAL"), "normal");
    assert.equal(parseVerdict("🟡 CAREFUL"), "careful");
    assert.equal(parseVerdict("🔴 DO NOT SIGN"), "block");
    assert.equal(parseVerdict(undefined), "unknown");
  });
  it("maps networks to OddsEngine chains", () => {
    assert.equal(oddsChain("eip155:8453"), "base");
    assert.equal(oddsChain("solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp"), "solana");
    assert.equal(oddsChain("eip155:4663"), "robinhood");
  });
});

describe("guardrail oddsEngine payee check", () => {
  beforeEach(() => _resetPayeeCache());

  it("is off unless enabled", async () => {
    const { g, seen } = guard({}, verdict("block", "🔴 DO NOT SIGN"));
    await g.check(call());
    assert.equal(seen.length, 0);
  });

  it("blocks DO NOT SIGN with the reason", async () => {
    const { g } = guard({ oddsEngine: { enabled: true } }, verdict("block", "🔴 DO NOT SIGN"));
    await assert.rejects(g.check(call()), (e: unknown) => e instanceof GuardrailError && /DO NOT SIGN.*known drainer/.test(e.message));
  });

  it("passes LOOKS NORMAL and caches it (one paid check per payee)", async () => {
    const { g, seen } = guard({ oddsEngine: { enabled: true } }, verdict("normal", "🟢 LOOKS NORMAL"));
    await g.check(call());
    await g.check(call());
    assert.equal(seen.length, 1);
  });

  it("CAREFUL fails closed without an approval hook, asks the hook when present", async () => {
    const careful = verdict("careful", "🟡 CAREFUL");
    await assert.rejects(guard({ oddsEngine: { enabled: true } }, careful).g.check(call()), /CAREFUL/);
    _resetPayeeCache();
    let asked = 0;
    const { g } = guard({ oddsEngine: { enabled: true }, onApprovalRequired: async () => (asked++, true) }, careful);
    await g.check(call());
    assert.equal(asked, 1);
  });

  it("CAREFUL with onCareful warn proceeds", async () => {
    const { g } = guard({ oddsEngine: { enabled: true, onCareful: "warn" } }, verdict("careful", "🟡 CAREFUL"));
    await g.check(call());
  });

  it("fails open when OddsEngine errors", async () => {
    const { g, seen } = guard({ oddsEngine: { enabled: true } }, new Error("ECONNRESET"));
    await g.check(call());
    assert.equal(seen.length, 1);
  });

  it("skips swaps, OddsEngine's own host, and payments under minUsd", async () => {
    const { g, seen } = guard({ oddsEngine: { enabled: true, minUsd: 0.05 } }, verdict("block", "🔴 DO NOT SIGN"));
    await g.check(call({ type: "swap", url: "xpay://swap/USDC-SOL" }));
    await g.check(call({ url: "https://api.oddsengine.live/v1/x402/check?to=x" }));
    await g.check(call()); // $0.02 < minUsd
    assert.equal(seen.length, 0);
  });

  it("checks direct transfers", async () => {
    const { g } = guard({ oddsEngine: { enabled: true } }, verdict("block", "🔴 DO NOT SIGN"));
    await assert.rejects(g.check(call({ type: "transfer", url: `xpay://transfer/base/${PAYEE}` })), GuardrailError);
  });
});
