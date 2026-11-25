/**
 * PGlite: real Postgres compiled to WebAssembly, running in-process.
 * It applies the REAL migration, so these tests exercise the actual indexes
 * and constraints, not a hand-written copy that could drift.
 *
 * Rows are inserted directly: the ledger functions don't exist yet.
 * These tests only prove the DATABASE enforces the rules.
 */
import { test, describe, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import * as schema from "./schema";
import { payments, type NewPayment } from "./schema";

const TESTNET = "ccd:4221332d34e1694168c2a0c0b3fd0f27";
const MAINNET = "ccd:9dd9ca4d19e9393877d2c44b70f89acb";

let client: PGlite;
let db: ReturnType<typeof drizzle<typeof schema>>;

before(async () => {
  client = new PGlite();
  db = drizzle({ client, schema });
  await migrate(db, { migrationsFolder: "./drizzle" });
});
after(async () => client.close());
beforeEach(async () => {
  await client.exec("truncate payments restart identity");
});

const row = (over: Partial<NewPayment> = {}): NewPayment => ({
  network: TESTNET,
  sender: "agent-1",
  sponsor: "facilitator",
  recipient: "merchant",
  nonce: 7n,
  expiry: 1000n,
  amount: 1000n,
  asset: "hh-WRNT",
  ...over,
});
const insert = (over: Partial<NewPayment> = {}) =>
  db.insert(payments).values(row(over));

/**
 * Asserts the insert fails with a specific Postgres error and names the
 * expected constraint. Drizzle wraps driver errors, so the Postgres code is
 * on err.cause. 23505 = unique violation, 23514 = check.
 */
async function rejectsWith(
  p: Promise<unknown>,
  code: string,
  constraint: string,
) {
  await assert.rejects(p, (err: any) => {
    const cause = err?.cause ?? err;
    assert.equal(
      cause.code,
      code,
      `expected ${code}, got ${cause.code}: ${cause.message}`,
    );
    assert.match(String(cause.message), new RegExp(constraint));
    return true;
  });
}

describe("one live row per sender and nonce", () => {
  test("an EXPIRED nonce can be reused", async () => {
    await insert({ nonce: 7n, state: "expired" });
    await assert.doesNotReject(() => insert({ nonce: 7n, state: "pending" }));
  });

  test("a real duplicate is refused: confirmed 7, then another 7", async () => {
    await insert({ nonce: 7n, state: "confirmed", txHash: "h1" });
    await rejectsWith(
      insert({ nonce: 7n, state: "pending" }),
      "23505",
      "payments_sender_nonce_uq",
    );
  });
});

describe("one payment in flight per agent", () => {
  test("a second pending row for the same agent is refused", async () => {
    await insert({ nonce: 7n, state: "pending" });
    await rejectsWith(
      insert({ nonce: 8n, state: "pending" }),
      "23505",
      "payments_one_pending_uq",
    );
  });

  test("a DIFFERENT agent can have its own pending payment", async () => {
    await insert({ sender: "agent-1", state: "pending" });
    await assert.doesNotReject(() =>
      insert({ sender: "agent-2", state: "pending" }),
    );
  });
});

describe("one receipt, one row", () => {
  test("the same tx hash cannot confirm two rows", async () => {
    await insert({ nonce: 7n, state: "confirmed", txHash: "h1" });
    await rejectsWith(
      insert({ nonce: 8n, state: "confirmed", txHash: "h1" }),
      "23505",
      "payments_tx_hash_uq",
    );
  });

  test("rows WITHOUT a hash never collide with each other", async () => {
    await insert({ nonce: 7n, state: "expired" });
    await assert.doesNotReject(() => insert({ nonce: 8n, state: "expired" }));
  });
});

describe("uniqueness is per network", () => {
  test("the same sender, nonce and state on mainnet is a different payment", async () => {
    await insert({ network: TESTNET, state: "pending" });
    await assert.doesNotReject(() =>
      insert({ network: MAINNET, state: "pending" }),
    );
  });
});

describe("checks", () => {
  test("a state outside the list is refused by the database, not just the type", async () => {
    await rejectsWith(
      insert({ state: "landed" as never }),
      "23514",
      "payments_state_check",
    );
  });

  test("a negative amount is refused", async () => {
    await rejectsWith(
      insert({ amount: -1n }),
      "23514",
      "payments_amount_unsigned",
    );
  });

  test("a u64-scale amount survives the round trip", async () => {
    const u64Max = 18_446_744_073_709_551_615n;
    await insert({ amount: u64Max });
    const [stored] = await db.select().from(payments);
    assert.equal(stored!.amount, u64Max);
  });
});
