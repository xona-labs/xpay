/**
 * x402 v2 `exact` payments over Permit2 (`extra.assetTransferMethod: "permit2"`).
 *
 * Used for tokens without EIP-3009, e.g. Elysium's canonical USDC (an Arbitrum
 * StandardArbERC20: EIP-2612 permit, no transferWithAuthorization). The payer
 * signs a Permit2 witness transfer to the x402ExactPermit2Proxy; the facilitator
 * submits it and pays gas. If the payer has not approved Permit2 yet, an
 * EIP-2612 permit to Permit2 rides along in the `eip2612GasSponsoring`
 * extension so the first payment needs no on-chain approval either.
 *
 * Signing is delegated to @x402/evm's stock client scheme, the same code the
 * reference facilitators verify against, so xPay never hand-rolls the Permit2
 * witness typed data.
 */

import { Contract, type Wallet } from "ethers";
import { ExactEvmScheme } from "@x402/evm/exact/client";
import type { PaymentRequirement } from "../types.js";

export function isPermit2Requirement(req: PaymentRequirement): boolean {
  return (req.extra as { assetTransferMethod?: unknown } | undefined)?.assetTransferMethod === "permit2";
}

export interface BuildPermit2PaymentArgs {
  address: string;
  /** xPay signer's EIP-712 signer (ethers-style: no EIP712Domain in `types`, primary type inferred). */
  signTypedData: (typedData: {
    domain: Record<string, unknown>;
    types: Record<string, Array<{ name: string; type: string }>>;
    message: Record<string, unknown>;
  }) => Promise<string>;
  /** Provider-connected ethers wallet, for the allowance/nonce reads the permit needs. */
  evmWallet?: Wallet;
  requirement: PaymentRequirement;
}

export async function buildPermit2PaymentHeader(args: BuildPermit2PaymentArgs): Promise<string> {
  const req = args.requirement;
  const provider = args.evmWallet?.provider ?? undefined;

  const signer = {
    address: args.address as `0x${string}`,
    async signTypedData(msg: {
      domain: Record<string, unknown>;
      types: Record<string, unknown>;
      primaryType: string;
      message: Record<string, unknown>;
    }): Promise<`0x${string}`> {
      // ethers infers the primary type and rejects an explicit EIP712Domain.
      const { EIP712Domain: _omit, ...types } = msg.types as Record<string, Array<{ name: string; type: string }>>;
      void _omit;
      return (await args.signTypedData({ domain: msg.domain, types, message: msg.message })) as `0x${string}`;
    },
    ...(provider
      ? {
          async readContract(a: { address: `0x${string}`; abi: readonly unknown[]; functionName: string; args?: readonly unknown[] }) {
            const c = new Contract(a.address, a.abi as never, provider);
            return c.getFunction(a.functionName).staticCall(...(a.args ?? []));
          },
        }
      : {}),
  };

  const requirements = {
    scheme: req.scheme || "exact",
    network: req.network as `${string}:${string}`,
    asset: req.asset,
    amount: req.amount ?? "0",
    payTo: req.payTo,
    maxTimeoutSeconds: req.maxTimeoutSeconds ?? 300,
    extra: req.extra ?? {},
  };

  const scheme = new ExactEvmScheme(signer);
  // Offer EIP-2612 gas sponsoring: the scheme only uses it when the payer has
  // no Permit2 allowance and the token domain (extra.name/version) is known.
  // A facilitator that doesn't sponsor simply ignores the extension.
  const partial = await scheme.createPaymentPayload(2, requirements as never, {
    extensions: { eip2612GasSponsoring: {} },
  } as never);

  const envelope = {
    x402Version: 2,
    accepted: requirements,
    payload: partial.payload,
    ...(partial.extensions && Object.keys(partial.extensions).length ? { extensions: partial.extensions } : {}),
  };
  return Buffer.from(JSON.stringify(envelope), "utf8").toString("base64");
}
