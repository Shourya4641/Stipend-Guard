/**
 * HARNESS: answers two open questions before Guard's verify code is written.
 *   1. Does the v12 client have getBlockItems?
 *   2. What do the finalized summary and the full block item look like?
 *
 * `as any` is deliberate HERE ONLY: we are discovering shapes, not trusting them.
 *   npx tsx src/harness/read-tx.ts
 */
import dotenv from "dotenv";
import { TransactionHash } from "@concordium/web-sdk";
import { createNodeClient } from "../guard/chain";

dotenv.config();

// Your Step 0 hh-WRNT payment (nonce 6).
const HASH = "b656899085dc35727f4f4d20059d285f58b28664bb33183baea0ba428d3aa2c0";
const HASH_0 =
  "0000000000000000000000000000000000000000000000000000000000000000";

const client: any = createNodeClient("grpc.testnet.concordium.com", 20000);

// Q2a: the summary. Expect sender, sponsor, events, but NO nonce.
const status = await client.getBlockItemStatus(
  TransactionHash.fromHexString(HASH),
);
const status_0 = await client.getBlockItemStatus(
  TransactionHash.fromHexString(HASH_0),
);
console.log("===== status =====");
console.dir(status, { depth: null });

console.log("===== status_0 =====");
console.dir(status_0, { depth: null });

// Q1: does the wrapper exist?
console.log(
  "\n===== getBlockItems on client:",
  typeof client.getBlockItems,
  "=====",
);

// Q2b: if it exists, print the items of the block our payment finalized in.
if (
  status?.status === "finalized" &&
  typeof client.getBlockItems === "function"
) {
  const blockHash = status.outcome.blockHash;
  for await (const item of client.getBlockItems(blockHash)) {
    console.dir(item, { depth: 6 });
  }
}
