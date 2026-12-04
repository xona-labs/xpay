import "./helpers.js";
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { extractRequirements } from "../src/x402/extract.js";

const b64 = (o: unknown) => Buffer.from(JSON.stringify(o), "utf8").toString("base64");

// Shape of OddsEngine's real 402 (Nov 30 2026): v2 challenge in the
// PAYMENT-REQUIRED header, a legacy v1 copy in the body.
const v2Challenge = {
  x402Version: 2,
  accepts: [
    { scheme: "exact", network: "eip155:8453", amount: "15000", asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", payTo: "0x1163", maxTimeoutSeconds: 300, extra: { name: "USD Coin", version: "2" } },
    { scheme: "exact", network: "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp", amount: "15000", asset: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", payTo: "7c7n", maxTimeoutSeconds: 300 },
  ],
};
const v1Body = {
  x402Version: 1,
  accepts: [
    { scheme: "exact", network: "base", maxAmountRequired: "15000", asset: "0x8335", payTo: "0x1163", maxTimeoutSeconds: 300 },
    { scheme: "exact", network: "solana", maxAmountRequired: "15000", asset: "EPjF", payTo: "7c7n", maxTimeoutSeconds: 300 },
  ],
};

describe("extractRequirements", () => {
  it("prefers a v2 header challenge over a v1 body copy", () => {
    const r = extractRequirements(new Headers({ "payment-required": b64(v2Challenge) }), v1Body);
    assert.equal(r.source, "header");
    assert.equal(r.x402Version, 2);
    assert.deepEqual(r.accepts.map((a) => a.network), ["eip155:8453", "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp"]);
  });

  it("falls back to the body when there is no v2 header", () => {
    const r = extractRequirements(new Headers(), v1Body);
    assert.equal(r.source, "body");
    assert.equal(r.x402Version, 1);
    assert.equal(r.accepts[1]?.network, "solana");
  });

  it("still reads a header-only challenge", () => {
    const r = extractRequirements(new Headers({ "payment-required": b64(v2Challenge) }), {});
    assert.equal(r.source, "header");
    assert.equal(r.accepts.length, 2);
  });
});
