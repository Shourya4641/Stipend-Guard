/**
 * Builds an Agent Card via the MCP tool, adds x402Support, writes the EXACT bytes
 * we'll host, and prints their SHA-256 (the value to pin on-chain).
 */
import fs from "fs";
import { createHash } from "crypto";

const MCP = "https://agent-registry-mcp.concordium.com/mcp";
async function mcpTool(name: string, args: object): Promise<any> {
  const r = await fetch(MCP, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name, arguments: args },
    }),
  });
  const j: any = await r.json();
  if (j.error || j.result?.isError)
    throw new Error(`${name} failed: ${JSON.stringify(j.error ?? j.result)}`);
  return JSON.parse(j.result.content[0].text);
}

const AGENT = "486fknhrFMxo6W6T65asdAmgVUqGBds49JpqZwPxZFt79z32V9";
const OUT = "agents/guard-agent.json";

const AGENT_URI =
  "https://gist.githubusercontent.com/Shourya4641/3e1fb8d7504527424850c045ffcdad10/raw/guard-agent.json";

const built = await mcpTool("build_agent_card", {
  network: "testnet",
  name: "Stipend Guard Agent",
  description:
    "An AI buying agent that cannot sign payments on its own. Every x402 payment it makes " +
    "is checked and signed by Stipend Guard, only within a spending mandate signed by its " +
    "identity-verified owner, and every payment is recorded in an auditable ledger.",
  agent_uri: AGENT_URI,
  owner_account: AGENT,
  agent_wallet: AGENT,
  token_id: "1544",
  version: "1.0.0",
  skills: [
    {
      id: "x402-pay",
      name: "Pay for APIs via x402",
      description:
        "Buys data and API access with sponsored x402 payments in CCD or protocol-level tokens. " +
        "The facilitator pays the network fee.",
      tags: ["x402", "payments", "concordium"],
    },
    {
      id: "mandate-limited-spending",
      name: "Owner-mandated spending",
      description:
        "Each payment must fit per-payment and per-window caps in a mandate signed by the " +
        "agent's owner. Refused payments are explained, never bypassed.",
      tags: ["mandate", "spend-limits", "accountability"],
    },
  ],
  documentation_url:
    "https://gist.githubusercontent.com/Shourya4641/3e1fb8d7504527424850c045ffcdad10/raw/guard-agent.json",
});
console.log("builder output keys:", Object.keys(built)); 

// The card JSON. Field name unverified: printed above if this guess is wrong.
const raw = built.agent_card_json;
if (raw === undefined) throw new Error("builder returned no agent_card_json");
const card = typeof raw === "string" ? JSON.parse(raw) : raw;
card.x402Support = true;

console.log("badge (token address):", built.token_address);

const bytes = JSON.stringify(card, null, 2) + "\n";
fs.mkdirSync("agents", { recursive: true });
fs.writeFileSync(OUT, bytes);
console.log(
  `wrote ${OUT}; sha256 = ${createHash("sha256").update(bytes).digest("hex")}`,
);
