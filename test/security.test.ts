import "./helpers.js";
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { buildWalletFile, defaultConfig } from "../src/profile/storage.js";
import { quantumReport } from "../src/security/index.js";
import { serverHelloGroup } from "../src/security/connection.js";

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

describe("connection check", () => {
  /** Minimal ServerHello carrying the given extensions. */
  const hello = (exts: Buffer) => {
    const extLen = Buffer.alloc(2);
    extLen.writeUInt16BE(exts.length);
    return Buffer.concat([
      Buffer.from([0x16, 3, 3, 0, 0, 0x02, 0, 0, 0, 3, 3]), Buffer.alloc(32),
      Buffer.from([2, 9, 9]), Buffer.from([0x13, 0x01, 0]), extLen, exts,
    ]);
  };
  const versions = Buffer.from([0x00, 0x2b, 0, 2, 3, 4]);
  const keyShare = (group: number) => Buffer.from([0x00, 0x33, 0, 4, group >> 8, group & 255, 0, 0]);
  const status = (c: Parameters<typeof quantumReport>[2]) =>
    quantumReport(buildWalletFile(input), defaultConfig(), c).layers.find((l) => l.id === "connections")?.status;

  it("reads the group the server picked, and rejects anything that is not a ServerHello", () => {
    assert.equal(serverHelloGroup(hello(Buffer.concat([versions, keyShare(0x11ec)]))), 0x11ec);
    assert.equal(serverHelloGroup(hello(keyShare(0x001d))), 0x001d);
    assert.equal(serverHelloGroup(hello(versions)), undefined);
    assert.throws(() => serverHelloGroup(Buffer.from("HTTP/1.1 400 Bad Request\r\n\r\n".padEnd(60))));
  });

  it("is resistant only when every host is, and never guesses when a check failed", () => {
    const pq = { host: "a", postQuantum: true, group: "X25519MLKEM768" };
    assert.equal(status([pq]), "resistant");
    assert.equal(status([pq, { host: "b", postQuantum: false }]), "vulnerable");
    assert.equal(status([pq, { host: "b", error: "offline" }]), "unknown");
    assert.equal(status(undefined), undefined);
  });
});
