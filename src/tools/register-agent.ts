/**
 * Registers an agent in CIS-8004 (testnet), sent BY the account itself,
 * so `register` sets agentWallet = that account. No URI yet: the card is pinned after.
 */
import fs from "fs";
import { parseWallet } from "@concordium/web-sdk";
import {
  builtSchema,
  mcpTool,
  show,
  submitRegistryUpdate,
} from "./registry-lib";

const walletPath = process.argv[2];
if (!walletPath)
  throw new Error(
    "usage: npx tsx src/tools/register-agent.ts <account.export>",
  );
const address: string = parseWallet(fs.readFileSync(walletPath, "utf8")).value
  .address;

const raw = await mcpTool("build_register", {
  network: "testnet",
  sender: address,
});
console.log("1. builder:", show(raw));
const built = builtSchema.parse(raw);

const status: any = await submitRegistryUpdate(
  walletPath,
  built,
  "CIS-8004.register",
);

// The spec's Registered event: 0xF0, 0x08, then the u64 token id, little-endian.
const m = show(status.summary).match(/f008([0-9a-f]{16})/i);
if (!m) throw new Error("Registered event not found: read the summary by hand");
console.log(
  `2. registered: token_id = ${Buffer.from(m[1]!, "hex").readBigUInt64LE(0)}`,
);
