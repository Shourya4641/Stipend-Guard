/**
 * The agent. It holds NO key and it can ask Guard to pay; it cannot sign anything itself.
 */
import dotenv from "dotenv";
import fs from "fs";
import { z } from "zod";
import { x402Client, x402HTTPClient } from "@x402/fetch";

dotenv.config();
const SELLER = process.env.SELLER_URL ?? "http://localhost:4021/weather";
const GUARD = process.env.GUARD_URL ?? "http://localhost:3100";
/** The agent's memory between runs: just its last receipt. Not a secret, and Guard treats it as a hint. */
const STATE = ".agent-state.json";

const guardReply = z.discriminatedUnion("ok", [
  z.object({
    ok: z.literal(true),
    paymentId: z.string(),
    payload: z.unknown(),
  }),
  z.object({
    ok: z.literal(false),
    reason: z.string(),
    retryableLater: z.boolean(),
    alarm: z.literal(true).optional(),
    detail: z.string().optional(),
  }),
]);
/** A missing, empty or broken state file means "no receipt": safe, because Guard treats
 *  a payment with no receipt as landed_unverified, which still counts as spent. */
function readLastReceipt(): string | undefined {
  if (!fs.existsSync(STATE)) return undefined;
  try {
    return JSON.parse(fs.readFileSync(STATE, "utf8")).lastReceipt;
  } catch {
    console.warn(
      `[agent] ${STATE} is unreadable; continuing without a receipt`,
    );
    return undefined;
  }
}

const lastReceipt = readLastReceipt();

// ── 1. Ask for the resource and get the seller's terms.
const challenge = await fetch(SELLER);
if (challenge.status !== 402)
  throw new Error(`expected 402, got ${challenge.status}`);
const required = JSON.parse(
  Buffer.from(challenge.headers.get("payment-required")!, "base64").toString(
    "utf8",
  ),
);
const req = required.accepts[0];

// ── 2. Ask GUARD to pay. The agent can't sign; Guard decides.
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
  console.log(`Guard error (HTTP ${guardRes.status}):`, await guardRes.text());
  process.exit(1);
}

const decision = guardReply.parse(await guardRes.json());

if (!decision.ok) {
  console.log(`Guard refused:`, decision);
  process.exit(1);
}

console.log(`Guard signed payment #${decision.paymentId}`);

// ── 3. Hand Guard's signed payload to the seller.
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
console.log(`seller: ${paid.status}`, await paid.text());

// ── 4. Remember the receipt for next time. Guard will check it against the chain.
if (settle?.transaction) {
  fs.writeFileSync(STATE, JSON.stringify({ lastReceipt: settle.transaction }));
  console.log("receipt:", settle.transaction);
}
