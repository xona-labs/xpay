/**
 * Xona Merchant discovery (merchants.xona-agent.com/catalog).
 *
 * Xona Merchant lets anyone sell an API, a data file or what they know to
 * agents, paid per use in USDC on Solana straight to the seller's own wallet.
 * The third-party catalogs do not index it, so its public catalog is fetched
 * whole (it is small) and matched locally, like Xona's own listing.
 *
 * These are listings by independent sellers, published without review. They
 * rank after Xona's own endpoints and the featured partner doors, and carry
 * `metadata.source === "xona-merchant"` plus the seller's name so an agent can
 * say who it is buying from.
 *
 * The catalog carries the price but not payTo/feePayer: each seller is paid at
 * their own wallet, so `use()` takes the live-challenge path for settlement.
 */

import type { PaymentRequirement, Resource } from "../types.js";

const DEFAULT_ENDPOINT = "https://merchants.xona-agent.com/catalog";
export const MERCHANT_HOST = "merchants.xona-agent.com";
const DEFAULT_TIMEOUT_MS = 10_000;

const SOLANA_MAINNET = "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp";
const SOLANA_USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";

/** What each kind of listing is, in words an agent can repeat to its user. */
const KIND_LABEL: Record<string, string> = {
  api: "API",
  data: "Data",
  knowledge: "Knowledge: answers to your question, written from the seller's own notes",
};

export interface MerchantClientOptions {
  endpoint?: string;
  timeoutMs?: number;
  fetch?: typeof fetch;
}

interface MerchantListing {
  slug?: string;
  kind?: string;
  title?: string;
  description?: string;
  price_usd?: number;
  method?: string;
  url?: string;
  input_schema?: Record<string, unknown> | null;
  output_example?: unknown;
  seller?: { handle?: string; name?: string | null; logo?: string | null };
}

interface MerchantCatalog {
  network?: string;
  asset?: string;
  resources?: MerchantListing[];
}

export async function fetchMerchantResources(opts: MerchantClientOptions = {}): Promise<Resource[]> {
  const endpoint = opts.endpoint ?? DEFAULT_ENDPOINT;
  const fetchImpl = opts.fetch ?? fetch;
  const res = await fetchImpl(endpoint, {
    headers: { accept: "application/json" },
    signal: AbortSignal.timeout(opts.timeoutMs ?? DEFAULT_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`Xona Merchant discovery failed: ${res.status} ${res.statusText}`);
  const body = (await res.json()) as MerchantCatalog;
  if (!body || !Array.isArray(body.resources)) throw new Error("Xona Merchant discovery: unexpected response shape");

  const origin = new URL(endpoint).origin;
  const network = body.network || SOLANA_MAINNET;
  const asset = body.asset || SOLANA_USDC;
  const out: Resource[] = [];
  for (const item of body.resources) {
    const r = toResource(item, origin, network, asset);
    if (r) out.push(r);
  }
  return out;
}

function toResource(item: MerchantListing, origin: string, network: string, asset: string): Resource | null {
  if (!item.url || !item.title || !item.kind) return null;
  // Only doors on the catalog's own host: a listing can never point an agent somewhere else.
  let url: URL;
  try {
    url = new URL(item.url);
  } catch {
    return null;
  }
  if (url.origin !== origin) return null;
  const price = Number(item.price_usd);
  if (!Number.isFinite(price) || price <= 0) return null;

  const accepts: PaymentRequirement[] = [
    {
      asset,
      // Each seller is paid at their own wallet; the live 402 carries payTo + feePayer.
      payTo: "",
      amount: String(Math.round(price * 1e6)),
      scheme: "exact",
      network,
    },
  ];

  const seller = item.seller?.name || item.seller?.handle || "a Xona Merchant seller";
  return {
    resource: url.toString(),
    type: "http",
    // A question can be long, so knowledge is asked in the body. Its door takes either.
    method: item.kind === "knowledge" ? "POST" : (item.method || "GET").toUpperCase(),
    x402Version: 2,
    accepts,
    metadata: {
      source: "xona-merchant",
      name: item.title,
      description: item.description ?? "",
      category: item.kind,
      kind: KIND_LABEL[item.kind] ?? item.kind,
      provider: seller,
      providerUrl: `https://${MERCHANT_HOST}`,
      seller: item.seller?.handle,
      logo: item.seller?.logo ?? undefined,
      note: "Listed by an independent seller on Xona Merchant. Not reviewed by Xona.",
      ...(item.output_example != null ? { outputExample: item.output_example } : {}),
    },
    inputSchema: item.input_schema ?? undefined,
    outputSchema: null,
  };
}
