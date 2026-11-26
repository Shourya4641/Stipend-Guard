import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { AccountAddress } from "@concordium/web-sdk";
import { Transaction } from "@concordium/web-sdk/transactions";
import { buildPayment, expiryFor, type PaymentTerms } from "./payment";

const AGENT = AccountAddress.fromBase58(
  "486fknhrFMxo6W6T65asdAmgVUqGBds49JpqZwPxZFt79z32V9",
);
const terms: PaymentTerms = {
  network: "ccd:4221332d34e1694168c2a0c0b3fd0f27",
  payTo: "4G4EM5rGSLTLQefE26AdUYiZrFp8FCGhkEeTMJVJmDAYBVNpTq",
  amount: 1000n,
  asset: "CCD",
  feePayer: "4nkWEqH5534jL4LkSQAuL6zZdZugaU171DXqVvWB7uHbecuYS6",
  maxTimeoutSeconds: 300n,
};
/** The JSON shape the facilitator receives, as printed in your Step 0 payloads. */
const asJson = (s: unknown) =>
  JSON.parse(
    JSON.stringify(Transaction.toJSON(s as never), (_k, v) =>
      typeof v === "bigint" ? Number(v) : v,
    ),
  );

describe("expiryFor", () => {
  test("402 allows 300 s -> now + 295 (matches the x402 client's measured 295)", () => {
    assert.equal(expiryFor(1000n, 300n), 1295n);
  });
  test("402 allows 900 s -> capped at the facilitator's 600, so now + 595", () => {
    assert.equal(expiryFor(1000n, 900n), 1595n);
  });
  test("402 allows 5 s -> throws: no time left to settle", () => {
    assert.throws(() => expiryFor(1000n, 5n));
  });
});

describe("buildPayment", () => {
  test("CCD: header carries OUR nonce, expiry and the sponsor; payload is a transfer", () => {
    const j = asJson(
      buildPayment({ terms, sender: AGENT, nonce: 7n, expiry: 1295n }),
    );
    assert.equal(j.header.nonce, 7);
    assert.equal(j.header.expiry, 1295);
    assert.equal(j.header.sponsor.account, terms.feePayer);
    assert.equal(j.payload.type, "transfer");
    assert.equal(j.payload.toAddress, terms.payTo);
  });
  test("PLT: payload is a tokenUpdate for that token", () => {
    const j = asJson(
      buildPayment({
        terms: { ...terms, asset: "hh-WRNT" },
        sender: AGENT,
        nonce: 7n,
        expiry: 1295n,
        decimals: 6,
      }),
    );
    assert.equal(j.payload.type, "tokenUpdate");
    assert.equal(j.payload.tokenId, "hh-WRNT");
  });
  test("PLT without decimals -> throws (never guess decimals)", () => {
    assert.throws(() =>
      buildPayment({
        terms: { ...terms, asset: "hh-WRNT" },
        sender: AGENT,
        nonce: 7n,
        expiry: 1295n,
      }),
    );
  });
});
