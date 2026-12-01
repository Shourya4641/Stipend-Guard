/** Read once at startup and refuses to start on anything missing that has no safe default. */
import { z } from "zod";

const schema = z.object({
  DATABASE_URL: z.url("must be a postgres:// connection string"),
  AGENT_WALLET_EXPORT_PATH: z
    .string()
    .min(1, "Guard holds the agent key: path required"),
  GUARD_ID: z.string().default("stipend-guard-1"),
  NETWORK: z.string().default("ccd:4221332d34e1694168c2a0c0b3fd0f27"),
  OWNER_ADDRESS: z
    .string()
    .default("3Y7Doqc3JMtc6AQghCowG59hSBUQAB5LZPDkL4aoiijPa4w4xe"),
  GRPC_HOST: z.string().default("grpc.testnet.concordium.com"),
  GRPC_PORT: z.coerce.number().int().positive().default(20000),
  PORT: z.coerce.number().int().positive().default(3100),
});

export function loadConfig(env: NodeJS.ProcessEnv = process.env) {
  const r = schema.safeParse(env);
  if (!r.success) {
    // Every problem at once, not one per restart (Stipend's env.ts).
    const issues = r.error.issues
      .map((i) => `  - ${i.path.join(".")}: ${i.message}`)
      .join("\n");
    throw new Error(`guard: invalid configuration\n${issues}`);
  }
  return r.data;
}
