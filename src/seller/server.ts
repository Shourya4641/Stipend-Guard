/**
 * Demo merchants for Stipend Guard. Two x402 sellers, same shop, different settings:
 *   :4021  the REAL seller       payTo = its registered agentWallet, its own badge
 *   :4022  a LOOK-ALIKE          payTo = someone else, but it COPIES the real badge
 * Guard pays the first and refuses the second (badge's wallet != payTo).
 *
 * A seller holds an ADDRESS, never a key.
 *   npx tsx src/seller/server.ts
 */
import "dotenv/config";
import express from "express";
import { paymentMiddleware, x402ResourceServer } from "@x402/express";
import { HTTPFacilitatorClient } from "@x402/core/server";
import { ExactConcordiumScheme } from "@x402/concordium/exact/server";

// `||`, not `??`: an empty variable in .env (e.g. `SELLER_PAY_TO=`) falls back to the default.
const NETWORK = "ccd:4221332d34e1694168c2a0c0b3fd0f27"; // Concordium testnet
const FACILITATOR =
  process.env.FACILITATOR_URL || "https://ccd-facilitator.fizzl.eu/";
const PRICE = { amount: "1000", asset: process.env.SELLER_ASSET || "hh-WRNT" };

/** The real seller's Agent Registry badge (token 1586). The look-alike copies it. */
const REAL_BADGE = process.env.SELLER_BADGE || "JyP9Uq9kuhRKWSBkjvnVn";
const REAL_PAY_TO =
  process.env.SELLER_PAY_TO ||
  "4G4EM5rGSLTLQefE26AdUYiZrFp8FCGhkEeTMJVJmDAYBVNpTq";
const LOOKALIKE_PAY_TO =
  process.env.LOOKALIKE_PAY_TO ||
  "3Y7Doqc3JMtc6AQghCowG59hSBUQAB5LZPDkL4aoiijPa4w4xe";

const dim = (s: string) => `\x1b[2m${s}\x1b[0m`;

/**
 * One facilitator client, shared by both sellers. Its verify/settle answers are
 * printed, so a refusal shows the facilitator's REAL reason instead of the
 * generic "invalid_payload" the middleware sends back to the buyer.
 * (Assumes the client exposes verify() and settle(), as an x402 facilitator client does.)
 */
function createLoggingFacilitator(url: string) {
  const client = new HTTPFacilitatorClient({ url });
  for (const method of ["verify", "settle"] as const) {
    const real = (client as any)[method]?.bind(client);
    if (typeof real !== "function") {
      console.log(dim(`[facilitator] no ${method}() method to log`));
      continue;
    }
    (client as any)[method] = async (...args: unknown[]) => {
      try {
        const result = await real(...args);
        console.log(`[facilitator ${method}]`, JSON.stringify(result));
        return result;
      } catch (err) {
        console.log(`[facilitator ${method}] THREW:`, (err as Error).message);
        throw err;
      }
    };
  }
  return client;
}

const facilitator = createLoggingFacilitator(FACILITATOR);

function createSeller(opts: {
  name: string;
  payTo: string;
  agentBadge: string;
}) {
  const app = express();

  // One line per request, so the video shows the seller's side too.
  app.use((req, _res, next) => {
    const paying = req.header("payment-signature")
      ? "with payment"
      : "no payment → 402";
    console.log(`[${opts.name}] ${req.method} ${req.path} ${dim(paying)}`);
    next();
  });

  app.use(
    paymentMiddleware(
      {
        "GET /weather": {
          accepts: [
            {
              scheme: "exact",
              price: PRICE,
              network: NETWORK,
              payTo: opts.payTo,
              // The identity CLAIM. Guard treats it as a hint and checks it on chain.
              extra: { agentBadge: opts.agentBadge },
            },
          ],
          description: "Weather data",
          mimeType: "application/json",
        },
      },
      new x402ResourceServer(facilitator).register(
        NETWORK,
        new ExactConcordiumScheme(),
      ),
    ),
  );

  app.get("/weather", (_req, res) => {
    console.log(`[${opts.name}] paid → serving the report`);
    res.send({ report: { weather: "sunny", temperature: 70 } });
  });

  return app;
}

createSeller({
  name: "seller",
  payTo: REAL_PAY_TO,
  agentBadge: REAL_BADGE,
}).listen(4021, () =>
  console.log(
    `[seller]     :4021  payTo ${REAL_PAY_TO.slice(0, 8)}…  badge ${REAL_BADGE}`,
  ),
);
createSeller({
  name: "look-alike",
  payTo: LOOKALIKE_PAY_TO,
  agentBadge: REAL_BADGE,
}).listen(4022, () =>
  console.log(
    `[look-alike] :4022  payTo ${LOOKALIKE_PAY_TO.slice(0, 8)}…  badge ${REAL_BADGE} (copied)`,
  ),
);
