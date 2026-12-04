import "./helpers.js";
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { ELYSIUM_NETWORK, MIRROR_NETWORKS, ROBINHOOD_NETWORK, SKALE_NETWORK, fetchXonaResources } from "../src/discover/xona.js";

// Shape of api.xona-agent.com/x402-resources: one Solana route and its mirrors.
const listing = [
  { slug: "image/nano-banana", method: "POST", description: "img", x402_version: "v2", pricing: { amount: "0.05", asset: "USDC", network: "solana-mainnet" } },
  { slug: "base/image/nano-banana", method: "POST", description: "img (SKALE on Base)", x402_version: "v2", pricing: { amount: "0.05", asset: "USDC.e", network: "skale" } },
  { slug: "elysium/image/nano-banana", method: "POST", description: "img (Elysium)", x402_version: "v2", pricing: { amount: "0.05", asset: "USDC", network: "elysium" } },
  { slug: "robinhood/image/nano-banana", method: "POST", description: "img (Robinhood Chain)", x402_version: "v2", pricing: { amount: "0.05", asset: "USDG", network: "robinhood" } },
  { slug: "stable/image/nano-banana", method: "POST", description: "img (Stable)", x402_version: "v2", pricing: { amount: "0.05", asset: "USDT0", network: "stable" } },
];
const fakeFetch = (async () => new Response(JSON.stringify(listing), { status: 200 })) as typeof fetch;

describe("Xona discovery mirrors", () => {
  it("parses the Solana route plus the SKALE, Elysium and Robinhood mirrors, and skips the rest", async () => {
    const rs = await fetchXonaResources({ fetch: fakeFetch });
    const byNet = Object.fromEntries(rs.map((r) => [r.accepts[0]!.network, r]));
    assert.equal(rs.length, 4);
    const rh = byNet[ROBINHOOD_NETWORK]!;
    assert.equal(rh.resource, "https://api.xona-agent.com/robinhood/image/nano-banana");
    assert.equal(rh.accepts[0]!.asset, "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168");
    assert.ok(byNet["solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp"]);
    assert.equal(byNet[SKALE_NETWORK]!.resource, "https://api.xona-agent.com/base/image/nano-banana");
    const el = byNet[ELYSIUM_NETWORK]!;
    assert.equal(el.resource, "https://api.xona-agent.com/elysium/image/nano-banana");
    assert.equal(el.accepts[0]!.asset, "0xb47c4C8F73F009CC0C0d3f92B388d13E293F0B65");
    assert.equal(el.accepts[0]!.amount, "50000");
    assert.equal(el.metadata?.category, "image");
  });

  it("lists every mirror network for the default-hide filter", () => {
    assert.deepEqual([...MIRROR_NETWORKS].sort(), [ELYSIUM_NETWORK, ROBINHOOD_NETWORK, SKALE_NETWORK].sort());
  });
});
