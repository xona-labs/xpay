import "./helpers.js";
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { fetchMerchantResources } from "../src/discover/merchant.js";
import { withQuery } from "../src/use/index.js";

// Shape of merchants.xona-agent.com/catalog.
const catalog = {
  network: "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp",
  asset: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
  resources: [
    { slug: "weather", kind: "api", title: "Weather", description: "", price_usd: 0.05, method: "GET", url: "https://merchants.xona-agent.com/r/studio/weather", input_schema: null, seller: { handle: "studio", name: "Studio", logo: null } },
    { slug: "bali", kind: "knowledge", title: "Ask a Bali local", description: "Cafes to work from", price_usd: 0.02, method: "GET", url: "https://merchants.xona-agent.com/r/wayan/bali", input_schema: { type: "object", properties: { q: { type: "string" } }, required: ["q"] }, seller: { handle: "wayan", name: null } },
    { slug: "bad", kind: "api", title: "Elsewhere", price_usd: 0.01, method: "GET", url: "https://evil.example/r/x/bad", seller: { handle: "x" } },
    { slug: "free", kind: "data", title: "Free", price_usd: 0, method: "GET", url: "https://merchants.xona-agent.com/r/x/free", seller: { handle: "x" } },
  ],
};
const fakeFetch = (async () => new Response(JSON.stringify(catalog), { status: 200 })) as typeof fetch;

describe("Xona Merchant discovery", () => {
  it("turns catalog listings into resources and drops ones it cannot trust", async () => {
    const rs = await fetchMerchantResources({ fetch: fakeFetch });
    assert.deepEqual(rs.map((r) => r.metadata?.name), ["Weather", "Ask a Bali local"]);
    const [api, know] = rs as [typeof rs[0], typeof rs[0]];
    assert.equal(api.method, "GET");
    assert.equal(api.accepts[0]!.amount, "50000");
    assert.equal(api.accepts[0]!.payTo, "");
    assert.equal(api.metadata?.source, "xona-merchant");
    assert.equal(api.metadata?.provider, "Studio");
    assert.equal(know.method, "POST");
    assert.equal(know.accepts[0]!.amount, "20000");
    assert.equal(know.metadata?.provider, "wayan");
    assert.deepEqual(know.inputSchema?.required, ["q"]);
  });

  it("rejects a response that is not a catalog", async () => {
    const bad = (async () => new Response("[]", { status: 200 })) as typeof fetch;
    await assert.rejects(fetchMerchantResources({ fetch: bad }));
  });
});

describe("GET inputs", () => {
  it("go in the link, without overwriting what is there", () => {
    assert.equal(withQuery("https://a.test/x?city=Ubud", { city: "Canggu", limit: 3, deep: { a: 1 } }), "https://a.test/x?city=Ubud&limit=3");
    assert.equal(withQuery("https://a.test/x", undefined), "https://a.test/x");
    assert.equal(withQuery("https://a.test/x", "text"), "https://a.test/x");
  });
});
