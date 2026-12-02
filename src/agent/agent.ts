/**
 * The agent. It holds NO key and imports NOTHING from guard/.
 *   npx tsx src/agent/agent.ts                                        # real seller
 *   SELLER_URL=http://localhost:4022/weather npx tsx src/agent/agent.ts   # look-alike
 */
import dotenv from "dotenv";
import fs from "fs";
import { z } from "zod";
import { x402Client, x402HTTPClient } from "@x402/fetch";

dotenv.config();
const SELLER = process.env.SELLER_URL ?? "http://localhost:4021/weather";
const GUARD = process.env.GUARD_URL ?? "http://localhost:3100";
const STATE = process.env.AGENT_STATE ?? ".agent-state.json";
const EXPLORER = "https://ccdexplorer.io/testnet/transaction";

const paint = (code: number) => (s: string) => `\x1b[${code}m${s}\x1b[0m`;
const green = paint(32),
  red = paint(31),
  cyan = paint(36),
  dim = paint(2),
  bold = paint(1);
const short = (s: string) => `${s.slice(0, 8)}…`;
const say = (arrow: string, text: string) =>
  console.log(`${cyan(arrow)} ${text}`);

/** A missing, empty or broken state file means "no receipt": safe (Guard counts it as spent). */
function readLastReceipt(): string | undefined {
  if (!fs.existsSync(STATE)) return undefined;
  try {
    return JSON.parse(fs.readFileSync(STATE, "utf8")).lastReceipt;
  } catch {
    console.warn(
      dim(`[agent] ${STATE} unreadable; continuing without a receipt`),
    );
    return undefined;
  }
}

const traceStep = z.object({
  step: z.string(),
  ok: z.boolean(),
  detail: z.string(),
});
const guardReply = z.discriminatedUnion("ok", [
  z.object({
    ok: z.literal(true),
    paymentId: z.string(),
    payload: z.unknown(),
    trace: z.array(traceStep),
  }),
  z.object({
    ok: z.literal(false),
    reason: z.string(),
    retryableLater: z.boolean(),
    alarm: z.literal(true).optional(),
    detail: z.string().optional(),
    trace: z.array(traceStep),
  }),
]);

console.log(bold(`\n[agent] I hold no key. Buying ${SELLER}`));

// ── 1. Ask for the resource.
say("→", `GET ${SELLER}`);
const challenge = await fetch(SELLER);
if (challenge.status !== 402)
  throw new Error(`expected 402, got ${challenge.status}`);
const required = JSON.parse(
  Buffer.from(challenge.headers.get("payment-required")!, "base64").toString(
    "utf8",
  ),
);
const req = required.accepts[0];
say(
  "←",
  `402 Payment Required: ${req.amount} ${req.asset} to ${short(req.payTo)}` +
    (req.extra?.agentBadge
      ? `, claims to be agent ${req.extra.agentBadge}`
      : ", no identity claimed"),
);

// ── 2. Ask GUARD to pay.
const lastReceipt = readLastReceipt();
say(
  "→",
  `asking Guard to pay${lastReceipt ? ` (with my last receipt ${short(lastReceipt)})` : ""}`,
);
const guardRes = await fetch(`${GUARD}/pay`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({
    terms: {
      network: req.network,
      payTo: req.payTo,
      amount: req.amount,
      asset: req.asset,
      feePayer: req.extra.feePayer,
      maxTimeoutSeconds: req.maxTimeoutSeconds,
      resourceUrl: required.resource?.url,
      payeeBadge: req.extra?.agentBadge,
    },
    ...(lastReceipt && { previousReceipt: lastReceipt }),
  }),
});
if (!guardRes.ok) {
  console.log(
    red(`Guard error (HTTP ${guardRes.status}): ${await guardRes.text()}`),
  );
  process.exit(1);
}
const decision = guardReply.parse(await guardRes.json());

say("←", "Guard's reasoning:");
for (const t of decision.trace)
  console.log(
    `     ${t.ok ? green("✓") : red("✗")} ${t.step.padEnd(9)} ${t.detail}`,
  );

if (!decision.ok) {
  console.log(
    red(bold(`\n[agent] Guard REFUSED: ${decision.reason}`)) +
      (decision.retryableLater
        ? dim("  (may succeed later)")
        : dim("  (will not succeed as is)")),
  );
  process.exit(1);
}
console.log(
  green(bold(`\n[agent] Guard signed payment #${decision.paymentId}`)),
);

// Demo/test switch: simulate an agent that crashes after Guard signs, before paying.
if (process.env.ABANDON) {
  console.log(dim("[agent] ABANDON set: stopping before paying the seller"));
  process.exit(0);
}

// ── 3. Hand Guard's signed payload to the seller.
say("→", "paying the seller with Guard's signed payload");
const payload = {
  x402Version: 2,
  payload: decision.payload,
  resource: required.resource,
  accepted: req,
};
const http = new x402HTTPClient(new x402Client());
const paid = await fetch(SELLER, {
  headers: http.encodePaymentSignatureHeader(payload as never),
});
const settleRaw = paid.headers.get("payment-response");
const settle = settleRaw
  ? JSON.parse(Buffer.from(settleRaw, "base64").toString("utf8"))
  : null;
say("←", `${paid.status} ${await paid.text()}`);

// ── 4. Report the receipt to Guard NOW, and keep it as a fallback for the next /pay.
if (settle?.transaction) {
  fs.writeFileSync(STATE, JSON.stringify({ lastReceipt: settle.transaction }));
  console.log(dim(`     receipt: ${EXPLORER}/${settle.transaction}`));
  say("→", "reporting the receipt to Guard");
  const ack = await fetch(`${GUARD}/receipt`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ receipt: settle.transaction }),
  });
  const ackShape = z.object({ resolved: z.boolean(), detail: z.string() });
  const r = ackShape.safeParse(await ack.json().catch(() => undefined));
  say("←", `Guard: ${r.success ? r.data.detail : `HTTP ${ack.status}`}`);
}
