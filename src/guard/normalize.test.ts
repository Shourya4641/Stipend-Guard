import { test } from "node:test";
import assert from "node:assert/strict";
import { normalizeStatus } from "./chain";

const AGENT = "486fknhrFMxo6W6T65asdAmgVUqGBds49JpqZwPxZFt79z32V9";
const SPONSOR = "4nkWEqH5534jL4LkSQAuL6zZdZugaU171DXqVvWB7uHbecuYS6";
const MERCHANT = "4G4EM5rGSLTLQefE26AdUYiZrFp8FCGhkEeTMJVJmDAYBVNpTq";

// Shaped exactly like your read-tx probe output, trimmed to the fields we read.
const base = {
  type: "accountTransaction",
  sender: { address: AGENT },
  sponsor: { sponsor: { address: SPONSOR } },
};
const finalized = (summary: object) => ({
  status: "finalized",
  outcome: { summary },
});
const tokenTransfer = {
  tag: "TokenTransfer",
  tokenId: { value: "hh-WRNT" },
  to: { address: { address: MERCHANT } },
  amount: { value: 1000n },
};

test("your real hh-WRNT payment -> transferred", () => {
  const r = normalizeStatus(
    finalized({
      ...base,
      transactionType: "tokenUpdate",
      events: [tokenTransfer],
    }),
  );
  assert.deepEqual(r, {
    kind: "transferred",
    sender: AGENT,
    sponsor: SPONSOR,
    recipient: MERCHANT,
    amount: 1000n,
    asset: "hh-WRNT",
  });
});

test("committed but not finalized -> not-finalized", () => {
  assert.equal(normalizeStatus({ status: "committed" }).kind, "not-finalized");
});

test("rejected -> rejected with its tag", () => {
  const r = normalizeStatus(
    finalized({
      ...base,
      transactionType: "failed",
      rejectReason: { tag: "TokenUpdateTransactionFailed" },
    }),
  );
  assert.deepEqual(r, {
    kind: "rejected",
    sender: AGENT,
    sponsor: SPONSOR,
    rejectTag: "TokenUpdateTransactionFailed",
  });
});

test("two token transfers in one transaction -> unrecognized", () => {
  const r = normalizeStatus(
    finalized({
      ...base,
      transactionType: "tokenUpdate",
      events: [tokenTransfer, tokenTransfer],
    }),
  );
  assert.equal(r.kind, "unrecognized");
});

test("CCD transfer with tag Transferred -> transferred, asset CCD", () => {
  const r = normalizeStatus(
    finalized({
      ...base,
      transactionType: "transfer",
      transfer: {
        tag: "Transferred",
        to: { address: MERCHANT },
        amount: { microCcdAmount: 1000n },
      },
    }),
  );
  assert.deepEqual(r, {
    kind: "transferred",
    sender: AGENT,
    sponsor: SPONSOR,
    recipient: MERCHANT,
    amount: 1000n,
    asset: "CCD",
  });
});

test("CCD transfer whose tag is NOT Transferred -> unrecognized", () => {
  const r = normalizeStatus(
    finalized({
      ...base,
      transactionType: "transfer",
      transfer: {
        tag: "SomethingElse",
        to: { address: MERCHANT },
        amount: { microCcdAmount: 1000n },
      },
    }),
  );
  assert.equal(r.kind, "unrecognized");
});
