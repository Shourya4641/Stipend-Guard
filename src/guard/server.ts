/**
 * Entrypoint.
 */
import dotenv from "dotenv";
import { loadConfig } from "./config";
import { createDb, runMigrations } from "./db/client";
import { createLedger } from "./db/ledger";
import { createMandateStore } from "./db/mandate-store";
import {
  createChainReader,
  createNodeClient,
  createSignatureVerifier,
} from "./chain";
import { loadGuardSigner } from "./signer";
import { createMandateService } from "./mandates";
import { createPayeeChecker } from "./payee";
import { createPayService } from "./pay";
import { createStatement } from "./statement";
import { createApp } from "./app";
import { logDecision, logSettle } from "./log";
import type { DecisionRecord } from "./pay";

dotenv.config();
const config = loadConfig();

await runMigrations(config.DATABASE_URL);
const { db, close } = createDb(config.DATABASE_URL);

const nowSeconds = () => BigInt(Math.floor(Date.now() / 1000));
const node = createNodeClient(config.GRPC_HOST, config.GRPC_PORT);
const signer = loadGuardSigner(config.AGENT_WALLET_EXPORT_PATH);
const mandateStore = createMandateStore(db as never);
const decisions: DecisionRecord[] = [];

const mandates = createMandateService({
  verifySignature: createSignatureVerifier(node),
  store: mandateStore,
  agent: signer.address,
  network: config.NETWORK,
  guardId: config.GUARD_ID,
  nowSeconds,
});

const ledger = createLedger(db as never);
const statement = createStatement({
  ledger,
  mandates,
  agent: signer.address,
  network: config.NETWORK,
  nowSeconds,
  explorer: "https://ccdexplorer.io/testnet",
  decisions: () => decisions,
});

// Re-verify the stored mandate. Identical text is accepted again as "same".
const stored = await mandateStore.latest(config.NETWORK, signer.address);
if (stored) {
  const r = await mandates.accept(JSON.parse(stored.envelope));
  console.log(
    r.ok
      ? `[guard] mandate v${r.mandate.version} active`
      : `[guard] stored mandate REJECTED: ${r.reason}`,
  );
} else {
  console.log(
    "[guard] no mandate yet: refusing all payments until the owner signs one at /owner",
  );
}

const { pay, reportReceipt, reconcileOnce } = createPayService({
  ledger: createLedger(db as never),
  chain: createChainReader(node),
  signer,
  mandates,
  payees: createPayeeChecker({
    mcpBase: "https://agent-registry-mcp.concordium.com",
    network: "testnet",
  }),
  onDecision: (d) => {
    logDecision(d);
    decisions.unshift(d);
    decisions.splice(20);
  },
  nowSeconds,
  network: config.NETWORK,
});

// The reconciler. `running` stops passes from overlapping if one is slow.
let running = false;
const reconciler = setInterval(async () => {
  if (running) return;
  running = true;
  try {
    for (const line of await reconcileOnce()) logSettle("reconciler", line);
  } catch (err) {
    console.error(
      "[guard] reconciler pass failed (will retry):",
      (err as Error).message,
    );
  } finally {
    running = false;
  }
}, 30_000);

for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.once(sig, async () => {
    clearInterval(reconciler);
    await close();
    process.exit(0);
  });
}

createApp({
  pay,
  mandates,
  statement,
  defaultOwner: config.OWNER_ADDRESS,
  reportReceipt,
}).listen(config.PORT, () => {
  console.log(
    `[guard] listening on :${config.PORT}, signing for agent ${signer.address}`,
  );
});
