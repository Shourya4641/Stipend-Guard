/**
 * HARNESS, not product code: reads real finalized facts from testnet and
 * classifies four scenarios. Needs AGENT_ADDRESS in .env.
 *
 *   npx tsx src/harness/classify-live.ts
 */
import dotenv from "dotenv";
import { AccountAddress } from "@concordium/web-sdk";
import { createNodeClient, createChainReader } from "../guard/chain";
import { classify } from "../shared/classify";

dotenv.config();

const agent = AccountAddress.fromBase58(process.env.AGENT_ADDRESS!);

const reader = createChainReader(
  createNodeClient("grpc.testnet.concordium.com", 20000),
);
const { finalNext, finalizedTime } = await reader.readFinalizedFacts(agent);

console.log("finalNext:    ", finalNext);
console.log(
  "finalizedTime:",
  finalizedTime,
  new Date(Number(finalizedTime) * 1000).toISOString(),
);

const scenarios: [string, bigint, bigint][] = [
  ["Step 0 payment: nonce 6, settled last week", 6n, 1795100813n],
  ["next unused nonce, expiry 5 min ahead", finalNext, finalizedTime + 300n],
  ["next unused nonce, expiry 1 min ago", finalNext, finalizedTime - 60n],
  ["one nonce ahead of the chain", finalNext + 1n, finalizedTime + 300n],
];

for (const [label, ourNonce, ourExpiry] of scenarios) {
  const state = classify({ ourNonce, finalNext, finalizedTime, ourExpiry });
  console.log(`${label.padEnd(45)} → ${state}`);
}
