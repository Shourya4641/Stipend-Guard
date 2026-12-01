import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { decide, type Mandate, type PaymentRequest } from "./policy";

const NET = "ccd:4221332d34e1694168c2a0c0b3fd0f27";
const NOW = 1_000_000n;

const mandate: Mandate = {
  version: 1,
  owner: "owner-1",
  agent: "agent-1",
  network: NET,
  validUntil: 2_000_000n,
  windowSeconds: 3600n,
  payees: "any",
  assets: [
    { asset: "hh-WRNT", maxPerPayment: 1000n, windowCap: 5000n },
    { asset: "CCD", maxPerPayment: 100n, windowCap: 300n },
  ],
};
const pay = (over: Partial<PaymentRequest> = {}): PaymentRequest => ({
  network: NET,
  agent: "agent-1",
  asset: "hh-WRNT",
  amount: 500n,
  ...over,
});
const reason = (d: ReturnType<typeof decide>) =>
  d.allowed ? "allowed" : d.reason;

describe("policy", () => {
  test("1. everything within limits -> allowed", () => {
    assert.equal(reason(decide(pay(), mandate, 0n, NOW)), "allowed");
  });

  test("2. amount EXACTLY maxPerPayment -> allowed", () => {
    assert.equal(
      reason(decide(pay({ amount: 1000n }), mandate, 0n, NOW)),
      "allowed",
    );
  });

  test("3. one over maxPerPayment -> per_payment_cap, NOT retryable", () => {
    const d = decide(pay({ amount: 1001n }), mandate, 0n, NOW);
    assert.equal(reason(d), "per_payment_cap");
    assert.equal(!d.allowed && d.retryableLater, false);
  });

  test("4. window total lands EXACTLY on windowCap -> allowed", () => {
    assert.equal(
      reason(decide(pay({ amount: 1000n }), mandate, 4000n, NOW)),
      "allowed",
    );
  });

  test("5. window total one over windowCap -> window_cap, retryable later", () => {
    const d = decide(pay({ amount: 1000n }), mandate, 4001n, NOW);
    assert.equal(reason(d), "window_cap");
    assert.equal(!d.allowed && d.retryableLater, true);
  });

  test("6. zero amount -> refused", () => {
    assert.equal(
      reason(decide(pay({ amount: 0n }), mandate, 0n, NOW)),
      "zero_amount",
    );
  });

  test("7. asset not in the mandate -> asset_not_allowed", () => {
    assert.equal(
      reason(decide(pay({ asset: "EURR" }), mandate, 0n, NOW)),
      "asset_not_allowed",
    );
  });

  test("8a. now past validUntil -> mandate_expired", () => {
    assert.equal(
      reason(decide(pay(), mandate, 0n, 2_000_001n)),
      "mandate_expired",
    );
  });

  test("8b. now EXACTLY at validUntil -> still allowed", () => {
    assert.equal(reason(decide(pay(), mandate, 0n, 2_000_000n)), "allowed");
  });

  test("9a. mandate for a different agent -> refused", () => {
    assert.equal(
      reason(decide(pay({ agent: "agent-2" }), mandate, 0n, NOW)),
      "mandate_wrong_agent",
    );
  });

  test("9b. mandate for a different network -> refused", () => {
    assert.equal(
      reason(decide(pay({ network: "ccd:mainnet" }), mandate, 0n, NOW)),
      "mandate_wrong_network",
    );
  });

  test("10. each asset uses ITS OWN caps: 500 hh-WRNT is fine though CCD's cap is 100", () => {
    const d = decide(pay({ asset: "hh-WRNT", amount: 500n }), mandate, 0n, NOW);
    assert.equal(reason(d), "allowed");
    assert.equal(d.allowed && d.caps.asset, "hh-WRNT");
  });

  test("11. THE POINT: many small payments eventually hit the window cap", () => {
    // Each is far under maxPerPayment, so a per-payment cap alone would allow all of them.
    let spent = 0n;
    let allowed = 0;
    for (let i = 0; i < 20; i++) {
      const d = decide(pay({ amount: 1000n }), mandate, spent, NOW);
      if (!d.allowed) {
        assert.equal(d.reason, "window_cap");
        break;
      }
      spent += 1000n;
      allowed++;
    }
    assert.equal(allowed, 5); // 5 × 1000 = windowCap
    assert.equal(spent, 5000n);
  });
});
