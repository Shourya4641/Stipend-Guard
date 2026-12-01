import { test, describe, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "crypto";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import * as schema from "./db/schema";
import { createMandateStore } from "./db/mandate-store";
import { createMandateService } from "./mandates";

const OWNER = "3Y7Doqc3JMtc6AQghCowG59hSBUQAB5LZPDkL4aoiijPa4w4xe";
const OTHER = "4G4EM5rGSLTLQefE26AdUYiZrFp8FCGhkEeTMJVJmDAYBVNpTq";
const AGENT = "486fknhrFMxo6W6T65asdAmgVUqGBds49JpqZwPxZFt79z32V9";
const NET = "ccd:4221332d34e1694168c2a0c0b3fd0f27";
const NOW = 1_795_000_000n;

/**
 * A fake signature scheme with the SAME properties that matter: it covers the exact
 * text AND the signer, so any change to either breaks it. Real crypto is checked
 * once in a harness against testnet.
 */
const fakeSign = (signer: string, text: string) => ({
  "0": { "0": createHash("sha256").update(`${signer}|${text}`).digest("hex") },
});
const fakeVerify = async (
  text: string,
  sig: Record<string, Record<string, string>>,
  signer: string,
) => sig["0"]!["0"] === fakeSign(signer, text)["0"]["0"]; // a missing index THROWS, like garbage input

const text = (over: Record<string, unknown> = {}) =>
  JSON.stringify(
    {
      type: "stipend-guard/mandate",
      schemaVersion: 1,
      guardId: "stipend-guard-1",
      version: 2,
      owner: OWNER,
      agent: AGENT,
      network: NET,
      validUntil: String(NOW + 86_400n),
      windowSeconds: "3600",
      payees: "registered-only",
      assets: [{ asset: "hh-WRNT", maxPerPayment: "2000", windowCap: "5000" }],
      ...over,
    },
    null,
    2,
  );
const envelope = (
  t: string,
  signer = OWNER,
  signature: Record<string, Record<string, string>> = fakeSign(signer, t),
) => ({
  scheme: "concordium-account-message/v1",
  signer,
  mandate: t,
  signature,
});

let client: PGlite;
let svc: ReturnType<typeof createMandateService>;

before(async () => {
  client = new PGlite();
  await migrate(drizzle({ client, schema }), { migrationsFolder: "./drizzle" });
});
after(async () => client.close());
beforeEach(async () => {
  await client.exec("truncate mandates");
  svc = createMandateService({
    verifySignature: fakeVerify,
    store: createMandateStore(drizzle({ client, schema }) as never),
    agent: AGENT,
    network: NET,
    guardId: "stipend-guard-1",
    nowSeconds: () => NOW,
  });
});
const reason = (r: Awaited<ReturnType<typeof svc.accept>>) =>
  r.ok ? "ok" : r.reason;

describe("accepting an owner-signed mandate", () => {
  test("1. valid -> accepted, and becomes the active mandate", async () => {
    const r = await svc.accept(envelope(text()));
    assert.equal(reason(r), "ok");
    assert.equal((await svc.forAgent(NET, AGENT))?.mandate.version, 2);
  });

  test("2. an amount changed AFTER signing -> bad_signature", async () => {
    const signed = envelope(text());
    signed.mandate = signed.mandate.replace('"2000"', '"9000000"');
    assert.equal(reason(await svc.accept(signed)), "bad_signature");
  });

  test("3. ONLY whitespace changed -> bad_signature (the exact-bytes rule)", async () => {
    const signed = envelope(text());
    signed.mandate = signed.mandate.replace(/\n {2}/g, "\n    ");
    assert.equal(reason(await svc.accept(signed)), "bad_signature");
  });

  test("4. signed by another account -> signer_not_owner", async () => {
    assert.equal(
      reason(await svc.accept(envelope(text(), OTHER))),
      "signer_not_owner",
    );
  });

  test("4b. owner named as signer, but signed by another account -> bad_signature", async () => {
    const t = text();
    assert.equal(
      reason(await svc.accept(envelope(t, OWNER, fakeSign(OTHER, t)))),
      "bad_signature",
    );
  });

  test("5. wrong agent / network / guardId -> each rejected with its own reason", async () => {
    assert.equal(
      reason(await svc.accept(envelope(text({ agent: OTHER })))),
      "wrong_agent",
    );
    assert.equal(
      reason(
        await svc.accept(
          envelope(text({ network: "ccd:9dd9ca4d19e9393877d2c44b70f89acb" })),
        ),
      ),
      "wrong_network",
    );
    assert.equal(
      reason(
        await svc.accept(envelope(text({ guardId: "someone-elses-guard" }))),
      ),
      "wrong_guard",
    );
  });

  test("6. expired -> expired", async () => {
    assert.equal(
      reason(
        await svc.accept(envelope(text({ validUntil: String(NOW - 1n) }))),
      ),
      "expired",
    );
  });

  test("7. garbage signature -> bad_signature, no crash", async () => {
    assert.equal(
      reason(await svc.accept(envelope(text(), OWNER, { "5": { "0": "00" } }))),
      "bad_signature",
    );
  });

  test("8a. an older version after a newer one -> stale_version", async () => {
    await svc.accept(envelope(text({ version: 3 })));
    assert.equal(
      reason(await svc.accept(envelope(text({ version: 2 })))),
      "stale_version",
    );
  });

  test("8b. same version, different content -> stale_version", async () => {
    await svc.accept(envelope(text({ version: 3 })));
    const changed = text({ version: 3, payees: "any" });
    assert.equal(reason(await svc.accept(envelope(changed))), "stale_version");
  });

  test("8c. the IDENTICAL mandate resubmitted -> accepted as 'same' (a restart, not a replay)", async () => {
    const t = text({ version: 3 });
    await svc.accept(envelope(t));
    const r = await svc.accept(envelope(t));
    assert.equal(reason(r), "ok");
    assert.equal(r.ok && r.stored, "same");
  });

  test("9. two DIFFERENT v3 mandates at the same moment -> exactly one accepted", async () => {
    const [a, b] = await Promise.all([
      svc.accept(envelope(text({ version: 3 }))),
      svc.accept(envelope(text({ version: 3, payees: "any" }))),
    ]);
    assert.equal([a, b].filter((r) => r.ok).length, 1);
  });

  test("an unknown extra field -> malformed_mandate (refused, not ignored)", async () => {
    assert.equal(
      reason(await svc.accept(envelope(text({ sneaky: true })))),
      "malformed_mandate",
    );
  });
});
