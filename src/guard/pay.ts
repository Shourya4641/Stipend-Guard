/**
 * The /pay flow. ORDER IS A SAFETY PROPERTY:
 *   1 mandate → 2 finalized facts → 3 settle previous → 4 spentSince → 5 decide
 *   → 5b payee → 6 build → 7 recordIntent → 8 sign
 *   decide BEFORE record: a refusal writes no row.  record BEFORE sign: no signature without a row.
 */
import { AccountAddress } from "@concordium/web-sdk";
import { classify } from "../shared/classify";
import { verifyLanded, type OnChainOutcome } from "../shared/verify";
import { decide, windowStart, type Mandate } from "./policy";
import {
  buildPayment,
  expiryFor,
  intentFor,
  isCcd,
  type PaymentTerms,
} from "./payment";
import { uniqueViolation, type Ledger } from "./db/ledger";
import type { PaymentRow } from "./db/schema";
import type { FinalizedFacts } from "./chain";
import type { PayeeChecker } from "./payee";

export type TraceStep = { step: string; ok: boolean; detail: string };

export type DecisionRecord = {
  at: string;
  payTo: string;
  amount: string;
  asset: string;
  resourceUrl?: string;
  ok: boolean;
  paymentId?: string;
  reason?: string;
  trace: TraceStep[];
};

export type PayDeps = {
  mandates: {
    forAgent(
      network: string,
      agent: string,
    ): Promise<{ mandate: Mandate; sha256: string } | undefined>;
  };
  chain: {
    readFinalizedFacts(account: AccountAddress.Type): Promise<FinalizedFacts>;
    readOutcome(hash: string): Promise<OnChainOutcome>;
    tokenDecimals(asset: string): Promise<number>;
  };
  ledger: Ledger;
  /** Holds the agent's key. The ONLY dependency that can sign. */
  signer: {
    address: string;
    sign(signable: ReturnType<typeof buildPayment>): Promise<unknown>;
  };
  payees: PayeeChecker;
  nowSeconds: () => bigint;
  /** Optional: told about every decision (paid or refused). Logs and the live panel use it. */
  onDecision?: (d: DecisionRecord) => void;
  /** The network this Guard serves (CAIP-2). */
  network: string;
};

export type PayRequest = {
  terms: PaymentTerms;
  /** The agent's receipt for its PREVIOUS payment */
  previousReceipt?: string;
};

export type PayOutcome =
  | { ok: true; paymentId: string; payload: unknown }
  | {
      ok: false;
      reason: string;
      retryableLater: boolean;
      alarm?: true;
      detail?: string;
    };
export type PayResult = PayOutcome & { trace: TraceStep[] };

type Note = (step: string, ok: boolean, detail: string) => void;

const refuse = (
  reason: string,
  retryableLater: boolean,
  detail?: string,
  alarm?: true,
): PayOutcome => ({
  ok: false,
  reason,
  retryableLater,
  ...(detail && { detail }),
  ...(alarm && { alarm }),
});
const isNotFound = (err: unknown) =>
  (err as { code?: string })?.code === "NOT_FOUND";
const short = (s: string, n = 10) => `${s.slice(0, n)}…`;
const signedOf = (row: PaymentRow) => ({
  sender: row.sender,
  sponsor: row.sponsor,
  recipient: row.recipient,
  amount: row.amount,
  asset: row.asset,
});

export function createPayService(deps: PayDeps) {
  const { ledger, chain } = deps;

  /**
   * Our nonce LANDED: resolve it using the receipt if it checks out.
   */
  async function resolveLanded(
    pending: PaymentRow,
    receipt?: string,
  ): Promise<string> {
    // Only the writer whose UPDATE matched `state = 'pending'` may describe the outcome.
    const settle = async (
      state: Parameters<Ledger["resolve"]>[1],
      extras: Parameters<Ledger["resolve"]>[2],
      said: string,
    ) =>
      (await ledger.resolve(pending.id, state, extras))
        ? said
        : `#${pending.id} already resolved by another writer`;

    if (!receipt)
      return settle(
        "landed_unverified",
        {},
        `#${pending.id} landed_unverified (no receipt)`,
      );

    let outcome: OnChainOutcome;
    try {
      outcome = await chain.readOutcome(receipt);
    } catch (err) {
      if (!isNotFound(err)) throw err; // the node is down: an accident
      return settle(
        "landed_unverified",
        { invalidReceipt: true },
        `#${pending.id} landed_unverified (receipt ${short(receipt)} not on chain)`,
      );
    }

    const verdict = verifyLanded(signedOf(pending), outcome);
    try {
      if (verdict.state === "confirmed") {
        return await settle(
          "confirmed",
          { txHash: receipt },
          `#${pending.id} confirmed on chain (${short(receipt)})`,
        );
      }
      if (verdict.state === "failed") {
        return await settle(
          "failed",
          { txHash: receipt, rejectTag: verdict.rejectTag },
          `#${pending.id} failed on chain: ${verdict.rejectTag}`,
        );
      }
      // A mismatch discredits the RECEIPT, not the chain: not proof of "foreign".
      return await settle(
        "landed_unverified",
        { invalidReceipt: true },
        `#${pending.id} landed_unverified (receipt didn't match what Guard signed)`,
      );
    } catch (err) {
      if (uniqueViolation(err) !== "payments_tx_hash_uq") throw err;
      return settle(
        "landed_unverified",
        { invalidReceipt: true },
        `#${pending.id} landed_unverified (receipt already used by another payment)`,
      );
    }
  }

  /** Step 3. A refusal if the agent must wait, or null once the slot is clear. */
  async function settlePrevious(
    pending: PaymentRow,
    facts: FinalizedFacts,
    note: Note,
    receipt?: string,
  ): Promise<PayOutcome | null> {
    const state = classify({
      ourNonce: pending.nonce,
      finalNext: facts.finalNext,
      finalizedTime: facts.finalizedTime,
      ourExpiry: pending.expiry,
    });
    switch (state) {
      case "pending":
        note(
          "previous",
          false,
          `#${pending.id} (nonce ${pending.nonce}) still in flight`,
        );
        return refuse(
          "payment_in_flight",
          true,
          `nonce ${pending.nonce} is not final yet`,
        );
      case "inconsistent":
        note(
          "previous",
          false,
          `ALARM: ledger nonce ${pending.nonce} is ahead of chain ${facts.finalNext}`,
        );
        return refuse(
          "guard_inconsistent",
          false,
          `ledger nonce ${pending.nonce}, chain ${facts.finalNext}`,
          true,
        );
      case "expired": {
        const won = await ledger.resolve(pending.id, "expired");
        note(
          "previous",
          true,
          won
            ? `#${pending.id} expired by chain time; nonce ${pending.nonce} is free again`
            : `#${pending.id} already resolved by another writer`,
        );
        return null;
      }
      case "landed":
        note("previous", true, await resolveLanded(pending, receipt));
        return null;
    }
  }

  return {
    async pay(req: PayRequest): Promise<PayResult> {
      const { terms } = req;
      const trace: TraceStep[] = [];
      const note: Note = (step, ok, detail) => trace.push({ step, ok, detail });
      const finish = (o: PayOutcome): PayResult => {
        deps.onDecision?.({
          at: new Date().toISOString(),
          payTo: terms.payTo,
          amount: terms.amount.toString(),
          asset: terms.asset,
          resourceUrl: terms.resourceUrl,
          ok: o.ok,
          ...(o.ok ? { paymentId: o.paymentId } : { reason: o.reason }),
          trace,
        });
        return { ...o, trace };
      };

      const agent = deps.signer.address;
      const sender = AccountAddress.fromBase58(agent);

      // 1. The owner-signed mandate.
      const active = await deps.mandates.forAgent(terms.network, agent);
      if (!active) {
        note("mandate", false, "no owner-signed mandate accepted yet");
        return finish(
          refuse(
            "no_valid_mandate",
            false,
            "no owner-signed mandate accepted yet",
          ),
        );
      }
      const { mandate } = active;
      note(
        "mandate",
        true,
        `v${mandate.version} (${short(active.sha256)}), payees: ${mandate.payees}`,
      );

      // 2. Finalized facts.
      const facts = await chain.readFinalizedFacts(sender);
      note("chain", true, `finalized next nonce ${facts.finalNext}`);

      // 3. Settle the previous payment first.
      const pending = await ledger.pendingFor(terms.network, agent);
      if (pending) {
        const wait = await settlePrevious(
          pending,
          facts,
          note,
          req.previousReceipt,
        );
        if (wait) return finish(wait);
      }

      // 4 + 5. Spend in the window, then the policy.
      const now = deps.nowSeconds();
      const spent = await ledger.spentSince(
        terms.network,
        agent,
        terms.asset,
        windowStart(mandate, now),
      );
      const decision = decide(
        {
          network: terms.network,
          agent,
          asset: terms.asset,
          amount: terms.amount,
        },
        mandate,
        spent,
        now,
      );
      if (!decision.allowed) {
        note("policy", false, `${decision.reason}: ${decision.detail}`);
        return finish(
          refuse(decision.reason, decision.retryableLater, decision.detail),
        );
      }
      note(
        "policy",
        true,
        `${terms.amount} ${terms.asset} ≤ ${decision.caps.maxPerPayment}/payment · window ${spent + terms.amount}/${decision.caps.windowCap}`,
      );

      // 5b. The payee's identity, if the owner asked for it.
      if (mandate.payees === "registered-only") {
        const v = await deps.payees.check(terms.payTo, terms.payeeBadge);
        if (!v.ok) {
          note("payee", false, `${v.reason}: ${v.detail}`);
          return finish(refuse(v.reason, v.retryableLater, v.detail));
        }
        note(
          "payee",
          true,
          `badge ${terms.payeeBadge} = registered agent #${v.tokenId}; its wallet IS payTo`,
        );
      } else {
        note("payee", true, "not checked (mandate allows any payee)");
      }

      // 6. Build the UNSIGNED transaction.
      let expiry: bigint;
      try {
        expiry = expiryFor(now, terms.maxTimeoutSeconds);
      } catch (err) {
        note("build", false, (err as Error).message);
        return finish(refuse("terms_unusable", false, (err as Error).message));
      }
      const decimals = isCcd(terms.asset)
        ? undefined
        : await chain.tokenDecimals(terms.asset);
      const signable = buildPayment({
        terms,
        sender,
        nonce: facts.finalNext,
        expiry,
        decimals,
      });
      note(
        "build",
        true,
        `nonce ${facts.finalNext}, expires in ${expiry - now}s`,
      );

      // 7. Record BEFORE signing.
      const recorded = await ledger.recordIntent(
        intentFor(terms, agent, facts.finalNext, expiry, active.sha256),
      );
      if (!recorded.ok) {
        note("record", false, recorded.reason);
        return finish(
          recorded.reason === "payment_in_flight"
            ? refuse(
                "payment_in_flight",
                true,
                "another payment started at the same moment",
              )
            : refuse(
                "nonce_in_use",
                false,
                `nonce ${facts.finalNext} already held by a live row`,
                true,
              ),
        );
      }
      note("record", true, `intent #${recorded.row.id} written BEFORE signing`);

      // 8. Only now does a signature exist.
      const payload = await deps.signer.sign(signable);
      note("sign", true, "signed by Guard: the agent never sees the key");
      return finish({
        ok: true,
        paymentId: recorded.row.id.toString(),
        payload,
      });
    },

    /**
     * POST /receipt: the agent reports its hash RIGHT AFTER settling.
     * Guard checks it on chain now, so confirmations don't wait for the next /pay.
     */
    async reportReceipt(
      receipt: string,
    ): Promise<{ resolved: boolean; detail: string }> {
      const agent = deps.signer.address;
      const pending = await ledger.pendingFor(deps.network, agent);
      if (!pending)
        return {
          resolved: false,
          detail: "no pending payment to attach a receipt to",
        };

      const facts = await chain.readFinalizedFacts(
        AccountAddress.fromBase58(agent),
      );
      switch (
        classify({
          ourNonce: pending.nonce,
          finalNext: facts.finalNext,
          finalizedTime: facts.finalizedTime,
          ourExpiry: pending.expiry,
        })
      ) {
        case "landed":
          return {
            resolved: true,
            detail: await resolveLanded(pending, receipt),
          };
        case "expired": {
          const won = await ledger.resolve(pending.id, "expired");
          return {
            resolved: won,
            detail: won
              ? `#${pending.id} expired (the receipt can't be for it)`
              : `#${pending.id} already resolved`,
          };
        }
        case "pending":
          return {
            resolved: false,
            detail: `#${pending.id} not final yet: keep the receipt, send it with the next /pay`,
          };
        case "inconsistent":
          return {
            resolved: false,
            detail: `ALARM: ledger nonce ${pending.nonce} is ahead of chain ${facts.finalNext}`,
          };
      }
    },

    /**
     * One reconciler pass (the server runs it every 30 s). Resolves what the chain has
     * decided, WITHOUT a receipt:
     *   expired → resolved immediately (no receipt is coming)
     *   landed  → resolved only after a grace period, so the agent's receipt can win first
     *   pending → left alone;  inconsistent → reported, never "fixed"
     */
    async reconcileOnce(graceSeconds = 120n): Promise<string[]> {
      const agent = deps.signer.address;
      const pending = await ledger.pendingFor(deps.network, agent);
      if (!pending) return []; // the common case: one database query, no chain reads

      const facts = await chain.readFinalizedFacts(
        AccountAddress.fromBase58(agent),
      );
      switch (
        classify({
          ourNonce: pending.nonce,
          finalNext: facts.finalNext,
          finalizedTime: facts.finalizedTime,
          ourExpiry: pending.expiry,
        })
      ) {
        case "expired": {
          const won = await ledger.resolve(pending.id, "expired");
          return won
            ? [`#${pending.id} expired by chain time; budget released`]
            : [];
        }
        case "landed": {
          const ageSeconds =
            deps.nowSeconds() -
            BigInt(Math.floor(pending.createdAt.getTime() / 1000));
          if (ageSeconds < graceSeconds) return []; // the agent's receipt gets the first chance
          return [await resolveLanded(pending)]; // no receipt came: landed_unverified, still counts as spent
        }
        case "inconsistent":
          return [
            `ALARM: ledger nonce ${pending.nonce} is ahead of chain ${facts.finalNext}`,
          ];
        case "pending":
          return [];
      }
    },
  };
}

export type PayService = ReturnType<typeof createPayService>;
