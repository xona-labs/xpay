/**
 * GuildEra MCP client.
 *
 * Connects to https://mcp.guildera.ai/mcp (Streamable HTTP) for X/Twitter
 * post scraping. Since Dec 2026 `guildera_scrape` is paid via x402
 * ($0.08 USDC on Base, upfront): the MCP POST itself answers HTTP 402 with a
 * standard x402 v2 challenge. The MCP SDK transport cannot settle that, so
 * paid tools go out as a plain JSON-RPC POST through xPay's `useByUrl`, which
 * runs the guardrail, signs the payment and retries with PAYMENT-SIGNATURE.
 * Free tools (`guildera_scrape_status`) still use the SDK transport.
 */

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { UseResult } from "../types.js";

export const GUILDERA_MCP_URL = "https://mcp.guildera.ai/mcp";

/** Tools GuildEra charges for. Everything else is called free. */
export const GUILDERA_PAID_TOOLS = new Set(["guildera_scrape"]);

interface ContentBlock {
  type: string;
  text?: string;
}

interface ToolResult {
  content?: ContentBlock[];
  isError?: boolean;
}

/** Pays an x402-protected POST; in production this is `xpay.useByUrl`. */
export type GuilderaPayer = (
  url: string,
  opts: { method: string; body: unknown; headers: Record<string, string> },
) => Promise<UseResult>;

/** Payment details for a paid call, surfaced to the agent. */
export interface GuilderaPayment {
  network: string;
  amountPaid: string;
  txSig?: string;
  platformFee?: UseResult["platformFee"];
}

/** Minimal surface the tools need; tests swap in a fake. */
export interface GuilderaCaller {
  callTool(name: string, args?: Record<string, unknown>): Promise<unknown>;
  /** Payment for the most recent paid call, if any. */
  lastPayment?: GuilderaPayment;
}

/** Same unwrapping the SDK path does: join text blocks, parse JSON if possible. */
function unwrap(result: ToolResult): unknown {
  const texts = (result.content ?? [])
    .filter((b) => b.type === "text" && b.text)
    .map((b) => b.text as string);
  const text = texts.join("\n");
  if (result.isError) throw new Error(`GuildEra: ${text || "call failed"}`);
  if (texts.length === 0) return null;
  try { return JSON.parse(text); } catch { return text; }
}

/** A JSON-RPC response may come back as JSON or as a one-shot SSE stream. */
export function parseRpcBody(data: unknown): { result?: ToolResult; error?: { message?: string } } {
  if (data && typeof data === "object") return data as { result?: ToolResult };
  if (typeof data === "string") {
    const lines = data.split("\n").filter((l) => l.startsWith("data:"));
    for (const l of lines.reverse()) {
      try { return JSON.parse(l.slice(5).trim()); } catch { /* next */ }
    }
  }
  throw new Error(`GuildEra: unexpected response ${String(data).slice(0, 200)}`);
}

export class GuilderaClient implements GuilderaCaller {
  private _client: Client | null = null;
  private _id = 0;
  lastPayment?: GuilderaPayment;

  constructor(
    private readonly pay?: GuilderaPayer,
    private readonly url: string = GUILDERA_MCP_URL,
  ) {}

  private async connect(): Promise<Client> {
    if (this._client) return this._client;
    const c = new Client({ name: "xpay", version: "0.1.0" });
    await c.connect(new StreamableHTTPClientTransport(new URL(this.url)));
    this._client = c;
    return c;
  }

  async callTool(name: string, args: Record<string, unknown> = {}): Promise<unknown> {
    if (GUILDERA_PAID_TOOLS.has(name)) return this.callPaid(name, args);
    const c = await this.connect();
    const result = await c.callTool({ name, arguments: args });
    return unwrap(result as ToolResult);
  }

  private async callPaid(name: string, args: Record<string, unknown>): Promise<unknown> {
    if (!this.pay) {
      throw new Error(`GuildEra: ${name} is paid via x402 ($0.08 USDC on Base) and needs an xPay wallet`);
    }
    this.lastPayment = undefined;
    const res = await this.pay(this.url, {
      method: "POST",
      headers: { accept: "application/json, text/event-stream" },
      body: { jsonrpc: "2.0", id: ++this._id, method: "tools/call", params: { name, arguments: args } },
    });
    this.lastPayment = {
      network: res.network,
      amountPaid: res.amountPaid,
      txSig: res.txSig,
      platformFee: res.platformFee,
    };
    const rpc = parseRpcBody(res.data);
    if (rpc.error) throw new Error(`GuildEra: ${rpc.error.message ?? "call failed"}`);
    return unwrap(rpc.result ?? {});
  }
}
