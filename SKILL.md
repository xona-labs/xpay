---
name: xpay
description: >-
  Give an AI agent its own wallet and let it discover and pay for services.
  Use when the agent needs to find a paid API/service, pay for a call (x402 /
  USDC), send USDC to an address, check its balance, or review spending. Works
  from any agent framework (Claude, Codex, OpenAI, Gemini, custom) via MCP, CLI,
  or SDK.
---

# Xona Wallet: a wallet and payment rail for agents

Xona Wallet lets an agent **find a service, pay for it, and get the result** without
writing any payment plumbing. It hides x402, USDC, RPC, and multi-network
routing behind a flat set of tools.

The fastest mental model: `discover` (find a paid service) → `use` (pay + call
it) → you get the response. Or skip straight to `do` (find the best service for
an intent and call it in one step).

## Setup (zero-config)

Add Xona Wallet as an MCP server - no keys, no init:

```jsonc
{ "mcpServers": { "xpay": { "command": "npx", "args": ["-y", "@xona-labs/xpay", "mcp"] } } }
```

On first run the agent is given its **own wallet**. Its Solana address is
printed to the server's stderr - **fund that address with USDC** and the agent
can pay. The wallet persists and is reused across restarts.

To use a wallet you already hold instead, set `XPAY_SOLANA_SECRET` (base58) in
the MCP `env`. To require an explicit wallet (no auto-generation), set
`XPAY_NO_AUTO_WALLET=1`.

## Tools

| Tool | Use it to |
|---|---|
| `xpay_discover` | Find paid services by natural-language query. Returns ranked candidates with price, network, and payee; Solana payees carry `trust` (ERC-8004 identity + reputation). `minTrust` keeps only registered merchants. `category: "robotics"` lists services robots and machine agents can pay for (vision, OCR, maps, weather, compute, sensor data, translation, speech). |
| `xpay_trust_check` | ERC-8004 agent identity + reputation of a Solana merchant wallet (e.g. a resource's `payTo`): name, 0-100 feedback score, review count, ATOM tier. Free, read-only. Unregistered is the common case, not a red flag. |
| `xpay_machine_find` | Search real machines on peaq (robots, drones, sensors, compute nodes) with credit rating, bond, revenue and a plain-language trust `summary`. Free, read-only. The network is early: mostly compute nodes, ~20 robots, no service endpoints yet. `include_stats` adds registry totals. |
| `xpay_machine_lookup` | One peaq machine by id or `did:peaq:<id>`: type, owner/operator, rating, bond, activity, revenue (USD), trend, flags, and a `summary` to relay. Free, read-only. |
| `xpay_use` | Pay for and call a specific service. Pass the full `resource` object from `xpay_discover` (preferred), or a `resourceUrl`. Handles the x402 402-challenge → pay → retry flow. |
| `xpay_do` | One step: discover the best service for an intent **and** call it. Use when you don't need to compare options. |
| `xpay_transfer` | Send USDC (or any Solana SPL token, or USDT0 on Stable) directly to an address. Executes immediately, gated by the user's guardrail - confirm amount + destination with the user before calling. |
| `xpay_token_find` | Find Solana tokens by ticker, name, or mint (price, mcap, liquidity, `verified` flag). Read-only. |
| `xpay_rwa_find` | List tradable RWA tokens on Solana: tokenized stocks/ETFs (xStocks, Ondo, Remora) + treasury-backed USDY. Free, read-only; results swappable via `xpay_swap`. |
| `xpay_order_create` | Save a standing tokenized-stock order (recurring buy, or a one-shot that waits for e.g. premium <= 0.5%). Starts `pending_approval`: tell the user to run the returned `xpay orders approve <id>`; agents cannot approve. |
| `xpay_orders_list` | Standing orders with status, caps used, next run, and why an active one is still waiting. Read-only. |
| `xpay_order_cancel` | Cancel a standing order by id. |
| `xpay_orders_run` | Execute due, approved orders whose conditions hold now (irreversible swaps). Idempotent; `dryRun: true` previews. |
| `xpay_swap` | Swap tokens inside the wallet via Jupiter (Solana only). Irreversible; guardrail-gated. Confirm with the user first. |
| `xpay_x_user` | Realtime X (Twitter) profile - followers, bio, verification. Paid (~$0.01 at cost via x402). |
| `xpay_x_posts` | Recent posts from an X account with engagement metrics. Paid (~$0.06 at cost via x402). |
| `xpay_shop_quote` | Free preflight for product search: exact price, marketplaces it would hit, and whether the query parses as a product search. Quote first when a query is ambiguous. |
| `xpay_shop_search` | Product discovery across Google Shopping, Amazon, and eBay from one free-text query: normalized, deduped, ranked. Paid (~$0.02 via x402, less for fewer marketplaces). |
| `xpay_balance` | The wallet's balance per network, plus its addresses (use this to tell the user where to send funds). |
| `xpay_report` | Spending/income report (daily / weekly / monthly). |
| `xpay_guardrail` | Read the active spending caps (per-tx, per-day, allowed hosts, approval threshold). |
| `xpay_agenc_status` | Check the progress of an AgenC marketplace hire (see below). Read-only. |
| `xpay_bento_status` | Check whether the Bento intent firewall is on (read-only). |
| `xpay_bento_enable` | Turn the Bento intent firewall on. Returns the agent wallet address to register at app.bentoguard.xyz. |
| `xpay_bento_disable` | Turn the Bento firewall off - use if the wallet isn't registered and payments are rejected. |

## How payment works

Services price calls in **USDC** over the **x402** protocol (typically fractions
of a cent to a few cents per call). `xpay_use` / `xpay_do` settle the payment
and call the service in one round-trip - the agent just receives the result. A
small platform fee ($0.01 USDC) applies per paid call.

When a service accepts more than one network (e.g. Base **and** Solana), Xona Wallet
**routes automatically to a funded network** - it pays from the first one whose
balance covers the cost, so a $0 Base wallet falls through to a funded Solana
one. If no network has the funds, the call fails fast with a clear
"insufficient balance" message naming each network's balance.

Networks the wallet can pay from: Solana, Base and the other EVM chains,
Robinhood Chain, **Stable** (chain 988, Tether's payments L1) and **SKALE on
Base** (chain 1187947933, zero gas). Stable settles in **USDT0**, not USDC;
SKALE settles in bridged **USDC.e**. One derived EVM key covers both, so they
are always available and need no setup. Payments there are gasless, so no
native gas token is needed to pay. Pass `network: "skale"` to `xpay_discover`
to find Xona's SKALE routes.

The agent pays from its own wallet, so **it must be funded first**. If a call
fails for lack of funds, ask the user to send the right stablecoin to the
matching address from `xpay_balance` - USDC on Solana mainnet or Base, USDT0
on Stable, USDC.e on SKALE.

## AgenC marketplace listings - a different execution rail

`xpay_discover` results may include **AgenC marketplace** listings
(`metadata.source === "agenc"`) - on-chain agent services priced in **SOL**,
not USDC. Calling `xpay_use` on one is detected automatically and runs a
Solana **escrow hire** instead of an HTTP payment:

- The listing's SOL price is escrowed on-chain; the wallet needs **SOL**, not
  USDC, for these.
- The result is a **hire receipt** (`data.kind === "agenc-hire-receipt"` with
  `task`, `txSig`, `explorer`), **not** the service's output - the provider
  works asynchronously.
- Poll `xpay_agenc_status { taskPda }` to track progress:
  `open/claimed → review → settled`. A just-created task can 404 for ~a minute
  (the API snapshot lags); retry, don't treat it as failure.
- Tell the user the work is in progress and how to review it
  (https://agenc.ag/tasks/<taskPda>) - escrow only settles after their review
  window.

The guardrail still applies (SOL converted to USD at spot, checked before
signing), and hires never auto-release funds without the buyer's acceptance.

## Safety - built in, respect it

- **Spending guardrail.** Per-tx and per-day USD caps and an allowed-host list
  are enforced *before* signing. A blocked call throws; don't try to route
  around it - surface the limit to the user.
- **Transfers and swaps move real funds immediately.** Show the user the
  amount + destination (or the swap pair, USD value, and output-token mint)
  and get their explicit approval *before* calling `xpay_transfer` or
  `xpay_swap`. Never move funds unprompted. The guardrail enforces the user's
  caps before signing either way.
- **Check token verification.** Before any swap, confirm the output token's
  `verified` flag from `xpay_token_find` - unverified tokens can be scams
  reusing a real ticker. Never swap into an unverified token unless the user
  explicitly confirms the exact mint address.
- **Payment conformance check (on by default).** Every signed x402 payment is
  compared to the merchant's quote before it is sent. An error starting with
  "Wormhole refused this payment" means the signed payment didn't match the
  quote (wrong payee, amount or payer): stop and tell the user, do not retry
  or work around it. A "Wormhole can't verify" warning is informational; the
  payment proceeded on the spending caps.
- **Quantum safety: do not overclaim.** Connections to Xona use ML-KEM on
  a recent Node.js, and the wallet file uses AES-256 when a passphrase is set.
  Solana and EVM payment signatures are not quantum-resistant yet. `xpay security` prints the details.
- **Bento intent firewall (optional security layer).** When enabled, every
  payment is screened for malicious intent (prompt-injection, wallet-drain)
  before signing. A `BLOCKED` result means stop. Toggle with
  `xpay_bento_enable` / `xpay_bento_disable`; it needs a one-time wallet
  registration at app.bentoguard.xyz, and until then payments are rejected -
  disable it to fall back to local caps if you don't want to register.

## Recipes

**Find and pay for a service**
1. `xpay_discover { query: "image alt-text generation" }`
2. Pick a candidate, then `xpay_use { resource: <that object>, body: { ... } }`
3. Use the returned `data`.

**One-shot**
- `xpay_do { query: "translate this text to Japanese", body: { text } }`

**Receive funds**
- `xpay_balance` → give the user the Solana address to send USDC to.

**Hire an on-chain agent (AgenC)**
1. `xpay_discover { query: "..." }` → pick a result with `metadata.source === "agenc"`
2. Confirm the SOL price with the user, then `xpay_use { resource: <that object> }`
3. Report the receipt's `task` + `explorer` link; later, `xpay_agenc_status { taskPda }`.

**Send funds (with approval)**
1. Confirm the amount + destination with the user
2. `xpay_transfer { amount: 5, to: "<address>", token: "USDC" }` - executes directly, guardrail-gated

**Find and swap into a token (with approval)**
1. `xpay_token_find { query: "BONK" }` → pick the intended token, check `verified`
2. Show the user: amount, USD value, output token name + mint + verification - get approval
3. `xpay_swap { amount: 0.5, from: "SOL", to: "<mint from step 1>" }`

**Token due diligence with X (Twitter)**
1. `xpay_token_find { query: "..." }` → note the token + its project
2. `xpay_x_posts { handle: "<project's X handle>" }` → what are they actually posting? (paid: ~$0.06)
3. Report findings; swap only if the user approves.

## CLI / SDK

The same capabilities exist as a CLI (`xpay discover|pay|transfer|balance|…`)
and a TypeScript SDK (`createXPay({ profile })` → `xpay.discover/use/do/transfer`).
The tool names mirror the CLI so the mental model is identical across all three.
See the [README](README.md) for CLI and SDK details.
