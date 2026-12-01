/**
 * Guard's ledger: one row per payment Guard signs.
 *
 * THE RULE: a row is written BEFORE Guard signs. No row means Guard never
 * signed it. A row still `pending` means it might land: reconcile, never re-sign.
 *
 * The ledger is the truth about what Guard INTENDED. The chain is the truth
 * about what HAPPENED. Verification compares the two; the ledger never
 * overrides the chain.
 */
import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  index,
  numeric,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  primaryKey,
} from "drizzle-orm/pg-core";
import { PAYMENT_STATES, PaymentState } from "../../shared/enums";

export const payments = pgTable(
  "payments",
  {
    id: bigint("id", { mode: "bigint" })
      .primaryKey()
      .generatedAlwaysAsIdentity(),

    // ── what Guard signed ────────────────────────────────────────────────
    /** CAIP-2 id. Every unique rule is per network: testnet and mainnet never collide. */
    network: text("network").notNull(),
    sender: text("sender").notNull(),
    sponsor: text("sponsor").notNull(),
    recipient: text("recipient").notNull(),
    /** Sequence numbers are small and positive, so signed int8 is plenty. */
    nonce: bigint("nonce", { mode: "bigint" }).notNull(),
    /** Unix seconds, as signed into the transaction header. */
    expiry: bigint("expiry", { mode: "bigint" }).notNull(),
    /** numeric(39,0), not bigint: token amounts are u64, and Postgres int8 is SIGNED. */
    amount: numeric("amount", {
      precision: 39,
      scale: 0,
      mode: "bigint",
    }).notNull(),
    /** "CCD" or a PLT token id. */
    asset: text("asset").notNull(),
    /** What was bought, for the owner's statement. */
    resourceUrl: text("resource_url"),
    /** sha256 of the owner-signed mandate text that allowed this payment. */
    mandateSha256: text("mandate_sha256"),

    // ── what Guard concluded ─────────────────────────────────────────────
    state: text("state", { enum: PAYMENT_STATES })
      .notNull()
      .default(PaymentState.Pending),
    /** NULL until a receipt is accepted. Unknown at signing (it covers the sponsor's signature). */
    txHash: text("tx_hash"),
    /** Why it failed, when state = failed. */
    rejectTag: text("reject_tag"),
    /** The agent sent a receipt that didn't check out. A flag, not a state. */
    invalidReceipt: boolean("invalid_receipt").notNull().default(false),

    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    /** When the outcome became final. NULL while pending. */
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
  },
  (t) => [
    /** One receipt confirms at most one row (Option B's replay guard). */
    uniqueIndex("payments_tx_hash_uq")
      .on(t.network, t.txHash)
      .where(sql`${t.txHash} is not null`),

    /** At most one live row per sender and nonce. Expired rows step out, so their nonce can be reused. */
    uniqueIndex("payments_sender_nonce_uq")
      .on(t.network, t.sender, t.nonce)
      .where(sql`${t.state} <> 'expired'`),

    /** One payment in flight per agent, enforced by the database, not by code that two requests could race. */
    uniqueIndex("payments_one_pending_uq")
      .on(t.network, t.sender)
      .where(sql`${t.state} = 'pending'`),

    /** The spend-window query: this agent's payments since time T. */
    index("payments_sender_time_idx").on(t.sender, t.createdAt),

    /** Built from the same array as the type. sql.raw because DDL cannot take bound parameters. */
    check(
      "payments_state_check",
      sql`${t.state} in (${sql.raw(PAYMENT_STATES.map((s) => `'${s}'`).join(", "))})`,
    ),
    check("payments_amount_unsigned", sql`${t.amount} >= 0`),
    check("payments_nonce_positive", sql`${t.nonce} >= 1`),
  ],
);

export type PaymentRow = typeof payments.$inferSelect;
export type NewPayment = typeof payments.$inferInsert;

/**
 * The latest ACCEPTED owner-signed mandate per (owner, agent, network).
 * Only ever replaced by a HIGHER version: the replay guard lives in the WHERE of the upsert.
 */
export const mandates = pgTable(
  "mandates",
  {
    owner: text("owner").notNull(),
    agent: text("agent").notNull(),
    network: text("network").notNull(),
    version: bigint("version", { mode: "number" }).notNull(),
    mandateSha256: text("mandate_sha256").notNull(),
    /** The full envelope, verbatim: re-verified at startup, kept for audit. */
    envelope: text("envelope").notNull(),
    acceptedAt: timestamp("accepted_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.owner, t.agent, t.network] })],
);
export type MandateRow = typeof mandates.$inferSelect;
