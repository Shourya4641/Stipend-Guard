/**
 * Pure: the caller reads the finalized transaction and passes a normalized
 * view in. The summary has no nonce, so the nonce is NOT compared here.
 * Replayed receipts are stopped by the ledger's unique-hash rule instead.
 */

/** What Guard signed, from its own ledger. */
export type SignedPayment = {
  sender: string;
  sponsor: string;
  recipient: string;
  amount: bigint; // atomic units
  asset: string; // "CCD" or a PLT token id
};

/** A normalized view of the finalized summary. Built by the chain reader. */
export type OnChainOutcome =
  | { kind: "not-finalized" }
  | { kind: "unrecognized"; reason: string }
  | {
      kind: "rejected";
      sender: string;
      sponsor: string | undefined;
      rejectTag: string;
    }
  | {
      kind: "transferred";
      sender: string;
      sponsor: string | undefined;
      recipient: string;
      amount: bigint;
      asset: string;
    };

export type Verdict =
  | { state: "not-finalized" }
  | { state: "confirmed" }
  | { state: "failed"; rejectTag: string } // content unverifiable; nothing moved
  | { state: "foreign"; mismatch: string }; // ALARM: not what Guard signed

export function verifyLanded(
  signed: SignedPayment,
  onChain: OnChainOutcome,
): Verdict {
  if (onChain.kind === "not-finalized") return { state: "not-finalized" };

  // A receipt that points at something that isn't a payment from an account.
  if (onChain.kind === "unrecognized")
    return { state: "foreign", mismatch: onChain.reason };

  // Both outcomes carry these two: check them first, for success AND reject.
  if (onChain.sender !== signed.sender)
    return { state: "foreign", mismatch: "sender" };
  if (onChain.sponsor !== signed.sponsor)
    return { state: "foreign", mismatch: "sponsor" };

  // Rejected: only sender and sponsor are visible. Nothing moved, and our
  // nonce is used, so our payment can never land.
  if (onChain.kind === "rejected")
    return { state: "failed", rejectTag: onChain.rejectTag };

  // Succeeded: every visible field must match exactly.
  if (onChain.recipient !== signed.recipient)
    return { state: "foreign", mismatch: "recipient" };
  if (onChain.amount !== signed.amount)
    return { state: "foreign", mismatch: "amount" };
  if (onChain.asset !== signed.asset)
    return { state: "foreign", mismatch: "asset" };

  return { state: "confirmed" };
}
