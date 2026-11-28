/**
 * Shared helpers for one-off CIS-8004 operator tools (testnet).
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
import { z } from "zod";
import { createNodeClient } from "../guard/chain";

export const MCP_BASE = "https://agent-registry-mcp.concordium.com";
export const REGISTRY = { index: 12802, subindex: 0 }; // testnet

export const show = (v: unknown) =>
  JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? x.toString() : x), 2);

/** One MCP tool over plain JSON-RPC. */
export async function mcpTool(name: string, args: object): Promise<any> {
  const r = await fetch(`${MCP_BASE}/mcp`, {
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

/** A builder's output. Checked at runtime: it comes from an outside service. */
export const builtSchema = z.object({
  receive_name: z.string(),
  parameter_hex: z.string().regex(/^[0-9a-fA-F]*$/, "hex only"),
  contract_address: z.object({ index: z.number(), subindex: z.number() }),
});
export type Built = z.infer<typeof builtSchema>;

/**
 * Dry-run, then sign with `walletPath`'s key and send. Refuses if the builder
 * targets anything other than the registry and the entrypoint we expect.
 */
export async function submitRegistryUpdate(
  walletPath: string,
  built: Built,
  expectedEntry: string,
) {
  if (
    built.receive_name !== expectedEntry ||
    built.contract_address?.index !== REGISTRY.index ||
    built.contract_address?.subindex !== REGISTRY.subindex
  ) {
    throw new Error(
      `builder targets ${built.receive_name} on ${show(built.contract_address)}: not sending`,
    );
  }

  const wallet = parseWallet(fs.readFileSync(walletPath, "utf8"));
  const sender = AccountAddress.fromBase58(wallet.value.address);
  const signer = buildAccountSigner(wallet);
  const client = createNodeClient("grpc.testnet.concordium.com", 20000);

  const contract = ContractAddress.create(
    BigInt(REGISTRY.index),
    BigInt(REGISTRY.subindex),
  );
  const receiveName = ReceiveName.fromString(expectedEntry);
  const parameter = Parameter.fromHexString(built.parameter_hex);

  // Dry run: free, and catches a rejection before any fee.
  const sim: any = await client.invokeContract({
    contract,
    method: receiveName,
    invoker: sender,
    parameter,
    amount: CcdAmount.zero(),
  });
  if (sim.tag !== "success") throw new Error(`dry run rejected: ${show(sim)}`);
  const energy = Energy.create(
    BigInt(Math.ceil(Number(sim.usedEnergy.value) * 1.3)) + 500n,
  );

  const payload = Payload.updateContract({
    amount: CcdAmount.zero(),
    address: contract,
    receiveName,
    message: parameter,
  });
  const { nonce } = await client.getNextAccountNonce(sender);
  const tx = Transaction.updateContract(payload, energy)
    .addMetadata({ sender, nonce, expiry: TransactionExpiry.futureMinutes(5) })
    .build();
  const hash = await client.sendTransaction(
    await Transaction.signAndFinalize(tx, signer),
  );
  console.log("tx:", hash.toString());

  const status: any = await client.waitForTransactionFinalization(hash);

  if (status.summary?.transactionType === "failed") {
    throw new Error(
      `transaction ${hash.toString()} was REJECTED: ${show(status.summary.rejectReason)}`,
    );
  }
  return status;
}
