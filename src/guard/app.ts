/**
 * HTTP layer: parse, call the pay service, map the outcome to a status.
 */
import express from "express";
import { z } from "zod";
import type { PayService } from "./pay";
import path from "path";
import { fileURLToPath } from "url";
import { logMandate, logSettle } from "./log";
import type { MandateService } from "./mandates";

const bodySchema = z.object({
  terms: z.object({
    network: z.string().min(1),
    payTo: z.string().min(1),
    amount: z.string().regex(/^\d+$/, "atomic units, digits only"),
    asset: z.string().min(1),
    feePayer: z.string().min(1),
    maxTimeoutSeconds: z.number().int().positive(),
    resourceUrl: z.string().optional(),
    payeeBadge: z.string().optional(),
  }),
  previousReceipt: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .optional(),
});

export function createApp(deps: {
  pay: PayService["pay"];
  mandates: MandateService;
  defaultOwner: string;
  statement: () => Promise<unknown>;
  reportReceipt: PayService["reportReceipt"];
}) {
  const app = express();
  app.use(express.json());

  app.post("/pay", async (req, res, next) => {
    const parsed = bodySchema.safeParse(req.body);
    if (!parsed.success) {
      res
        .status(400)
        .json({ error: "malformed_request", issues: parsed.error.issues });
      return;
    }
    try {
      const { terms, previousReceipt } = parsed.data;
      const result = await deps.pay({
        terms: {
          ...terms,
          amount: BigInt(terms.amount),
          maxTimeoutSeconds: BigInt(terms.maxTimeoutSeconds),
        },
        previousReceipt,
      });
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  /** Accept an owner-signed mandate. Rejections are ANSWERS: 400 with the reason. */
  app.post("/mandate", async (req, res, next) => {
    try {
      const r = await deps.mandates.accept(req.body);

      logMandate(
        r.ok,
        r.ok
          ? `ACCEPTED v${r.mandate.version} (${r.stored})`
          : `REJECTED: ${r.reason}`,
      );

      res.status(r.ok ? 200 : 400).json(
        r.ok
          ? {
              ok: true,
              version: r.mandate.version,
              sha256: r.sha256,
              stored: r.stored,
            }
          : r,
      );
    } catch (err) {
      next(err); // e.g. the node is down: an accident → 502
    }
  });

  /** The owner's signing page, and the text it pre-fills. */
  const here = path.dirname(fileURLToPath(import.meta.url));
  app.get("/owner", (_req, res) => res.sendFile(path.join(here, "owner.html")));

  /** Read-only. Testnet demo: no auth. Before mainnet, this needs the owner to log in. */
  app.get("/statement.json", async (_req, res, next) => {
    try {
      res.json(await deps.statement());
    } catch (err) {
      next(err);
    }
  });

  app.get("/owner/statement", (_req, res) =>
    res.sendFile(path.join(here, "statement.html")),
  );

  app.get("/owner/template", (_req, res) =>
    res.type("text/plain").send(deps.mandates.template(deps.defaultOwner)),
  );

  /** The agent reports its receipt right after settling. Guard verifies it on chain. */
  app.post("/receipt", async (req, res, next) => {
    const parsed = z
      .object({ receipt: z.string().regex(/^[0-9a-f]{64}$/) })
      .safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "malformed_request" });
      return;
    }
    try {
      const r = await deps.reportReceipt(parsed.data.receipt);
      logSettle("receipt", r.detail);
      res.json(r);
    } catch (err) {
      next(err);
    }
  });

  app.use(
    (
      err: unknown,
      _req: express.Request,
      res: express.Response,
      _next: express.NextFunction,
    ) => {
      console.error("[guard] accident:", err);
      res.status(502).json({ error: "upstream_unavailable" });
    },
  );

  return app;
}
