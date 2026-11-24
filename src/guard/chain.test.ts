import { test } from "node:test";
import assert from "node:assert/strict";
import { createChainReader } from "./chain";

test("both reads are pinned to the SAME finalized block hash", async () => {
  const hash = { fake: "block-100" };
  const seen: unknown[] = [];

  const client = {
    getConsensusStatus: async () => ({ lastFinalizedBlock: hash }),
    getBlockInfo: async (h: unknown) => {
      seen.push(h);
      return { blockSlotTime: new Date(1_795_100_000_500) };
    },
    getAccountInfo: async (_account: unknown, h: unknown) => {
      seen.push(h);
      return { accountNonce: { value: 9n } };
    },
  };

  const facts = await createChainReader(client as never).readFinalizedFacts(
    {} as never,
  );

  // The property the whole module exists for.
  assert.deepEqual(seen, [hash, hash]);
  assert.equal(facts.finalNext, 9n);
  // Milliseconds are floored to whole seconds, never rounded up.
  assert.equal(facts.finalizedTime, 1_795_100_000n);
});
