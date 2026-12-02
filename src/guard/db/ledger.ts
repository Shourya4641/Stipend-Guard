/**
 * Guard's ledger operations.
 *
 * ORDERING RULE: recordIntent() runs BEFORE Guard signs. No row means Guard
 * never signed it. A pending row means it might land: reconcile, never re-sign.
 */
import { and, eq, gte, inArray, sql, desc } from "drizzle-orm";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import * as schema from "./schema";
import { payments, type NewPayment, type PaymentRow } from "./schema";
import { PaymentState, SPENT_STATES } from "../../shared/enums";

/** Any Drizzle Postgres instance: postgres.js in production, PGlite in tests. */
export type LedgerDb = PgDatabase<PgQueryResultHKT, typeof schema>;

/** What Guard knows at signing time. state/tx_hash/resolved_at are not the caller's to set. */
export type IntentInput = Omit<
  NewPayment,
  | "id"
  | "state"
  | "txHash"
  | "rejectTag"
  | "invalidReceipt"
  | "createdAt"
  | "resolvedAt"
>;

export type IntentResult =
  | { ok: true; row: PaymentRow }
  /** One payment in flight per agent. Normal: tell the agent to retry later. */
  | { ok: false; reason: "payment_in_flight"; retryableLater: true }
  /** A LIVE row already holds this nonce. Guard's own bug: alarm, don't retry. */
  | { ok: false; reason: "nonce_in_use"; alarm: true };

/** Final states only: resolve can never move a row back to pending. */
export type FinalState = Exclude<PaymentState, "pending">;

/**
 * Which constraint a unique violation hit, or undefined if it wasn't one.
 */
export function uniqueViolation(err: unknown): string | undefined {
  const cause = (err as { cause?: { code?: string; message?: string } })?.cause;
  if (cause?.code !== "23505") return undefined;
  return String(cause.message).match(/payments_[a-z_]+_uq/)?.[0];
}

export function createLedger(db: LedgerDb) {
  return {
    /** Write the intent BEFORE signing. */
    async recordIntent(input: IntentInput): Promise<IntentResult> {
      try {
        const [row] = await db.insert(payments).values(input).returning();
        return { ok: true, row: row! };
      } catch (err) {
        const hit = uniqueViolation(err);
        if (hit === "payments_one_pending_uq") {
          return {
            ok: false,
            reason: "payment_in_flight",
            retryableLater: true,
          };
        }
        if (hit === "payments_sender_nonce_uq") {
          return { ok: false, reason: "nonce_in_use", alarm: true };
        }
        // Database down, or a violation we don't recognise: an accident.
        // Throwing means the caller never reaches the signing step.
        throw err;
      }
    },

    /**
     * Move a row out of pending. THE ROW COUNT IS THE ANSWER.
     * `state = 'pending'` is in the WHERE, so this is a compare-and-set:
     * true = you won; false = someone else already resolved it (or no such row),
     * and NOTHING was written, not even the extra fields.
     *
     * Known gap: a reused tx_hash would throw here (payments_tx_hash_uq). //!
     * Handled when verifyLanded is wired to the ledger.
     */
    async resolve(
      id: bigint,
      state: FinalState,
      extras: {
        txHash?: string;
        rejectTag?: string;
        invalidReceipt?: boolean;
      } = {},
    ): Promise<boolean> {
      const rows = await db
        .update(payments)
        .set({
          state,
          resolvedAt: new Date(),
          // Only fields the caller passed. undefined means "leave as is".
          ...(extras.txHash !== undefined && { txHash: extras.txHash }),
          ...(extras.rejectTag !== undefined && {
            rejectTag: extras.rejectTag,
          }),
          ...(extras.invalidReceipt !== undefined && {
            invalidReceipt: extras.invalidReceipt,
          }),
        })
        .where(
          and(eq(payments.id, id), eq(payments.state, PaymentState.Pending)),
        )
        .returning({ id: payments.id });
      return rows.length === 1;
    },

    /** The agent's in-flight payment, if any. The unique index allows at most one. */
    async pendingFor(
      network: string,
      sender: string,
    ): Promise<PaymentRow | undefined> {
      const [row] = await db
        .select()
        .from(payments)
        .where(
          and(
            eq(payments.network, network),
            eq(payments.sender, sender),
            eq(payments.state, PaymentState.Pending),
          ),
        )
        .limit(1);
      return row;
    },

    /** Total counting against the window: SPENT_STATES, this agent, created at or after `since`. */
    async spentSince(
      network: string,
      sender: string,
      asset: string,
      since: Date,
    ): Promise<bigint> {
      const [row] = await db
        .select({
          // coalesce: no rows gives 0, not NULL (BigInt(null) would throw).
          total: sql<bigint>`coalesce(sum(${payments.amount}), 0)`.mapWith(
            BigInt,
          ),
        })
        .from(payments)
        .where(
          and(
            eq(payments.network, network),
            eq(payments.sender, sender),
            eq(payments.asset, asset),
            gte(payments.createdAt, since),
            inArray(payments.state, [...SPENT_STATES]),
          ),
        );
      return row?.total ?? 0n;
    },

    /** The owner's statement: this agent's most recent payments, newest first. */
    async recent(
      network: string,
      sender: string,
      limit = 50,
    ): Promise<PaymentRow[]> {
      return db
        .select()
        .from(payments)
        .where(and(eq(payments.network, network), eq(payments.sender, sender)))
        .orderBy(desc(payments.id))
        .limit(limit);
    },
  };
}

export type Ledger = ReturnType<typeof createLedger>;
