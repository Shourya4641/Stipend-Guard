/**
 * Pure: no chain calls, no clock.
 */
export type ClassifyInput = {
  /** The nonce Guard put in the signed transaction. */
  ourNonce: bigint;
  /** The account's next nonce at the LAST FINALIZED block. */
  finalNext: bigint;
  /** Timestamp (unix seconds) of the last finalized block. Chain time, not our clock. */
  finalizedTime: bigint;
  /** The expiry (unix seconds) Guard put in the signed transaction. */
  ourExpiry: bigint;
};

export type GuardState = "pending" | "expired" | "landed" | "inconsistent";

export function classify(input: ClassifyInput): GuardState {
  const { ourNonce, finalNext, finalizedTime, ourExpiry } = input;

  // The display moved past our ticket: some transaction with our nonce is final.
  if (finalNext > ourNonce) return "landed";

  // The display is behind our ticket: Guard signed a nonce while an earlier one
  // was unresolved.
  if (finalNext < ourNonce) return "inconsistent";

  // Chain time is past our deadline: it can never be included.
  if (finalizedTime > ourExpiry) return "expired";

  // Not final, still inside its window. It might still land. Never re-sign.
  return "pending";
}
