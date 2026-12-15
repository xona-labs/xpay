/**
 * LLM tool-definition exporters.
 *
 * Each helper returns the tool/function-calling schema in the vendor's
 * preferred shape plus a `handlers` map. Wire them into your agent loop:
 *
 *   const { tools, handlers } = forClaude(xpay);
 *   // pass `tools` to Anthropic, look up `handlers[name]` on tool_use blocks.
 *
 * The tool surface mirrors the CLI commands so an agent's mental model is
 * the same whether it's calling the SDK, the CLI, or MCP.
 */

import type { XPay } from "../index.js";
import { ResourceSchema } from "../types.js";
import { fetchAgencTask } from "../agenc/api.js";
import { lookupMerchantTrust } from "../trust/index.js";
import { cancelOrder, createStockOrder, loadOrders, runDueOrders } from "../orders/index.js";
import { enrichTokenBalances } from "../token/index.js";
import { robinhoodHoldings } from "../trading/discovery.js";
import { forSana } from "../sana/tools.js";
import { forGuildera } from "../guildera/tools.js";
import {
  ZAUTH_BASE,
  isScanPending,
  isScanning,
  pollRepoScan,
  fetchScanStatus,
  compactScanReport,
} from "../zauth/index.js";
import { checkPayee, scanToken, getCachedPayee, cachePayee } from "../oddsengine/index.js";
import {
  SHOP_BASE,
  fetchShopQuote,
  fetchShopLensQuote,
  resolveLensImageUrl,
  compactShopResult,
  type ShopSearchParams,
  type ShopLensParams,
} from "../shop/index.js";
import { findRwaTokens, type RwaCategory } from "../token/rwa.js";
import { findStocks, prepareStockTrade, USDC_MINT } from "../token/stock.js";
import { findMppServices, searchMppServices, mppServiceResources } from "../discover/mppscan.js";
import {
  MACHINE_CATEGORIES,
  MACHINE_SORTS,
  MachineNotFoundError,
  compactMachine,
  normalizeMachineId,
  type MachineCategory,
  type MachineSort,
} from "../machines/index.js";

/** Base URL for xona's paid X (Twitter) data endpoints (x402-gated). */
const XDATA_BASE = process.env.XPAY_XDATA_ENDPOINT ?? "https://api.xona-agent.com";

export interface ToolBundle<TDef> {
  tools: TDef[];
  handlers: Record<string, (input: Record<string, unknown>) => Promise<unknown>>;
}

export interface ClaudeToolDef {
  name: string;
  description: string;
  input_schema: Record<string, unknown>;
}

export interface ToolOptions {
  /** Sana API key - when present, registers sana_* tools alongside xpay_* tools. */
  sanaApiKey?: string;
  /**
   * GuildEra X/Twitter scraping tools (guildera_*). On by default; a scrape
   * costs $0.08 USDC via x402 on Base from this wallet. Pass `false` to leave
   * them out.
   */
  guildera?: boolean;
  /**
   * Profile directory holding `orders.json`. Enables the xpay_order* tools;
   * without it they report that orders need a profile.
   */
  ordersDir?: string;
  /** Profile daily cap (USD), enforced across order runs. */
  maxPerDay?: number;
}

/** MCP tool annotations (readOnly / openWorld / destructive hints). */
export interface ToolAnnotations {
  readOnlyHint: boolean;
  openWorldHint: boolean;
  destructiveHint: boolean;
}

/** Fetches or computes only - no payment, no signing, no state change. */
const READ: ToolAnnotations = { readOnlyHint: true, openWorldHint: false, destructiveHint: false };
/** Spends from the wallet: settles an irreversible on-chain payment and/or calls an external system. */
const SPEND: ToolAnnotations = { readOnlyHint: false, openWorldHint: true, destructiveHint: true };
/** Writes local profile config only - reversible, nothing leaves the machine. */
const LOCAL_CONFIG: ToolAnnotations = { readOnlyHint: false, openWorldHint: false, destructiveHint: false };

/**
 * Annotations for every tool the MCP server exposes, keyed by tool name.
 * Kept out of the vendor tool defs (forClaude/forOpenAI/forGemini) because
 * provider APIs reject unknown fields; the MCP server merges these into its
 * ListTools response. Includes the three bento tools registered directly in
 * mcp-server.ts.
 */
export const TOOL_ANNOTATIONS: Record<string, ToolAnnotations> = {
  xpay_discover: READ,
  xpay_trust_check: READ,
  xpay_machine_find: READ,
  xpay_machine_lookup: READ,
  xpay_use: SPEND,
  xpay_do: SPEND,
  xpay_transfer: SPEND,
  xpay_balance: READ,
  xpay_report: READ,
  xpay_guardrail: READ,
  xpay_token_find: READ,
  xpay_swap: SPEND,
  xpay_trending_tokens: READ,
  xpay_trade_quote: READ,
  xpay_trade: SPEND,
  xpay_x_user: SPEND,
  xpay_x_posts: SPEND,
  xpay_zauth_reposcan: SPEND,
  xpay_zauth_scan_status: READ,
  xpay_payee_check: SPEND,
  xpay_token_scan: SPEND,
  xpay_rwa_find: READ,
  xpay_stock_find: READ,
  xpay_stock_trade: SPEND,
  xpay_order_create: LOCAL_CONFIG,
  xpay_orders_list: READ,
  xpay_order_cancel: LOCAL_CONFIG,
  xpay_orders_run: SPEND,
  xpay_mpp_find: READ,
  xpay_mpp_resources: READ,
  xpay_shop_quote: READ,
  xpay_shop_search: SPEND,
  xpay_shop_lens_quote: READ,
  xpay_shop_lens: SPEND,
  xpay_agenc_status: READ,
  xpay_bento_status: READ,
  xpay_bento_enable: LOCAL_CONFIG,
  xpay_bento_disable: LOCAL_CONFIG,
  xpay_payee_guard_status: READ,
  xpay_payee_guard_enable: LOCAL_CONFIG,
  // Paid third-party read ($0.08 x402); the status check is free.
  guildera_x_scrape: SPEND,
  guildera_x_scrape_status: { readOnlyHint: true, openWorldHint: true, destructiveHint: false },
};

/** Anthropic Claude tool definitions. */
export function forClaude(xpay: XPay, opts: ToolOptions = {}): ToolBundle<ClaudeToolDef> {
  const tools: ClaudeToolDef[] = [
    {
      name: "xpay_discover",
      description:
        "Find paid HTTP services across the agentic-commerce catalogs (OrbitX402/PayAI, " +
        "Agentic Market, and others). " +
        "Xona's own Solana services (metadata.source === 'xona', api.xona-agent.com) are listed " +
        "first when they match; prefer them for image, video, audio and token-data requests. " +
        "Featured partner doors (metadata.source === 'featured', e.g. Kognai's Golden Kog token " +
        "risk, Voxight coin attention and Kreativ reviewed images/clips) follow Xona's matches " +
        "with live prices; offer them when they fit, especially token risk and attention checks. " +
        "Xona Merchant listings (metadata.source === 'xona-merchant') come next: an API, a data " +
        "file or knowledge sold by an independent seller, paid on Solana straight to that " +
        "seller and not reviewed by Xona. Tell the user who the seller is (metadata.provider). " +
        "A knowledge listing answers one question per payment from the seller's own notes: send " +
        "{ q: 'your question' }, and it does not charge when the notes cannot answer. Pass " +
        "sources: ['merchant'] to list them all. " +
        "Returns ranked candidates with price, network, and payment recipient. " +
        "Results may include AgenC marketplace agent listings (metadata.source === 'agenc') - " +
        "those are priced in SOL lamports and execute as on-chain escrow hires, not HTTP calls. " +
        "When the user asks specifically about the AgenC marketplace, pass sources: ['agenc'] " +
        "(optionally with no query) to list ALL its listings instead of the few slots it gets " +
        "in mixed results. " +
        "Solana-paid results carry `trust`: the merchant wallet's ERC-8004 agent identity and " +
        "reputation (average client feedback 0-100, review count, ATOM tier when enabled). " +
        "`trust.said` is the same wallet's SAID Protocol identity when it has one: verified " +
        "flag, tier and a 0-100 composite score (identity/activity/longevity, not client " +
        "feedback, so do not present it as a review average). " +
        "Most merchants have no identity yet, so a missing identity is normal, not a red flag; " +
        "a registered identity with good reviews is a positive signal worth mentioning. " +
        "For a robot, drone, sensor or other machine agent, pass category: 'robotics' to get the " +
        "services machines can pay for today (vision/object detection, OCR, maps/geocoding, " +
        "weather, compute/inference, sensor/IoT data, translation, speech); each result's " +
        "metadata.roboticsFacet says which. These are ordinary paid APIs from the same catalogs, " +
        "not peaq machines (use xpay_machine_find for those).",
      input_schema: {
        type: "object",
        properties: {
          query: { type: "string", description: "What you want to find, in natural language. Omit to browse a whole source." },
          category: {
            type: "string",
            enum: ["robotics"],
            description:
              "Curated category. 'robotics' = services machines and robot agents can pay for " +
              "(vision, OCR, maps, weather, compute, sensor data, translation, speech). Combine " +
              "with query to narrow, e.g. 'weather on my route'. Default limit 10.",
          },
          limit: { type: "number", description: "Max results. Default 5." },
          network: { type: "string", description: "Restrict to one network (solana, base, stable, skale, ...). Xona's SKALE routes only appear with network \"skale\"." },
          sources: {
            type: "array",
            items: { type: "string", enum: ["xona", "featured", "merchant", "orbitx402", "agenticmarket", "agenc"] },
            description: "Restrict to specific catalogs, e.g. ['agenc'] for AgenC marketplace only. Default: all.",
          },
          minTrust: {
            type: "number",
            description:
              "Only return Solana merchants with a registered ERC-8004 identity whose average " +
              "feedback score is at least this (0-100; 0 = any registered identity). Only set " +
              "when the user asks for trusted/verified merchants: it drops every unregistered one.",
          },
        },
      },
    },
    {
      name: "xpay_trust_check",
      description:
        "Check a Solana merchant wallet's ERC-8004 agent identity and reputation (8004-solana " +
        "registry): FREE, read-only, no wallet. Matches the wallet as the agent's operational " +
        "wallet or its owner, and returns the strongest linked identity (name, agent id, " +
        "registration URI), its average client feedback score (0-100) and review count, and " +
        "ATOM trust tier/quality/risk when the agent opted in. Also returns `said`: the wallet's " +
        "SAID Protocol identity (verified flag, tier, 0-100 composite score that is not client " +
        "feedback), null when it has none. Use before paying an unfamiliar " +
        "merchant (the `payTo` of a resource) or when the user asks whether a service is " +
        "trustworthy. 'Not registered' is the common case and is not evidence of fraud.",
      input_schema: {
        type: "object",
        properties: {
          wallet: { type: "string", description: "Solana merchant wallet address (base58), e.g. a resource's payTo." },
        },
        required: ["wallet"],
      },
    },
    {
      name: "xpay_machine_find",
      description:
        "Search real machines registered on peaq (robots, drones, sensors, compute nodes, " +
        "vending/arcade machines, machine agents) with their Xona machine credit profile: " +
        "FREE, read-only, no wallet. Each result has type, category, owner/operator, active " +
        "flag, credit rating (AAA..B, NR = not rated, Provisioned = too new), bond status, " +
        "revenue (USD) and trend, plus a plain-language trust `summary`. Legacy records are " +
        "excluded, and so are test machines unless include_test is set. Set the user's " +
        "expectations: peaq's machine network is early. Most machines are compute nodes, only " +
        "about 20 are robots, and none publish service endpoints yet, so there is nothing to " +
        "pay a machine for directly today; for services a robot can pay for, use xpay_discover " +
        "with category 'robotics'. Pass include_stats for registry totals by category.",
      input_schema: {
        type: "object",
        properties: {
          query: { type: "string", description: "Free-text search over machine type, manufacturer and metadata." },
          category: {
            type: "string",
            enum: [...MACHINE_CATEGORIES],
            description: "Machine category. 'test' lists test machines.",
          },
          type: { type: "string", description: "Machine type as registered on peaq, e.g. 'robot_arm'." },
          active: { type: "boolean", description: "Only active (true) or inactive (false) machines. Default: both." },
          owner: { type: "string", description: "Owner EVM address (0x + 40 hex)." },
          rated: { type: "boolean", description: "Only machines with a credit rating." },
          sort: {
            type: "string",
            enum: [...MACHINE_SORTS],
            description: "activity (default, active machines first), revenue, or recent (newest registrations).",
          },
          limit: { type: "number", description: "Max results, 1-100. Default 20." },
          offset: { type: "number", description: "Skip this many results (paging)." },
          include_test: { type: "boolean", description: "Include test machines. Default false." },
          include_stats: {
            type: "boolean",
            description: "Also return registry totals (real vs legacy, by category, active, rated, with revenue).",
          },
        },
      },
    },
    {
      name: "xpay_machine_lookup",
      description:
        "Look up one peaq machine by decimal id or DID (did:peaq:<id>): FREE, read-only, no " +
        "wallet. Returns type, category, manufacturer, owner and operator (controller) " +
        "addresses, credit rating and score, bond status, activity and revenue event counts, " +
        "revenue in USD and its trend, risk flags (unrated, no_activity, negative_flag, " +
        "unbonded, degraded_data, test_machine), the explorer link, and `summary`: a short " +
        "plain-language trust verdict to relay to the user (e.g. 'Unrated: registered and " +
        "bonded but no revenue history yet'). Unrated is the normal state on today's network, " +
        "not evidence of fraud; negative_flag is the one to warn about.",
      input_schema: {
        type: "object",
        properties: {
          id: { type: "string", description: "Machine id (digits) or DID, e.g. '12345' or 'did:peaq:12345'." },
        },
        required: ["id"],
      },
    },
    {
      name: "xpay_use",
      description:
        "Call a specific resource from the catalog. Handles x402 payment automatically. " +
        "Prefer passing the full `resource` object returned by xpay_discover - it includes " +
        "pre-fetched payment requirements so payment goes through without a probe round-trip. " +
        "Fall back to `resourceUrl` only when you have a URL but no catalog entry. " +
        "If the resource is an AgenC marketplace listing it executes as a Solana escrow hire " +
        "instead: SOL is escrowed on-chain and the result is a hire receipt (task PDA + tx " +
        "signature), NOT an HTTP response - the provider works asynchronously; poll progress " +
        "with xpay_agenc_status.",
      input_schema: {
        type: "object",
        properties: {
          resource: {
            type: "object",
            description:
              "Full resource object from xpay_discover (preferred). " +
              "Must include `resource` (URL), `type`, `method`, and `accepts` fields.",
          },
          resourceUrl: {
            type: "string",
            description:
              "URL of the resource to call. Used only when `resource` object is not available.",
          },
          method: {
            type: "string",
            enum: ["GET", "POST"],
            description:
              "HTTP method, only with `resourceUrl`. Defaults to POST when a body is given, otherwise GET with a POST fallback.",
          },
          body: { type: "object", description: "Optional JSON body for POST endpoints." },
        },
      },
    },
    {
      name: "xpay_do",
      description:
        "Discover the best service for an intent and call it in one step. " +
        "Use this when you don't need to compare options first. " +
        "If the best match is an AgenC listing, it executes as an async SOL escrow hire " +
        "and returns a hire receipt (see xpay_use).",
      input_schema: {
        type: "object",
        properties: {
          query: { type: "string" },
          body: { type: "object" },
        },
        required: ["query"],
      },
    },
    {
      name: "xpay_transfer",
      description:
        "Send tokens directly to an address (no x402, no provider). Subject to the user's guardrail. " +
        "Solana supports any SPL token: USDC, USDT, wSOL, mSOL, JitoSOL, BONK, JUP, PYTH, or any mint address. " +
        "EVM supports the network's stablecoin only: USDC, or USDT0 on Stable (network \"stable\", chain 988). " +
        "Pass private:true on Solana to route through MagicBlock's Private Ephemeral Rollup, " +
        "which obscures the amount and recipient via delayed execution + fund splitting.",
      input_schema: {
        type: "object",
        properties: {
          amount:  { type: "number",  description: "Token amount in human units, e.g. 1.5 or 1000." },
          to:      { type: "string",  description: "Recipient address (Solana base58 or EVM 0x...)." },
          token:   { type: "string",  description: "Token symbol (USDC, BONK, JUP, wSOL, …) or Solana mint address. Defaults to USDC." },
          network: { type: "string",  description: "Force network if address is ambiguous." },
          private: { type: "boolean", description: "Route through MagicBlock Private Ephemeral Rollup for on-chain privacy (Solana only)." },
        },
        required: ["amount", "to"],
      },
    },
    {
      name: "xpay_balance",
      description:
        "Token balances on each configured network, plus a stablecoin total. " +
        "Covers Solana, Base and the other EVM chains, Robinhood Chain, Stable (USDT0), and SKALE (USDC.e).",
      input_schema: {
        type: "object",
        properties: {
          network: { type: "string", description: "Restrict to one network (solana, base, stable, skale, robinhood, ...)." },
        },
      },
    },
    {
      name: "xpay_report",
      description:
        "Comprehensive USDC activity report for the wallet - totals, net flow, daily timeline, top counterparties, and biggest transactions. " +
        "Powered by OrbitX402 (on-chain data fetched server-side, no RPC exposed). " +
        "Use this instead of history for a full picture of spending and income.",
      input_schema: {
        type: "object",
        properties: {
          period: {
            type: "string",
            enum: ["daily", "weekly", "monthly"],
            description: "Report window. Default: weekly.",
          },
          network: {
            type: "string",
            description: "Network to report on. Default: solana.",
          },
        },
      },
    },
    {
      name: "xpay_guardrail",
      description: "Read the active spending guardrail (caps, allowed hosts, approval threshold).",
      input_schema: { type: "object", properties: {} },
    },
    {
      name: "xpay_token_find",
      description:
        "Find Solana tokens by ticker, name, or mint address (Jupiter registry). Read-only - no " +
        "wallet, no spending. Returns mint, price, market cap, liquidity, and a `verified` flag. " +
        "ALWAYS check `verified` before suggesting a swap: unverified tokens can be scams reusing a " +
        "real token's ticker. This tool alone answers price/info questions - only proceed to a swap " +
        "if the user explicitly asked to trade, and then use the xpay_swap tool with the chosen mint " +
        "(do NOT write code or call DEX APIs yourself).",
      input_schema: {
        type: "object",
        properties: {
          query: { type: "string", description: "Ticker (e.g. BONK), name, or mint address." },
          limit: { type: "number", description: "Max results. Default 10." },
        },
        required: ["query"],
      },
    },
    {
      name: "xpay_swap",
      description:
        "THE ONLY way to swap tokens - a single tool call that quotes, signs, and executes inside the " +
        "user's own xpay wallet via Jupiter (Solana only). NEVER write code or scripts (Python/JS/curl) " +
        "to swap, and never call Jupiter or DEX APIs directly: custom code bypasses the user's guardrail " +
        "caps and token-verification safety, and has no access to the wallet key anyway. When the user " +
        "actually wants to swap, this one tool call does everything (quote + sign + execute) - but " +
        "xpay_token_find alone answers informational questions; do NOT follow it with a swap unless the " +
        "user asked to trade. Swaps are irreversible and guardrail caps are enforced before signing. Before calling, show the " +
        "user: the input amount + USD value, the expected output amount, and the output token's mint + " +
        "verification status - and get their explicit approval. Never swap unprompted, and never swap " +
        "into an unverified token without the user confirming the exact mint. Ambiguous tickers return " +
        "an error listing candidate mints - pass the exact mint to disambiguate.",
      input_schema: {
        type: "object",
        properties: {
          amount: { type: "number", description: "Amount of the input token, human units (e.g. 0.5)." },
          from: { type: "string", description: "Input token: symbol (SOL, USDC, BONK, …) or mint address." },
          to: { type: "string", description: "Output token: symbol or mint address. Prefer the exact mint from xpay_token_find." },
          slippageBps: { type: "number", description: "Max slippage in bps (50 = 0.5%). Default: Jupiter dynamic slippage (recommended)." },
        },
        required: ["amount", "from", "to"],
      },
    },
    {
      name: "xpay_trending_tokens",
      description:
        "List tokens trending on Robinhood Chain (Robinhood's Arbitrum L2, home of the NOXA Fun / " +
        "fun.noxa.fi memecoin scene) right now, with price, market cap, 24h volume, and the token's " +
        "contract address. FREE, read-only, no wallet. Use this to answer 'what's hot on Robinhood " +
        "Chain' and to get the exact contract address to pass to xpay_trade. Pass newOnly:true for " +
        "the freshest launches (higher risk). This is Robinhood *Chain* on-chain data - unrelated to " +
        "the Robinhood brokerage app or stock trading.",
      input_schema: {
        type: "object",
        properties: {
          newOnly: { type: "boolean", description: "Show newest pools instead of trending. Default false." },
          limit: { type: "number", description: "Max results. Default 10." },
        },
      },
    },
    {
      name: "xpay_trade_quote",
      description:
        "Quote a Robinhood Chain trade WITHOUT executing - no signing, no funds moved, no guardrail. " +
        "Buy a token with native ETH or sell it back to ETH, routed through Uniswap V3 (NOXA Fun " +
        "pools). Returns expected output, min output after slippage, pool fee, USD estimate, and " +
        "whether the token is a verified NOXA launch. Use this to preview a trade before calling " +
        "xpay_trade. `from`/`to` are 'ETH' or an ERC-20 contract address (or a trending symbol); " +
        "exactly one side must be ETH.",
      input_schema: {
        type: "object",
        properties: {
          amount: { type: "number", description: "Amount of the input token, human units (e.g. 0.01)." },
          from: { type: "string", description: "Input: 'ETH' or an ERC-20 contract address / trending symbol." },
          to: { type: "string", description: "Output: 'ETH' or an ERC-20 contract address / trending symbol." },
          slippageBps: { type: "number", description: "Max slippage in bps (100 = 1%). Default 100." },
        },
        required: ["amount", "from", "to"],
      },
    },
    {
      name: "xpay_trade",
      description:
        "Trade tokens on Robinhood Chain (Arbitrum L2) via Uniswap V3 - quotes, signs, and executes " +
        "in ONE call from the user's own xpay wallet. Buy a memecoin with native ETH, or sell it back " +
        "to ETH (v1 supports ETH↔token only). This is distinct from xpay_swap, which is Solana/Jupiter. " +
        "NEVER write code or call DEX/router contracts yourself - custom code bypasses the guardrail and " +
        "has no wallet key. Trades are IRREVERSIBLE; guardrail caps are enforced before signing. Before " +
        "calling: show the user the input amount + USD value, expected output, the token's contract " +
        "address, and whether it's a verified NOXA launch (unverified tokens can be scams reusing a " +
        "ticker) - and get explicit approval. Prefer passing the exact contract address from " +
        "xpay_trending_tokens over a symbol (memecoin tickers aren't unique). Fund the wallet with ETH " +
        "on Robinhood Chain first (bridge via Across or Uniswap) - the wallet pays its own gas here.",
      input_schema: {
        type: "object",
        properties: {
          amount: { type: "number", description: "Amount of the input token, human units (e.g. 0.01)." },
          from: { type: "string", description: "Input: 'ETH' or an ERC-20 contract address / trending symbol." },
          to: { type: "string", description: "Output: 'ETH' or an ERC-20 contract address / trending symbol." },
          slippageBps: { type: "number", description: "Max slippage in bps (100 = 1%). Default 100." },
        },
        required: ["amount", "from", "to"],
      },
    },
    {
      name: "xpay_x_user",
      description:
        "Realtime X (Twitter) profile lookup - followers, bio, verification status. This is a PAID " +
        "call (~$0.01 USDC from the wallet via x402, at cost - no markup); guardrail caps apply. " +
        "Great for due diligence on a token's or project's X account before a swap. Don't spam it: " +
        "results barely change minute to minute, so one call per account per conversation is enough.",
      input_schema: {
        type: "object",
        properties: {
          handle: { type: "string", description: "X username, with or without the leading @." },
        },
        required: ["handle"],
      },
    },
    {
      name: "xpay_x_posts",
      description:
        "Recent posts from an X (Twitter) account (up to 10, excludes retweets/replies) with " +
        "engagement metrics. PAID call (~$0.06 USDC from the wallet via x402, at cost - no markup); " +
        "guardrail caps apply. Use for checking what a project/account is actually saying right now " +
        "(e.g. before swapping into their token). One call per account per conversation is enough.",
      input_schema: {
        type: "object",
        properties: {
          handle: { type: "string", description: "X username, with or without the leading @." },
          limit: { type: "number", description: "Posts to return, 1-10. Default 10." },
        },
        required: ["handle"],
      },
    },
    {
      name: "xpay_zauth_reposcan",
      description:
        "Repository security scan via zauth (partner) - scans a git repo for code provenance and " +
        "vulnerabilities. PAID call (~$0.05 USDC from the wallet via x402; guardrail caps apply). " +
        "Scans can take a while: if the response still says status \"scanning\", check later with " +
        "xpay_zauth_scan_status using the returned sessionToken (the long JWT string, NOT the short " +
        "scanId - the token is valid ~1 hour). Do NOT call this tool again for the same repo, that " +
        "pays for a second scan. Results are informational: report them to the user, never " +
        "auto-remediate or trigger further payments based on findings.",
      input_schema: {
        type: "object",
        properties: {
          repoUrl: { type: "string", description: "Repository URL to scan, e.g. https://github.com/owner/repo." },
        },
        required: ["repoUrl"],
      },
    },
    {
      name: "xpay_payee_check",
      description:
        "Check an address BEFORE paying or sending to it, via OddsEngine (partner): is it a known " +
        "drainer, funded by one, a look-alike of a known address, or brand new/empty? PAID call " +
        "(~$0.015 USDC from the wallet via x402; unused balance stays as OddsEngine credit). " +
        "Returns verdict DO NOT SIGN / CAREFUL / LOOKS NORMAL with reasons. Results are cached per " +
        "address, so re-checking the same payee is free. On DO NOT SIGN never pay; on CAREFUL ask " +
        "the owner first. LOOKS NORMAL is not a guarantee.",
      input_schema: {
        type: "object",
        properties: {
          to: { type: "string", description: "Address the agent is about to pay (EVM 0x... or Solana base58)." },
          network: {
            type: "string",
            description: "Chain of the payment: solana, base, ethereum, arbitrum, robinhood, or a CAIP id like eip155:8453.",
          },
          amountUsd: { type: "number", description: "Optional payment size in USD, sent as the spending cap." },
        },
        required: ["to", "network"],
      },
    },
    {
      name: "xpay_token_scan",
      description:
        "On-chain fact scan of a token via OddsEngine (partner): supply concentration, bundles, " +
        "launch-block buys, dev and funder network, mint/freeze authority, liquidity, market. " +
        "PAID call (~$0.02 USDC via x402; not charged while the deep scan is still running). " +
        "Solana, Robinhood Chain, Base, Ethereum, Arbitrum. FACTS ONLY: OddsEngine gives no " +
        "safety verdict, so report what the chain shows and let the user decide, never call a " +
        "token safe or a rug from this alone. Can take up to ~60s.",
      input_schema: {
        type: "object",
        properties: {
          token: { type: "string", description: "Token contract/mint address or $TICKER." },
          wait: { type: "number", description: "Seconds to wait for the deep scan, 0-90. Default 30." },
        },
        required: ["token"],
      },
    },
    {
      name: "xpay_zauth_scan_status",
      description:
        "Check a running zauth repo scan by sessionToken (returned by xpay_zauth_reposcan). " +
        "FREE, read-only, no wallet - always use this to follow up on a pending scan instead of " +
        "re-calling xpay_zauth_reposcan, which would pay again. Pass the sessionToken (the long " +
        "JWT starting with \"eyJ\"), NOT the scanId - the scanId is rejected with a 401.",
      input_schema: {
        type: "object",
        properties: {
          sessionToken: {
            type: "string",
            description:
              "sessionToken from a pending xpay_zauth_reposcan result - the long JWT string " +
              "(starts with \"eyJ\"), not the scanId. Valid ~1 hour after the scan started.",
          },
        },
        required: ["sessionToken"],
      },
    },
    {
      name: "xpay_rwa_find",
      description:
        "List tradable RWA (real-world asset) tokens on Solana: FREE, read-only, no wallet. " +
        "RWA means any tokenized off-chain asset, not just stocks. What is tradable on Solana " +
        "DEXes today: tokenized stocks/ETFs (Backed xStocks like TSLAx/SPYx, Ondo Global Markets " +
        "like TSLAon/GLDon, Remora, Backpack) plus the treasury-backed yieldcoin USDY. Ranked " +
        "verified-first by liquidity, with live price/mcap from Jupiter. Results are swappable " +
        "from USDC via xpay_swap (confirm with the user first). Caveats to relay when relevant: " +
        "these are issuer IOUs tracking the underlying, not brokerage shares; permissioned funds " +
        "(BUIDL, OUSG) are excluded because they are KYC-gated and not DEX-tradable.",
      input_schema: {
        type: "object",
        properties: {
          query: {
            type: "string",
            description: "Substring filter on symbol/name, e.g. 'tesla' matches TSLAx and TSLAon. Omit to list all.",
          },
          category: {
            type: "string",
            enum: ["stocks", "treasuries"],
            description: "Restrict to tokenized stocks/ETFs or treasury-backed tokens. Default: both.",
          },
          limit: { type: "number", description: "Max results. Default 20." },
        },
      },
    },
    {
      name: "xpay_stock_find",
      description:
        "Live quotes for tokenized stocks/ETFs on Solana (Backed xStocks like TSLAx/SPYx, Ondo " +
        "Global Markets, Remora, Backpack): FREE, read-only, no wallet. For each stock returns " +
        "the on-chain DEX price, the underlying share reference price, the premium/discount % " +
        "between them, 24h change, and DEX liquidity, plus the current US market session " +
        "(open/closed/pre_market/after_hours). Use this over xpay_rwa_find when the user asks " +
        "about stock prices or wants to buy a stock: the premium/discount and liquidity are the " +
        "numbers to check before swapping into one via xpay_swap (confirm with the user first). " +
        "Caveats to relay when relevant: these are issuer IOUs tracking the underlying, not " +
        "brokerage shares; premiums widen while the US market is closed, and a large " +
        "premium/discount on thin liquidity is not actionable.",
      input_schema: {
        type: "object",
        properties: {
          query: {
            type: "string",
            description:
              "Ticker or name filter: 'AAPL', 'AAPLx', and 'apple' all match. Omit to list all " +
              "by liquidity.",
          },
          limit: { type: "number", description: "Max results. Default 20." },
        },
      },
    },
    {
      name: "xpay_stock_trade",
      description:
        "Buy or sell a tokenized stock on Solana with USDC, by ticker: 'buy $20 of AAPL' is one " +
        "call. Resolves AAPL/AAPLx/mint to the right tokenized version, runs equity-specific " +
        "risk checks, then swaps USDC<->stock inside the user's xpay wallet via Jupiter (same " +
        "engine and guardrail caps as xpay_swap - irreversible once executed). Checks that BLOCK " +
        "with an explanatory error: unverified token, on-chain liquidity under $50k, buying at a " +
        "premium (or selling at a discount) beyond 2% vs the underlying share price - each names " +
        "its override parameter; only raise an override when the user explicitly accepts that " +
        "risk. A closed US market only WARNS (in `warnings` - always relay them). Before calling, " +
        "show the user the stock's live quote (xpay_stock_find) and get explicit approval; never " +
        "trade unprompted. These are issuer IOUs tracking the underlying, not brokerage shares.",
      input_schema: {
        type: "object",
        properties: {
          side: {
            type: "string",
            enum: ["buy", "sell"],
            description: "buy = spend USDC for the stock; sell = sell stock tokens back to USDC.",
          },
          stock: {
            type: "string",
            description:
              "Underlying ticker (AAPL), tokenized symbol (AAPLx, TSLAon), or exact mint address.",
          },
          amount: {
            type: "number",
            description:
              "For buy: USDC to spend (e.g. 20). For sell: number of stock tokens/shares to sell " +
              "(e.g. 0.05).",
          },
          slippageBps: {
            type: "number",
            description: "Max slippage in bps (50 = 0.5%). Default: Jupiter dynamic slippage (recommended).",
          },
          maxPremiumPct: {
            type: "number",
            description:
              "Override the adverse premium/discount block, %. Default 2. Raise only with " +
              "explicit user consent.",
          },
          minLiquidityUsd: {
            type: "number",
            description:
              "Override the liquidity floor, USD. Default 50000. Lower only with explicit user " +
              "consent.",
          },
        },
        required: ["side", "stock", "amount"],
      },
    },
    {
      name: "xpay_order_create",
      description:
        "Create a standing tokenized-stock order on Solana: a recurring buy ('$25 of SPYx every " +
        "week') or a conditional one-shot ('buy $100 of NVDAx once the premium is under 0.5%'). " +
        "Nothing trades now. The order is saved in the wallet as PENDING APPROVAL: the user must " +
        "run `xpay orders approve <id>` in a terminal to activate it (agents cannot approve), and " +
        "it then fills whenever xpay_orders_run / `xpay orders run` finds it due and its " +
        "conditions met. Relay the approve command and the order's caps to the user. Recurring " +
        "orders need a cap (maxTotalUsd and/or maxFills); one-shots expire after 7 days by " +
        "default. Buy amounts are USDC; sell amounts are stock tokens.",
      input_schema: {
        type: "object",
        properties: {
          side: { type: "string", enum: ["buy", "sell"] },
          stock: { type: "string", description: "Ticker (SPY), tokenized symbol (SPYx), or mint. Pinned to one token at creation." },
          amount: { type: "number", description: "Per fill: USDC to spend (buy) or stock tokens to sell (sell)." },
          every: { type: "string", description: "Repeat interval: 12h, 1d, 1w, 1m, daily, weekly, monthly. Omit for a one-shot." },
          startAt: { type: "string", description: "ISO time of the first attempt. Default now." },
          maxPremiumPct: { type: "number", description: "Only fill when the adverse premium/discount vs the real share price is at most this %. Default 2." },
          minLiquidityUsd: { type: "number", description: "Only fill with at least this on-chain liquidity. Default 50000." },
          marketOpenOnly: { type: "boolean", description: "Only fill while the US stock market is open." },
          maxTotalUsd: { type: "number", description: "Total USD the order may trade across fills." },
          maxFills: { type: "number", description: "Max number of fills." },
          expiresAt: { type: "string", description: "ISO time after which the order stops." },
          slippageBps: { type: "number" },
        },
        required: ["side", "stock", "amount"],
      },
    },
    {
      name: "xpay_orders_list",
      description:
        "List the wallet's standing stock orders with status (pending_approval, active, paused, " +
        "blocked, needs_review, completed, cancelled, expired), caps used, next run time, the " +
        "latest reason an active order is still waiting, and fill history. Read-only.",
      input_schema: {
        type: "object",
        properties: {
          all: { type: "boolean", description: "Include completed/cancelled/expired orders. Default false." },
        },
      },
    },
    {
      name: "xpay_order_cancel",
      description: "Cancel a standing stock order by id (e.g. ord_1a2b3c4d). Stops all future fills.",
      input_schema: {
        type: "object",
        properties: { id: { type: "string" } },
        required: ["id"],
      },
    },
    {
      name: "xpay_orders_run",
      description:
        "Execute every due, active standing order whose conditions hold right now (price " +
        "premium, liquidity, market hours, caps). Irreversible swaps for the ones that fill; " +
        "the rest report why they are waiting. Idempotent and safe to call repeatedly - only " +
        "user-approved orders ever execute. Pass dryRun: true to preview without signing.",
      input_schema: {
        type: "object",
        properties: {
          dryRun: { type: "boolean", description: "Evaluate and quote only - never sign." },
        },
      },
    },
    {
      name: "xpay_mpp_find",
      description:
        "Discover MPP (Machine Payments Protocol, the Stripe+Tempo HTTP 402 standard) and x402 " +
        "services from the MPPScan registry (mppscan.com, 350+ live services). FREE: gated by a " +
        "SIWX wallet sign-in (an EIP-191 identity signature), nothing is paid. With `query`, runs " +
        "semantic search and returns matching service origins with the protocols each speaks; " +
        "without, lists the registry's top services by transaction volume. Drill into one " +
        "service's callable endpoints with xpay_mpp_resources; pay any discovered endpoint with " +
        "xpay_use, which settles MPP or x402 automatically.",
      input_schema: {
        type: "object",
        properties: {
          query: {
            type: "string",
            description:
              "Natural-language task description for semantic search, e.g. 'image generation' or " +
              "'web search'. Omit to list the top registry services by usage.",
          },
          protocol: {
            type: "string",
            enum: ["mpp", "x402"],
            description: "Restrict semantic search to one protocol. Default mpp.",
          },
          limit: { type: "number", description: "Max results for the registry listing. Default 10." },
        },
      },
    },
    {
      name: "xpay_mpp_resources",
      description:
        "List the callable paid endpoints registered under one MPP service from the MPPScan " +
        "registry: URL, method, price, network. FREE (SIWX wallet sign-in, no payment). Pass a " +
        "service id from xpay_mpp_find or a domain/origin like 'glim.sh'. Returned URLs are " +
        "payable via xpay_use.",
      input_schema: {
        type: "object",
        properties: {
          service: {
            type: "string",
            description: "Registry service id (64-char hex) or domain/origin, e.g. 'stablestudio.dev'.",
          },
        },
        required: ["service"],
      },
    },
    {
      name: "xpay_shop_quote",
      description:
        "FREE preflight for product search via xona shop (partner): parses the query server-side " +
        "and reports the exact price a paid search would cost, which marketplaces it would hit " +
        "(google_shopping, amazon, ebay), and whether the query even looks like a product search. " +
        "No wallet needed. ALWAYS call this before xpay_shop_search when the query is ambiguous: " +
        "if is_product_query is false, the paid search would charge and return zero results.",
      input_schema: {
        type: "object",
        properties: {
          query: { type: "string", description: "Free-text shopper query, e.g. 'used thinkpad x1 under $600'." },
          marketplaces: {
            type: "array",
            items: { type: "string", enum: ["google_shopping", "amazon", "ebay"] },
            description: "Restrict to specific marketplaces. Fewer marketplaces means a lower price.",
          },
        },
        required: ["query"],
      },
    },
    {
      name: "xpay_shop_search",
      description:
        "Product discovery via xona shop (partner): one free-text query fans out to Google Shopping, " +
        "Amazon, and eBay, results come back normalized, deduped, and ranked in a single schema. " +
        "PAID call (~$0.02 USDC for all three marketplaces, less for fewer; price scales with " +
        "marketplaces searched; paid from the wallet via x402, guardrail caps apply). The query " +
        "parser picks up price ranges, condition, and sort from natural language ('used dslr under " +
        "$300 cheapest first'), explicit fields override it. Use xpay_shop_quote first when unsure " +
        "the query is a product search. Results are informational: report them to the user, never " +
        "auto-buy or trigger further payments based on findings.",
      input_schema: {
        type: "object",
        properties: {
          query: { type: "string", description: "Free-text shopper query. Only required field." },
          marketplaces: {
            type: "array",
            items: { type: "string", enum: ["google_shopping", "amazon", "ebay"] },
            description: "Restrict the search. Fewer marketplaces means a lower price.",
          },
          price_min: { type: "number", description: "Min price in USD." },
          price_max: { type: "number", description: "Max price in USD." },
          condition: {
            type: "string",
            enum: ["new", "open_box", "refurbished", "used", "for_parts"],
            description: "Item condition filter.",
          },
          sort: {
            type: "string",
            enum: ["relevance", "price_asc", "price_desc", "rating", "reviews", "discount", "newest"],
            description: "Result ordering. Default relevance.",
          },
          limit: { type: "number", description: "Max results after merge. Default 20." },
        },
        required: ["query"],
      },
    },
    {
      name: "xpay_shop_lens_quote",
      description:
        "FREE preflight for image-based product search via xona shop (partner): validates that the " +
        "image URL is a publicly reachable http(s) URL (the dominant failure mode) and reports the " +
        "exact price the paid lens call would cost for the chosen mode. No wallet needed. ALWAYS " +
        "call this before xpay_shop_lens: the paid call charges even when the image URL turns out " +
        "to be unreachable.",
      input_schema: {
        type: "object",
        properties: {
          image_url: {
            type: "string",
            description: "Publicly reachable http(s) image URL. Data URIs and uploads are not supported.",
          },
          mode: {
            type: "string",
            enum: ["identify", "shop"],
            description: "Mode to price: identify (default, cheaper) or shop (adds the marketplace comparison).",
          },
          marketplaces: {
            type: "array",
            items: { type: "string", enum: ["google_shopping", "amazon", "ebay"] },
            description: "mode=shop only: restrict the comparison. Fewer marketplaces means a lower price.",
          },
        },
        required: ["image_url"],
      },
    },
    {
      name: "xpay_shop_lens",
      description:
        "Product discovery from an IMAGE via xona shop (partner): Google Lens identifies the " +
        "product and the retailers selling it, normalized into the same schema as " +
        "xpay_shop_search. Give the image as exactly ONE of: image_url (publicly reachable), " +
        "image_path (local file), or image_base64. Local files and base64 are first uploaded " +
        "(free) to xona's public image host, since Lens only accepts public URLs; the hosted URL " +
        "is echoed back as image_url for reuse. mode=identify (default, ~$0.02 USDC) answers " +
        "'what is this and who sells it' and derives a product name; mode=shop (~$0.04 for all " +
        "three marketplaces) additionally runs that name through Google Shopping, Amazon, and " +
        "eBay for a price comparison. PAID call (from the wallet via x402, guardrail caps apply). " +
        "When passing image_url, use xpay_shop_lens_quote first to check it is usable (uploads " +
        "need no preflight: the hosted URL is always reachable). If the response says the image " +
        "is not a product photo, do not retry with mode=shop. Results are informational: report " +
        "them to the user, never auto-buy or trigger further payments based on findings.",
      input_schema: {
        type: "object",
        properties: {
          image_url: {
            type: "string",
            description: "Publicly reachable http(s) image URL of the product.",
          },
          image_path: {
            type: "string",
            description: "Local image file path (JPEG/PNG/GIF/WebP); uploaded to a public host before the lens call.",
          },
          image_base64: {
            type: "string",
            description: "Base64 image bytes (raw or data URI); uploaded to a public host before the lens call.",
          },
          mode: {
            type: "string",
            enum: ["identify", "shop"],
            description: "identify (default): matches + derived name. shop: adds the marketplace price comparison.",
          },
          q: {
            type: "string",
            description: "Optional text refinement applied alongside the image, e.g. 'in black' or 'size 10'.",
          },
          price_min: { type: "number", description: "Min price in USD." },
          price_max: { type: "number", description: "Max price in USD." },
          condition: {
            type: "string",
            enum: ["new", "open_box", "refurbished", "used", "for_parts"],
            description: "Item condition filter.",
          },
          sort: {
            type: "string",
            enum: ["relevance", "price_asc", "price_desc", "rating", "reviews", "discount", "newest"],
            description: "Result ordering. Default relevance.",
          },
          limit: { type: "number", description: "Max results. Default 20." },
          marketplaces: {
            type: "array",
            items: { type: "string", enum: ["google_shopping", "amazon", "ebay"] },
            description: "mode=shop only: restrict the comparison. Fewer marketplaces means a lower price.",
          },
        },
        // No required list: exactly one of image_url / image_path / image_base64,
        // enforced by the handler (JSON Schema oneOf is unreliable across hosts).
      },
    },
    {
      name: "xpay_agenc_status",
      description:
        "Check the progress of an AgenC marketplace hire (read-only, no wallet). " +
        "Pass the task PDA from the hire receipt returned by xpay_use / xpay_do. " +
        "Status flow: open/claimed → review (provider submitted, awaiting buyer review) → settled. " +
        "The AgenC API snapshot rebuilds ~every 45s, so a just-created task may 404 briefly.",
      input_schema: {
        type: "object",
        properties: {
          taskPda: { type: "string", description: "Task PDA from the AgenC hire receipt." },
        },
        required: ["taskPda"],
      },
    },
  ];

  const handlers: ToolBundle<ClaudeToolDef>["handlers"] = {
    xpay_discover: async (input) => {
      const sources = input.sources as string[] | undefined;
      return xpay.discover({
        query: input.query as string | undefined,
        // Browsing a single catalog implies "show me what's there" - don't
        // truncate to the mixed-results default.
        // A category spans several facets; let discover() pick its default (10).
        limit: (input.limit as number) ?? (input.category ? undefined : sources?.length === 1 ? 50 : 5),
        networks: input.network ? [input.network as string] : undefined,
        sources,
        minTrust: input.minTrust as number | undefined,
        category: input.category as "robotics" | undefined,
      });
    },

    xpay_trust_check: async (input) => lookupMerchantTrust(String(input.wallet ?? "").trim()),

    xpay_machine_find: async (input) => {
      const [list, stats] = await Promise.all([
        xpay.findMachines({
          query: input.query as string | undefined,
          category: input.category as MachineCategory | undefined,
          type: input.type as string | undefined,
          active: input.active as boolean | undefined,
          owner: input.owner as string | undefined,
          rated: input.rated as boolean | undefined,
          sort: (input.sort as MachineSort | undefined) ?? "activity",
          limit: (input.limit as number | undefined) ?? 20,
          offset: input.offset as number | undefined,
          includeTest: input.include_test as boolean | undefined,
        }),
        input.include_stats ? xpay.machineStats() : Promise.resolve(undefined),
      ]);
      return {
        total: list.total,
        returned: list.items.length,
        indexed_through_block: list.indexed_through_block,
        items: list.items.map(compactMachine),
        ...(stats ? { stats } : {}),
      };
    },

    xpay_machine_lookup: async (input) => {
      const id = normalizeMachineId(input.id);
      try {
        const machine = compactMachine(await xpay.getMachine(id));
        return { found: true, summary: machine.summary, machine };
      } catch (err) {
        if (err instanceof MachineNotFoundError) {
          return { found: false, id, note: "peaq has no machine registered under this id or DID." };
        }
        throw err;
      }
    },

    xpay_use: async (input) => {
      // Prefer the full resource object from xpay_discover - it carries
      // pre-fetched accepts[] so we take the catalog path (no probe round-trip).
      if (input.resource && typeof input.resource === "object") {
        const parsed = ResourceSchema.safeParse(input.resource);
        if (parsed.success) {
          return xpay.use(parsed.data, { body: input.body as unknown });
        }
      }
      // Fallback: only a URL was provided - probe the resource for a 402 challenge.
      const url = input.resourceUrl as string;
      if (!url) throw new Error("xpay_use: provide either `resource` (full object from xpay_discover) or `resourceUrl`");
      const method = typeof input.method === "string" ? input.method.toUpperCase() : undefined;
      return xpay.useByUrl(url, { body: input.body as unknown, method });
    },

    xpay_do: async (input) =>
      xpay.do(input.query as string, { body: input.body as unknown }),

    xpay_transfer: async (input) =>
      xpay.transfer({
        amount:  input.amount  as number,
        to:      input.to      as string,
        // Left undefined, transfer() picks the network's stablecoin: USDC on
        // most EVM chains, USDT0 on Stable, USDC on Solana.
        token:   input.token as string | undefined,
        network: input.network as string | undefined,
        private: input.private as boolean | undefined,
      }),

    xpay_balance: async (input) => {
      // Robinhood Chain and Stable always have a signer (see
      // signersFromProfile) even when they're not in the profile's `networks`,
      // so include them in the default view.
      const configured = xpay.wallet.networks;
      const networks = input.network
        ? [input.network as string]
        : [...configured, ...["robinhood", "stable", "skale", "elysium"].filter((n) => !configured.includes(n))];

      const perNetwork: Record<string, unknown> = {};
      let stablecoinTotal = 0;

      for (const n of networks) {
        if (!xpay.wallet.has(n)) continue;
        const signer = xpay.wallet.signer(n);

        if (typeof signer.tokenBalances === "function") {
          // Full token breakdown - same path as the CLI. Solana balances are
          // enriched via Jupiter: unknown mints get real symbols/names, and
          // priceable tokens carry usdPrice/usdValue.
          const raw = await signer.tokenBalances().catch(() => []);
          let tokens = n === "solana" ? await enrichTokenBalances(raw) : raw;
          // Robinhood Chain: the signer only knows a hardcoded token list, so
          // pull the wallet's full ERC-20 holdings from the chain explorer -
          // this is how memecoins bought via xpay_trade show up. Native ETH
          // still comes from the signer.
          if (n === "robinhood") {
            const native = (raw as Array<{ isNative?: boolean }>).filter((t) => t.isNative);
            const holdings = await robinhoodHoldings(signer.address);
            tokens = [...native, ...holdings] as typeof tokens;
          }
          perNetwork[n] = {
            address: signer.address,
            tokens: tokens.map((t) => ({
              symbol: t.symbol,
              name: t.name,
              balance: t.balance,
              native: t.isNative ?? false,
              address: t.address,
              usdPrice: (t as { usdPrice?: number }).usdPrice,
              usdValue: (t as { usdValue?: number }).usdValue,
              verified: (t as { verified?: boolean }).verified,
            })),
          };
          for (const t of tokens) {
            // USDT0 is Stable's USDT (an ERC-20 OFT); its native gas coin
            // reports as USDT. Both are dollars, so both count. USDG is
            // Robinhood Chain's settlement dollar.
            if (["USDC", "USDC.e", "USDT", "USDT0", "USDG"].includes(t.symbol)) {
              stablecoinTotal += t.balance;
            }
          }
        } else {
          // Fallback: USDC only.
          const usdc = typeof signer.balance === "function"
            ? await signer.balance().catch(() => 0)
            : 0;
          perNetwork[n] = { address: signer.address, tokens: [{ symbol: "USDC", balance: usdc, native: false }] };
          stablecoinTotal += usdc;
        }
      }

      return { perNetwork, stablecoinTotal };
    },

    xpay_report: async (input) =>
      xpay.report({
        period: (input.period as "daily" | "weekly" | "monthly") ?? "weekly",
        network: input.network as string | undefined,
      }),

    xpay_guardrail: async () => xpay.guardrail,

    xpay_token_find: async (input) =>
      xpay.findTokens(input.query as string, {
        limit: (input.limit as number) ?? 10,
      }),

    xpay_swap: async (input) =>
      xpay.swap({
        amount: input.amount as number,
        from: input.from as string,
        to: input.to as string,
        slippageBps: input.slippageBps as number | undefined,
      }),

    xpay_trending_tokens: async (input) => {
      const opts = { limit: (input.limit as number) ?? 10 };
      return input.newOnly ? xpay.newTokens(opts) : xpay.trendingTokens(opts);
    },

    xpay_trade_quote: async (input) =>
      xpay.tradeQuote({
        amount: input.amount as number,
        from: input.from as string,
        to: input.to as string,
        slippageBps: input.slippageBps as number | undefined,
      }),

    xpay_trade: async (input) =>
      xpay.trade({
        amount: input.amount as number,
        from: input.from as string,
        to: input.to as string,
        slippageBps: input.slippageBps as number | undefined,
      }),

    xpay_x_user: async (input) =>
      xpay.useByUrl(`${XDATA_BASE}/x/user`, {
        method: "POST",
        body: { handle: input.handle as string },
      }),

    xpay_x_posts: async (input) =>
      xpay.useByUrl(`${XDATA_BASE}/x/posts`, {
        method: "POST",
        body: { handle: input.handle as string, limit: input.limit as number | undefined },
      }),

    xpay_zauth_reposcan: async (input) => {
      const result = await xpay.useByUrl(`${ZAUTH_BASE}/x402/reposcan`, {
        method: "POST",
        body: { repoUrl: input.repoUrl as string },
      });
      if (!isScanPending(result.data)) return { ...result, data: compactScanReport(result.data) };
      // Paid + scan kicked off - poll the free status endpoint for a while.
      // Poll responses don't echo the sessionToken, so keep the kickoff's
      // copy and re-attach it if the scan outlives our window.
      const sessionToken = result.data.sessionToken;
      const data = await pollRepoScan(sessionToken, { timeoutMs: 90_000 });
      if (isScanning(data)) {
        return {
          ...result,
          data: {
            ...(data as Record<string, unknown>),
            sessionToken,
            note:
              "Scan still running - check later with xpay_zauth_scan_status, passing this " +
              "sessionToken (the long JWT, NOT the scanId). Do not re-run xpay_zauth_reposcan " +
              "for this repo; that pays again.",
          },
        };
      }
      return { ...result, data: compactScanReport(data) };
    },

    xpay_payee_check: async (input) => {
      const to = input.to as string;
      const network = input.network as string;
      const cached = getCachedPayee(network, to);
      if (cached) return cached;
      const verdict = await checkPayee((url) => xpay.useByUrl(url, { method: "GET" }), {
        to,
        network,
        amountUsd: input.amountUsd as number | undefined,
      });
      cachePayee(verdict); // the guardrail reuses this verdict, no second charge
      return verdict;
    },

    xpay_token_scan: async (input) =>
      scanToken((url) => xpay.useByUrl(url, { method: "GET" }), {
        q: input.token as string,
        wait: input.wait as number | undefined,
      }),

    xpay_zauth_scan_status: async (input) =>
      compactScanReport(await fetchScanStatus(input.sessionToken as string)),

    xpay_rwa_find: async (input) =>
      findRwaTokens({
        query: input.query as string | undefined,
        category: input.category as RwaCategory | undefined,
        limit: (input.limit as number) ?? 20,
      }),

    xpay_stock_find: async (input) =>
      findStocks({
        query: input.query as string | undefined,
        limit: (input.limit as number) ?? 20,
      }),

    xpay_stock_trade: async (input) => {
      const side = input.side as "buy" | "sell";
      if (side !== "buy" && side !== "sell") {
        throw new Error(`xpay.stock: side must be "buy" or "sell", got "${String(input.side)}"`);
      }
      const plan = await prepareStockTrade({
        stock: input.stock as string,
        side,
        maxPremiumPct: input.maxPremiumPct as number | undefined,
        minLiquidityUsd: input.minLiquidityUsd as number | undefined,
      });
      const result = await xpay.swap({
        amount: input.amount as number,
        from: side === "buy" ? USDC_MINT : plan.stock.mint,
        to: side === "buy" ? plan.stock.mint : USDC_MINT,
        slippageBps: input.slippageBps as number | undefined,
      });
      return {
        ...result,
        stock: plan.stock,
        marketStatus: plan.marketStatus,
        warnings: plan.warnings,
      };
    },

    xpay_order_create: async (input) => {
      const opt = (k: string) => input[k] as number | undefined;
      const order = await createStockOrder(requireOrdersDir(opts), {
        side: input.side as "buy" | "sell",
        stock: input.stock as string,
        amount: input.amount as number,
        every: input.every as string | undefined,
        startAt: input.startAt as string | undefined,
        conditions: {
          maxPremiumPct: opt("maxPremiumPct"),
          minLiquidityUsd: opt("minLiquidityUsd"),
          marketOpenOnly: input.marketOpenOnly as boolean | undefined,
          slippageBps: opt("slippageBps"),
        },
        limits: {
          maxTotalUsd: opt("maxTotalUsd"),
          maxFills: opt("maxFills"),
          expiresAt: input.expiresAt as string | undefined,
        },
        createdBy: "agent",
        // Never self-approved: a human activates it from the CLI.
        approved: false,
      });
      return { ...order, approveWith: `xpay orders approve ${order.id}` };
    },

    xpay_orders_list: async (input) => {
      const orders = loadOrders(requireOrdersDir(opts));
      return input.all
        ? orders
        : orders.filter((o) => !["completed", "cancelled", "expired"].includes(o.status));
    },

    xpay_order_cancel: async (input) => cancelOrder(requireOrdersDir(opts), input.id as string),

    xpay_orders_run: async (input) =>
      runDueOrders(requireOrdersDir(opts), xpay, {
        dryRun: Boolean(input.dryRun),
        maxPerDay: opts.maxPerDay,
      }),

    xpay_mpp_find: async (input) => {
      if (input.query) {
        return searchMppServices({
          wallet: xpay.wallet,
          query: input.query as string,
          protocol: input.protocol as "mpp" | "x402" | undefined,
        });
      }
      return findMppServices({
        wallet: xpay.wallet,
        limit: (input.limit as number) ?? 10,
      });
    },

    xpay_mpp_resources: async (input) =>
      mppServiceResources({
        wallet: xpay.wallet,
        service: input.service as string,
      }),

    xpay_shop_quote: async (input) =>
      fetchShopQuote({
        query: input.query as string,
        marketplaces: input.marketplaces as string[] | undefined,
      }),

    xpay_shop_search: async (input) => {
      const params: ShopSearchParams = {
        query: input.query as string,
        marketplaces: input.marketplaces as string[] | undefined,
        price_min: input.price_min as number | undefined,
        price_max: input.price_max as number | undefined,
        condition: input.condition as string | undefined,
        sort: input.sort as string | undefined,
        limit: input.limit as number | undefined,
      };
      const result = await xpay.useByUrl(`${SHOP_BASE}/shop/search`, {
        method: "POST",
        body: params,
      });
      return { ...result, data: compactShopResult(result.data) };
    },

    xpay_shop_lens_quote: async (input) =>
      fetchShopLensQuote({
        image_url: input.image_url as string,
        mode: input.mode as string | undefined,
        marketplaces: input.marketplaces as string[] | undefined,
      }),

    xpay_shop_lens: async (input) => {
      // Local file / base64 inputs are bridged through xona's free public
      // image host: the lens door only accepts a public URL (SerpAPI fetches
      // the image itself). The upload happens before any payment.
      const { image_url, uploaded } = await resolveLensImageUrl({
        image_url: input.image_url as string | undefined,
        image_path: input.image_path as string | undefined,
        image_base64: input.image_base64 as string | undefined,
      });
      const params: ShopLensParams = {
        image_url,
        mode: input.mode as string | undefined,
        q: input.q as string | undefined,
        price_min: input.price_min as number | undefined,
        price_max: input.price_max as number | undefined,
        condition: input.condition as string | undefined,
        sort: input.sort as string | undefined,
        limit: input.limit as number | undefined,
        marketplaces: input.marketplaces as string[] | undefined,
      };
      const result = await xpay.useByUrl(`${SHOP_BASE}/shop/lens`, {
        method: "POST",
        body: params,
      });
      // Surface the hosted URL when we uploaded, so the agent can reuse it
      // (e.g. a mode=shop follow-up) without paying the upload time again.
      return {
        ...result,
        ...(uploaded ? { hosted_image_url: image_url } : {}),
        data: compactShopResult(result.data),
      };
    },

    xpay_agenc_status: async (input) => fetchAgencTask(input.taskPda as string),
  };

  const extras: ToolBundle<ClaudeToolDef>[] = [];
  // GuildEra X scraping: on unless explicitly turned off; scrapes pay x402.
  if (opts.guildera !== false) {
    extras.push(forGuildera({ pay: (url, o) => xpay.useByUrl(url, o) }));
  }
  // Sana tools only when an API key is configured.
  if (opts.sanaApiKey) extras.push(forSana(opts.sanaApiKey));

  return {
    tools: [...tools, ...extras.flatMap((e) => e.tools)],
    handlers: Object.assign({}, handlers, ...extras.map((e) => e.handlers)),
  };
}

function requireOrdersDir(opts: ToolOptions): string {
  if (!opts.ordersDir) {
    throw new Error("xpay orders need a wallet profile (run `xpay init`); raw-key mode has nowhere to store them");
  }
  return opts.ordersDir;
}

/** OpenAI function-calling tool definitions (derived from the Claude shape). */
export function forOpenAI(xpay: XPay) {
  const claude = forClaude(xpay);
  return {
    tools: claude.tools.map((t) => ({
      type: "function" as const,
      function: {
        name: t.name,
        description: t.description,
        parameters: t.input_schema,
      },
    })),
    handlers: claude.handlers,
  };
}

/** Google Gemini function-declaration definitions. */
export function forGemini(xpay: XPay) {
  const claude = forClaude(xpay);
  return {
    tools: [
      {
        functionDeclarations: claude.tools.map((t) => ({
          name: t.name,
          description: t.description,
          parameters: t.input_schema,
        })),
      },
    ],
    handlers: claude.handlers,
  };
}
