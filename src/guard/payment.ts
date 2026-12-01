/**
 * Guard builds and signs the payment ITSELF, instead of calling the
 * x402 client's createPaymentPayload. That way Guard picks the FINALIZED nonce
 * and its own expiry, and can record the intent from the unsigned transaction
 * BEFORE signing.
 */
import {
  AccountAddress,
  Cbor,
  CborAccountAddress,
  CcdAmount,
  SequenceNumber,
  TokenAmount,
  TokenId,
  TokenOperationType,
  TransactionExpiry,
  type AccountSigner,
} from "@concordium/web-sdk";
import { Transaction } from "@concordium/web-sdk/transactions";
import type { IntentInput } from "./db/ledger";

/** The facilitator refuses expiries more than 600 s ahead. */
export const FACILITATOR_MAX_EXPIRY_SECONDS = 600n;
/** Same 5 s safety margin the x402 client uses. */
export const EXPIRY_MARGIN_SECONDS = 5n;

export type PaymentTerms = {
  network: string;
  payTo: string;
  amount: bigint; // atomic units
  asset: string;
  feePayer: string;
  maxTimeoutSeconds: bigint;
  /** The seller's claimed identity (402 extra.agentBadge). */
  payeeBadge?: string;
  resourceUrl?: string;
};

export const isCcd = (asset: string) => asset.toUpperCase() === "CCD";

/**
 * Expiry Guard signs with.
 */
export function expiryFor(
  nowSeconds: bigint,
  maxTimeoutSeconds: bigint,
): bigint {
  const window =
    maxTimeoutSeconds < FACILITATOR_MAX_EXPIRY_SECONDS
      ? maxTimeoutSeconds
      : FACILITATOR_MAX_EXPIRY_SECONDS;
  const offset = window - EXPIRY_MARGIN_SECONDS;
  if (offset <= 0n)
    throw new Error(
      `maxTimeoutSeconds ${maxTimeoutSeconds} leaves no time to settle`,
    );
  return nowSeconds + offset;
}

/** The ledger row Guard writes BEFORE signing. */
export function intentFor(
  terms: PaymentTerms,
  sender: string,
  nonce: bigint,
  expiry: bigint,
  mandateSha256?: string,
): IntentInput {
  return {
    network: terms.network,
    sender,
    sponsor: terms.feePayer,
    recipient: terms.payTo,
    nonce,
    expiry,
    amount: terms.amount,
    asset: terms.asset,
    resourceUrl: terms.resourceUrl,
    mandateSha256,
  };
}

/** Pure: builds the UNSIGNED sponsored transaction. */
export function buildPayment(args: {
  terms: PaymentTerms;
  sender: AccountAddress.Type;
  nonce: bigint;
  expiry: bigint;
  decimals?: number;
}) {
  const { terms, sender } = args;
  const metadata = {
    sender,
    nonce: SequenceNumber.create(args.nonce),
    expiry: TransactionExpiry.fromEpochSeconds(Number(args.expiry)),
  };
  const sponsor = AccountAddress.fromBase58(terms.feePayer);
  const recipient = AccountAddress.fromBase58(terms.payTo);

  if (isCcd(terms.asset)) {
    return Transaction.transfer({
      toAddress: recipient,
      amount: CcdAmount.fromMicroCcd(terms.amount),
    })
      .addMetadata(metadata)
      .addSponsor(sponsor)
      .build();
  }

  if (args.decimals === undefined)
    throw new Error(`decimals required for ${terms.asset}`);
  const ops = [
    {
      [TokenOperationType.Transfer]: {
        amount: TokenAmount.create(terms.amount, args.decimals),
        recipient: CborAccountAddress.fromAccountAddress(recipient),
        memo: undefined,
      },
    },
  ];
  return Transaction.tokenUpdate({
    tokenId: TokenId.fromString(terms.asset),
    operations: Cbor.encode(ops),
  })
    .addMetadata(metadata)
    .addSponsor(sponsor)
    .build();
}

/** Sign as SENDER only, and wrap in the x402 Concordium payload shape. */
export async function signPayment(
  signable: ReturnType<typeof buildPayment>,
  signer: AccountSigner,
) {
  const signed = await Transaction.sign(
    signable as Transaction.Signable,
    signer,
  );
  return { signedTransaction: toJsonSafe(Transaction.toJSON(signed)) };
}

function toJsonSafe(value: unknown): unknown {
  if (typeof value === "bigint") {
    return value > BigInt(Number.MAX_SAFE_INTEGER) ||
      value < BigInt(Number.MIN_SAFE_INTEGER)
      ? value.toString()
      : Number(value);
  }

  if (Array.isArray(value)) return value.map(toJsonSafe);

  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, toJsonSafe(v)]),
    );
  }

  return value;
}
