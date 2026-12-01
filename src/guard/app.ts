/**
 * HTTP layer: parse, call the pay service, map the outcome to a status.
 */
import express from "express";
import { z } from "zod";
import type { PayService } from "./pay";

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

export function createApp(deps: { pay: PayService["pay"] }) {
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
