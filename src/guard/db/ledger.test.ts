import { test, describe, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import * as schema from "./schema";
import { payments, type NewPayment } from "./schema";
import {
  createLedger,
  type Ledger,
  type IntentInput,
  type FinalState,
} from "./ledger";
import { PaymentState, PAYMENT_STATES } from "../../shared/enums";

const NETWORK = "ccd:4221332d34e1694168c2a0c0b3fd0f27";

let client: PGlite;
let db: ReturnType<typeof drizzle<typeof schema>>;
let ledger: Ledger;

before(async () => {
  client = new PGlite();
  db = drizzle({ client, schema });
  await migrate(db, { migrationsFolder: "./drizzle" });
  ledger = createLedger(db as never);
});
after(async () => client.close());
beforeEach(async () => client.exec("truncate payments restart identity"));

const intent = (over: Partial<IntentInput> = {}): IntentInput => ({
  network: NETWORK,
  sender: "agent-1",
  sponsor: "facilitator",
  recipient: "merchant",
  nonce: 7n,
  expiry: 1000n,
  amount: 1000n,
  asset: "hh-WRNT",
  ...over,
});
/** Direct insert for SETUP only, so tests can start from any state. */
const seed = (over: Partial<NewPayment> = {}) =>
  db
    .insert(payments)
    .values({ ...intent(), ...over })
    .returning()
    .then((r) => r[0]!);
const allRows = () => db.select().from(payments);
const FINAL_STATES = PAYMENT_STATES.filter(
  (s) => s !== "pending",
) as FinalState[];

describe("recordIntent", () => {
  test("1. writes a pending row; tx_hash and resolved_at are null", async () => {
    const r = await ledger.recordIntent(intent());
    assert.equal(r.ok, true);
    if (!r.ok) return;
    assert.equal(r.row.state, "pending");
    assert.equal(r.row.nonce, 7n);
    assert.equal(r.row.txHash, null);
    assert.equal(r.row.resolvedAt, null);
  });

  test("2. a LIVE row holds the nonce -> nonce_in_use (Guard's bug)", async () => {
    await seed({ nonce: 7n, state: "confirmed", txHash: "h1" });
    assert.deepEqual(await ledger.recordIntent(intent({ nonce: 7n })), {
      ok: false,
      reason: "nonce_in_use",
      alarm: true,
    });
  });

  test("3. an EXPIRED row holds the nonce -> allowed", async () => {
    await seed({ nonce: 7n, state: "expired" });
    assert.equal((await ledger.recordIntent(intent({ nonce: 7n }))).ok, true);
  });

  test("4. agent already has a pending payment -> payment_in_flight", async () => {
    await seed({ nonce: 7n, state: "pending" });
    assert.deepEqual(await ledger.recordIntent(intent({ nonce: 8n })), {
      ok: false,
      reason: "payment_in_flight",
      retryableLater: true,
    });
  });

  test("5. once the pending row resolves, a new intent is allowed", async () => {
    const first = await seed({ nonce: 7n, state: "pending" });
    await ledger.resolve(first.id, "confirmed", { txHash: "h1" });
    assert.equal((await ledger.recordIntent(intent({ nonce: 8n }))).ok, true);
  });

  test("6. another agent's pending payment doesn't block this agent", async () => {
    await seed({ sender: "agent-2", state: "pending" });
    assert.equal(
      (await ledger.recordIntent(intent({ sender: "agent-1" }))).ok,
      true,
    );
  });

  test("7. after a refusal the table holds exactly the original rows", async () => {
    await seed({ nonce: 7n, state: "pending" });
    await ledger.recordIntent(intent({ nonce: 8n })); // refused: in flight
    const rows = await allRows();
    assert.equal(rows.length, 1);
    assert.equal(rows[0]!.nonce, 7n);
  });

  test("8. database unreachable -> THROWS, never a refusal", async () => {
    const dead = new PGlite();
    const deadDb = drizzle({ client: dead, schema });
    await migrate(deadDb, { migrationsFolder: "./drizzle" });
    const deadLedger = createLedger(deadDb as never);
    await dead.close();
    await assert.rejects(() => deadLedger.recordIntent(intent()));
  });
});

describe("resolve", () => {
  test("1. pending -> confirmed: true, state changes, resolved_at set", async () => {
    const row = await seed({ state: "pending" });
    assert.equal(await ledger.resolve(row.id, "confirmed"), true);
    const [after] = await allRows();
    assert.equal(after!.state, "confirmed");
    assert.ok(after!.resolvedAt);
  });

  test("2. extra fields are saved on success", async () => {
    const row = await seed({ state: "pending" });
    await ledger.resolve(row.id, "failed", {
      rejectTag: "TokenUpdateTransactionFailed",
    });
    assert.equal(
      (await allRows())[0]!.rejectTag,
      "TokenUpdateTransactionFailed",
    );
  });

  for (const start of FINAL_STATES) {
    test(`3. a row already '${start}' cannot be resolved again`, async () => {
      const row = await seed({
        state: start,
        txHash: start === "confirmed" ? "h0" : null,
      });
      assert.equal(await ledger.resolve(row.id, "failed"), false);
      assert.equal((await allRows())[0]!.state, start);
    });
  }

  test("4. confirmed -> failed is refused; stays confirmed", async () => {
    const row = await seed({ state: "confirmed", txHash: "h1" });
    assert.equal(await ledger.resolve(row.id, "failed"), false);
    assert.equal((await allRows())[0]!.state, "confirmed");
  });

  test("5. same row twice: true then false; the first writer's state stands", async () => {
    const row = await seed({ state: "pending" });
    assert.equal(
      await ledger.resolve(row.id, "confirmed", { txHash: "h1" }),
      true,
    );
    assert.equal(await ledger.resolve(row.id, "failed"), false);
    assert.equal((await allRows())[0]!.state, "confirmed");
  });

  test("6. the LOSING call writes no fields at all", async () => {
    const row = await seed({ state: "pending" });
    await ledger.resolve(row.id, "confirmed", { txHash: "h1" });
    await ledger.resolve(row.id, "failed", { rejectTag: "should-not-appear" });
    const [after] = await allRows();
    assert.equal(after!.rejectTag, null);
    assert.equal(after!.txHash, "h1");
  });

  test("7. unknown id -> false, no crash", async () => {
    assert.equal(await ledger.resolve(999n, "confirmed"), false);
  });
});

describe("spentSince", () => {
  const since = new Date("2026-11-26T10:00:00Z");
  const inside = new Date("2026-11-26T10:05:00Z");

  for (const state of [
    "pending",
    "confirmed",
    "landed_unverified",
    "foreign",
  ] as const) {
    test(`'${state}' counts`, async () => {
      await seed({
        state,
        createdAt: inside,
        txHash: state === "confirmed" ? "h1" : null,
      });
      assert.equal(
        await ledger.spentSince(NETWORK, "agent-1", "hh-WRNT", since),
        1000n,
      );
    });
  }

  for (const state of ["expired", "failed"] as const) {
    test(`'${state}' does NOT count`, async () => {
      await seed({ state, createdAt: inside });
      assert.equal(
        await ledger.spentSince(NETWORK, "agent-1", "hh-WRNT", since),
        0n,
      );
    });
  }

  test("DANGEROUS DIRECTION: pending counts, so a stalled payment is never free", async () => {
    await seed({ state: "pending", createdAt: inside, amount: 5000n });
    assert.equal(
      await ledger.spentSince(NETWORK, "agent-1", "hh-WRNT", since),
      5000n,
    );
  });

  test("another agent's spend is not counted", async () => {
    await seed({
      sender: "agent-2",
      state: "confirmed",
      txHash: "h1",
      createdAt: inside,
    });
    assert.equal(
      await ledger.spentSince(NETWORK, "agent-1", "hh-WRNT", since),
      0n,
    );
  });

  test("boundary: created EXACTLY at the window start -> counted", async () => {
    await seed({ state: "confirmed", txHash: "h1", createdAt: since });
    assert.equal(
      await ledger.spentSince(NETWORK, "agent-1", "hh-WRNT", since),
      1000n,
    );
  });

  test("created just BEFORE the window -> not counted", async () => {
    await seed({
      state: "confirmed",
      txHash: "h1",
      createdAt: new Date(since.getTime() - 1),
    });
    assert.equal(
      await ledger.spentSince(NETWORK, "agent-1", "hh-WRNT", since),
      0n,
    );
  });

  test("no rows -> 0n, not null", async () => {
    assert.equal(
      await ledger.spentSince(NETWORK, "nobody", "hh-WRNT", since),
      0n,
    );
  });

  test("several rows add up", async () => {
    await seed({
      nonce: 7n,
      state: "confirmed",
      txHash: "h1",
      createdAt: inside,
      amount: 1000n,
    });
    await seed({
      nonce: 8n,
      state: "confirmed",
      txHash: "h2",
      createdAt: inside,
      amount: 2500n,
    });
    await seed({
      nonce: 9n,
      state: "pending",
      createdAt: inside,
      amount: 400n,
    });
    assert.equal(
      await ledger.spentSince(NETWORK, "agent-1", "hh-WRNT", since),
      3900n,
    );
  });

  test("another ASSET's spend is not counted", async () => {
    await seed({
      asset: "CCD",
      state: "confirmed",
      txHash: "h1",
      createdAt: inside,
      amount: 1_000_000n,
    });
    assert.equal(
      await ledger.spentSince(NETWORK, "agent-1", "hh-WRNT", since),
      0n,
    );
  });
});

describe("recent", () => {
  test("this agent's payments only, newest first", async () => {
    await seed({ nonce: 7n, state: "confirmed", txHash: "h1" });
    await seed({ nonce: 8n, state: "pending" });
    await seed({ sender: "agent-2", nonce: 7n, state: "pending" });
    const rows = await ledger.recent(NETWORK, "agent-1");
    assert.deepEqual(
      rows.map((r) => r.nonce),
      [8n, 7n],
    );
  });
});
