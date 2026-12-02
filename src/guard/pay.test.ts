import { test, describe, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { asc } from "drizzle-orm";
import * as schema from "./db/schema";
import { payments, type NewPayment } from "./db/schema";
import { createLedger, type Ledger } from "./db/ledger";
import { createPayService, type PayDeps } from "./pay";
import type { Mandate } from "./policy";
import type { PaymentTerms } from "./payment";
import type { OnChainOutcome } from "../shared/verify";

const NET = "ccd:4221332d34e1694168c2a0c0b3fd0f27";
const AGENT = "486fknhrFMxo6W6T65asdAmgVUqGBds49JpqZwPxZFt79z32V9";
const SPONSOR = "4nkWEqH5534jL4LkSQAuL6zZdZugaU171DXqVvWB7uHbecuYS6";
const MERCHANT = "4G4EM5rGSLTLQefE26AdUYiZrFp8FCGhkEeTMJVJmDAYBVNpTq";
const NOW = 1_795_000_000n;
const H = "a".repeat(64);

const terms: PaymentTerms = {
  network: NET,
  payTo: MERCHANT,
  amount: 1000n,
  asset: "hh-WRNT",
  feePayer: SPONSOR,
  maxTimeoutSeconds: 300n,
};
const mandate: Mandate = {
  version: 1,
  owner: "owner",
  agent: AGENT,
  network: NET,
  validUntil: NOW + 86_400n,
  windowSeconds: 3600n,
  payees: "any",
  assets: [{ asset: "hh-WRNT", maxPerPayment: 2000n, windowCap: 5000n }],
};
const matching: OnChainOutcome = {
  kind: "transferred",
  sender: AGENT,
  sponsor: SPONSOR,
  recipient: MERCHANT,
  amount: 1000n,
  asset: "hh-WRNT",
};

let client: PGlite;
let db: ReturnType<typeof drizzle<typeof schema>>;
let ledger: Ledger;
let facts: { blockHash: never; finalNext: bigint; finalizedTime: bigint };
let outcomes: Record<string, OnChainOutcome>;
let signCalls: number;
let rowsAtSign: number;
let payeeCalls: { payTo: string; badge?: string }[];

before(async () => {
  client = new PGlite();
  db = drizzle({ client, schema });
  await migrate(db, { migrationsFolder: "./drizzle" });
  ledger = createLedger(db as never);
});
after(async () => client.close());
beforeEach(async () => {
  await client.exec("truncate payments restart identity");
  facts = { blockHash: {} as never, finalNext: 7n, finalizedTime: NOW };
  outcomes = {};
  signCalls = 0;
  payeeCalls = [];
  rowsAtSign = -1;
});

const rows = () => db.select().from(payments).orderBy(asc(payments.id));
const seed = (over: Partial<NewPayment>) =>
  db.insert(payments).values({
    network: NET,
    sender: AGENT,
    sponsor: SPONSOR,
    recipient: MERCHANT,
    nonce: 7n,
    expiry: NOW + 100n,
    amount: 1000n,
    asset: "hh-WRNT",
    ...over,
  });

function service(over: Partial<PayDeps> = {}) {
  return createPayService({
    mandates: { forAgent: async () => ({ mandate, sha256: "m".repeat(64) }) },
    chain: {
      readFinalizedFacts: async () => facts,
      readOutcome: async (h) => {
        if (!(h in outcomes))
          throw Object.assign(new Error("transaction not found."), {
            code: "NOT_FOUND",
          });
        return outcomes[h]!;
      },
      tokenDecimals: async () => 6,
    },
    ledger,
    signer: {
      address: AGENT,
      sign: async () => {
        signCalls++;
        rowsAtSign = (await rows()).length;
        return { signedTransaction: { fake: true } };
      },
    },
    nowSeconds: () => NOW,
    payees: {
      check: async (payTo, badge) => {
        payeeCalls.push({ payTo, badge });
        return { ok: true, tokenId: 1586 };
      },
    },
    network: NET,
    ...over,
  });
}

describe("pay: the happy path", () => {
  test("no previous payment -> signed; row written BEFORE signing, with the finalized nonce", async () => {
    const r = await service().pay({ terms });
    assert.equal(r.ok, true);
    assert.equal(signCalls, 1);
    assert.equal(rowsAtSign, 1, "the row existed at the moment of signing");
    const [row] = await rows();
    assert.equal(row!.state, "pending");
    assert.equal(row!.nonce, 7n);
  });

  test("every payment row records WHICH mandate allowed it", async () => {
    await service().pay({ terms });
    assert.equal((await rows())[0]!.mandateSha256, "m".repeat(64));
  });

  test("the trace tells the story in order: record comes BEFORE sign", async () => {
    const r = await service().pay({ terms });
    const steps = r.trace.map((t) => t.step);
    assert.ok(steps.indexOf("record") < steps.indexOf("sign"));
    assert.ok(r.trace.every((t) => t.ok));
  });

  test("a refusal's trace ends on the failing step", async () => {
    const r = await service().pay({ terms: { ...terms, amount: 3000n } });
    const last = r.trace.at(-1)!;
    assert.equal(last.step, "policy");
    assert.equal(last.ok, false);
  });
});

describe("pay: settling the previous payment (step 3)", () => {
  test("previous still pending -> payment_in_flight; nothing signed, no new row", async () => {
    await seed({ nonce: 7n, state: "pending", expiry: NOW + 100n });
    const r = await service().pay({ terms });
    assert.equal(!r.ok && r.reason, "payment_in_flight");
    assert.equal(signCalls, 0);
    assert.equal((await rows()).length, 1);
  });

  test("previous EXPIRED -> marked expired; new payment reuses its nonce", async () => {
    await seed({ nonce: 7n, state: "pending", expiry: NOW - 10n });
    const r = await service().pay({ terms });
    assert.equal(r.ok, true);
    const [old, fresh] = await rows();
    assert.equal(old!.state, "expired");
    assert.equal(fresh!.nonce, 7n);
  });

  test("previous LANDED + valid receipt -> confirmed with the hash; new payment uses the next nonce", async () => {
    await seed({ nonce: 7n, state: "pending" });
    facts.finalNext = 8n;
    outcomes[H] = matching;
    const r = await service().pay({ terms, previousReceipt: H });
    assert.equal(r.ok, true);
    const [old, fresh] = await rows();
    assert.equal(old!.state, "confirmed");
    assert.equal(old!.txHash, H);
    assert.equal(fresh!.nonce, 8n);
  });

  test("previous LANDED, no receipt -> landed_unverified", async () => {
    await seed({ nonce: 7n, state: "pending" });
    facts.finalNext = 8n;
    await service().pay({ terms });
    assert.equal((await rows())[0]!.state, "landed_unverified");
  });

  test("previous LANDED, receipt NOT_FOUND -> landed_unverified + invalid-receipt flag", async () => {
    await seed({ nonce: 7n, state: "pending" });
    facts.finalNext = 8n;
    await service().pay({ terms, previousReceipt: H });
    const [old] = await rows();
    assert.equal(old!.state, "landed_unverified");
    assert.equal(old!.invalidReceipt, true);
  });

  test("previous LANDED, receipt for a DIFFERENT amount -> landed_unverified + flag, NOT foreign", async () => {
    await seed({ nonce: 7n, state: "pending" });
    facts.finalNext = 8n;
    outcomes[H] = { ...matching, amount: 999_999n };
    await service().pay({ terms, previousReceipt: H });
    const [old] = await rows();
    assert.equal(old!.state, "landed_unverified");
    assert.equal(old!.invalidReceipt, true);
  });

  test("a REPLAYED receipt (already filed on another row) -> landed_unverified + flag", async () => {
    await seed({ nonce: 6n, state: "confirmed", txHash: H });
    await seed({ nonce: 7n, state: "pending" });
    facts.finalNext = 8n;
    outcomes[H] = matching;
    await service().pay({ terms, previousReceipt: H });
    const pending7 = (await rows()).find(
      (r) => r.nonce === 7n && r.state !== "pending",
    );
    assert.equal(pending7!.state, "landed_unverified");
    assert.equal(pending7!.invalidReceipt, true);
  });

  test("chain BEHIND the ledger -> guard_inconsistent alarm; nothing signed", async () => {
    await seed({ nonce: 9n, state: "pending" });
    facts.finalNext = 8n;
    const r = await service().pay({ terms });
    assert.equal(!r.ok && r.reason, "guard_inconsistent");
    assert.equal(!r.ok && r.alarm, true);
    assert.equal(signCalls, 0);
  });
});

describe("pay: policy and failures", () => {
  test("over the per-payment cap -> refused, NO row written, nothing signed", async () => {
    const r = await service().pay({ terms: { ...terms, amount: 3000n } });
    assert.equal(!r.ok && r.reason, "per_payment_cap");
    assert.equal((await rows()).length, 0);
    assert.equal(signCalls, 0);
  });

  test("window already nearly used -> window_cap, retryable", async () => {
    await seed({ nonce: 6n, state: "confirmed", txHash: "h0", amount: 4500n });
    const r = await service().pay({ terms });
    assert.equal(!r.ok && r.reason, "window_cap");
    assert.equal(!r.ok && r.retryableLater, true);
  });

  test("no mandate -> refused before touching anything", async () => {
    const r = await service({
      mandates: { forAgent: async () => undefined },
    }).pay({ terms });
    assert.equal(!r.ok && r.reason, "no_valid_mandate");
  });

  test("ledger down -> THROWS (an accident); nothing signed", async () => {
    const dead = new PGlite();
    const deadDb = drizzle({ client: dead, schema });
    await migrate(deadDb, { migrationsFolder: "./drizzle" });
    await dead.close();
    await assert.rejects(() =>
      service({ ledger: createLedger(deadDb as never) }).pay({ terms }),
    );
    assert.equal(signCalls, 0);
  });
});

describe("pay: payee identity (step 5b)", () => {
  const strict = { ...mandate, payees: "registered-only" as const };

  test("registered-only + look-alike -> refused BEFORE recording or signing", async () => {
    const r = await service({
      mandates: {
        forAgent: async () => ({ mandate: strict, sha256: "m".repeat(64) }),
      },
      payees: {
        check: async () => ({
          ok: false,
          reason: "payee_wallet_mismatch",
          retryableLater: false,
          detail: "x",
        }),
      },
    }).pay({ terms: { ...terms, payeeBadge: "JyP9Uq9kuhRKWSBkjvnVn" } });
    assert.equal(!r.ok && r.reason, "payee_wallet_mismatch");
    assert.equal((await rows()).length, 0);
    assert.equal(signCalls, 0);
  });

  test("registered-only + genuine seller -> checks THE SAME payTo it signs for, then pays", async () => {
    const r = await service({
      mandates: {
        forAgent: async () => ({ mandate: strict, sha256: "m".repeat(64) }),
      },
    }).pay({ terms: { ...terms, payeeBadge: "JyP9Uq9kuhRKWSBkjvnVn" } });
    assert.equal(r.ok, true);
    assert.deepEqual(payeeCalls, [
      { payTo: terms.payTo, badge: "JyP9Uq9kuhRKWSBkjvnVn" },
    ]);
  });

  test("payees 'any' -> the payee check is never called", async () => {
    await service().pay({ terms }); // the default mandate has payees: "any"
    assert.equal(payeeCalls.length, 0);
  });
});

describe("receipts and the reconciler", () => {
  const ago = (s: bigint) => new Date(Number(NOW - s) * 1000);

  test("/receipt right after landing -> confirmed immediately", async () => {
    await seed({ nonce: 7n, state: "pending" });
    facts.finalNext = 8n;
    outcomes[H] = matching;
    const r = await service().reportReceipt(H);
    assert.equal(r.resolved, true);
    const [row] = await rows();
    assert.equal(row!.state, "confirmed");
    assert.equal(row!.txHash, H);
  });

  test("/receipt while the payment isn't final yet -> nothing resolved, row still pending", async () => {
    await seed({ nonce: 7n, state: "pending", expiry: NOW + 100n });
    const r = await service().reportReceipt(H);
    assert.equal(r.resolved, false);
    assert.equal((await rows())[0]!.state, "pending");
  });

  test("reconciler: an EXPIRED payment is resolved immediately", async () => {
    await seed({ nonce: 7n, state: "pending", expiry: NOW - 10n });
    assert.equal((await service().reconcileOnce()).length, 1);
    assert.equal((await rows())[0]!.state, "expired");
  });

  test("reconciler: a LANDED payment inside the grace period is left for the agent's receipt", async () => {
    await seed({ nonce: 7n, state: "pending", createdAt: ago(10n) });
    facts.finalNext = 8n;
    assert.deepEqual(await service().reconcileOnce(), []);
    assert.equal((await rows())[0]!.state, "pending");
  });

  test("reconciler: a LANDED payment past the grace period -> landed_unverified (still counts as spent)", async () => {
    await seed({ nonce: 7n, state: "pending", createdAt: ago(600n) });
    facts.finalNext = 8n;
    await service().reconcileOnce();
    assert.equal((await rows())[0]!.state, "landed_unverified");
  });

  test("reconciler: nothing pending -> no chain reads at all", async () => {
    let chainReads = 0;
    const svc = service({
      chain: {
        readFinalizedFacts: async () => {
          chainReads++;
          return facts;
        },
        readOutcome: async () => matching,
        tokenDecimals: async () => 6,
      },
    });
    assert.deepEqual(await svc.reconcileOnce(), []);
    assert.equal(chainReads, 0);
  });

  test("RACE: /receipt and the reconciler on the same payment -> exactly ONE resolution", async () => {
    await seed({ nonce: 7n, state: "pending", createdAt: ago(600n) });
    facts.finalNext = 8n;
    outcomes[H] = matching;
    const svc = service();
    const [receipt, recon] = await Promise.all([
      svc.reportReceipt(H),
      svc.reconcileOnce(),
    ]);
    const [row] = await rows();
    assert.ok(["confirmed", "landed_unverified"].includes(row!.state));
    // The loser says so, instead of claiming it resolved something.
    const said = [receipt.detail, ...recon].join(" | ");
    assert.match(said, /already resolved/);
  });
});
