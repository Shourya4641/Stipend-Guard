/**
 * Guard's policy: may Guard sign THIS payment under THIS mandate?
 */

/** Caps for one asset. Atomic units: the same number means different money per token. */
export type MandateAsset = {
  asset: string; // "CCD" or a PLT token id
  maxPerPayment: bigint;
  windowCap: bigint;
};

/** The owner's signed letter. Signature checking and version checks happen when it's ACCEPTED, not here. */
export type Mandate = {
  version: number;
  owner: string;
  agent: string;
  network: string;
  validUntil: bigint; // unix seconds
  windowSeconds: bigint;
  assets: MandateAsset[];
  /** Who may be paid. Required, no default: the OWNER decides. */
  payees: "registered-only" | "any";
};

/** What the agent is asking Guard to pay. */
export type PaymentRequest = {
  network: string;
  agent: string;
  asset: string;
  amount: bigint; // atomic units
};

export type RefusalReason =
  | "mandate_wrong_agent"
  | "mandate_wrong_network"
  | "mandate_expired"
  | "asset_not_allowed"
  | "zero_amount"
  | "per_payment_cap"
  | "window_cap";

export type Decision =
  | { allowed: true; caps: MandateAsset }
  | {
      allowed: false;
      reason: RefusalReason;
      retryableLater: boolean;
      detail: string;
    };

const refuse = (
  reason: RefusalReason,
  detail: string,
  retryableLater = false,
): Decision => ({
  allowed: false,
  reason,
  retryableLater,
  detail,
});

/** Where the spend window starts, for ledger.spentSince. */
export function windowStart(mandate: Mandate, nowSeconds: bigint): Date {
  return new Date(Number(nowSeconds - mandate.windowSeconds) * 1000);
}

export function decide(
  payment: PaymentRequest,
  mandate: Mandate,
  spentInWindow: bigint,
  nowSeconds: bigint,
): Decision {
  // ── Is this letter even about this payment? Checked before any amount.
  if (mandate.agent !== payment.agent) {
    return refuse("mandate_wrong_agent", `mandate is for ${mandate.agent}`);
  }
  if (mandate.network !== payment.network) {
    return refuse("mandate_wrong_network", `mandate is for ${mandate.network}`);
  }
  // Inclusive: valid AT validUntil, expired one second after.
  if (nowSeconds > mandate.validUntil) {
    return refuse("mandate_expired", `valid until ${mandate.validUntil}`);
  }

  // ── Is this asset allowed, and which caps apply? Its OWN caps, never another asset's.
  const caps = mandate.assets.find((a) => a.asset === payment.asset);
  if (!caps)
    return refuse(
      "asset_not_allowed",
      `${payment.asset} is not in the mandate`,
    );

  // ── The amounts.
  if (payment.amount === 0n) return refuse("zero_amount", "nothing to pay");

  if (payment.amount > caps.maxPerPayment) {
    // Not retryable: the same payment will be just as big later.
    return refuse(
      "per_payment_cap",
      `${payment.amount} > ${caps.maxPerPayment}`,
    );
  }

  // The actual spend limit: a per-payment cap alone is not one.
  if (spentInWindow + payment.amount > caps.windowCap) {
    // Retryable: budget returns as old payments age out of the window.
    return refuse(
      "window_cap",
      `${spentInWindow} spent + ${payment.amount} > ${caps.windowCap}`,
      true,
    );
  }

  return { allowed: true, caps };
}
