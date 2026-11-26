/**
 * HARNESS: one payment, built and signed by GUARD's code, sent through the
 * real public facilitator, then checked by Guard against the chain.
 * Needs: the probe-repo seller running on :4021, and AGENT_WALLET_EXPORT_PATH in .env.
 * The ledger write is printed, not stored: wiring it in is the /pay route's job.
 *
 *   npx tsx src/harness/guard-pay.ts
 */
import dotenv from "dotenv";
import fs from "fs";
import {
  AccountAddress,
  buildAccountSigner,
  parseWallet,
} from "@concordium/web-sdk";
import { x402Client, x402HTTPClient } from "@x402/fetch";
import { createChainReader, createNodeClient } from "../guard/chain";
import {
  buildPayment,
  expiryFor,
  intentFor,
  isCcd,
  signPayment,
  type PaymentTerms,
} from "../guard/payment";
import { classify } from "../shared/classify";
import { verifyLanded } from "../shared/verify";

dotenv.config();
const URL = process.env.SELLER_URL ?? "http://localhost:4021/weather";
const json = (v: unknown) =>
  JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? x.toString() : x), 2);

// Guard holds the agent's key: this is the one place in the system that may load it.
const wallet = parseWallet(
  fs.readFileSync(process.env.AGENT_WALLET_EXPORT_PATH!, "utf8"),
);
const senderAddress: string = wallet.value.address;
const sender = AccountAddress.fromBase58(senderAddress);
const signer = buildAccountSigner(wallet);
const reader = createChainReader(
  createNodeClient("grpc.testnet.concordium.com", 20000),
);

// ── 1. The 402: untrusted terms.
const challenge = await fetch(URL);
if (challenge.status !== 402)
  throw new Error(`expected 402, got ${challenge.status}`);
const required = JSON.parse(
  Buffer.from(challenge.headers.get("payment-required")!, "base64").toString(
    "utf8",
  ),
);
const req = required.accepts[0];
const terms: PaymentTerms = {
  network: req.network,
  payTo: req.payTo,
  amount: BigInt(req.amount),
  asset: req.asset,
  feePayer: req.extra.feePayer,
  maxTimeoutSeconds: BigInt(req.maxTimeoutSeconds),
  resourceUrl: required.resource?.url,
};
console.log("1. terms from the 402:", json(terms));

// ── 2. Guard's own facts: FINALIZED nonce, Guard's expiry, decimals from chain.
const before = await reader.readFinalizedFacts(sender);
const nonce = before.finalNext;
const expiry = expiryFor(
  BigInt(Math.floor(Date.now() / 1000)),
  terms.maxTimeoutSeconds,
);
const decimals = isCcd(terms.asset)
  ? undefined
  : await reader.tokenDecimals(terms.asset);

// ── 3. Build UNSIGNED, then the intent row (BEFORE signing).
const signable = buildPayment({ terms, sender, nonce, expiry, decimals });
const intent = intentFor(terms, senderAddress, nonce, expiry);
console.log("3. intent Guard records BEFORE signing:", json(intent));

// ── 4. Only now: sign, wrap, send.
const payload = {
  x402Version: 2,
  payload: await signPayment(signable, signer),
  resource: required.resource,
  accepted: req,
};
const http = new x402HTTPClient(new x402Client());
const paid = await fetch(URL, {
  headers: http.encodePaymentSignatureHeader(payload as never),
});
const settleRaw = paid.headers.get("payment-response");
const settle = settleRaw
  ? JSON.parse(Buffer.from(settleRaw, "base64").toString("utf8"))
  : null;
console.log(
  `4. status ${paid.status}; settle (an UNTRUSTED report):`,
  json(settle),
);

// ── 5. Guard checks the CHAIN itself.
const after = await reader.readFinalizedFacts(sender);
const state = classify({
  ourNonce: nonce,
  finalNext: after.finalNext,
  finalizedTime: after.finalizedTime,
  ourExpiry: expiry,
});
console.log("5. classify:", state);

if (state === "landed" && settle?.transaction) {
  const outcome = await reader.readOutcome(settle.transaction);
  const verdict = verifyLanded(
    {
      sender: intent.sender,
      sponsor: intent.sponsor,
      recipient: intent.recipient,
      amount: intent.amount,
      asset: intent.asset,
    },
    outcome,
  );
  console.log("6. verifyLanded:", json(verdict));
}
