export const PaymentState = {
  /** Signed, outcome unknown. Counts against the window. Never re-sign. */
  Pending: "pending",
  /** Never landed and can't now. Its nonce is free again. */
  Expired: "expired",
  /** Landed, ours, succeeded. */
  Confirmed: "confirmed",
  /** Landed, ours, rejected. Nothing moved. */
  Failed: "failed",
  /** Our nonce was used, but no usable receipt to check it against. */
  LandedUnverified: "landed_unverified",
  /** Our nonce was used by something Guard never signed. ALARM. */
  Foreign: "foreign",
} as const;

export type PaymentState = (typeof PaymentState)[keyof typeof PaymentState];

/** Non-empty tuple, because Drizzle's text({ enum }) needs one. */
export const PAYMENT_STATES = Object.values(PaymentState) as [
  PaymentState,
  ...PaymentState[],
];

/**
 * States whose amount counts against the owner's spend window.
 *   pending           might land          → count
 *   confirmed         moved               → count
 *   landed_unverified our nonce was used  → count (unproven, so assume spent)
 *   foreign           key leaked          → count (and freeze the agent)
 *   expired / failed  proven not to move  → don't count
 */
export const SPENT_STATES: readonly PaymentState[] = [
  PaymentState.Pending,
  PaymentState.Confirmed,
  PaymentState.LandedUnverified,
  PaymentState.Foreign,
];
