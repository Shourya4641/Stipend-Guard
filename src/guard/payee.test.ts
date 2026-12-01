import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { createPayeeChecker, sameAccount } from "./payee";

const SELLER = "4G4EM5rGSLTLQefE26AdUYiZrFp8FCGhkEeTMJVJmDAYBVNpTq";
const OTHER = "3Y7Doqc3JMtc6AQghCowG59hSBUQAB5LZPDkL4aoiijPa4w4xe";
const BADGE = "JyP9Uq9kuhRKWSBkjvnVn";

const goodBadge = {
  network: "testnet",
  token_id: 1586,
  badge_valid: true,
  checks: { contracts_match: true },
  issues: [],
};
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status });
const mcpText = (text: string) =>
  json(200, {
    jsonrpc: "2.0",
    id: 1,
    result: { content: [{ type: "text", text }] },
  });

/** A fake network: the first call is check-badge, the second is get_agent_wallet. */
function checker(
  badgeReply: () => Response,
  walletReply: () => Response = () => mcpText(JSON.stringify(SELLER)),
) {
  return createPayeeChecker({
    mcpBase: "https://fake",
    network: "testnet",
    fetch: (async (url: string) =>
      String(url).includes("/check-badge/")
        ? badgeReply()
        : walletReply()) as typeof fetch,
  });
}
const reason = (v: Awaited<ReturnType<ReturnType<typeof checker>["check"]>>) =>
  v.ok ? "ok" : v.reason;

describe("payee check", () => {
  test("registered seller, wallet matches payTo -> ok", async () => {
    assert.equal(
      reason(await checker(() => json(200, goodBadge)).check(SELLER, BADGE)),
      "ok",
    );
  });

  test("THE LOOK-ALIKE: valid badge, but its wallet is not payTo -> payee_wallet_mismatch", async () => {
    assert.equal(
      reason(await checker(() => json(200, goodBadge)).check(OTHER, BADGE)),
      "payee_wallet_mismatch",
    );
  });

  test("no badge in the 402 -> payee_no_badge, without any network call", async () => {
    let called = false;
    const c = createPayeeChecker({
      mcpBase: "x",
      network: "testnet",
      fetch: (async () => {
        called = true;
        return json(200, {});
      }) as never,
    });
    assert.equal(reason(await c.check(SELLER, undefined)), "payee_no_badge");
    assert.equal(called, false);
  });

  test("badge invalid (e.g. card hash mismatch) -> payee_badge_invalid", async () => {
    const bad = {
      ...goodBadge,
      badge_valid: false,
      issues: [{ message: "hash mismatch" }],
    };
    assert.equal(
      reason(await checker(() => json(200, bad)).check(SELLER, BADGE)),
      "payee_badge_invalid",
    );
  });

  test("unknown (404) or revoked (409) -> payee_badge_invalid, not retryable", async () => {
    for (const status of [404, 409]) {
      const v = await checker(() => json(status, { error: "x" })).check(
        SELLER,
        BADGE,
      );
      assert.equal(reason(v), "payee_badge_invalid");
      assert.equal(!v.ok && v.retryableLater, false);
    }
  });

  test("badge from another registry or network -> payee_wrong_registry", async () => {
    const elsewhere = { ...goodBadge, checks: { contracts_match: false } };
    assert.equal(
      reason(await checker(() => json(200, elsewhere)).check(SELLER, BADGE)),
      "payee_wrong_registry",
    );
  });

  test("rate-limited or server error -> payee_check_unavailable, RETRYABLE (fail closed)", async () => {
    for (const status of [429, 503]) {
      const v = await checker(() => json(status, {})).check(SELLER, BADGE);
      assert.equal(reason(v), "payee_check_unavailable");
      assert.equal(!v.ok && v.retryableLater, true);
    }
  });

  test("network throws (timeout, DNS) -> payee_check_unavailable, never ok", async () => {
    const c = createPayeeChecker({
      mcpBase: "x",
      network: "testnet",
      fetch: (async () => {
        throw new Error("timeout");
      }) as never,
    });
    assert.equal(
      reason(await c.check(SELLER, BADGE)),
      "payee_check_unavailable",
    );
  });

  test("an unrecognised wallet reply -> refused, never guessed", async () => {
    const v = await checker(
      () => json(200, goodBadge),
      () => mcpText('{"surprise":1}'),
    ).check(SELLER, BADGE);
    assert.equal(reason(v), "payee_check_unavailable");
  });
});

describe("sameAccount", () => {
  test("same address -> true; different -> false; garbage -> false", () => {
    assert.equal(sameAccount(SELLER, SELLER), true);
    assert.equal(sameAccount(SELLER, OTHER), false);
    assert.equal(sameAccount(SELLER, "not-an-address"), false);
  });
});
