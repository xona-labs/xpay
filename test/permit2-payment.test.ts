import "./helpers.js";
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { rawEvmSigner } from "../src/signers/raw-evm.js";
import { buildPermit2PaymentHeader, isPermit2Requirement } from "../src/x402/permit2-payment.js";
import { evmChainId } from "../src/x402/evm-payment.js";
import type { PaymentRequirement } from "../src/types.js";

const ELYSIUM_USDC = "0xb47c4C8F73F009CC0C0d3f92B388d13E293F0B65";
const PROXY = "0x402085c248EeA27D92E8b30b2C58ed07f9E20001";

// Shape of the 402 Xona's /elysium/* doors emit.
const requirement = {
  scheme: "exact",
  network: "eip155:99901",
  amount: "20000",
  asset: ELYSIUM_USDC,
  payTo: "0x515e7Bce44Baa5F6e42D16d4B5f27768E7f2F8cC",
  maxTimeoutSeconds: 1200,
  extra: { name: "USDC", version: "1", decimals: 6, assetTransferMethod: "permit2" },
} as PaymentRequirement;

describe("permit2 payments (Elysium)", () => {
  it("detects permit2 requirements", () => {
    assert.equal(isPermit2Requirement(requirement), true);
    assert.equal(isPermit2Requirement({ ...requirement, extra: { name: "USD Coin", version: "2" } } as PaymentRequirement), false);
  });

  it("knows the elysium chain id", () => {
    assert.equal(evmChainId("elysium"), 99901);
  });

  it("signs a v2 Permit2 witness transfer to the x402 proxy", async () => {
    // A local RPC that never answers: no on-chain reads, so no EIP-2612 extension.
    const signer = rawEvmSigner({ privateKey: "0x" + "44".repeat(32), network: "elysium", rpcUrl: "http://127.0.0.1:9" });
    const header = await buildPermit2PaymentHeader({
      address: signer.address,
      signTypedData: signer.signEvmTypedData!.bind(signer),
      requirement,
    });
    const env = JSON.parse(Buffer.from(header, "base64").toString("utf8"));
    assert.equal(env.x402Version, 2);
    assert.equal(env.accepted.network, "eip155:99901");
    const auth = env.payload.permit2Authorization;
    assert.equal(auth.from.toLowerCase(), signer.address.toLowerCase());
    assert.equal(auth.spender, PROXY);
    assert.equal(auth.permitted.token.toLowerCase(), ELYSIUM_USDC.toLowerCase());
    assert.equal(String(auth.permitted.amount), "20000");
    assert.equal(auth.witness.to.toLowerCase(), requirement.payTo.toLowerCase());
    assert.match(env.payload.signature, /^0x[0-9a-f]{130}$/i);
  });
});
