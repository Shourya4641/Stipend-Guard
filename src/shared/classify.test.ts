import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { classify } from "./classify";

const NONCE = 9n;
const EXPIRY = 1000n;

const run = (finalNext: bigint, finalizedTime: bigint) =>
  classify({ ourNonce: NONCE, finalNext, finalizedTime, ourExpiry: EXPIRY });

describe("classify — the spec, case by case", () => {
  const cases: [string, bigint, bigint, string][] = [
    ["a: not final, inside window", 9n, 950n, "pending"],
    ["b: display moved past us, time irrelevant", 10n, 1200n, "landed"],
    ["c: not final, chain time past expiry", 9n, 1050n, "expired"],
    ["d: display behind us", 8n, 990n, "inconsistent"],
    ["boundary: chain time EXACTLY at expiry", 9n, 1000n, "pending"],
    ["far ahead: still landed", 14n, 500n, "landed"],
  ];

  for (const [label, finalNext, time, expected] of cases) {
    test(label, () => assert.equal(run(finalNext, time), expected));
  }
});

describe("classify — invariants", () => {
  // The rule from case 4: when the nonces differ, NO time value changes the answer.
  test("time never matters when the nonces differ", () => {
    for (const time of [0n, 999n, 1000n, 1001n, 99_999n]) {
      assert.equal(run(10n, time), "landed");
      assert.equal(run(8n, time), "inconsistent");
    }
  });

  // The dangerous direction: never say "expired" (= safe to re-sign) unless
  // the nonce is unused AND chain time is strictly past expiry.
  test("expired only when nonce unused and time strictly past expiry", () => {
    for (const next of [7n, 8n, 9n, 10n, 11n]) {
      for (const time of [0n, 999n, 1000n, 1001n, 5000n]) {
        const state = run(next, time);
        if (state === "expired") {
          assert.equal(next, NONCE);
          assert.ok(time > EXPIRY);
        }
      }
    }
  });
});
