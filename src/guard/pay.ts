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
import { PayeeChecker } from "./payee";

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
  /** Holds the agent's key. */
  signer: {
    address: string;
    sign(signable: ReturnType<typeof buildPayment>): Promise<unknown>;
  };
  payees: PayeeChecker;
  nowSeconds: () => bigint;
};

export type PayRequest = {
  terms: PaymentTerms;
  /** The agent's receipt for its PREVIOUS payment. */
  previousReceipt?: string;
};

export type PayResult =
  | { ok: true; paymentId: string; payload: unknown }
  | {
      ok: false;
      reason: string;
      retryableLater: boolean;
      alarm?: true;
      detail?: string;
    };

const refuse = (
  reason: string,
  retryableLater: boolean,
  detail?: string,
  alarm?: true,
): PayResult => ({
  ok: false,
  reason,
  retryableLater,
  ...(detail && { detail }),
  ...(alarm && { alarm }),
});

const isNotFound = (err: unknown) =>
  (err as { code?: string })?.code === "NOT_FOUND";

const signedOf = (row: PaymentRow) => ({
  sender: row.sender,
  sponsor: row.sponsor,
  recipient: row.recipient,
  amount: row.amount,
  asset: row.asset,
});

export function createPayService(deps: PayDeps) {
  const { ledger, chain } = deps;

  /** The nonce LANDED. Use the receipt if it checks out; otherwise landed_unverified. */
  async function resolveLanded(
    pending: PaymentRow,
    receipt?: string,
  ): Promise<void> {
    if (!receipt) {
      await ledger.resolve(pending.id, "landed_unverified");
      return;
    }

    let outcome: OnChainOutcome;
    try {
      outcome = await chain.readOutcome(receipt);
    } catch (err) {
      if (isNotFound(err)) {
        await ledger.resolve(pending.id, "landed_unverified", {
          invalidReceipt: true,
        });
        return;
      }
      throw err; // the node is down: an accident
    }

    const verdict = verifyLanded(signedOf(pending), outcome);
    try {
      if (verdict.state === "confirmed") {
        await ledger.resolve(pending.id, "confirmed", { txHash: receipt });
      } else if (verdict.state === "failed") {
        await ledger.resolve(pending.id, "failed", {
          txHash: receipt,
          rejectTag: verdict.rejectTag,
        });
      } else {
        // A mismatch discredits the RECEIPT, not the chain: not proof of "foreign".
        // True foreign detection comes with the verifyLanded rework.
        await ledger.resolve(pending.id, "landed_unverified", {
          invalidReceipt: true,
        });
      }
    } catch (err) {
      // That hash is already filed under another row: a replayed receipt (Option B's guard).
      if (uniqueViolation(err) === "payments_tx_hash_uq") {
        await ledger.resolve(pending.id, "landed_unverified", {
          invalidReceipt: true,
        });
        return;
      }
      throw err;
    }
  }

  /** Step 3. Returns a refusal if the agent must wait, or null once the slot is clear. */
  async function settlePrevious(
    pending: PaymentRow,
    facts: FinalizedFacts,
    receipt?: string,
  ): Promise<PayResult | null> {
    const state = classify({
      ourNonce: pending.nonce,
      finalNext: facts.finalNext,
      finalizedTime: facts.finalizedTime,
      ourExpiry: pending.expiry,
    });
    switch (state) {
      case "pending":
        return refuse(
          "payment_in_flight",
          true,
          `nonce ${pending.nonce} is not final yet`,
        );
      case "inconsistent":
        return refuse(
          "guard_inconsistent",
          false,
          `ledger nonce ${pending.nonce}, chain ${facts.finalNext}`,
          true,
        );
      case "expired":
        await ledger.resolve(pending.id, "expired");
        return null;
      case "landed":
        await resolveLanded(pending, receipt);
        return null;
    }
  }

  return {
    async pay(req: PayRequest): Promise<PayResult> {
      const { terms } = req;
      const agent = deps.signer.address;
      const sender = AccountAddress.fromBase58(agent);

      // 1. The owner-signed mandate. None accepted yet → refuse everything (Guard keeps running).
      const active = await deps.mandates.forAgent(terms.network, agent);
      if (!active)
        return refuse(
          "no_valid_mandate",
          false,
          "no owner-signed mandate accepted yet",
        );
      const { mandate } = active;

      // 2. Finalized facts: needed by step 3 AND for the nonce in step 6.
      const facts = await chain.readFinalizedFacts(sender);

      // 3. Settle any previous payment first: its outcome changes the spend total and frees the nonce.
      const pending = await ledger.pendingFor(terms.network, agent);
      if (pending) {
        const wait = await settlePrevious(pending, facts, req.previousReceipt);
        if (wait) return wait;
      }

      // 4. Spend in the window, for THIS asset.
      const now = deps.nowSeconds();
      const spent = await ledger.spentSince(
        terms.network,
        agent,
        terms.asset,
        windowStart(mandate, now),
      );

      // 5. The policy.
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
      if (!decision.allowed)
        return refuse(
          decision.reason,
          decision.retryableLater,
          decision.detail,
        );

      // 5b. The payee's identity, if the owner asked for it.
      if (mandate.payees === "registered-only") {
        const v = await deps.payees.check(terms.payTo, terms.payeeBadge);
        if (!v.ok) return refuse(v.reason, v.retryableLater, v.detail);
      }

      // 6. Build the UNSIGNED transaction with the finalized nonce and Guard's expiry.
      let expiry: bigint;
      try {
        expiry = expiryFor(now, terms.maxTimeoutSeconds);
      } catch (err) {
        return refuse("terms_unusable", false, (err as Error).message); // bad 402 terms: an answer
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

      // 7. Record BEFORE signing. The database is the last word on races.
      const recorded = await ledger.recordIntent(
        intentFor(terms, agent, facts.finalNext, expiry, active.sha256),
      );
      if (!recorded.ok) {
        return recorded.reason === "payment_in_flight"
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
            );
      }

      // 8. Only now does a signature exist.
      const payload = await deps.signer.sign(signable);
      return { ok: true, paymentId: recorded.row.id.toString(), payload };
    },
  };
}

export type PayService = ReturnType<typeof createPayService>;
