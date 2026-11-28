/**
 * Pins the hosted Agent Card on-chain (setAgentURI), then checks the badge.
 * Sent by the agent account, which owns the NFT.
 */
import { createHash } from "crypto";
import {
  builtSchema,
  MCP_BASE,
  show,
  submitRegistryUpdate,
} from "./registry-lib";

const BADGE = "JyP9U3BXncULfCD3cgxTN";
const AGENT = "486fknhrFMxo6W6T65asdAmgVUqGBds49JpqZwPxZFt79z32V9";
const AGENT_URI =
  "https://gist.githubusercontent.com/Shourya4641/3e1fb8d7504527424850c045ffcdad10/raw/guard-agent.json";

const walletPath = process.argv[2];
if (!walletPath)
  throw new Error("usage: npx tsx src/tools/pin-card.ts <agent.export>");

// ── 1. Hash what is ACTUALLY hosted, right now. Never pin a hash from memory.
const hosted = Buffer.from(await (await fetch(AGENT_URI)).arrayBuffer());
const hash = createHash("sha256").update(hosted).digest("hex");
console.log("1. hosted card sha256:", hash);

// ── 2. The setAgentURI parameter, from the REST builder.
const qs = new URLSearchParams({
  agent_uri: AGENT_URI,
  metadata_hash_hex: hash,
  sender: AGENT,
});
const res = await fetch(`${MCP_BASE}/v1/build-set-agent-uri/${BADGE}?${qs}`);
const rawBuilt = await res.json();
console.log(`2. builder (HTTP ${res.status}):`, show(rawBuilt));
if (!res.ok) throw new Error("builder refused");
const built = builtSchema.parse(rawBuilt); // throws, naming the field, if the shape differs
console.log(`2. builder (HTTP ${res.status}):`, show(built));
if (!res.ok) throw new Error("builder refused");

// ── 3. Dry-run and send.
const status: any = await submitRegistryUpdate(
  walletPath,
  built,
  "CIS-8004.setAgentURI",
);
console.log(
  "3. finalized:",
  show(status.summary?.transactionType),
  "cost",
  show(status.summary?.cost),
);

// ── 4. The badge check: on-chain record + hosted card + badge block, all at once.
const check = await (await fetch(`${MCP_BASE}/v1/check-badge/${BADGE}`)).json();
console.log("4. check-badge:", show(check));
