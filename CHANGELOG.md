# Changelog

All notable changes to `@xona-labs/xpay` are documented here.
Format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/);
versioning follows [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.2.54] - 2026-12-23

### Added
- **`xpay security` checks connections to Xona, live.** It opens a normal
  connection to Xona's API and RPC servers and reports whether they agreed on
  ML-KEM, the NIST post-quantum standard for encrypting connections. `--offline`
  skips it. `checkConnections()` is exported from the SDK, and `quantumReport()`
  takes its result as an optional third argument.

### Fixed
- The quantum readiness text said EVM networks had no date. Base is targeting
  Q1 2027 for post-quantum accounts.
- The README now says that a wallet the MCP server creates by itself is not
  encrypted unless `XPAY_PASSPHRASE` is set.

## [0.2.53] - 2026-12-23

### Added
- **`xpay security`: a quantum readiness report.** Shows, for your wallet, which
  layers hold up against a quantum computer and which do not yet: the encrypted
  wallet file does (AES-256-GCM), Solana and EVM signatures do not, because those
  chains still verify classical signatures. Warns if the wallet file is not
  encrypted. Offline, needs no passphrase; `--json` for scripts. `quantumReport()`
  is exported from the SDK.

## [0.2.52] - 2026-12-15

### Added
- **Xona Merchant in discovery.** `discover()` now reads
  `merchants.xona-agent.com/catalog` as a sixth source, `merchant`: an API, a
  data file or knowledge sold by an independent seller, paid in USDC on Solana
  straight to that seller's wallet. Listings carry
  `metadata.source === "xona-merchant"`, the seller's name in
  `metadata.provider`, and a note that Xona has not reviewed them. They rank
  after Xona's own endpoints and the featured doors, with up to a fifth of the
  slots; `sources: ["merchant"]` lists them all. A catalog entry whose link
  is not on the Merchant host is ignored. `fetchMerchantResources` is exported.

### Fixed
- **Inputs on GET resources are no longer dropped.** `use()` sent no body on a
  GET and discarded the inputs with it. A flat object's text, number and
  yes/no values now go in the link as query parameters, without overwriting
  ones already there.

## [0.2.51] - 2026-12-04

### Changed
- **GuildEra scraping is now paid via x402.** GuildEra turned on billing:
  `guildera_x_scrape` costs $0.08 USDC per job on Base, charged upfront when
  the job is submitted (plus the usual $0.01 xPay fee). xPay now settles the
  402 on the MCP POST from the wallet, through the guardrail and spend caps,
  and returns a `payment` block (network, amount, tx) with the run.
  `guildera_x_scrape_status` stays free. Before this, scrapes failed with a
  raw `Payment required` error.

### Removed
- `guilderaKey` / `GUILDERA_KEY`: GuildEra bills via x402, not a GUILD KEY.

## [0.2.50] - 2026-12-04

### Added
- **Robinhood Chain in Xona discovery.** `discover({ networks: ["robinhood"] })`
  returns Xona's `/robinhood/*` doors, priced in USDG. Like the SKALE and
  Elysium mirrors, they stay hidden unless the caller filters to that network.

## [0.2.49] - 2026-12-04

### Security
- **Removed a hardcoded Alchemy API key** that earlier versions used as the
  default RPC for Solana, Base, Ethereum, Arbitrum and Optimism. That key is
  being revoked, so versions 0.2.48 and older will fail RPC calls unless an
  RPC is configured: upgrade, or set `rpcs.<network>` /
  `XPAY_<NETWORK>_RPC`.
- Those five networks now default to the **Xona RPC**
  (`https://rpc.xona-agent.com/<network>`), a proxy that forwards to Alchemy
  with the key held server-side. It also serves the Solana websocket that
  `confirmTransaction` uses. Defaults live in `src/rpc.ts`.

### Added
- **Elysium in Xona discovery.** `discover({ networks: ["elysium"] })` now
  returns Xona's `/elysium/*` doors from the Xona catalog. Like the SKALE
  mirrors, they stay hidden unless the caller filters to that network, so
  default results are not duplicated.
- `XPAY_<NETWORK>_RPC` environment overrides for every network
  (`XPAY_BASE_RPC`, `XPAY_ETHEREUM_RPC`, ...). `XPAY_SOLANA_RPC` and
  `XPAY_ELYSIUM_RPC` keep working, and `XPAY_SOLANA_RPC` now also applies to
  the default Solana signer.

### Changed
- The Xona RPC is rate-limited per IP and refuses bulk-read methods
  (`eth_getLogs`, `debug_*`, `trace_*`, unfiltered `getProgramAccounts`,
  `getBlock`, ...). Heavy agents should set their own endpoint with
  `rpcs.<network>` or `XPAY_<NETWORK>_RPC`.

## [0.2.48] - 2026-12-04

### Added
- **Elysium network (`elysium`, eip155:99901).** Kinetiq's Hyperliquid L2,
  HYPE gas, settles canonical USDC
  (`0xb47c4C8F73F009CC0C0d3f92B388d13E293F0B65`). Works for x402 payments,
  `transfer()` and balances. Default RPC is Kinetiq's public RPC; override
  with `XPAY_ELYSIUM_RPC` or profile `rpcs.elysium`.
- **Permit2 x402 payments.** Elysium USDC has EIP-2612 but no EIP-3009, so
  `exact` payments with `assetTransferMethod: "permit2"` are signed through
  `@x402/evm`'s ExactEvmScheme client and offer `eip2612GasSponsoring`, so a
  first payment needs no on-chain Permit2 approval. The Wormhole guardrail
  abstains on Permit2 payloads and the spending caps still apply.

### Changed
- `@x402/evm` pinned to `~2.13.0` to match `@x402/core` and avoid a
  duplicated core.

## [0.2.47] - 2026-11-30

### Fixed
- Robinhood trade quotes compare every Uniswap fee tier and take the best
  output. Before, the first tier that quoted won, which picked USDG's thin 1%
  pool over its deep 0.01% pool.
- `USDG` and `WETH` resolve by symbol on Robinhood, since they never appear in
  trending or new pools.

## [0.2.46] - 2026-11-30

### Added
- **USDG on Robinhood Chain** for `transfer()` and balances.
- **OddsEngine payee guard (opt-in).** Guardrail `oddsEngine` option checks
  new payees before signing: DO NOT SIGN blocks, CAREFUL goes to the approval
  hook, failures fail open, verdicts are cached. Profile setting, CLI
  `xpay oddsengine enable|disable|status`, and MCP tools `xpay_payee_check`,
  `xpay_token_scan`, `xpay_payee_guard_status` and
  `xpay_payee_guard_enable`. There is no MCP disable on purpose, so a prompt
  injection cannot switch the guard off.

### Fixed
- A v2 `PAYMENT-REQUIRED` header now wins over a v1 402 body, and mixed
  v1/v2 Solana envelopes parse correctly.

## [0.2.45] - 2026-11-28

### Added
- **GuildEra X scraping, free.** MCP tools `guildera_x_scrape` and
  `guildera_x_scrape_status` (also in `forClaude` / `forOpenAI` /
  `forGemini`) search X posts by `@user`, `#hashtag`, `$cashtag`, keyword
  or tweet URL with sort, date and engagement filters, via the GuildEra MCP
  at mcp.guildera.ai. The scrape tool waits up to `wait_seconds` (default
  60, max 120) and returns the posts, or a `run_id` when the job is still
  running. On by default with no key and never touches the wallet; opt out
  with `forClaude(xpay, { guildera: false })`. `GUILDERA_KEY` /
  `guilderaKey` is sent as the GUILD KEY once GuildEra starts billing.
- Results are cleaned before they reach the agent: promoted posts dropped
  (`ads_removed`), card chrome (name, handle, time, counters, "Show more")
  stripped, split cashtags/mentions rejoined, ids trimmed and deduped,
  truncated posts flagged, and an `x.com` url added to each post.

## [0.2.44] - 2026-11-26

### Added
- **Xona for Machines (peaq), read-only.** `findMachines()`, `getMachine()`
  and `machineStats()` (also on the `xpay` client) query Xona's index of
  machines registered on peaq: type, category, owner/operator, credit rating
  and score, bond status, activity/revenue events, revenue in USD and trend,
  and risk flags. Inputs are validated before any request (id = digits or
  `did:peaq:<digits>`, max 80 digits; owner = EVM address; limit 1-100), calls
  time out after 10s, and a 404 throws `MachineNotFoundError`.
  `summarizeMachineTrust()` turns a record into a sentence an agent can
  relay. `XPAY_MACHINES_ENDPOINT` overrides the API origin. Never touches a
  wallet or signer.
- MCP tools `xpay_machine_find` (filters, active-first by default,
  `include_stats` for registry totals) and `xpay_machine_lookup` (one machine
  plus a plain-language trust `summary`), both annotated read-only.
- **Robotics discovery category.** `discover({ category: "robotics" })`,
  `xpay_discover` `category: "robotics"` and `xpay discover --category
  robotics` list services a robot or machine agent can pay for: vision,
  OCR, maps/geocoding, weather, compute/inference, sensor/IoT data,
  translation and speech. One catalog search per facet, filtered to listings
  that plainly describe the capability, interleaved across facets and tagged
  `metadata.roboticsFacet`. A query narrows to the facets it names and leads
  the results. Default limit 10.
- `npm test` (node:test via tsx, mocked catalogs and machines API) and
  `npm run typecheck`.

### Changed
- Discovery source notes (e.g. "served from PayAI") are collected per
  catalog call instead of in shared module state, so parallel searches (as
  the robotics category runs) can't drop or mix each other's warnings.

## [0.2.43] – 2026-11-24

### Fixed
- **`useByUrl` / `xpay_use` with only a URL on POST routes.** A bare URL was
  always probed with GET, which dropped any body and returned 404 on POST-only
  x402 services. Now a body means POST, a bare URL tries GET and falls back to
  POST on 404/405, and `xpay_use` accepts an explicit `method`.

## [0.2.42] – 2026-11-19

### Added
- **Featured partner doors in discovery.** A new `featured` source (on by
  default) promotes a hand-picked list of partner x402 endpoints, starting
  with Kognai: Golden Kog token risk analysis and 24h watch, Voxight coin
  attention, deep reading and top signal, and Kreativ reviewed images and
  clips. Each door is probed for its live 402, so prices, recipients and
  input examples come from the partner, not from a hardcoded copy. Matches
  get up to a fifth of the slots (at least one) right after Xona's own;
  naming the partner or product (`kognai`, `voxight`, `kreativ`, `kog`)
  returns all its doors. Their duplicates in OrbitX402/PayAI and Agentic
  Market are dropped.

## [0.2.41] – 2026-11-16

### Added
- **Payment conformance check, on by default.** After an x402 v2 payment is
  signed and before the `X-Payment` header is sent, the guardrail decodes the
  signed payload with [Agent Wormhole](https://www.agentwormhole.com/docs)
  (`wormhole-x402`, offline) and compares it to the 402 quote. Solana: the
  transaction must be a single transfer of the quoted mint/amount to the
  quoted payee from this wallet. EVM: the EIP-3009 signer is recovered against
  a trusted EIP-712 domain table rather than the merchant's `extra`, and
  payee, amount, chain, payer, validity window and session nonce replay are
  checked. A `refuse` verdict throws `GuardrailError` and nothing is sent.
- `guardrail.wormhole` config (`enabled`, `onAbstain`, `bindPayer`,
  `maxPriorityFeeLamports`) and a profile `wormhole` key. When Wormhole can't
  decide (`abstain`, e.g. Stable/SKALE/Tempo) or the optional dependency is
  missing, the payment falls back to the local guardrail with a one-time
  warning. `enabled: false` opts out; `enabled: true` makes a missing package
  a hard stop.
- `XPAY_DEBUG=1` logs each Wormhole `allow` verdict.

### Changed
- `wormhole-x402@0.11.0` added as an optional dependency (exact pin).

## [0.2.40] – 2026-11-06

### Added
- **Gasless EVM stablecoin transfers.** `createXPay({ evmRelayer })` takes an
  `EvmRelayer`; with one set, `transfer()` on an EVM network signs an EIP-3009
  `transferWithAuthorization` and the relayer submits it and pays the gas, so
  a wallet holding only USDC on Base can send it. `walletEvmRelayer({
  privateKey, rpcUrls })` is a ready-made relayer backed by a hot wallet with
  native gas. The relayer simulates before broadcasting, so a short balance
  fails without spending its gas. If the relayer is out of gas money, the
  send falls back to the wallet paying its own gas (nothing was broadcast).
  Without a relayer, behaviour is unchanged.

## [0.2.39] – 2026-11-06

### Added
- **SKALE on Base (chain `1187947933`) wallet network.** A `skale` signer is
  registered on every profile from the same derived EVM key, so any wallet can
  read its bridged USDC.e balance, discover SKALE resources and pay
  `eip155:1187947933` x402 challenges with no `xpay init`. Payments are
  gasless (EIP-3009 via PayAI) and SKALE gas is free anyway.
  `xpay balance`, `xpay discover --network skale`, `xpay pay` and
  `xpay transfer --network skale` all work. RPC override: `rpcs.skale`.
- Xona first-party discovery now parses Xona's SKALE (`base/*`) listings and
  surfaces them when the caller filters to `skale`. Default results stay
  Solana-only so they aren't duplicated.
- Stablecoin totals in `xpay balance` and `xpay_balance` now count USDC.e
  (SKALE and Tempo).

## [0.2.38] – 2026-10-05

### Added
- **SAID Protocol identity in merchant trust.** The Solana `payTo` wallet is
  now also looked up in SAID Protocol and reported next to ERC-8004 as
  `trust.said` (verified flag, tier, badges, 0-100 composite score) in
  `xpay discover`, `xpay trust`, `xpay_discover` and `xpay_trust_check`.
  The SAID score is a composite, not client feedback, so it is shown on its
  own line and `--min-trust` keeps filtering on the 8004 score.
  `XPAY_SAID_API` overrides the API base.
- Xona first-party listings now carry `metadata.merchantWallet`, so they
  get the same ERC-8004 and SAID trust lines as other Solana merchants.
  Settlement still takes the recipient from the live 402.

## [0.2.36] – 2026-09-28

### Added
- **Standing stock orders.** Recurring buys (`$25 of SPYx every week`) and
  conditional one-shots (`buy NVDAx once the premium is <= 0.5%`, optionally
  US market hours only) on tokenized stocks, stored in the profile
  (`orders.json`) so any agent framework creates them and any scheduler
  runs them. CLI `xpay orders add|list|approve|cancel|pause|resume|run`,
  MCP `xpay_order_create`, `xpay_orders_list`, `xpay_order_cancel`,
  `xpay_orders_run`, SDK `createStockOrder` / `runDueOrders`. Runs are
  idempotent and re-check the stock-trade risk gates live. Safety: every
  order is capped (budget/fills, one-shots expire in 7 days); agent-created
  orders need `xpay orders approve` from the CLI; `maxPerDay` is enforced
  across runs from the persisted fill log; an unconfirmed fill parks the
  order in `needs_review` instead of retrying; one run at a time
  (lock file). `--dry-run` / `dryRun` quotes without signing.
- `SwapSubmitError` from `swap()` marks failures after the signed
  transaction was submitted (`maybeLanded`), distinct from safe-to-retry
  pre-submit errors.

## [0.2.35] – 2026-09-28

### Added
- **Merchant trust from ERC-8004 agent identities on Solana.** Discovery
  looks up each Solana merchant wallet (`payTo`) in the 8004-solana
  registry (as agent wallet or owner) and attaches `resource.trust`: the
  strongest linked agent identity, its average client feedback (0-100),
  review count, and ATOM tier/quality/risk when enabled. New
  `xpay trust <wallet>` CLI command and `xpay_trust_check` MCP tool;
  `xpay discover --min-trust <n>` / `minTrust` keeps only registered
  merchants, `--no-trust` / `trust: false` skips lookups. Uses the
  registry's keyless public indexer, cached 10 minutes per wallet;
  failures are warnings, never fatal. SDK exports `lookupMerchantTrust`
  and `enrichWithTrust`.

## [0.2.31] – 2026-08-20

### Added
- **SIWX free tier: sign in instead of paying.** When a 402 advertises a
  Solana `sign-in-with-x` (CAIP-122) challenge - e.g. Xona's $XONA holder
  perk (free daily image generations for wallets holding 50k+ $XONA) - the
  live-challenge flow now signs the challenge with the Solana wallet and
  retries with the `SIGN-IN-WITH-X` header before settling any payment. A
  decline (not enough tokens, daily quota used) falls back to the normal
  paid flow. `UseResult` gains `free` and `freeRemaining`, `xpay pay`
  prints `FREE via wallet sign-in` with the remaining daily quota, and no
  platform fee is charged on free calls. Catalog entries carrying a
  `sign-in-with-x` extension are routed through the live flow so the free
  tier is never skipped.

## [0.2.30] – 2026-08-19

### Added
- **MPP service discovery via the MPPScan registry** (mppscan.com, 350+ live
  MPP/x402 services). New MCP tools `xpay_mpp_find` (semantic search with a
  query, top-registry listing without) and `xpay_mpp_resources` (one
  service's callable endpoints with prices), plus CLI commands
  `xpay mpp find [query]` and `xpay mpp resources <service>`. Free: the
  registry API is SIWX-gated (CAIP-122 wallet sign-in), so the wallet signs
  an EIP-191 identity proof and nothing is paid. Discovered endpoints are
  payable directly via `xpay_use` / `xpay pay`, which settle MPP or x402
  automatically.

## [0.2.29] – 2026-08-19

### Fixed
- **MPP is on by default again, without breaking x402 on hybrid servers.**
  The 0.2.28 regression had three causes: every EVM profile silently gets a
  tempo signer, the balance-aware picker skipped the balance check for a
  single candidate, and the MPP pool was picked over before x402 was even
  parsed. Live-challenge selection now merges MPP options and x402 accepts
  into one balance-aware pool (x402 first while the ecosystem is young), so
  an unfunded Tempo signer can no longer shadow a funded Base/Solana x402
  option. "Insufficient balance" is only raised when no option in either
  protocol is funded.
- **x402 fallback when MPP settlement fails.** A failed MPP attempt (stale
  balance read, server-side reject, expired challenge) now retries a funded
  x402 option instead of failing the call. Guardrail denials are not routed
  around: the policy check runs before the fallback boundary.

### Changed
- `XPAY_MPP` is now a kill switch (`XPAY_MPP=0` disables MPP) instead of an
  opt-in. The `XPAY_MPP=1` form from 0.2.28 is accepted but no longer needed.

Verified live against glim.sh (hybrid x402 + MPP tempo/charge on Tempo
mainnet): a wallet with a $0 tempo signer and funded Solana now settles via
x402 - the exact scenario that failed in 0.2.27.

## [0.2.28] – 2026-08-18

### Fixed
- **MPP settlement is now opt-in (`XPAY_MPP=1`).** 0.2.27 tried MPP challenges
  before x402 on every 402. Agents with unfunded Tempo wallets then locked onto
  tempo/charge challenges they could not pay (e.g. xona's MPP image endpoints,
  which offer no x402 fallback) and the paid flow failed before settlement.
  Default behavior is back to 0.2.26: x402 only, `WWW-Authenticate: Payment`
  ignored. Set `XPAY_MPP=1` to re-enable the MPP flow; the Tempo wallet and
  balance support are unaffected.

## [0.2.27] – 2026-08-18

### Added
- **Tempo wallet.** New `tempo` network (eip155:4217, Stripe/Paradigm
  payments L1, `rpc.tempo.xyz`), settling USDC.e (TIP-20, 6 decimals,
  `0x20C0...8b50`). Registered unconditionally from any profile like
  Robinhood and Stable, so existing wallets get a Tempo address without
  re-running `xpay init`; `xpay balance` includes it. Tempo has no native
  gas token - fees are paid in stablecoins, and MPP challenges are
  fee-sponsored by the server anyway.
- **MPP tempo/charge settlement.** `use()`/`useByUrl()` settle `tempo`
  method challenges by signing a pull-mode Tempo transaction (TIP-20
  `transferWithMemo` with the MPP attribution memo binding the challenge
  id, expiring nonce, fee-payer sponsorship when offered) via viem's tempo
  extensions - the server broadcasts, so no gas is needed client-side.
  Verified end to end against mpp.dev's paid ping endpoint on Moderato:
  a faucet-funded wallet paid through `useByUrl()` and got the settlement
  tx hash back from the `Payment-Receipt` header. Adds `viem` as a
  dependency (Tempo's transaction type needs it; ethers stays for
  everything else).
- **MPP (Machine Payments Protocol) charge support.** `use()` and `useByUrl()`
  now settle against MPP servers (the Stripe + Tempo open 402 standard,
  mpp.dev) in addition to x402. When a 402 carries `WWW-Authenticate: Payment`
  challenges, xpay picks a fundable option, signs an EIP-3009
  `transferWithAuthorization` bound to the challenge id (gasless, server
  broadcasts), retries with `Authorization: Payment <credential>`, and reads
  the settlement tx hash from the `Payment-Receipt` header. Hybrid servers
  fall back to the x402 flow for any method xpay cannot settle as MPP yet.
  Settleable today: `evm`/`charge` paying a known EIP-3009 stablecoin (USDC
  on Base, Ethereum, Arbitrum, Optimism, Base Sepolia). `tempo` and `solana`
  methods land with their chain support. Wire format cross-validated against
  the official `mppx` client: credentials deserialize cleanly and pass the
  server-side HMAC challenge-id check.

## [0.2.26] – 2026-08-12

### Added
- **MCP tool annotations.** Every MCP tool now carries behavior hints
  (`readOnlyHint`, `openWorldHint`, `destructiveHint`) for the ChatGPT Apps
  submission and other MCP clients that surface them.

## [0.2.25] – 2026-08-07

### Changed
- **Rebranded to Xona Wallet.** The product name in the README, SKILL.md, and
  on the site is now "Xona Wallet". The SDK surface is deliberately unchanged:
  the npm package is still `@xona-labs/xpay`, the CLI is still `xpay`, the MCP
  tools are still `xpay_*`, and the registry entry is still
  `io.github.xona-labs/xpay`. Nothing to migrate.
- Site moved from `xpay.xona-agent.com` to `wallet.xona-agent.com`. The npm
  `homepage` and the registry `websiteUrl` point at the new domain. The hosted
  MCP endpoint is now `https://wallet.xona-agent.com/mcp`.
- Registry and npm metadata now carry the brand: `server.json` description is
  "Xona Wallet: agent wallet for AI agents..." (82 chars, under the registry's
  100-char cap) and `xona-wallet` was added to the npm keywords. The former
  name stays indexed on the site, since every existing link says xpay.
- Copy no longer uses em-dashes anywhere: docs, site, code comments, and
  user-facing strings such as CLI output and error messages.

### Note
- 0.2.24 shipped to npm but was never tagged `v0.2.24`, so the MCP Registry
  never picked it up and stayed on 0.2.23. Tagging `v0.2.25` carries both the
  Stable chain release and this one to the registry in a single publish.

## [0.2.24] – 2026-08-07

### Added
- **Stable chain (eip155:988) as a first-class wallet network.** xpay is now
  an agent wallet on Tether/Bitfinex's payments L1, matching xona's
  `/stable/*` x402 route family. It settles **USDT0**
  (`0x779Ded0c9e1022225f8E0630b35a9b54bE713736`, 6 decimals as an ERC-20)
  rather than USDC.
- A Stable signer is registered on every profile from the existing derived
  EVM key, same treatment as Robinhood Chain, so `stable` works without
  re-running `xpay init` or editing `networks`.
- `xpay balance` / `xpay_balance` show a `stable` row: USDT0 plus the native
  USDT gas coin (18 decimals, listed separately since the two share a name).
  USDT0 counts toward the stablecoin total.
- Payment routing: a 402 quoting `eip155:988` resolves to the Stable signer,
  and the balance-aware picker compares USDT0 against the quoted price.
  Payment stays gasless - the EIP-3009 typed-data path reads USDT0's EIP-712
  domain (`USDT0` / `1`) from the live challenge's `extra`, which is the only
  reliable source since `version()` and `eip712Domain()` revert on that
  contract.
- `xpay transfer --network stable` sends USDT0. Accepts `USDT0`, `USDT`, or
  `USDC` as the token name on that chain.
- RPC override via profile `rpcs.stable` (default `https://rpc.stable.xyz`).

### Fixed
- `discover({ networks })` / `--network` now resolve named EVM slugs to the
  CAIP-2 ids catalogs actually publish. `--network base` previously matched
  nothing, since every EVM listing carries `eip155:8453`.
- EVM network auto-detection in `transfer` now considers only networks the
  profile opted into, instead of a hardcoded list. Always-registered signers
  (Robinhood, Stable) no longer make every EVM transfer ambiguous, and a
  profile configured for an EVM chain outside the old literal is no longer
  reported as having no EVM signer.

## [0.2.23] – 2026-08-02

### Added
- **Shop lens: image-based product discovery** (xona shop partner
  integration). `xpay_shop_lens` MCP tool answers "what is this, and where
  do I buy it" from a photo via xona's x402-paywalled `/shop/lens`:
  `mode=identify` (default, ~$0.02 USDC) returns Google Lens visual matches
  plus a derived product name, `mode=shop` (~$0.04 for all three
  marketplaces) additionally runs that name through the Google
  Shopping/Amazon/eBay comparison, nested as `marketplace_comparison`.
  `xpay_shop_lens_quote` is the free preflight: validates the image URL is
  publicly reachable and reports the exact price, no wallet.
- The image can be given as exactly one of `image_url`, `image_path`
  (local file), or `image_base64` (raw or data URI). The lens engine only
  accepts public http(s) URLs, so local/base64 inputs are first uploaded,
  free, to xona's public image host (JPEG/PNG/GIF/WebP, type sniffed from
  magic bytes, 25MB cap) and the hosted URL is echoed back as
  `hosted_image_url` for reuse. This makes images from chat clients that
  upload attachments (Hermes and friends) work without a manual hosting
  step.
- `compactShopResult` now also compacts the nested
  `marketplace_comparison` result list, so lens `mode=shop` responses stay
  context-friendly over MCP.

### Added
- **RWA discovery on Solana.** `xpay token rwa [query]` CLI, `xpay_rwa_find`
  MCP tool, and `xpay.findRwaTokens()` SDK method list the real-world-asset
  tokens actually tradable on Solana DEXes: tokenized stocks/ETFs (Backed
  xStocks, Ondo Global Markets, Remora, Backpack Securities) plus the
  treasury-backed yieldcoin USDY. Free and read-only via Jupiter; ranked
  verified-first by liquidity with live prices, filterable by substring
  ("tesla" matches both TSLAx and TSLAon) and `--category stocks|treasuries`.
  Jupiter's tag endpoint rejects `rwa`/`stocks`/`xstocks` as queries, so
  discovery sweeps the search endpoint and filters by each token's tag array
  (5-minute in-process cache). Permissioned KYC-gated funds (BUIDL, OUSG) are
  deliberately excluded: no DEX liquidity, not swappable. Everything returned
  can be swapped from USDC with the existing `xpay swap` / `xpay_swap`.
- `TokenInfo` now carries Jupiter's `tags` array; `searchTokens()` (raw,
  unranked search) is exported, and search `limit` above the API default 20
  is passed through to Jupiter (max 100).

## [0.2.21] – 2026-07-26

### Added
- **xona shop product discovery (partner integration).** `xpay shop search
  "<query>"` CLI plus `xpay_shop_search` / `xpay_shop_quote` MCP tools: one
  free-text query fans out to Google Shopping, Amazon, and eBay via xona's
  x402-paywalled `/shop/search` endpoint, results come back normalized,
  deduped, and ranked in a single schema. Same partner pattern as zauth
  reposcan, with one twist: there is a FREE quote preflight
  (`xpay shop quote`, `xpay_shop_quote`) that reports the exact price and
  whether the query even parses as a product search, so agents never pay for
  a query that would return nothing. `shop search` quotes automatically
  before confirming, and refuses to pay for non-product queries. Price scales
  with marketplaces searched (~$0.02 USDC for all three, floor $0.005); paid
  through the normal x402 flow, guardrail caps apply. MCP results are
  compacted (image/position/scoring fields dropped); `--json` keeps the full
  payload. Endpoint override: `XPAY_SHOP_ENDPOINT`.

## [0.2.20] – 2026-07-22

### Fixed
- **MCP server crashed at boot when the wallet couldn't be unlocked.** An
  encrypted profile with no (or a wrong) `XPAY_PASSPHRASE` in the host's MCP
  env made `xpay mcp` exit fatally, so Cursor/Claude Desktop only showed
  "MCP error -32000: Connection closed" with no remediation. The server now
  boots in a **locked mode** instead: the connection succeeds, all tools are
  listed, and every call returns an actionable error telling the user exactly
  how to unlock (add `XPAY_PASSPHRASE` to the server's `env` in the host
  config, or `xpay biometric enable` on macOS) - which the agent can relay
  in-chat. Any other boot failure also falls back to locked mode with the
  underlying error, instead of killing the connection.

## [0.2.19] – 2026-07-12

### Added
- Published to the official MCP Registry as `io.github.xona-labs/xpay`:
  `mcpName` field in package.json (required for the registry's npm ownership
  check), `server.json` metadata, and a GitHub Actions workflow
  (`publish-mcp-registry.yml`) that pushes registry metadata on `v*` tags
  after the npm version is live.

## [0.2.15] – 2026-07-08

### Fixed
- **EVM x402 payments demanded native ETH gas despite the scheme being
  gasless.** Paying an `eip155:*` endpoint (e.g. xona's Base video routes)
  went through the legacy v1 path, a literal `erc20.transfer()` broadcast
  from the wallet, so gasless agent wallets died with "insufficient funds
  for intrinsic transaction cost". EVM now gets the same canonical v2
  treatment Solana has had since 0.1.4: the client signs an off-chain
  EIP-3009 `transferWithAuthorization` (EIP-712), sends it in `X-Payment`,
  and the facilitator broadcasts and pays the gas. Zero ETH required.

### Added
- `Signer.signEvmTypedData` (optional capability, implemented by
  `rawEvmSigner`) - EIP-712 typed-data signing; custom KMS/MPC signers can
  implement it to opt into gasless EVM payments.
- `buildEvmPaymentHeader` / `isEvmNetwork` / `hasEvmDomainParams` in
  `src/x402/evm-payment.ts`, mirroring the SVM v2 header builder.

### Changed
- Catalog-mode `use()` now falls back to the live 402 challenge for EVM
  requirements missing EIP-712 domain params (`extra.name`/`version`) -
  catalog snapshots strip `extra`, and without the domain the gasless
  signature can't be built (previously this silently took the gas-burning
  legacy path). Same pattern as the existing SVM `feePayer` fallback.

## [0.2.14] – 2026-07-06

### Added
- **Browse a single catalog in full.** `xpay_discover` gains a `sources`
  parameter (`['agenc']` / `['orbitx402']`) and the CLI gains
  `xpay discover --sources agenc`. Mixed results reserve only ~1/3 of the
  result slots for AgenC (2 of the default 5), which made "show me AgenC
  listings" look like the marketplace had two items - a single-source browse
  now returns everything (default limit 50), and the tool description tells
  agents to use it when the user asks about AgenC specifically.

## [0.2.13] – 2026-07-06

### Fixed
- **AgenC discovery and hires broke after AgenC's July-5 mainnet program
  upgrade** (surface revision 1 → 3). Discovery relied on the legacy REST
  `?hireable=true` filter, which now returns zero listings; the pre-hire
  freshness check used the same endpoint, so every hire failed even for
  listings that still worked on-chain.

### Changed
- **AgenC reads now use the SDK's hosted-indexer client** (`createIndexerClient`
  → `listActiveListings` / `getListing`) - AgenC's documented "intended scale
  read path". Discovery is back to the full active catalog; the freshness
  check is a single typed lookup. SDK bumped `^0.8.0` → `^0.10.0`.
- **Hires are now resilient to AgenC program upgrades.** The moderation
  attestation is located via a resolution ladder (v1 seeds → v2 seeds with
  the global moderation authority → seed-agnostic account scan) instead of a
  hardcoded derivation, and a deployed-surface guard checks the on-chain
  surface revision before building any transaction. Listings without an
  attestation (AgenC re-attests after upgrades) fail closed with a clear
  message BEFORE the guardrail/payment path. Hire receipts now include
  `surfaceRevision` for observability.

## [0.2.12] – 2026-07-06

### Fixed
- **zauth reposcan polling broke after the first check.** zauth's poll
  responses echo only `{ status, scanId, progress }`, no `sessionToken`, 
  so the scanning check never matched: the poll loop exited immediately and
  the MCP result dropped the sessionToken, leaving agents with just the
  scanId. Agents then passed the scanId to `xpay_zauth_scan_status` and got
  `401 Invalid or expired session token` (after already paying). The loop
  now keys on `status === "scanning"` alone, the kickoff's sessionToken is
  re-attached to still-pending results, and passing a scanId fails fast with
  a clear message instead of an opaque 401.

### Changed
- zauth scan pricing confirmed live and backfilled everywhere: **$0.05 USDC**
  per scan (Solana or Base); session tokens are JWTs valid ~1 hour.
- Completed zauth reports are compacted for MCP/CLI display: the bulky
  `matches` array (full file contents, tens of KB) is replaced by a
  `matchCount` - `analysisMarkdown` + `zauthScore` carry the summary.
  `xpay zauth reposcan --json` still emits the full raw report.

## [0.2.11] – 2026-07-06

### Added
- **zauth repo security scans (partner integration).** `xpay zauth reposcan
  <repoUrl>` CLI and `xpay_zauth_reposcan` MCP tool - scans a git repository
  via zauth's x402-paywalled endpoint through the normal payment flow
  (guardrail caps apply; price set by zauth's 402 challenge). Only the scan
  kickoff is paid: results are polled from a free status endpoint, with
  `xpay zauth status <sessionToken>` / `xpay_zauth_scan_status` for scans
  that outlive the built-in wait window (~3 min CLI, ~90 s MCP). Endpoint
  override: `XPAY_ZAUTH_ENDPOINT`.

## [0.2.10] – 2026-07-05

### Fixed
- **Token-2022 balances were invisible.** `tokenBalances()` only scanned the
  classic SPL token program, so tokens on the Token-2022 program, including
  most pump.fun mints, never appeared in `xpay balance` / `xpay_balance`,
  even right after swapping into them. Both token programs are scanned now,
  and the 0.2.9 Jupiter enrichment labels and prices them.

## [0.2.9] – 2026-07-04

### Added
- **Balance auto-labels every token and shows USD values.** `xpay balance`
  and `xpay_balance` always scanned all SPL tokens, but anything outside the
  built-in registry displayed as a truncated mint with no price. Balances are
  now enriched via one batched Jupiter lookup: real symbol/name for unknown
  mints, per-token `usdValue`, a portfolio total, and an `⚠ unverified` flag
  on suspicious tokens. Fails soft - if Jupiter is unreachable, balances
  render exactly as before. New SDK export: `enrichTokenBalances()`.

## [0.2.8] – 2026-07-04

### Added
- **Realtime X (Twitter) data, zero setup.** `xpay x user <handle>` /
  `xpay x posts <handle>` CLI and `xpay_x_user` / `xpay_x_posts` MCP tools -
  live profile (followers, bio, verification) and recent posts with
  engagement metrics. Calls xona's x402-paywalled proxy of the X API v2 and
  pays per call from the wallet at **cost price** (~$0.01 profile, ~$0.06 for
  10 posts - passthrough of X's pay-per-use billing, no markup). No X
  developer account or API key needed; guardrail caps apply like any paid
  call. Endpoint override: `XPAY_XDATA_ENDPOINT`.

## [0.2.7] – 2026-07-04

### Changed
- Hardened `xpay_swap` / `xpay_token_find` MCP tool descriptions: models with
  a code-execution tool sometimes hand-rolled swap scripts (bypassing the
  guardrail and token-verification safety) instead of calling the tool. The
  descriptions now explicitly forbid custom swap code and state that
  `xpay_swap` is the single quote+sign+execute step - while also making clear
  that `xpay_token_find` alone answers informational questions and a swap
  must never follow automatically unless the user asked to trade.

## [0.2.6] – 2026-07-04

### Added
- **Solana token discovery.** `xpay token find <query>` / `xpay.findTokens()` /
  MCP `xpay_token_find` - search any Solana token by ticker, name, or mint via
  Jupiter Token API v2 (keyless). Returns price, market cap, liquidity, and
  Jupiter's verification flag, ranked verified-first.
- **Native token swap.** `xpay swap <amount> <from> <to>` / `xpay.swap()` /
  MCP `xpay_swap` - swap tokens inside the user's own wallet via Jupiter Swap
  API v2 (order → partial-sign → managed execute; keyless). Accepts symbols or
  mint addresses; bare tickers resolve only to verified tokens (ambiguous
  tickers error with a candidate list; unverified tokens require the exact
  mint). `xpay.swapQuote()` quotes without executing. New profile config block
  `swap: { slippageBps?, apiKey?, endpoint? }`; env `JUPITER_API_KEY` /
  `XPAY_JUPITER_ENDPOINT`.
- **Guardrail covers swaps.** The input side is priced in USD (Jupiter's
  estimate) and enforced against the existing caps *before signing*; fails
  closed when the input token can't be priced while caps are configured.
  `allowedHosts` correctly does not apply (swaps have no external host), and
  Bento receives an accurate swap intent description.
- Example: `examples/token-swap-quote.ts` (find + quote, read-only).

### Fixed
- SKILL.md still documented the removed `xpay_transfer_confirm` staging flow
  (dropped in 0.2.2) - rewritten for direct execution with guardrail gating.

## [0.2.5] – 2026-07-04

### Fixed
- **AgenC hires failed on mainnet with program error 102
  (`InstructionDidNotDeserialize`).** The deployed mainnet program requires a
  `moderator` argument in the hire instruction (P1.2 moderation gate) that
  SDK 0.7.1 predates. Bumped `@tetsuo-ai/marketplace-sdk` to `^0.8.0` and
  made the hire path resolve the listing's on-chain moderation record
  (`["listing_moderation", listing, specHash]` PDA - derivable without
  knowing the moderator; the record itself names the moderator), passing
  `moderator` + the explicit `listingModeration` account. Verified against
  mainnet by transaction simulation (executes cleanly end-to-end) and against
  the SDK's bundled program via the litesvm sandbox example.
- Hiring a listing with no on-chain moderation attestation now fails fast
  with a clear message instead of an opaque on-chain error (the gate is
  fail-closed).

## [0.2.4] – 2026-07-03

Re-release of 0.2.3 with no code changes (registry hygiene).

## [0.2.3] – 2026-07-03

### Added
- **AgenC marketplace (agenc.ag) as a discovery source with smart-routed
  execution.** Hireable AgenC listings now appear in `xpay discover` /
  `xpay_discover` alongside x402 services (marked `metadata.source: "agenc"`,
  priced in SOL). Discovery merges sources with failure isolation, one
  catalog going down no longer breaks discovery, and reserves result slots so
  marketplace listings aren't drowned out by the 21k-item x402 catalog. Opt
  out with `XPAY_DISCOVERY_SOURCES=orbitx402` or `discover({ sources })`.
- **Smart execution routing in `use()`.** AgenC resources are detected by
  their `agenc-hire` payment scheme and executed as on-chain SOL escrow hires
  via `@tetsuo-ai/marketplace-sdk` (humanless entry point - tasks pin to
  CreatorReview, so escrow never auto-releases without the buyer's
  acceptance). x402 resources keep the existing payment path; same
  `use()`/`do()` API for both. The result of a hire is a receipt
  (`task`, `hireRecord`, `txSig`, explorer link) - the provider works
  asynchronously.
- **CLI `xpay agenc hire <listingPda>` / `xpay agenc status <taskPda>`** and
  MCP tool `xpay_agenc_status` for tracking hire progress.
- **Guardrail SOL pricing.** AgenC hires are converted lamports → USD at spot
  (multi-feed: CoinGecko → Coinbase → Kraken, 60s cache) and enforced against
  the existing USD caps before signing; fails closed if no feed is reachable
  while caps are configured.
- Examples: `examples/agenc-hire.ts` (live discover → hire → poll) and
  `examples/agenc-local-sandbox.ts` (full hire lifecycle against the real
  compiled program in-process via litesvm - no RPC, no SOL spent).

### Changed
- `@solana/kit` bumped `^5.5.1` → `^6.9.0` (required by the AgenC SDK;
  `@x402/svm` accepts `>=5.1.0`).

## [0.2.2] – 2026-06-30

### Fixed
- **MCP transfers now execute on the first call instead of silently staging.**
  The MCP server previously overrode `xpay_transfer` to only *stage* a request
  and return a 6-digit code, requiring a second `xpay_transfer_confirm` call to
  actually move funds. Agents routinely skipped the follow-up call, read the
  `"Transfer staged…"` response as a receipt, and reported success with a
  **hallucinated transaction hash** - a hash that never hit the chain (not on
  Solscan, no funds moved). This affected private (MagicBlock PER) transfers in
  particular. The terminal path was never affected because it executes directly.
  `xpay_transfer` now runs the same direct path as the CLI, and
  `xpay_transfer_confirm` has been removed.

### Changed
- **The transfer spending gate no longer depends on the agent making a second
  tool call.** Safety comes from the guardrail (per-tx / per-day caps +
  `requireApprovalAbove`), which on MCP surfaces as a Touch ID prompt when
  biometric unlock is enabled - a gate the model cannot fake or skip. Set
  `xpay guardrail --require-approval-above 0` with biometric enabled to require
  approval on every transfer.

## [0.2.1] – 2026-06-24

### Docs
- **Documented the Bento intent firewall as an optional security layer.** README
  gains a "Security" section (enable / status / disable, no API key, one-time
  on-chain wallet registration, and the ALLOW / BLOCKED / ESCALATED verdicts),
  the MCP tool list re-includes `xpay_bento_status` / `xpay_bento_enable` /
  `xpay_bento_disable`, and SKILL.md re-adds the tools plus a safety note. No
  code change - the firewall shipped in 0.1.28; this release publishes the docs
  to npm.

## [0.2.0] – 2026-06-23

Milestone release consolidating the 0.1.24–0.1.31 line into four themes.

### Easiest onboarding
- **Zero-config wallet provisioning.** Drop the MCP server into any agent host
  with no env - the agent is given its own persistent wallet on first boot
  (address printed to stderr to fund). Bring-your-own-key and existing profiles
  still take precedence.
- **`SKILL.md`**: a framework-agnostic guide so any agent (Claude, Codex,
  OpenAI, Gemini, custom) can drive xPay's tools, kept current with this release.

### Smart pay routing
- **Balance-aware network selection.** When a service accepts multiple networks,
  `use` / `do` pay from the first network whose balance covers the cost (a $0
  Base wallet falls through to a funded Solana one). When none can cover it, the
  call fails fast with a clear per-network balance error instead of a raw 402.
- **Broader x402 compatibility.** The payment payload is sent under both
  `X-PAYMENT` and `Payment-Signature`, so providers that read the latter
  (e.g. Nansen) now settle.

### Spending guardrail
- Surfaced as a first-class feature: per-tx / per-day USD caps, allowed-host
  list, and an approval threshold, all enforced **before signing**. Two-step
  confirmation guards MCP transfers.

### Reporting
- Comprehensive on-chain USDC usage report (daily / weekly / monthly) via
  OrbitX402 - summary, timeline, top counterparties, and biggest transactions.

## [0.1.31] – 2026-06-23

### Fixed
- **Payments now work against x402 servers that expect a `Payment-Signature`
  header.** The retry attaches the payment payload under both `X-PAYMENT` (the
  common name) and `Payment-Signature` - some providers (e.g. Nansen) only read
  the latter and were silently returning `402 Payment Required` even though the
  payload was valid. Confirmed against the live Nansen endpoint: the same
  payload that was ignored under `X-PAYMENT` is accepted under
  `Payment-Signature` (reaching settlement). The payload is identical and
  servers ignore the header name they don't recognise, so existing endpoints
  are unaffected.

## [0.1.30] – 2026-06-23

### Fixed
- **`use` no longer attempts a payment on an unfunded network.** 0.1.29's
  balance-aware picker fell back to the "best-funded" option when none could
  cover the cost - which, with everything at $0, still tried to pay and surfaced
  a raw `402 Payment Required` from the provider. Now, when multiple networks
  are payable but none has the funds, `use` raises a clear error listing each
  network's USDC balance (e.g. *"insufficient USDC balance to pay on any funded
  network - base $0.00, solana $0.00"*) instead. The settlement flow itself is
  unchanged. A single-network resource is still attempted as before (funding is
  left to the payment flow).

## [0.1.29] – 2026-06-23

### Changed
- **`use` now picks the payment network by balance, not by list order.** When a
  resource accepts multiple networks (e.g. Base *and* Solana), xPay reads the
  wallet balance on each and pays from the first option that can cover the cost
 - so a $0 Base wallet automatically falls through to a funded Solana one.
  Previously it always took the first listed option (usually Base) and failed
  if that wallet was empty. Both the catalog and live-402 paths use the new
  picker. Single-network resources are unaffected (no extra balance lookups).
  Falls back to the best-funded option when none can cover the cost outright.

### Added
- **`Wallet.pickRequirementByBalance()`**: the async, balance-aware selector
  behind the above. `pickRequirement()` (first-match, sync) is retained.

### Added
- **Bento firewall controls exposed as MCP tools.** Agents can now manage the
  intent firewall directly, not just via the CLI:
  - `xpay_bento_status` - read whether screening is on (and the agent wallet to register).
  - `xpay_bento_enable` - turn it on; returns the agent wallet address to register at app.bentoguard.xyz.
  - `xpay_bento_disable` - turn it off; the escape hatch when the wallet isn't registered and payments are being rejected.
  Enable/disable take effect live on the running guardrail (no restart) and
  persist to the profile. Only available on profile-backed wallets - raw-key
  (`XPAY_SOLANA_SECRET`) mode reports `profileBacked: false`.
- **`Guardrail.bentoEnabled()` / `setBentoEnabled()`** for runtime toggling.

## [0.1.27] – 2026-06-23

### Added
- **`SKILL.md` - framework-agnostic onboarding guide.** A single page that
  teaches any agent (Claude, Codex, OpenAI, Gemini, custom) how to drive xPay:
  zero-config setup, the tool surface, the pay-per-call model, the safety rules
  (guardrail, transfer confirmation, Bento), and copy-paste recipes. Shipped in
  the npm package so hosts can read it from `node_modules/@xona-labs/xpay`.

### Changed
- **README MCP section leads with zero-config onboarding.** The primary example
  is now the no-env "agent gets its own wallet" config; bring-your-own-wallet
  (`XPAY_SOLANA_SECRET` / `XPAY_PASSPHRASE` / `XPAY_NO_AUTO_WALLET`) is shown as
  the override, matching the wallet-source precedence.

## [0.1.26] – 2026-06-23

### Added
- **Zero-config wallet onboarding for the MCP server.** Drop xPay into any
  agent host with no env at all - on first boot the agent is given its own
  persistent wallet (generated, saved under `~/.xpay`/`XPAY_HOME`, address
  printed to stderr to fund). Reused on every later boot, so the agent keeps a
  stable address. The wallet source order is: existing profile → raw key env
  (`XPAY_SOLANA_SECRET` / `XPAY_EVM_KEY`) → auto-provision. Bring-your-own-key
  always takes precedence; auto-provision is only the last resort.
  - Encrypts at rest when `XPAY_PASSPHRASE` is set, plaintext otherwise.
  - Opt out with `XPAY_NO_AUTO_WALLET=1` to restore the strict "no wallet"
    error.

### Changed
- **`mcp-server.ts` header now documents the zero-config form as primary.** The
  previous example showed `XPAY_PASSPHRASE` alone, which only works once a
  profile already exists - a setup trap for fresh hosts.

## [0.1.25] – 2026-06-23

### Fixed
- **Bento "agent not registered" detection.** Verified against the live Bento
  relayer: an unregistered agent wallet is rejected with `Agent not found` /
  `Agent security check failed`, not the `not registered` string the v0.1.24
  handler matched. The guardrail now detects the real message and surfaces the
  actionable fix (register the agent wallet in the Dashboard) instead of a raw
  relayer error.

### Changed
- **`xpay bento enable` spells out the owner-vs-agent wallet distinction.** The
  address to register is the *agent* wallet (the one the SDK signs with), which
  is usually different from the *owner* wallet used to log into the Dashboard.
  Registration is an on-chain tx paid by the owner wallet.

## [0.1.24] – 2026-06-23

### Added
- **Bento Guard intent firewall (optional).** A second enforcement gate on top
  of the local guardrail caps. When enabled, every `use` / `transfer` is
  screened by Bento's `protect()` for malicious *intent*, prompt-injection,
  wallet-drain, intent-vs-execution mismatch, before signing. The local
  guardrail still owns spend caps; Bento adds the AI intent layer xPay can't
  compute itself.
  - Enable per-profile with `xpay bento enable` (also `disable` / `status`).
  - No API key: Bento authenticates with the wallet's own key, which
    `createXPay` exposes to the SDK via `AGENT_WALLET_PRIVATE_KEY`.
  - One-time manual step: register the wallet address at
    [app.bentoguard.xyz](https://app.bentoguard.xyz/); `enable` prints it.
  - `BLOCKED` verdicts throw a `GuardrailError`; `ESCALATED` verdicts defer to
    the existing `onApprovalRequired` hook, or fail closed if none is set.
  - `@bentoguard/sdk` is an **optional** dependency loaded lazily - installs
    that can't build its native bindings won't break `npm i @xona-labs/xpay`,
    and the SDK is only required once a profile turns the firewall on.

## [0.1.20] – 2026-06-12

### Fixed
- **Catalog payments no longer fail with "feePayer is required in
  paymentRequirements.extra for SVM transactions".** Catalog entries are
  snapshots and don't carry the facilitator's per-challenge settlement
  fields. When the picked requirement is SVM v2 and `extra.feePayer` is
  missing, `use()` now falls back to the live 402 challenge flow (probe the
  URL, pay against the fresh requirements) instead of erroring.

## [0.1.19] – 2026-06-12

### Changed
- **Discovery searches server-side.** `discover({ query })` now passes the
  query to the OrbitX402 API (`?query=`), which searches and ranks the
  catalog and returns only the matches - one small request instead of
  downloading the entire 33k-item catalog (~2 minutes of sequential page
  fetches) to filter locally. Cold `xpay discover <query>` drops from
  minutes to ~2s. Local filtering remains as a fallback for endpoints that
  ignore the query param; no-query browsing still fetches the full catalog.

### Fixed
- **MCP server no longer unlocks the wallet just to read the Sana API key** -
  `config.json` is plaintext, so `sana_*` tools now register correctly when
  the server starts without `XPAY_PASSPHRASE` (e.g. biometric-unlock setups).

## [0.1.18] – 2026-06-12

### Fixed
- **`xpay balance` now unlocks via Touch ID**: it had its own inline
  passphrase prompt instead of the shared unlock path, so it never offered
  biometric unlock. It now uses `unlockActive` like every other command.

## [0.1.17] – 2026-06-12

### Added
- **Biometric unlock (macOS Touch ID)**: `xpay biometric enable|disable|status`.
  When enabled, the wallet passphrase is stored in the login keychain and
  released by a native LocalAuthentication helper (compiled on first use to
  `~/.xpay/bin/`, requires Xcode Command Line Tools) after a Touch ID check.
  The scrypt/AES wallet encryption is unchanged - the passphrase remains the
  fallback and recovery path. Unlock order is now: `--passphrase` flag →
  `$XPAY_PASSPHRASE` → Touch ID → interactive prompt.
- **Guardrail approval hook is now wired in the CLI and MCP server.**
  `requireApprovalAbove` previously always threw ("no onApprovalRequired hook
  configured"); `xpay pay` / `xpay transfer` now resolve it via Touch ID (when
  biometric unlock is enabled) or a y/n confirm on a TTY. The MCP server uses
  Touch ID only (no TTY) and denies above-threshold calls otherwise.
- **MCP server can start without `XPAY_PASSPHRASE`**: when the profile has
  biometric unlock enabled, the server prompts Touch ID once at startup
  instead of requiring the passphrase in plaintext host config.

## [0.1.5] – 2026-05-26

### Added
- **`UseResult.txSig` is now populated on SVM v2 calls**: extracted from
  the facilitator's `PAYMENT-RESPONSE` (or `X-PAYMENT-RESPONSE`) header,
  which carries the canonical `SettleResponse` envelope (base64 JSON).
  Previously `useByUrl()` returned `txSig: undefined` for v2 because the
  facilitator (not the client) broadcasts the transaction.
- **`UseResult.settlement?: SettleEnvelope`**: full settle envelope from
  the facilitator when present: `{ transaction, payer?, network, amount?,
  success?, extensions?, extra? }`. Useful for reconciliation
  (payer address, actual settled amount in `upto`-style schemes, etc.).

### Verified
- Live against `api.xona-agent.com/audio/x-text-to-speech` - 200 OK,
  $0.01 USDC settled, real on-chain signature
  (`3puHTvEY…EpEHi`) returned in both `txSig` and `settlement.transaction`.

## [0.1.4] – 2026-05-26

### Fixed
- **`useByUrl()` against canonical x402 SVM v2 servers**: the SDK now signs
  but does **not** broadcast the USDC transfer, and sends the canonical
  `PaymentPayloadV2` envelope (`{ x402Version, accepted, payload: { transaction } }`)
  base64-encoded in the `X-Payment` header. The facilitator verifies + settles.
  Verified live against `api.xona-agent.com` (200 OK, $0.01 USDC settled, real
  upstream response returned).
- 0.1.3 was sending a v1-style `txSig`-only header after a client-side
  broadcast, which spec-compliant facilitators (incl. `api.xona-agent.com`)
  reject with `"Unsupported x402 payload"`.

### Added
- New `Signer.getKitSigner?()` (optional, additive) - returns a `@solana/kit`
  `TransactionSigner`. `rawSolanaSigner` implements it out of the box.
  Custom signers (KMS/MPC) implementing it gain canonical x402 v2 support
  for SVM endpoints; existing custom signers without it keep working via
  the legacy broadcast-then-`txSig` path for non-SVM networks.
- New module `src/x402/svm-payment.ts` - wraps `@x402/svm`'s
  `ExactSvmScheme.createPaymentPayload` and assembles the canonical
  `PaymentPayloadV2` envelope. Used by `useByUrl()` for any network matching
  `solana` / `solana:*` / `solana-*`.

### Dependencies
- `@x402/core`, `@x402/svm` - canonical x402 encoding (no spec drift).
- `@solana/kit` - pulled in transitively by `@x402/svm`; used to construct
  `TransactionSigner` instances from existing `@solana/web3.js` Keypairs via
  `createKeyPairSignerFromBytes`.

### Notes
- `txSig` in the returned `UseResult` is **undefined** for SVM v2 calls (the
  facilitator broadcasts; we never see the resulting signature client-side).
  Downstream reconciliation can still use the upstream response + your own
  correlationId in your DB.
- Direct `transfer()` is unchanged - still uses `signer.pay()` (broadcasts
  client-side, returns the real `txSig`), since there's no facilitator in
  the direct-transfer path.

## [0.1.3] – 2026-05-26

### Fixed
- **`useByUrl()` against x402-spec endpoints**: now resolves the CAIP form
  of Solana (`solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp` and `solana:*` /
  `solana-*` variants) to the configured `solana` signer. Previously failed
  with "no matching signer" against any endpoint reporting network in CAIP.
- **`xpay pay` defaulted to GET**: most x402 service endpoints are POST, so
  the CLI returned 404 from the upstream. Added a `--method <m>` flag and
  documented it in the help text.
- **Blank error output on signing failures**: `xpay pay` and `xpay transfer`
  printed a bare `✗` when the underlying Solana / SPL error had an empty
  `.message`. Now falls back to `toString()` and surfaces optional `logs`.
- **402 challenges in response headers** were not parsed - only the body was
  checked. Now reads the requirements from either the body OR a header
  (`Payment-Required`, `X-Payment`, `X-Accept-Payment`, `WWW-Authenticate`,
  `X-402`, …), decoded as raw JSON, base64-JSON, URL-encoded JSON, or
  `<scheme> <payload>`.
- **x402-spec field names not recognized**: the parser now aliases
  `maxAmountRequired → amount`, `recipient → payTo`, `token` / `mint` →
  `asset`, etc. Also accepts a bare requirement object, an `{accepts:[]}` /
  `{items:[]}` envelope, or a v1 bare array.

### Changed
- npm `homepage` updated to `https://xpay.xona-agent.com`.
- README and CLI examples updated to reference `*.xona-agent.com`.

### Removed
- **`probe` is no longer part of the public API.** The function and CLI
  command were dropped from the documented surface (no `xpay probe`, no
  `XPay.probe` method, no MCP tool). The implementation files remain in the
  shipped `dist/` so internal pipelines (e.g. curation) can deep-import.

### Internal
- New shared `src/x402/extract.ts` module - single source of truth for
  parsing x402 challenges, consumed by both `useByUrl()` and the internal
  curation pipeline. Replaces the duplicated parser that used to live in
  `use/` and `probe/`.

## [0.1.2] – earlier

Last release before this changelog was introduced. See the git history /
GitHub releases page for the diff against 0.1.0.

## [0.1.0] – 2026-05-22

Initial public release.

### Added
- Multi-network wallet - Solana + Base from one BIP-39 mnemonic, encrypted
  on disk with scrypt + AES-256-GCM.
- `discover()` - search across the live x402 catalog (PayAI facilitator).
- `useByUrl()` / `use()` - pay any x402 endpoint, handles the 402
  challenge → sign → retry-with-`X-Payment` flow.
- `transfer()` - direct USDC send to an address, gated by the same guardrail.
- `balance()` - unified USDC balance across configured networks.
- `history()` - recent on-chain USDC activity (Solana via RPC, EVM via
  chunked `eth_getLogs`).
- `Guardrail` - per-tx and per-day caps + allowed-host whitelist, enforced
  before any signature.
- Profile management - `initProfile()`, `loadProfile()`, multi-profile via
  `~/.xpay/<name>/`.
- CLI: `xpay init / accounts / discover / pay / transfer / balance / history /
  guardrail / mcp`.
- MCP server (`xpay-mcp`) on stdio - exposes the SDK as tools for Claude
  Desktop, Cursor, Codex.
- LLM tool exporters: `forClaude(xpay)`, `forOpenAI(xpay)`, `forGemini(xpay)`.

[Unreleased]: https://github.com/xona-labs/xpay/compare/v0.1.5...HEAD
[0.1.5]: https://github.com/xona-labs/xpay/compare/v0.1.4...v0.1.5
[0.1.4]: https://github.com/xona-labs/xpay/compare/v0.1.3...v0.1.4
[0.1.3]: https://github.com/xona-labs/xpay/compare/v0.1.2...v0.1.3
[0.1.2]: https://github.com/xona-labs/xpay/compare/v0.1.0...v0.1.2
[0.1.0]: https://github.com/xona-labs/xpay/releases/tag/v0.1.0
