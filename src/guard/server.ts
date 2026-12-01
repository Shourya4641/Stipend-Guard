/**
 * Entrypoint. The ONLY file that reads the environment, builds real dependencies,
 * or opens a port. Everything else receives what it needs (PayDeps).
 *
 *   npx tsx src/guard/server.ts
 */
import dotenv from "dotenv";
import { loadConfig } from "./config";
import { createDb, runMigrations } from "./db/client";
import { createLedger } from "./db/ledger";
import { createChainReader, createNodeClient } from "./chain";
import { loadGuardSigner } from "./signer";
import { createMandateStore, loadMandates } from "./mandates";
import { createPayService } from "./pay";
import { createApp } from "./app";
import { createPayeeChecker } from "./payee";

dotenv.config();
const config = loadConfig();

await runMigrations(config.DATABASE_URL);
const { db, close } = createDb(config.DATABASE_URL);

const signer = loadGuardSigner(config.AGENT_WALLET_EXPORT_PATH);
const mandates = createMandateStore(loadMandates(config.MANDATE_PATH));

const { pay } = createPayService({
  ledger: createLedger(db as never),
  chain: createChainReader(
    createNodeClient(config.GRPC_HOST, config.GRPC_PORT),
  ),
  signer,
  mandates,
  nowSeconds: () => BigInt(Math.floor(Date.now() / 1000)),
  payees: createPayeeChecker({
    mcpBase: "https://agent-registry-mcp.concordium.com",
    network: "testnet",
  }),
});

for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.once(sig, async () => {
    await close();
    process.exit(0);
  });
}

createApp({ pay }).listen(config.PORT, () => {
  console.log(
    `[guard] listening on :${config.PORT}, signing for agent ${signer.address}`,
  );
});
