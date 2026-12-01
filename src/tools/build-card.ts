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

const AGENT = "4G4EM5rGSLTLQefE26AdUYiZrFp8FCGhkEeTMJVJmDAYBVNpTq";
const OUT = "agents/seller-agent.json";

const AGENT_URI =
  "https://gist.githubusercontent.com/Shourya4641/3e1fb8d7504527424850c045ffcdad10/raw/seller-agent.json";

const built = await mcpTool("build_agent_card", {
  network: "testnet",
  name: "Stipend Guard Demo Weather Seller",
  description:
    "A demo x402 merchant that sells a weather report for 1000 atomic hh-WRNT per request. " +
    "Payments are sponsored by an x402 facilitator and settle on Concordium testnet.",
  agent_uri: AGENT_URI,
  owner_account: AGENT,
  agent_wallet: AGENT,
  token_id: "1586",
  version: "1.0.0",
  skills: [
    {
      id: "weather-report",
      name: "Weather report",
      description:
        "Returns a small JSON weather report after an x402 payment settles.",
      tags: ["weather", "x402", "demo"],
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
