/**
 * One-off operator tool: registers an agent in CIS-8004 (testnet), sent BY the
 * agent's own account, so `register` sets agentWallet = that account.
 * Two-pass: register with no URI now; build and pin the Agent Card afterwards.
 *
 *   npx tsx src/tools/register-agent.ts ./486f….export
 */
import fs from "fs";
import {
  AccountAddress,
  CcdAmount,
  ContractAddress,
  Energy,
  Parameter,
  Payload,
  ReceiveName,
  Transaction,
  TransactionExpiry,
  buildAccountSigner,
  parseWallet,
} from "@concordium/web-sdk";
import { createNodeClient } from "../guard/chain";

const MCP = "https://agent-registry-mcp.concordium.com/mcp";
const REGISTRY = ContractAddress.create(12802n, 0n); // testnet, from contract_info
const REGISTER = ReceiveName.fromString("CIS-8004.register"); // from getInstanceInfo

const walletPath = process.argv[2];
if (!walletPath)
  throw new Error(
    "usage: npx tsx src/tools/register-agent.ts <account.export>",
  );
const wallet = parseWallet(fs.readFileSync(walletPath, "utf8"));
const senderB58: string = wallet.value.address;
const sender = AccountAddress.fromBase58(senderB58);
const signer = buildAccountSigner(wallet);
const client = createNodeClient("grpc.testnet.concordium.com", 20000);

/** Call one MCP tool over plain JSON-RPC (your probe showed no session is needed). */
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
const show = (v: unknown) =>
  JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? x.toString() : x), 2);

// ── 1. The parameter bytes, from the MCP builder. It holds no keys; we sign below.
const built = await mcpTool("build_register", {
  network: "testnet",
  sender: senderB58,
});
console.log("1. builder output:", show(built));
const parameter = Parameter.fromHexString(built.parameter_hex);

if (
  built.receive_name !== "CIS-8004.register" ||
  built.contract_address?.index !== 12802
) {
  throw new Error(
    `builder targets ${built.receive_name} on ${show(built.contract_address)}: not sending`,
  );
}
console.log(
  `   builder suggests ${built.suggested_energy} energy; the dry run will measure it`,
);

// ── 2. Dry run: free, and catches a rejection before any fee is paid.
const sim: any = await client.invokeContract({
  contract: REGISTRY,
  method: REGISTER,
  invoker: sender,
  parameter,
  amount: CcdAmount.zero(),
});
console.log("2. dry run:", show(sim));
if (sim.tag !== "success") throw new Error("dry run rejected: not sending");
// Measured energy plus a 30% margin plus a fixed buffer.
const energy = Energy.create(
  BigInt(Math.ceil(Number(sim.usedEnergy.value) * 1.3)) + 500n,
);

// ── 3. Real transaction, signed by the agent's own account.
const payload = Payload.updateContract({
  amount: CcdAmount.zero(),
  address: REGISTRY,
  receiveName: REGISTER,
  message: parameter,
});
const { nonce } = await client.getNextAccountNonce(sender);
const tx = Transaction.updateContract(payload, energy)
  .addMetadata({ sender, nonce, expiry: TransactionExpiry.futureMinutes(5) })
  .build();
const hash = await client.sendTransaction(
  await Transaction.signAndFinalize(tx, signer),
);
console.log("3. tx:", hash.toString());

const status = await client.waitForTransactionFinalization(hash);
console.log("4. finalized summary:", show(status.summary));

// ── 4. The new token id. The spec says the Registered event starts with
//    0xF0 (tag 240), then 0x08, then the u64 token id, little-endian.
const m = show(status.summary).match(/f008([0-9a-f]{16})/i);
if (m) {
  const tokenId = Buffer.from(m[1]!, "hex").readBigUInt64LE(0);
  console.log(`5. token_id = ${tokenId}`);
} else {
  console.log(
    "5. Registered event not found in the printed form: read it from the summary above.",
  );
}
