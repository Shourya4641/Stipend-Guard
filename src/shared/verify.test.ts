import { test, describe } from "node:test";
import assert from "node:assert/strict";
import {
  verifyLanded,
  type SignedPayment,
  type OnChainOutcome,
} from "./verify";

// Your real Step 0 payment, as Guard would have recorded it.
const signed: SignedPayment = {
  sender: "486fknhrFMxo6W6T65asdAmgVUqGBds49JpqZwPxZFt79z32V9",
  sponsor: "4nkWEqH5534jL4LkSQAuL6zZdZugaU171DXqVvWB7uHbecuYS6",
  recipient: "4G4EM5rGSLTLQefE26AdUYiZrFp8FCGhkEeTMJVJmDAYBVNpTq",
  amount: 1000n,
  asset: "hh-WRNT",
};

const matching: OnChainOutcome = { kind: "transferred", ...signed };

describe("verifyLanded", () => {
  test("exact match -> confirmed", () => {
    assert.deepEqual(verifyLanded(signed, matching), { state: "confirmed" });
  });

  test("not finalized -> not-finalized (never decided early)", () => {
    assert.equal(
      verifyLanded(signed, { kind: "not-finalized" }).state,
      "not-finalized",
    );
  });

  test("receipt for something that isn't an account transaction -> foreign", () => {
    assert.equal(
      verifyLanded(signed, { kind: "unrecognized", reason: "x" }).state,
      "foreign",
    );
  });

  test("rejected, sender and sponsor match -> failed with its reason", () => {
    const r = verifyLanded(signed, {
      kind: "rejected",
      sender: signed.sender,
      sponsor: signed.sponsor,
      rejectTag: "TokenUpdateTransactionFailed",
    });
    assert.deepEqual(r, {
      state: "failed",
      rejectTag: "TokenUpdateTransactionFailed",
    });
  });

  test("rejected but from a DIFFERENT sender -> foreign, not failed", () => {
    const r = verifyLanded(signed, {
      kind: "rejected",
      sender: "someone-else",
      sponsor: signed.sponsor,
      rejectTag: "x",
    });
    assert.equal(r.state, "foreign");
  });
});

describe("invariant: confirmed only if EVERY field matches", () => {
  // Mutate each field in turn. Any single difference must be foreign.
  const mutations: [keyof SignedPayment, string | bigint][] = [
    ["sender", "attacker-account"],
    ["sponsor", "other-facilitator"],
    ["recipient", "attacker-account"],
    ["amount", 1_000_000n], // the "1,000x to the same merchant" case
    ["asset", "CCD"], // same number, different money
  ];

  for (const [field, wrong] of mutations) {
    test(`${field} differs -> foreign (${field})`, () => {
      const r = verifyLanded(signed, {
        ...matching,
        [field]: wrong,
      } as OnChainOutcome);
      assert.deepEqual(r, { state: "foreign", mismatch: field });
    });
  }
});
