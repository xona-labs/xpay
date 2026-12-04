/**
 * Default RPC endpoints.
 *
 * Never put a keyed provider URL (Alchemy, Helius, QuickNode, ...) in this
 * file: it ships in the npm package, and anyone could read the key and use up
 * its quota.
 *
 * Solana, Base, Ethereum, Arbitrum and Optimism default to the Xona RPC proxy
 * (rpc.xona-agent.com, xona/cloudflare-rpc), which forwards to Alchemy with
 * the key held as a Cloudflare secret. It is rate-limited per IP and refuses
 * bulk-read methods, so heavy or production agents should set their own:
 *   - env:     XPAY_SOLANA_RPC, XPAY_BASE_RPC, XPAY_ETHEREUM_RPC, ... (XPAY_<NETWORK>_RPC)
 *   - profile: rpcs.<network> in ~/.xpay profile config
 *   - code:    the signer's `rpcUrl` option
 */

/** Xona's keyless proxy in front of Alchemy. */
export const XONA_RPC = "https://rpc.xona-agent.com";

/** Default Solana RPC (Xona proxy; also serves the websocket xPay uses to confirm). */
export const SOLANA_DEFAULT_RPC = `${XONA_RPC}/solana`;

/** Default EVM RPCs, per network slug. */
export const EVM_DEFAULT_RPCS: Record<string, string> = {
  base: `${XONA_RPC}/base`,
  ethereum: `${XONA_RPC}/ethereum`,
  arbitrum: `${XONA_RPC}/arbitrum`,
  optimism: `${XONA_RPC}/optimism`,
  // Chain-operator public RPCs; Alchemy does not serve these through the proxy.
  robinhood: "https://rpc.mainnet.chain.robinhood.com",
  stable: "https://rpc.stable.xyz",
  skale: "https://skale-base.skalenodes.com/v1/base",
  elysium: "https://rpc.elysium.kinetiq.xyz",
  tempo: "https://rpc.tempo.xyz",
};

function envRpc(network: string): string | undefined {
  const v = process.env[`XPAY_${network.toUpperCase()}_RPC`];
  return v && v.trim() ? v.trim() : undefined;
}

/** Solana RPC: XPAY_SOLANA_RPC, else the Xona proxy. */
export function solanaRpc(): string {
  return envRpc("solana") ?? SOLANA_DEFAULT_RPC;
}

/** EVM RPC for a network slug: XPAY_<NETWORK>_RPC, else the default. */
export function evmRpc(network: string): string | undefined {
  return envRpc(network) ?? EVM_DEFAULT_RPCS[network];
}
