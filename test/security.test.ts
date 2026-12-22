import "./helpers.js";
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { buildWalletFile, defaultConfig } from "../src/profile/storage.js";
import { quantumReport } from "../src/security/index.js";

const input = { mnemonic: "test phrase", addresses: { solana: "s", evm: "0x0" } };
const statuses = (r: ReturnType<typeof quantumReport>) =>
  Object.fromEntries(r.layers.map((l) => [l.id, l.status]));

describe("quantum readiness report", () => {
  it("rates an encrypted wallet file resistant, but never the chains or the whole wallet", () => {
    const r = quantumReport(buildWalletFile({ ...input, passphrase: "long passphrase" }), defaultConfig());
    assert.deepEqual(statuses(r), { "wallet-file": "resistant", solana: "vulnerable", evm: "vulnerable" });
    assert.equal(r.quantumSafe, false);
  });

  it("flags a plaintext wallet file", () => {
    const r = quantumReport(buildWalletFile(input), defaultConfig());
    assert.equal(statuses(r)["wallet-file"], "unprotected");
  });

  it("leaves Solana out when the profile does not use it, and never leaks the phrase", () => {
    const r = quantumReport(buildWalletFile(input), { networks: ["base"] });
    assert.deepEqual(r.layers.map((l) => l.id), ["wallet-file", "evm"]);
    assert.ok(!JSON.stringify(r).includes(input.mnemonic));
  });
});
